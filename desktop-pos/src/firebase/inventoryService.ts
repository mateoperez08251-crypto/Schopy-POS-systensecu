import { db } from './config';
import { doc, setDoc, deleteDoc, increment } from 'firebase/firestore';
import { getLocalData, saveLocalData } from '../services/localDb';
import { triggerAutoBackup } from '../services/autoBackup';
import {
  getLanConfig,
  isMasterCloudBackupNode,
  loadCollectionFromDiskOrLan,
  mirrorCollectionToDisk,
  notifyCollectionChanged,
  pushLanAdjustStock,
  pushLanDelete,
  pushLanUpsert,
  subscribeLocalCollection,
  subscribeReloadSignal,
  trackCloudWrite,
} from '../services/lanSync';

const COLLECTION_NAME = 'inventory';

// Fuente de verdad en memoria hidratada desde disco físico visible (o PC Principal por LAN).
// Firebase NUNCA sobrescribe estos datos automáticamente (solo recibe copias hacia la nube).
let latestInventoryCache: any[] = [];

export const sanitizeProductData = (raw: Record<string, any>): Record<string, any> => {
  const clean: Record<string, any> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    if (typeof val === 'number') {
      clean[key] = isNaN(val) ? 0 : val;
    } else {
      clean[key] = val;
    }
  }
  if (clean.code !== undefined && clean.code !== null) clean.code = String(clean.code).trim();
  return clean;
};

function pushOneWayToFirebase(write: Promise<unknown>) {
  if (!isMasterCloudBackupNode()) return;
  trackCloudWrite(write);
  write.catch((err) => console.warn('Respaldo unidireccional a Firebase pospuesto (datos seguros en disco):', err));
}

async function persistLocalState(items: any[]) {
  latestInventoryCache = items;
  notifyCollectionChanged(COLLECTION_NAME, items);
  if (getLanConfig().role !== 'secondary') {
    await mirrorCollectionToDisk(COLLECTION_NAME, items);
  }
  try {
    localStorage.setItem('schopy_inventory', JSON.stringify(items));
  } catch {
    // Si localStorage excede 5MB, los datos reales ya están seguros en Documentos\SchopyPOS\Datos\inventory.json
  }
}

function filterByCompany(items: any[], companyId: string): any[] {
  return items.filter((p) => !p.companyId || p.companyId === companyId);
}

export const subscribeToInventory = (companyId: string, callback: (data: any[]) => void) => {
  let unsubscribed = false;

  const loadAuthoritative = async () => {
    const diskOrLan = await loadCollectionFromDiskOrLan<any>(COLLECTION_NAME);
    if (unsubscribed) return;

    if (diskOrLan !== null) {
      const scoped = filterByCompany(diskOrLan, companyId);
      latestInventoryCache = scoped;
      callback(scoped);
      return;
    }

    // Primera ejecución tras actualizar (archivo en disco aún no existe): migrar localStorage local si existe.
    if (getLanConfig().role !== 'secondary') {
      const legacyLocal = filterByCompany(getLocalData<any>(COLLECTION_NAME), companyId);
      latestInventoryCache = legacyLocal;
      if (legacyLocal.length > 0) {
        void mirrorCollectionToDisk(COLLECTION_NAME, legacyLocal);
      }
      callback(legacyLocal);
    } else {
      callback(latestInventoryCache);
    }
  };

  void loadAuthoritative();

  const unsubLocal = subscribeLocalCollection(COLLECTION_NAME, (items) => {
    if (!unsubscribed) callback(filterByCompany(items, companyId));
  });

  const unsubReload = subscribeReloadSignal((col) => {
    if (!unsubscribed && (!col || col === COLLECTION_NAME)) {
      void loadAuthoritative();
    }
  });

  return () => {
    unsubscribed = true;
    unsubLocal();
    unsubReload();
  };
};

export const addInventoryItem = async (companyId: string, itemData: any) => {
  const sanitized = sanitizeProductData(itemData);
  delete sanitized.id;

  const newId = Date.now().toString() + Math.random().toString(36).substr(2, 9);
  const payload = {
    ...sanitized,
    stock: Number(sanitized.stock) || 0,
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
  const fullItem = { id: newId, ...payload };

  // 1. Guardar inmediatamente en disco físico local o PC Principal por LAN
  const nextList = [...latestInventoryCache.filter((p) => p.id !== newId), fullItem];
  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanUpsert(COLLECTION_NAME, fullItem);
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para guardar el producto.');
    }
    await persistLocalState(nextList);
    return newId;
  }

  await persistLocalState(nextList);

  // 2. Envío unidireccional hacia Firebase (solo copia a la nube; nunca reescribe esta PC)
  const docRef = doc(db, COLLECTION_NAME, newId);
  pushOneWayToFirebase(setDoc(docRef, payload));
  triggerAutoBackup(2500);

  return newId;
};

export const updateInventoryItem = async (id: string, itemData: any) => {
  const sanitized = sanitizeProductData(itemData);
  delete sanitized.id;
  delete sanitized.companyId;
  delete sanitized.createdAt;
  delete sanitized.stock;

  if (Object.keys(sanitized).length === 0) return;

  const nextList = latestInventoryCache.map((p) => (p.id === id ? { ...p, ...sanitized } : p));
  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanUpsert(COLLECTION_NAME, { id, ...sanitized });
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para actualizar el producto.');
    }
    await persistLocalState(nextList);
    return;
  }

  await persistLocalState(nextList);

  // Respaldo unidireccional a Firebase (merge: true evita fallar si el doc se creó offline)
  const existing = nextList.find((p) => p.id === id);
  const docRef = doc(db, COLLECTION_NAME, id);
  const cloudPayload = existing ? sanitizeProductData({ ...existing }) : sanitized;
  delete cloudPayload.id;
  pushOneWayToFirebase(setDoc(docRef, cloudPayload, { merge: true }));
  triggerAutoBackup(2500);
};

export const adjustInventoryStock = async (id: string, delta: number) => {
  const units = Number(delta);
  if (!id || !units || isNaN(units)) return;

  const nextList = latestInventoryCache.map((p) =>
    p.id === id ? { ...p, stock: (Number(p.stock) || 0) + units } : p
  );

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanAdjustStock(id, units);
    if (!ok) {
      console.warn('No se pudo ajustar stock en PC Principal por LAN.');
    }
    await persistLocalState(nextList);
    return;
  }

  await persistLocalState(nextList);

  // Respaldo unidireccional a Firebase
  const docRef = doc(db, COLLECTION_NAME, id);
  pushOneWayToFirebase(setDoc(docRef, { stock: increment(units) }, { merge: true }));
  triggerAutoBackup(2500);
};

export const deleteInventoryItem = async (id: string) => {
  const nextList = latestInventoryCache.filter((p) => p.id !== id);

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanDelete(COLLECTION_NAME, id);
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para eliminar el producto.');
    }
    await persistLocalState(nextList);
    return;
  }

  await persistLocalState(nextList);
  try {
    saveLocalData(COLLECTION_NAME, nextList);
  } catch {
    /* noop */
  }

  // Respaldo unidireccional a Firebase
  const docRef = doc(db, COLLECTION_NAME, id);
  pushOneWayToFirebase(deleteDoc(docRef));
  triggerAutoBackup(2500);
};
