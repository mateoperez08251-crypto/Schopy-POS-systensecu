const DB_NAME = 'schopy_ui_prefs_v1';
const STORE_NAME = 'kv';

function openPrefsDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openPrefsDb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  const db = await openPrefsDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function readLegacyLocalArray(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export async function loadPersistedStringSet(key: string): Promise<Set<string>> {
  const combined = new Set<string>(readLegacyLocalArray(key));
  const fromIdb = await idbGet<string[]>(key);
  if (Array.isArray(fromIdb)) {
    for (const item of fromIdb) {
      if (typeof item === 'string') combined.add(item);
    }
  }
  return combined;
}

export async function savePersistedStringSet(key: string, values: Set<string>): Promise<void> {
  const arr = Array.from(values);
  // 1. IndexedDB: capacidad prácticamente ilimitada (inmune al límite de 5 MB de localStorage)
  await idbSet(key, arr);

  // 2. Espejo opcional en localStorage solo si cabe cómodamente (sin truncar jamás los datos de IndexedDB)
  try {
    if (arr.length <= 1500) {
      localStorage.setItem(key, JSON.stringify(arr));
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    // Si localStorage está lleno por caché de inventario, IndexedDB ya guardó el 100% de forma segura.
  }
}

export function getSyncDarkModePreference(): boolean {
  try {
    return localStorage.getItem('schopy_dark_mode') === 'true';
  } catch {
    return false;
  }
}

export async function loadDarkModePreference(): Promise<boolean> {
  const fromIdb = await idbGet<boolean>('schopy_dark_mode');
  if (typeof fromIdb === 'boolean') return fromIdb;
  return getSyncDarkModePreference();
}

export async function saveDarkModePreference(enabled: boolean): Promise<void> {
  try {
    localStorage.setItem('schopy_dark_mode', String(enabled));
  } catch {
    // Ignorar cuota llena en localStorage
  }
  await idbSet('schopy_dark_mode', enabled);
}

/** Lee los ajustes visuales/locales de tienda almacenados en localStorage sin depender de localDb.ts. */
export function getLocalStoreSettings(): Record<string, any> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const stored = localStorage.getItem('schopy_store_settings');
    if (stored) {
      const parsed = JSON.parse(stored);
      return parsed && typeof parsed === 'object' ? parsed : {};
    }
  } catch {
    /* noop */
  }
  return {};
}
