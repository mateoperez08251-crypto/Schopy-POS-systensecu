import { invoke } from '@tauri-apps/api/core';
import {
  dexieAdjustStock,
  dexieDeleteRecord,
  dexieGetMeta,
  dexieListCollection,
  dexieMergeRecords,
  dexieReplaceCollection,
  dexieSetMeta,
  dexieUpsertRecord,
} from './dexieDb';

export interface DataPathsInfo {
  rootDir: string;
  datosDir: string;
  backupsDir: string;
  excelDir: string;
  pdfDir: string;
  dbFile?: string;
  lanIps: string[];
  hostName: string;
}

export interface DbInfoResult {
  dbPath: string;
  sizeBytes: number;
  version: number;
  counts: Record<string, number>;
}

export type ExportSubfolder = 'Respaldos' | 'Reportes_Excel' | 'Reportes_PDF' | 'Datos';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

let cachedPaths: DataPathsInfo | null = null;

export async function getDataPaths(): Promise<DataPathsInfo | null> {
  if (!isTauriRuntime()) return null;
  try {
    const info = await invoke<DataPathsInfo>('get_data_paths');
    cachedPaths = info;
    return info;
  } catch (err) {
    console.warn('No se pudieron consultar rutas de disco:', err);
    return cachedPaths;
  }
}

export async function getDatabaseInfo(): Promise<DbInfoResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<DbInfoResult>('db_get_info');
  } catch (err) {
    console.warn('No se pudo consultar estado SQLite:', err);
    return null;
  }
}

/** Lista todos los registros de una colección desde SQLite WAL (Tauri) o Dexie IndexedDB (Web). */
export async function readCollectionFromDisk<T = any>(collection: string): Promise<T[] | null> {
  if (isTauriRuntime()) {
    try {
      const items = await invoke<T[]>('db_list_records', { collection });
      return Array.isArray(items) ? items : [];
    } catch (err) {
      console.warn(`Error leyendo ${collection} desde SQLite:`, err);
      return null;
    }
  }
  try {
    return await dexieListCollection<T>(collection);
  } catch (err) {
    console.warn(`Error leyendo ${collection} desde IndexedDB (Dexie):`, err);
    return null;
  }
}

/** Reemplazo atómico de colección (solo restauraciones y sincronizaciones completas). */
export async function writeCollectionToDisk(collection: string, items: any[]): Promise<string | null> {
  if (!Array.isArray(items)) return null;
  if (isTauriRuntime()) {
    try {
      await invoke<number>('db_replace_collection', { collection, items });
      return cachedPaths?.dbFile || 'schopy_pos.db';
    } catch (err) {
      console.warn(`Error escribiendo colección ${collection} en SQLite:`, err);
      return null;
    }
  }
  try {
    await dexieReplaceCollection(collection, items);
    return 'indexeddb://SchopyPOS_Database_v1';
  } catch (err) {
    console.warn(`Error escribiendo colección ${collection} en Dexie:`, err);
    return null;
  }
}

/** Inserción/actualización atómica de un único registro en SQLite WAL o Dexie. */
export async function upsertRecordOnDisk(
  collection: string,
  item: Record<string, any>
): Promise<{ id: string; version: number } | null> {
  if (isTauriRuntime()) {
    return await invoke<{ id: string; version: number }>('db_upsert_record', { collection, item });
  }
  const id = await dexieUpsertRecord(collection, item);
  return { id, version: Date.now() };
}

/** Fusión no destructiva (INSERT OR IGNORE) en SQLite WAL o Dexie. */
export async function mergeRecordsOnDisk(
  collection: string,
  items: any[]
): Promise<{ inserted: number; version: number }> {
  if (!items.length) return { inserted: 0, version: 0 };
  if (isTauriRuntime()) {
    return await invoke<{ inserted: number; version: number }>('db_merge_records', { collection, items });
  }
  const inserted = await dexieMergeRecords(collection, items);
  return { inserted, version: Date.now() };
}

/** Borrado atómico de un único registro en SQLite WAL o Dexie. */
export async function deleteRecordOnDisk(collection: string, id: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<number>('db_delete_record', { collection, id });
    return;
  }
  await dexieDeleteRecord(collection, id);
}

/** Ajuste atómico transaccional de stock de un producto en SQLite WAL o Dexie. */
export async function adjustStockOnDisk(id: string, delta: number): Promise<number> {
  if (isTauriRuntime()) {
    const res = await invoke<{ stock: number; version: number }>('db_adjust_stock', { id, delta });
    return res.stock;
  }
  return await dexieAdjustStock(id, delta);
}

export async function getDbMeta(key: string): Promise<string | null> {
  if (isTauriRuntime()) {
    try {
      return await invoke<string | null>('db_get_meta', { key });
    } catch {
      return null;
    }
  }
  try {
    return await dexieGetMeta(key);
  } catch {
    return null;
  }
}

export async function setDbMeta(key: string, value: string): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await invoke('db_set_meta', { key, value });
    } catch {
      /* noop */
    }
    return;
  }
  try {
    await dexieSetMeta(key, value);
  } catch {
    /* noop */
  }
}

/**
 * Guarda un archivo exportado (Excel, PDF o respaldo JSON) directamente en la carpeta
 * visible Documentos\SchopyPOS\<subfolder>\ en Windows (cuando corre en Tauri),
 * con respaldo a descarga normal de navegador si corre en web.
 */
export async function saveExportedFileToDisk(
  subfolder: ExportSubfolder,
  filename: string,
  content: ArrayBuffer | Uint8Array | string,
  mimeType = 'application/octet-stream'
): Promise<{ savedPath: string | null; viaDisk: boolean }> {
  const bytes: Uint8Array =
    typeof content === 'string'
      ? new TextEncoder().encode(content)
      : content instanceof Uint8Array
      ? content
      : new Uint8Array(content);

  if (isTauriRuntime()) {
    try {
      const savedPath = await invoke<string>('save_exported_file', {
        subfolder,
        filename,
        bytes: Array.from(bytes),
      });
      return { savedPath, viaDisk: true };
    } catch (err) {
      console.warn('Error guardando archivo en carpeta visible, usando descarga de navegador:', err);
    }
  }

  const blobPart = new Uint8Array(bytes.byteLength);
  blobPart.set(bytes);
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { savedPath: null, viaDisk: false };
}

export async function openDataFolderInExplorer(subfolder?: ExportSubfolder): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string>('open_data_folder', { subfolder: subfolder ?? null });
  } catch (err) {
    console.error('Error abriendo carpeta en el Explorador:', err);
    return null;
  }
}

export async function revealFileInExplorer(filePath: string): Promise<boolean> {
  if (!isTauriRuntime() || !filePath) return false;
  try {
    await invoke('reveal_file_in_explorer', { filePath });
    return true;
  } catch (err) {
    console.error('Error mostrando archivo en el Explorador:', err);
    return false;
  }
}
