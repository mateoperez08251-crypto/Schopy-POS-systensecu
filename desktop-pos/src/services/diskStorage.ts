import { invoke } from '@tauri-apps/api/core';

export interface DataPathsInfo {
  rootDir: string;
  datosDir: string;
  backupsDir: string;
  excelDir: string;
  pdfDir: string;
  lanIps: string[];
  hostName: string;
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

export async function writeCollectionToDisk(collection: string, items: any[]): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const json = JSON.stringify(items);
    return await invoke<string>('write_collection_file', {
      collection,
      jsonContent: json,
    });
  } catch (err) {
    console.warn(`Error escribiendo ${collection}.json en disco:`, err);
    return null;
  }
}

export async function readCollectionFromDisk<T = any>(collection: string): Promise<T[] | null> {
  if (!isTauriRuntime()) return null;
  try {
    const raw = await invoke<string | null>('read_collection_file', { collection });
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : null;
  } catch (err) {
    console.warn(`Error leyendo ${collection}.json desde disco:`, err);
    return null;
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

  // Fallback web / dev browser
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

