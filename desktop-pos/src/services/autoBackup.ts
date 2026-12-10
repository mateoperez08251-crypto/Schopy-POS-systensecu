import {
  doc, setDoc, getDoc, deleteDoc, getDocs, collection, query, where, writeBatch
} from 'firebase/firestore';
import { auth, db } from '../firebase/config';
import { getLocalData, saveLocalData, getLocalStoreSettings } from './localDb';
import { readCollectionFromDisk, saveExportedFileToDisk } from './diskStorage';
import { isMasterCloudBackupNode, mirrorCollectionToDisk, notifyReloadAllCollections } from './lanSync';

export const COLLECTIONS = [
  'inventory',
  'customers',
  'sales',
  'mechanics',
  'staff',
  'suppliers',
  'receivings',
  'quotes',
  'repairs',
  'returns',
  'cash_registers',
];
const DEFAULT_BACKUP_ID = 'local_store_backup';
const STATS_META_KEY = 'schopy_auto_backup_stats_v2';

// Firestore no acepta documentos de más de 1 MiB: el respaldo en la nube se parte en trozos.
const MAX_CHUNK_CHARS = 700_000;
const BATCH_LIMIT = 400;

let backupTimeout: ReturnType<typeof setTimeout> | null = null;
let intervalId: ReturnType<typeof setInterval> | null = null;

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

const getDocIdOf = (col: string, item: any): string | null => {
  const raw = col === 'sales' ? (item?.docId ?? item?.id) : (item?.id ?? item?.docId);
  return raw === undefined || raw === null || raw === '' ? null : String(raw);
};

const getCompanyId = (companyId?: string) =>
  companyId || auth.currentUser?.uid || 'local_store';

const getBackupDocId = (companyId: string) =>
  !companyId || companyId === 'local' || companyId === 'local_store' ? DEFAULT_BACKUP_ID : companyId;

/**
 * Junta los datos exclusivamente desde la fuente local autoritativa:
 * Documentos\SchopyPOS\Datos\<col>.json (con respaldo a localStorage si el archivo aún no existe).
 * NUNCA mezcla datos desde la caché de Firebase para evitar que la nube reescriba información local.
 */
const collectCollection = async (col: string, _companyId: string): Promise<any[]> => {
  const disk = await readCollectionFromDisk<any>(col);
  if (disk !== null) {
    return disk;
  }
  return getLocalData<any>(col);
};

const collectAllData = async (companyId: string): Promise<Record<string, any[]>> => {
  const rawData: Record<string, any[]> = {};
  for (const col of COLLECTIONS) {
    rawData[col] = await collectCollection(col, companyId);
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

const uploadBackupToCloud = async (backupDocId: string, meta: Record<string, any>, rawData: Record<string, any[]>) => {
  const chunkIndex: Record<string, number> = {};
  const chunkWrites: { id: string; data: any }[] = [];

  for (const col of COLLECTIONS) {
    const chunks = splitIntoChunks(rawData[col] || []);
    chunkIndex[col] = chunks.length;
    chunks.forEach((items, n) => {
      chunkWrites.push({ id: `${col}_${n}`, data: { collection: col, index: n, json: JSON.stringify(items) } });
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
        deleteDoc(doc(db, 'backups', backupDocId, 'chunks', `${previous.chunkVersion}_${col}_${n}`))
          .catch((err) => console.warn('No se pudo borrar un trozo viejo del respaldo:', err));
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
      const chunkSnap = await getDoc(doc(db, 'backups', backupDocId, 'chunks', `${meta.chunkVersion}_${col}_${n}`));
      if (!chunkSnap.exists()) throw new Error(`Falta una parte del respaldo (${col} ${n + 1}/${count}).`);
      collections[col].push(...JSON.parse(chunkSnap.data().json || '[]'));
    }
  }
  return { ...meta, collections };
};

export const performBackupNow = async (
  companyId?: string,
  forcedBy?: string
): Promise<{ success: boolean; timestamp: string; savedPath?: string | null }> => {
  const now = new Date().toISOString();
  try {
    const targetCompanyId = getCompanyId(companyId);
    const rawData = await collectAllData(targetCompanyId);

    const inventory = rawData['inventory'] || [];
    const sales = rawData['sales'] || [];
    const customers = rawData['customers'] || [];
    const suppliers = rawData['suppliers'] || [];
    const settings = getLocalStoreSettings();

    // Seguridad: un respaldo automático nunca sobrescribe uno bueno con inventario o ventas vacíos
    if (!forcedBy) {
      const prev = getLastBackupInfo();
      if (prev) {
        if ((inventory.length === 0 && prev.inventoryCount > 0) || (sales.length === 0 && prev.salesCount > 0)) {
          console.warn('⚠️ Respaldo automático omitido: los datos actuales están vacíos y el respaldo anterior no.');
          return { success: false, timestamp: now };
        }
      }
    }

    const author = forcedBy || auth.currentUser?.email || (auth.currentUser ? 'Usuario Cloud' : 'Sistema Schopy POS');

    const stats = {
      inventoryCount: inventory.length,
      salesCount: sales.length,
      customersCount: customers.length,
      suppliersCount: suppliers.length,
    };

    const fullSnapshot = {
      version: '3.1',
      timestamp: now,
      backedUpBy: author,
      companyId: targetCompanyId,
      autoBackup: !forcedBy,
      stats,
      collections: rawData,
      settings,
    };

    // 1. CAPA 1: Espejo visible en Documentos\SchopyPOS\Datos\ y Respaldos\ (SIN límite de 5MB)
    let savedPath: string | null = null;
    for (const col of COLLECTIONS) {
      if (rawData[col] && rawData[col].length > 0) {
        await mirrorCollectionToDisk(col, rawData[col]);
      }
    }
    try {
      const saved = await saveExportedFileToDisk(
        'Respaldos',
        'Schopy_Respaldo_Automatico_Reciente.json',
        JSON.stringify(fullSnapshot, null, 2),
        'application/json'
      );
      savedPath = saved.savedPath;
    } catch (diskErr) {
      console.warn('No se pudo escribir respaldo automático en disco:', diskErr);
    }

    // Guardar SOLO estadísticas ligeras en localStorage (libera los 5MB que antes causaban pérdida silenciosa)
    try {
      // Limpiar llaves gigantes viejas de localStorage si existían
      localStorage.removeItem('schopy_pre_restore_backup');
      const lightStats = {
        timestamp: now,
        backedUpBy: author,
        stats,
        savedPath,
      };
      localStorage.setItem(STATS_META_KEY, JSON.stringify(lightStats));
      localStorage.setItem('schopy_last_auto_backup', now);

      // Solo mantener snapshot en localStorage si cabe cómodamente (< 1.2 MB)
      const jsonStr = JSON.stringify(fullSnapshot);
      if (jsonStr.length < 1_200_000) {
        localStorage.setItem('schopy_auto_backup_latest', jsonStr);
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

    // 2. CAPA 2: Guardado maestro en la Nube Principal (Firebase)
    // Solo la PC Principal (o PC Única) ejecuta respaldos automáticos a Firebase para evitar conflictos.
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
        console.log('ℹ️ Respaldo guardado en disco local (nube pospuesta):', cloudErr);
        if (forcedBy) return { success: false, timestamp: now, savedPath };
      }
    }

    return { success: true, timestamp: now, savedPath };
  } catch (error) {
    console.error('❌ Error general durante el respaldo automático:', error);
    return { success: false, timestamp: now };
  }
};

export const triggerAutoBackup = (delayMs: number = 3000) => {
  if (backupTimeout) clearTimeout(backupTimeout);
  backupTimeout = setTimeout(async () => {
    await performBackupNow();
  }, delayMs);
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

/**
 * Guarda un respaldo completo .JSON en Documentos\SchopyPOS\Respaldos\ (visible en Explorador).
 */
export const exportBackupAsJson = async (
  companyId?: string
): Promise<{ ok: boolean; savedPath: string | null; fileName: string }> => {
  const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `Schopy_Backup_${dateStr}.json`;
  try {
    const targetCompanyId = getCompanyId(companyId);
    const rawData = await collectAllData(targetCompanyId);
    const snapshot = {
      version: '3.1',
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

const stripUndefined = (value: any): any => {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (value && typeof value === 'object' && value.constructor === Object) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out;
  }
  return value;
};

export interface RestoreResult {
  success: boolean;
  restored: Record<string, number>;
  message?: string;
}

export const restoreSnapshotToDatabase = async (snapshot: any, companyId?: string): Promise<RestoreResult> => {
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

  // Copia de seguridad previa en disco visible (NO en localStorage)
  try {
    const current = await collectAllData(targetCompanyId);
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await saveExportedFileToDisk(
      'Respaldos',
      `Schopy_Previo_A_Restaurar_${dateStr}.json`,
      JSON.stringify(
        {
          version: '3.1',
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
          const docId = getDocIdOf(col, item);
          if (!docId) continue;
          const { docId: _docId, ...rest } = item || {};
          const data: Record<string, any> =
            col === 'sales'
              ? rest
              : (() => {
                const { id: _id, ...r } = rest;
                return r;
              })();
          batch.set(doc(db, col, docId), stripUndefined({ ...data, companyId: targetCompanyId }));
          restored[col]++;
        }
        await batch.commit();
      }

      await mirrorCollectionToDisk(col, items);
      saveLocalData(col, items);
    }

    if (snapshot?.settings && typeof snapshot.settings === 'object') {
      localStorage.setItem('schopy_store_settings', JSON.stringify(snapshot.settings));
    }

    notifyReloadAllCollections();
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
 * Descarga manual bajo pedido del usuario (Firebase Nube -> Disco local de esta PC).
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
    const current = await collectAllData(targetCompanyId);
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await saveExportedFileToDisk(
      'Respaldos',
      `Schopy_Previo_A_Traer_Nube_${dateStr}.json`,
      JSON.stringify(
        {
          version: '3.1',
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
    // 2. Intentar primero el respaldo empaquetado más reciente; si falta alguna colección, leer directo de Firestore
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
        items = snap.docs.map((d) =>
          col === 'sales' ? { ...d.data(), docId: d.id } : { id: d.id, ...d.data() }
        );
      } catch {
        /* fallback al respaldo chunked */
      }

      const backupList = Array.isArray(cloudBackupCols[col]) ? cloudBackupCols[col] : [];
      // Usar la fuente de nube más completa entre la colección en Firebase y el respaldo chunked
      const chosen = backupList.length > items.length ? backupList : items;
      restored[col] = chosen.length;

      await mirrorCollectionToDisk(col, chosen);
      try {
        saveLocalData(col, chosen);
      } catch {
        /* disco físico ya tiene los datos */
      }
    }

    notifyReloadAllCollections();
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

export const restoreFromSnapshot = (snapshot: any): boolean => {
  try {
    const collectionsData = snapshot.collections || snapshot;
    COLLECTIONS.forEach((col) => {
      if (Array.isArray(collectionsData[col])) {
        void mirrorCollectionToDisk(col, collectionsData[col]);
        saveLocalData(col, collectionsData[col]);
      }
    });
    if (snapshot.settings) {
      localStorage.setItem('schopy_store_settings', JSON.stringify(snapshot.settings));
    }
    notifyReloadAllCollections();
    return true;
  } catch (e) {
    console.error('Error restaurando snapshot:', e);
    return false;
  }
};
