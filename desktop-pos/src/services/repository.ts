import { collection as fsCollection, deleteDoc, doc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { auth, db } from '../firebase/config';
import { stripUndefinedDeep, validateRecordForCollection } from '../schemas/posSchemas';
import { triggerAutoBackup } from './autoBackup';
import {
  adjustStockOnDisk,
  deleteRecordOnDisk,
  getDbMeta,
  mergeRecordsOnDisk,
  readCollectionFromDisk,
  setDbMeta,
  upsertRecordOnDisk,
} from './diskStorage';
import {
  getLanConfig,
  isMasterCloudBackupNode,
  loadCollectionFromDiskOrLan,
  notifyCollectionChanged,
  pushLanAdjustStock,
  pushLanDelete,
  pushLanUpsert,
  subscribeLocalCollection,
  subscribeReloadSignal,
  trackCloudWrite,
} from './lanSync';

/**
 * Repositorio ACID unificado para todas las colecciones de Schopy POS.
 *
 * - Escritorio (.exe Tauri): SQLite embebido en modo WAL (Documentos\SchopyPOS\Datos\schopy_pos.db)
 * - Web / Desarrollo: Dexie (IndexedDB transaccional, sin límite de 5MB de localStorage)
 * - PC Secundaria en red LAN: operaciones atómicas contra el servidor HTTP/1.1 tiny_http de la PC Principal
 * - Validación de esquemas: Zod antes de persistir
 * - Nube (Firebase): respaldo unidireccional PC -> Nube (con migración única no destructiva al actualizar)
 */

const writeQueues = new Map<string, Promise<unknown>>();
const migrationInFlight = new Map<string, Promise<void>>();

function enqueueWrite<T>(col: string, task: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(col) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  writeQueues.set(
    col,
    next.catch(() => undefined)
  );
  return next;
}

function getRecordId(col: string, item: any): string {
  const raw = col === 'sales' ? item?.docId ?? item?.id : item?.id ?? item?.docId;
  return raw === undefined || raw === null ? '' : String(raw).trim();
}

function filterByCompany<T extends Record<string, any>>(items: T[], companyId: string): T[] {
  if (!companyId) return items;
  return items.filter((item) => !item?.companyId || item.companyId === companyId);
}

function readLegacyLocalStorage(col: string): any[] {
  try {
    const raw = localStorage.getItem(`schopy_${col}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function pushOneWayToFirebase(col: string, write: Promise<unknown>) {
  if (!isMasterCloudBackupNode()) return;
  if (!auth.currentUser) return;
  trackCloudWrite(write);
  write.catch((err) => console.warn(`Respaldo unidireccional de '${col}' a Firebase pospuesto:`, err));
}

/**
 * Migración ÚNICA y NO DESTRUCTIVA (INSERT OR IGNORE):
 * 1) Rescata cualquier registro viejo guardado en localStorage (`schopy_<col>`) hacia SQLite/Dexie.
 * 2) Rescata registros existentes en Firebase Firestore (ej. mecánicos registrados antes de pasar a SQLite)
 *    sin sobrescribir jamás ediciones locales ni reactivar snapshots automáticos de Firebase.
 */
async function ensureOneTimeMigration(col: string, companyId: string): Promise<boolean> {
  if (getLanConfig().role === 'secondary') return false;
  const key = `${col}::${companyId || 'local'}`;
  const existingPromise = migrationInFlight.get(key);
  if (existingPromise) {
    await existingPromise;
    return false;
  }

  let migratedSomething = false;
  const runner = (async () => {
    // 1. Migración única desde localStorage legado -> SQLite/Dexie
    const lsFlag = `migrated_ls_v1_${col}`;
    const lsDone = await getDbMeta(lsFlag);
    if (lsDone !== '1') {
      const legacyItems = readLegacyLocalStorage(col);
      if (legacyItems.length > 0) {
        const cleaned = legacyItems
          .filter((item) => Boolean(getRecordId(col, item)))
          .map((item) => validateRecordForCollection(col, item));
        if (cleaned.length > 0) {
          const res = await mergeRecordsOnDisk(col, cleaned);
          if (res.inserted > 0) migratedSomething = true;
        }
      }
      await setDbMeta(lsFlag, '1');
    }

    // 2. Recuperación única no destructiva desde Firestore (ej. mecánicos / inventario / clientes previos)
    if (!companyId || companyId === 'local' || !auth.currentUser) return;
    const cloudFlag = `migrated_cloud_v1_${col}_${companyId}`;
    const cloudDone = await getDbMeta(cloudFlag);
    if (cloudDone === '1') return;

    try {
      const snap = await getDocs(query(fsCollection(db, col), where('companyId', '==', companyId)));
      const cloudItems = snap.docs.map((d) => {
        const data = d.data();
        const base = col === 'sales' ? { ...data, docId: d.id, id: data.id || d.id } : { id: d.id, ...data };
        return validateRecordForCollection(col, base);
      });

      if (cloudItems.length > 0) {
        const res = await mergeRecordsOnDisk(col, cloudItems);
        if (res.inserted > 0) migratedSomething = true;
        await setDbMeta(cloudFlag, '1');
      } else if (typeof navigator !== 'undefined' && navigator.onLine && !snap.metadata.fromCache) {
        // Confirmado en servidor que no había registros previos: marcar como migrado
        await setDbMeta(cloudFlag, '1');
      }
    } catch (err) {
      // Si falló por falta de red o permisos temporales, reintentará en el próximo arranque con conexión
      console.warn(`Migración inicial de '${col}' desde Firebase pospuesta:`, err);
    }
  })();

  migrationInFlight.set(key, runner);
  try {
    await runner;
  } finally {
    migrationInFlight.delete(key);
  }
  return migratedSomething;
}

export async function loadAllRecords<T = any>(col: string, companyId?: string): Promise<T[]> {
  if (companyId) {
    await ensureOneTimeMigration(col, companyId);
  }
  const fromSource = await loadCollectionFromDiskOrLan<T>(col);
  const all = Array.isArray(fromSource) ? fromSource : [];
  return companyId ? (filterByCompany(all as any[], companyId) as T[]) : all;
}

export function subscribeToCollection<T extends Record<string, any>>(
  col: string,
  companyId: string,
  callback: (items: T[]) => void
): () => void {
  let unsubscribed = false;

  const refresh = async () => {
    await ensureOneTimeMigration(col, companyId);
    if (unsubscribed) return;
    const items = await loadCollectionFromDiskOrLan<T>(col);
    if (unsubscribed) return;
    const list = Array.isArray(items)
      ? filterByCompany(items, companyId).map((item: any) =>
          col === 'inventory' && Number(item?.stock) < 0 ? { ...item, stock: 0 } : item
        )
      : [];
    callback(list as T[]);
  };

  void refresh();

  const unsubLocal = subscribeLocalCollection(col, (items) => {
    if (!unsubscribed) {
      const filtered = filterByCompany(items as T[], companyId).map((item: any) =>
        col === 'inventory' && Number(item?.stock) < 0 ? { ...item, stock: 0 } : item
      );
      callback(filtered as T[]);
    }
  });

  const unsubReload = subscribeReloadSignal((changedCol) => {
    if (!unsubscribed && (!changedCol || changedCol === col)) {
      void refresh();
    }
  });

  return () => {
    unsubscribed = true;
    unsubLocal();
    unsubReload();
  };
}

export async function upsertCollectionRecord<T extends Record<string, any>>(
  col: string,
  rawRecord: T,
  options?: { isPartialUpdate?: boolean; errorLabel?: string }
): Promise<T> {
  return enqueueWrite(col, async () => {
    const recordId = getRecordId(col, rawRecord);
    if (!recordId) {
      throw new Error(`No se puede guardar un registro sin identificador en '${col}'.`);
    }

    const sanitized = options?.isPartialUpdate
      ? stripUndefinedDeep(rawRecord)
      : (validateRecordForCollection(col, rawRecord) as T);

    if (getLanConfig().role === 'secondary') {
      const ok = await pushLanUpsert(col, sanitized);
      if (!ok) {
        throw new Error(
          options?.errorLabel ||
            'No se pudo conectar con la PC Principal por LAN para guardar los datos.'
        );
      }
      // Leer lista autoritativa fresca desde la PC Principal (o actualizar caché local)
      const fresh = await loadCollectionFromDiskOrLan<T>(col);
      if (Array.isArray(fresh)) {
        notifyCollectionChanged(col, fresh);
      }
      return sanitized;
    }

    // Escritura atómica ACID en SQLite WAL (Tauri) o Dexie (Web)
    await upsertRecordOnDisk(col, sanitized);

    // Emitir estado real actualizado directo desde SQLite/Dexie (nunca desde caché en memoria desactualizado)
    const allFresh = (await readCollectionFromDisk<T>(col)) || [];
    notifyCollectionChanged(col, allFresh);

    // Respaldo unidireccional hacia Firebase (PC -> Nube)
    const savedRecord = allFresh.find((item) => getRecordId(col, item) === recordId) || sanitized;
    const cloudPayload = stripUndefinedDeep({ ...savedRecord }) as Record<string, any>;
    if (col === 'sales') {
      delete cloudPayload.docId;
    } else {
      delete cloudPayload.id;
    }
    pushOneWayToFirebase(col, setDoc(doc(db, col, recordId), cloudPayload, { merge: true }));
    triggerAutoBackup(2500);

    return savedRecord;
  });
}

export async function deleteCollectionRecord(
  col: string,
  id: string,
  errorLabel?: string
): Promise<void> {
  return enqueueWrite(col, async () => {
    if (!id) return;

    if (getLanConfig().role === 'secondary') {
      const ok = await pushLanDelete(col, id);
      if (!ok) {
        throw new Error(
          errorLabel || 'No se pudo conectar con la PC Principal por LAN para eliminar el registro.'
        );
      }
      const fresh = await loadCollectionFromDiskOrLan<any>(col);
      if (Array.isArray(fresh)) {
        notifyCollectionChanged(col, fresh);
      }
      return;
    }

    await deleteRecordOnDisk(col, id);
    const allFresh = (await readCollectionFromDisk<any>(col)) || [];
    notifyCollectionChanged(col, allFresh);

    pushOneWayToFirebase(col, deleteDoc(doc(db, col, id)));
    triggerAutoBackup(2500);
  });
}

export async function adjustInventoryRecordStock(id: string, delta: number): Promise<number> {
  const units = Number(delta);
  if (!id || !Number.isFinite(units) || units === 0) return 0;

  return enqueueWrite('inventory', async () => {
    if (getLanConfig().role === 'secondary') {
      const ok = await pushLanAdjustStock(id, units);
      if (!ok) {
        throw new Error('No se pudo actualizar el stock en la PC Principal por LAN.');
      }
      const fresh = await loadCollectionFromDiskOrLan<any>('inventory');
      if (Array.isArray(fresh)) {
        notifyCollectionChanged('inventory', fresh);
        const found = fresh.find((p) => p.id === id);
        return Number(found?.stock) || 0;
      }
      return 0;
    }

    const nextStock = Math.max(0, await adjustStockOnDisk(id, units));
    const allFresh = (await readCollectionFromDisk<any>('inventory')) || [];
    notifyCollectionChanged('inventory', allFresh);

    pushOneWayToFirebase('inventory', setDoc(doc(db, 'inventory', id), { stock: nextStock }, { merge: true }));
    triggerAutoBackup(2500);

    return nextStock;
  });
}

