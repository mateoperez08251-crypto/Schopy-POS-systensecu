import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  waitForPendingWrites,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebase/config';
import {
  ALL_COLLECTIONS,
  fromCloudDoc,
  getRecordId,
  stripUndefinedDeep,
  toCloudPayload,
  type CollectionName,
} from '../schemas/posSchemas';
import { saveExportedFileToDisk } from './diskStorage';
import {
  buildPrincipalBaseUrl,
  getLanConfig,
  isMasterCloudBackupNode,
  markDiskSavedNow,
  registerRemoteLanWriteHook,
  setLanConnectionStatus,
  trackCloudWrite,
} from './lanSync';
import {
  configureActiveRepository,
  createRepository,
  getActiveRepository,
  notifyRepositoryReload,
  replaceRepositoryCollection,
  type BatchAppliedEffect,
  type CloudMirrorPort,
} from './repository';
import {
  createDexieTransport,
  createLanHttpTransport,
  createTauriSqliteTransport,
  isTauriEnvironment,
  type StorageTransport,
} from './storageTransport';
import { getLocalStoreSettings } from './uiPrefsStorage';

export const COLLECTIONS: readonly CollectionName[] = ALL_COLLECTIONS;

const DEFAULT_BACKUP_ID = 'local_store_backup';
const STATS_META_KEY = 'schopy_auto_backup_stats_v2';

// Firestore no acepta documentos de más de 1 MiB ni writeBatch > 500 ops
const MAX_CHUNK_CHARS = 700_000;
const BATCH_LIMIT = 450;
const MAX_LOCALSTORAGE_AUDIT_SNAPSHOT = 300;
const AUTO_BACKUP_DEBOUNCE_MS = 30_000;
const AUTO_BACKUP_MIN_COOLDOWN_MS = 60_000;

let backupTimeout: ReturnType<typeof setTimeout> | null = null;
let intervalId: ReturnType<typeof setInterval> | null = null;
let lastAutoDiskBackupAt = 0;
let inFlightBackup: Promise<{ success: boolean; timestamp: string; savedPath?: string | null }> | null = null;

const yieldToMain = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export interface BackupStats {
  timestamp: string;
  formattedDate: string;
  inventoryCount: number;
  salesCount: number;
  customersCount: number;
  suppliersCount: number;
  backedUpBy: string;
  savedPath?: string | null;
}

const getCompanyId = (companyId?: string) =>
  companyId || auth.currentUser?.uid || 'local_store';

const getBackupDocId = (companyId: string) =>
  !companyId || companyId === 'local' || companyId === 'local_store' ? DEFAULT_BACKUP_ID : companyId;

// ============================================================================
// ESPEJO UNIDIRECCIONAL PC PRINCIPAL -> FIREBASE + BOOTSTRAP DE PERSISTENCIA
// ============================================================================

type CoalescedCloudOp =
  | { kind: 'set'; collection: CollectionName; id: string; payload: Record<string, any> }
  | { kind: 'delete'; collection: CollectionName; id: string };

/**
 * Fusiona efectos aplicados sobre la misma `(collection, id)` dentro de un lote
 * (ej. NewReceiving actualiza costo + ajusta stock del mismo producto) en una sola escritura Firestore.
 */
export function coalesceBatchEffectsForCloud(
  applied: readonly BatchAppliedEffect[]
): CoalescedCloudOp[] {
  const byKey = new Map<string, CoalescedCloudOp>();

  for (const eff of applied) {
    if (eff.kind === 'adjust_stock' && !eff.existed) continue;
    const key = `${eff.collection}::${eff.id}`;
    if (eff.kind === 'delete') {
      byKey.set(key, { kind: 'delete', collection: eff.collection, id: eff.id });
    } else if (eff.kind === 'upsert') {
      const payload = toCloudPayload(eff.collection, eff.record);
      const prev = byKey.get(key);
      if (prev && prev.kind === 'set') {
        byKey.set(key, { kind: 'set', collection: eff.collection, id: eff.id, payload: { ...prev.payload, ...payload } });
      } else {
        byKey.set(key, { kind: 'set', collection: eff.collection, id: eff.id, payload });
      }
    } else if (eff.kind === 'adjust_stock') {
      const prev = byKey.get(key);
      if (prev && prev.kind === 'set') {
        byKey.set(key, {
          kind: 'set',
          collection: 'inventory',
          id: eff.id,
          payload: { ...prev.payload, stock: eff.stock },
        });
      } else {
        byKey.set(key, {
          kind: 'set',
          collection: 'inventory',
          id: eff.id,
          payload: { stock: eff.stock },
        });
      }
    }
  }

  return Array.from(byKey.values());
}

/**
 * Crea el adaptador de respaldo unidireccional PC Principal -> Firebase Firestore.
 * Es el ÚNICO punto de persistencia que importa `firebase/config`.
 */
export function createFirestoreCloudMirror(): CloudMirrorPort {
  return {
    isEnabled(): boolean {
      return isMasterCloudBackupNode() && Boolean(auth.currentUser);
    },

    mirrorBatch(applied: readonly BatchAppliedEffect[]): void {
      if (!this.isEnabled()) return;
      const ops = coalesceBatchEffectsForCloud(applied);
      if (ops.length === 0) return;

      const runner = (async () => {
        for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
          const slice = ops.slice(i, i + BATCH_LIMIT);
          if (slice.length === 1) {
            const single = slice[0];
            if (single.kind === 'delete') {
              await deleteDoc(doc(db, single.collection, single.id));
            } else {
              await setDoc(doc(db, single.collection, single.id), single.payload, { merge: true });
            }
          } else {
            const batch = writeBatch(db);
            for (const op of slice) {
              if (op.kind === 'delete') {
                batch.delete(doc(db, op.collection, op.id));
              } else {
                batch.set(doc(db, op.collection, op.id), op.payload, { merge: true });
              }
            }
            await batch.commit();
          }
        }
        await waitForPendingWrites(db);
      })();

      trackCloudWrite(runner);
      runner.catch((err) =>
        console.warn('Respaldo unidireccional de lote hacia Firebase pospuesto:', err)
      );
    },

    async fetchInitialCloudSeed(col: CollectionName, companyId: string) {
      if (!auth.currentUser) return null;
      const snap = await getDocs(query(collection(db, col), where('companyId', '==', companyId)));
      const items = snap.docs.map((d) => fromCloudDoc(col, d.id, d.data()));
      const authoritativeEmpty =
        items.length === 0 &&
        typeof navigator !== 'undefined' &&
        navigator.onLine &&
        !snap.metadata.fromCache;
      return { items, authoritativeEmpty };
    },
  };
}

let persistenceBootstrapped = false;

/**
 * Conecta el repositorio ACID único con SQLite WAL (Tauri) / Dexie (Web) / LAN HTTP (Secundaria)
 * y el espejo unidireccional PC Principal -> Firebase. Debe ejecutarse una vez en `main.tsx`.
 */
export function bootstrapPersistence(): void {
  if (persistenceBootstrapped) return;
  persistenceBootstrapped = true;

  const localTransport: StorageTransport = isTauriEnvironment()
    ? createTauriSqliteTransport()
    : createDexieTransport();

  const lanTransport = createLanHttpTransport({
    getBaseUrl: () => buildPrincipalBaseUrl(getLanConfig()),
    fallbackCache: localTransport,
    onConnectionStatus: setLanConnectionStatus,
  });

  const repo = createRepository({
    getTransport: () => (getLanConfig().role === 'secondary' ? lanTransport : localTransport),
    isSecondary: () => getLanConfig().role === 'secondary',
    cloud: createFirestoreCloudMirror(),
    onLocalWrite: () => {
      markDiskSavedNow();
      // SQLite WAL persiste cada cambio al instante (< 1 ms); el archivo JSON de respaldo se agrupa en segundo plano
      triggerAutoBackup(AUTO_BACKUP_DEBOUNCE_MS);
    },
  });

  configureActiveRepository(repo);

  // Cuando una PC Secundaria guarda algo en la PC Principal por LAN, la Principal programa su respaldo local/nube
  registerRemoteLanWriteHook(() => {
    if (isMasterCloudBackupNode()) {
      triggerAutoBackup(AUTO_BACKUP_DEBOUNCE_MS);
    }
  });
}

// ============================================================================
// RESPALDOS PROGRAMADOS, EXPORTACIÓN JSON Y RESTAURACIÓN EXPLÍCITA
// ============================================================================

const collectAllData = async (): Promise<Record<CollectionName, any[]>> => {
  const repo = getActiveRepository();
  const rawData = {} as Record<CollectionName, any[]>;
  for (const col of COLLECTIONS) {
    try {
      rawData[col] = await repo.loadAll<any>(col);
    } catch {
      rawData[col] = [];
    }
  }
  return rawData;
};

const splitIntoChunks = (items: any[]): any[][] => {
  const chunks: any[][] = [];
  let current: any[] = [];
  let size = 2;
  for (const item of items) {
    const itemSize = JSON.stringify(item).length + 1;
    if (current.length > 0 && size + itemSize > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      size = 2;
    }
    current.push(item);
    size += itemSize;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

const uploadBackupToCloud = async (
  backupDocId: string,
  meta: Record<string, any>,
  rawData: Record<string, any[]>
) => {
  const chunkIndex: Record<string, number> = {};
  const chunkWrites: { id: string; data: any }[] = [];

  for (const col of COLLECTIONS) {
    const chunks = splitIntoChunks(rawData[col] || []);
    chunkIndex[col] = chunks.length;
    chunks.forEach((items, n) => {
      chunkWrites.push({
        id: `${col}_${n}`,
        data: { collection: col, index: n, json: JSON.stringify(items) },
      });
    });
  }

  const metaRef = doc(db, 'backups', backupDocId);
  let previous: any = null;
  try {
    const prevSnap = await getDoc(metaRef);
    previous = prevSnap.exists() ? prevSnap.data() : null;
  } catch {
    /* noop */
  }

  const version = meta.timestamp;
  for (const w of chunkWrites) {
    await setDoc(doc(db, 'backups', backupDocId, 'chunks', `${version}_${w.id}`), w.data);
  }
  await setDoc(metaRef, { ...meta, format: 'chunked-v3', chunkVersion: version, chunkIndex });

  if (previous?.format === 'chunked-v3' && previous.chunkVersion && previous.chunkVersion !== version) {
    for (const col of Object.keys(previous.chunkIndex || {})) {
      for (let n = 0; n < (previous.chunkIndex[col] || 0); n++) {
        deleteDoc(doc(db, 'backups', backupDocId, 'chunks', `${previous.chunkVersion}_${col}_${n}`)).catch(
          (err) => console.warn('No se pudo borrar un trozo viejo del respaldo:', err)
        );
      }
    }
  }
};

const CLOUD_MIN_INTERVAL_MS = 10 * 60 * 1000;
let lastCloudUpload = 0;

export const downloadCloudBackup = async (companyId?: string): Promise<any | null> => {
  const backupDocId = getBackupDocId(getCompanyId(companyId));
  const metaSnap = await getDoc(doc(db, 'backups', backupDocId));
  if (!metaSnap.exists()) return null;
  const meta: any = metaSnap.data();

  if (meta.format !== 'chunked-v3') {
    return meta;
  }

  const collections: Record<string, any[]> = {};
  for (const col of COLLECTIONS) {
    collections[col] = [];
    const count = meta.chunkIndex?.[col] || 0;
    for (let n = 0; n < count; n++) {
      const chunkSnap = await getDoc(
        doc(db, 'backups', backupDocId, 'chunks', `${meta.chunkVersion}_${col}_${n}`)
      );
      if (!chunkSnap.exists()) {
        throw new Error(`Falta una parte del respaldo (${col} ${n + 1}/${count}).`);
      }
      collections[col].push(...JSON.parse(chunkSnap.data().json || '[]'));
    }
  }
  return { ...meta, collections };
};

export const performBackupNow = async (
  companyId?: string,
  forcedBy?: string
): Promise<{ success: boolean; timestamp: string; savedPath?: string | null }> => {
  if (!forcedBy) {
    if (inFlightBackup) return inFlightBackup;
    const elapsed = Date.now() - lastAutoDiskBackupAt;
    if (lastAutoDiskBackupAt > 0 && elapsed < AUTO_BACKUP_MIN_COOLDOWN_MS) {
      return { success: true, timestamp: new Date().toISOString() };
    }
  }

  const run = (async (): Promise<{ success: boolean; timestamp: string; savedPath?: string | null }> => {
    const now = new Date().toISOString();
    try {
      const targetCompanyId = getCompanyId(companyId);
      const rawData = await collectAllData();
      if (!forcedBy) await yieldToMain();

      const inventory = rawData.inventory || [];
      const sales = rawData.sales || [];
      const customers = rawData.customers || [];
      const suppliers = rawData.suppliers || [];
      const settings = getLocalStoreSettings();

      // Seguridad: un respaldo automático nunca sobrescribe uno bueno con inventario o ventas vacíos
      if (!forcedBy) {
        const prev = getLastBackupInfo();
        if (prev) {
          if ((inventory.length === 0 && prev.inventoryCount > 0) || (sales.length === 0 && prev.salesCount > 0)) {
            console.warn('Respaldo automático omitido: los datos actuales están vacíos y el respaldo anterior no.');
            return { success: false, timestamp: now };
          }
        }
      }

      const author =
        forcedBy || auth.currentUser?.email || (auth.currentUser ? 'Usuario Cloud' : 'Sistema Schopy POS');

      const stats = {
        inventoryCount: inventory.length,
        salesCount: sales.length,
        customersCount: customers.length,
        suppliersCount: suppliers.length,
      };

      const fullSnapshot = {
        version: '3.2',
        timestamp: now,
        backedUpBy: author,
        companyId: targetCompanyId,
        autoBackup: !forcedBy,
        stats,
        collections: rawData,
        settings,
      };

      // JSON compacto en respaldos automáticos: mitad de tamaño, doble velocidad y sin pausar el hilo principal
      const serializedSnapshot = forcedBy
        ? JSON.stringify(fullSnapshot, null, 2)
        : JSON.stringify(fullSnapshot);

      if (!forcedBy) await yieldToMain();

      // 1. CAPA 1: Archivo JSON visible en Documentos\SchopyPOS\Respaldos\ (texto directo por IPC)
      let savedPath: string | null = null;
      try {
        const saved = await saveExportedFileToDisk(
          'Respaldos',
          'Schopy_Respaldo_Automatico_Reciente.json',
          serializedSnapshot,
          'application/json'
        );
        savedPath = saved.savedPath;
        if (!forcedBy) lastAutoDiskBackupAt = Date.now();
      } catch (diskErr) {
        console.warn('No se pudo escribir respaldo automático en disco:', diskErr);
      }

      // Metadatos ligeros en localStorage (evitar segundo JSON.stringify si ya excede el límite)
      try {
        localStorage.removeItem('schopy_pre_restore_backup');
        const lightStats = { timestamp: now, backedUpBy: author, stats, savedPath };
        localStorage.setItem(STATS_META_KEY, JSON.stringify(lightStats));
        localStorage.setItem('schopy_last_auto_backup', now);

        if (!forcedBy && serializedSnapshot.length < 1_200_000) {
          localStorage.setItem('schopy_auto_backup_latest', serializedSnapshot);
        } else if ((rawData.audit_logs?.length || 0) > MAX_LOCALSTORAGE_AUDIT_SNAPSHOT) {
          const compactJson = JSON.stringify({
            ...fullSnapshot,
            collections: {
              ...rawData,
              audit_logs: (rawData.audit_logs || []).slice(-MAX_LOCALSTORAGE_AUDIT_SNAPSHOT),
            },
          });
          if (compactJson.length < 1_200_000) {
            localStorage.setItem('schopy_auto_backup_latest', compactJson);
          } else {
            localStorage.removeItem('schopy_auto_backup_latest');
          }
        } else {
          localStorage.removeItem('schopy_auto_backup_latest');
        }

        const historyRaw = localStorage.getItem('schopy_backup_history');
        const history: any[] = historyRaw ? JSON.parse(historyRaw) : [];
        history.unshift({
          timestamp: now,
          inventoryCount: inventory.length,
          salesCount: sales.length,
          backedUpBy: author,
        });
        localStorage.setItem('schopy_backup_history', JSON.stringify(history.slice(0, 10)));
      } catch (localErr) {
        console.warn('Advertencia guardando metadatos en localStorage:', localErr);
      }

      // 2. CAPA 2: Guardado unidireccional en Firebase (solo PC Principal / Única)
      const canUploadAuto = isMasterCloudBackupNode() || Boolean(forcedBy);
      const cloudDue = Boolean(forcedBy) || Date.now() - lastCloudUpload >= CLOUD_MIN_INTERVAL_MS;
      if (canUploadAuto && auth.currentUser && navigator.onLine && cloudDue) {
        try {
          await uploadBackupToCloud(
            getBackupDocId(targetCompanyId),
            {
              timestamp: now,
              backedUpBy: author,
              autoBackup: !forcedBy,
              companyId: targetCompanyId,
              stats,
              settings,
            },
            rawData
          );
          lastCloudUpload = Date.now();
        } catch (cloudErr) {
          console.log('Respaldo guardado en disco local (nube pospuesta):', cloudErr);
          if (forcedBy) return { success: false, timestamp: now, savedPath };
        }
      }

      return { success: true, timestamp: now, savedPath };
    } catch (error) {
      console.error('Error general durante el respaldo automático:', error);
      return { success: false, timestamp: now };
    }
  })();

  if (!forcedBy) {
    inFlightBackup = run;
    try {
      return await run;
    } finally {
      if (inFlightBackup === run) inFlightBackup = null;
    }
  }
  return run;
};

export const triggerAutoBackup = (delayMs: number = AUTO_BACKUP_DEBOUNCE_MS) => {
  if (backupTimeout) clearTimeout(backupTimeout);
  const remainingCooldown =
    lastAutoDiskBackupAt > 0
      ? Math.max(0, AUTO_BACKUP_MIN_COOLDOWN_MS - (Date.now() - lastAutoDiskBackupAt))
      : 0;
  const effectiveDelay = Math.max(delayMs, remainingCooldown);
  backupTimeout = setTimeout(() => {
    backupTimeout = null;
    void performBackupNow();
  }, effectiveDelay);
};

export const startAutoBackupSchedule = (intervalMs: number = 5 * 60 * 1000): (() => void) => {
  if (intervalId) clearInterval(intervalId);
  intervalId = setInterval(async () => {
    await performBackupNow();
  }, intervalMs);
  return () => {
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = null;
    }
  };
};

export const getLastBackupInfo = (): BackupStats | null => {
  try {
    const rawMeta = localStorage.getItem(STATS_META_KEY) || localStorage.getItem('schopy_auto_backup_latest');
    if (!rawMeta) return null;
    const data = JSON.parse(rawMeta);
    const dateObj = new Date(data.timestamp);
    return {
      timestamp: data.timestamp,
      formattedDate: isNaN(dateObj.getTime())
        ? 'Reciente'
        : dateObj.toLocaleString('es-DO', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
      inventoryCount: data.stats?.inventoryCount || data.collections?.inventory?.length || 0,
      salesCount: data.stats?.salesCount || data.collections?.sales?.length || 0,
      customersCount: data.stats?.customersCount || data.collections?.customers?.length || 0,
      suppliersCount: data.stats?.suppliersCount || data.collections?.suppliers?.length || 0,
      backedUpBy: data.backedUpBy || 'Sistema Automático',
      savedPath: data.savedPath || null,
    };
  } catch {
    return null;
  }
};

export const exportBackupAsJson = async (
  companyId?: string
): Promise<{ ok: boolean; savedPath: string | null; fileName: string }> => {
  const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `Schopy_Backup_${dateStr}.json`;
  try {
    const targetCompanyId = getCompanyId(companyId);
    const rawData = await collectAllData();
    const snapshot = {
      version: '3.2',
      timestamp: new Date().toISOString(),
      backedUpBy: 'Descarga Manual',
      companyId: targetCompanyId,
      collections: rawData,
      settings: getLocalStoreSettings(),
    };
    const res = await saveExportedFileToDisk(
      'Respaldos',
      fileName,
      JSON.stringify(snapshot, null, 2),
      'application/json'
    );
    return { ok: true, savedPath: res.savedPath, fileName };
  } catch (err) {
    console.error('Error al exportar respaldo JSON:', err);
    return { ok: false, savedPath: null, fileName };
  }
};

export interface RestoreResult {
  success: boolean;
  restored: Record<string, number>;
  message?: string;
}

export const restoreSnapshotToDatabase = async (
  snapshot: any,
  companyId?: string
): Promise<RestoreResult> => {
  const restored: Record<string, number> = {};
  const targetCompanyId = getCompanyId(companyId);

  if (!auth.currentUser) {
    return { success: false, restored, message: 'Debes iniciar sesión en la nube para restaurar.' };
  }
  if (!navigator.onLine) {
    return { success: false, restored, message: 'Se necesita conexión a internet para restaurar.' };
  }

  const collectionsData = snapshot?.collections || snapshot;
  if (!collectionsData || typeof collectionsData !== 'object') {
    return { success: false, restored, message: 'El respaldo no tiene datos válidos.' };
  }

  // Copia previa en disco visible (nunca en localStorage)
  try {
    const current = await collectAllData();
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await saveExportedFileToDisk(
      'Respaldos',
      `Schopy_Previo_A_Restaurar_${dateStr}.json`,
      JSON.stringify(
        {
          version: '3.2',
          timestamp: new Date().toISOString(),
          backedUpBy: 'Copia automática antes de restaurar',
          companyId: targetCompanyId,
          collections: current,
          settings: getLocalStoreSettings(),
        },
        null,
        2
      ),
      'application/json'
    );
  } catch {
    /* noop */
  }

  try {
    for (const col of COLLECTIONS) {
      const items: any[] = Array.isArray(collectionsData[col]) ? collectionsData[col] : [];
      restored[col] = 0;
      if (items.length === 0) continue;

      for (let i = 0; i < items.length; i += BATCH_LIMIT) {
        const batch = writeBatch(db);
        for (const item of items.slice(i, i + BATCH_LIMIT)) {
          const docId = getRecordId(col, item);
          if (!docId) continue;
          const payload = toCloudPayload(col, { ...item, companyId: targetCompanyId });
          batch.set(doc(db, col, docId), stripUndefinedDeep(payload));
          restored[col]++;
        }
        await batch.commit();
      }

      await replaceRepositoryCollection(col, items);
    }

    if (snapshot?.settings && typeof snapshot.settings === 'object') {
      localStorage.setItem('schopy_store_settings', JSON.stringify(snapshot.settings));
    }

    markDiskSavedNow();
    notifyRepositoryReload();
    return { success: true, restored };
  } catch (e: any) {
    console.error('Error restaurando el respaldo en la base de datos:', e);
    return {
      success: false,
      restored,
      message: `La restauración se detuvo: ${e?.message || 'error desconocido'}. Lo que alcanzó a restaurarse quedó guardado.`,
    };
  }
};

/**
 * Descarga manual bajo pedido del usuario (Firebase Nube -> SQLite WAL / Dexie local de esta PC).
 * NUNCA se ejecuta automáticamente: solo cuando el usuario presiona "Traer datos desde Firebase".
 */
export const pullDataFromFirebaseCloud = async (companyId?: string): Promise<RestoreResult> => {
  const restored: Record<string, number> = {};
  const targetCompanyId = getCompanyId(companyId);

  if (!auth.currentUser) {
    return { success: false, restored, message: 'Debes iniciar sesión en la nube para traer los datos.' };
  }
  if (!navigator.onLine) {
    return { success: false, restored, message: 'Necesitas conexión a internet para descargar datos desde Firebase.' };
  }

  // 1. Copia de seguridad automática de lo que tiene esta PC antes de reemplazar
  try {
    const current = await collectAllData();
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await saveExportedFileToDisk(
      'Respaldos',
      `Schopy_Previo_A_Traer_Nube_${dateStr}.json`,
      JSON.stringify(
        {
          version: '3.2',
          timestamp: new Date().toISOString(),
          backedUpBy: 'Copia automática antes de traer datos de Firebase',
          companyId: targetCompanyId,
          collections: current,
          settings: getLocalStoreSettings(),
        },
        null,
        2
      ),
      'application/json'
    );
  } catch {
    /* noop */
  }

  try {
    let cloudBackupCols: Record<string, any[]> = {};
    try {
      const snap = await downloadCloudBackup(targetCompanyId);
      if (snap?.collections && typeof snap.collections === 'object') {
        cloudBackupCols = snap.collections;
      }
    } catch {
      /* si no hay snapshot chunked, seguimos con colecciones directas */
    }

    for (const col of COLLECTIONS) {
      let items: any[] = [];
      try {
        const snap = await getDocs(query(collection(db, col), where('companyId', '==', targetCompanyId)));
        items = snap.docs.map((d) => fromCloudDoc(col, d.id, d.data()));
      } catch {
        /* fallback al respaldo chunked */
      }

      const backupList = Array.isArray(cloudBackupCols[col]) ? cloudBackupCols[col] : [];
      const chosen = backupList.length > items.length ? backupList : items;
      restored[col] = chosen.length;

      await replaceRepositoryCollection(col, chosen);
    }

    markDiskSavedNow();
    notifyRepositoryReload();
    return {
      success: true,
      restored,
      message: 'Datos descargados desde Firebase a esta PC correctamente.',
    };
  } catch (err: any) {
    console.error('Error trayendo datos desde Firebase:', err);
    return {
      success: false,
      restored,
      message: `Error al descargar desde Firebase: ${err?.message || 'error desconocido'}`,
    };
  }
};

export const restoreFromSnapshot = async (snapshot: any): Promise<boolean> => {
  try {
    const collectionsData = snapshot.collections || snapshot;
    for (const col of COLLECTIONS) {
      if (Array.isArray(collectionsData[col])) {
        await replaceRepositoryCollection(col, collectionsData[col]);
      }
    }
    if (snapshot.settings) {
      localStorage.setItem('schopy_store_settings', JSON.stringify(snapshot.settings));
    }
    markDiskSavedNow();
    notifyRepositoryReload();
    return true;
  } catch (e) {
    console.error('Error restaurando snapshot:', e);
    return false;
  }
};
