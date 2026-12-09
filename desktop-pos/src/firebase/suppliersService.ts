import { db } from './config';
import { doc, setDoc, deleteDoc } from 'firebase/firestore';
import { getLocalData } from '../services/localDb';
import { triggerAutoBackup } from '../services/autoBackup';
import {
  getLanConfig,
  isMasterCloudBackupNode,
  loadCollectionFromDiskOrLan,
  mirrorCollectionToDisk,
  notifyCollectionChanged,
  pushLanDelete,
  pushLanUpsert,
  subscribeLocalCollection,
  subscribeReloadSignal,
  trackCloudWrite,
} from '../services/lanSync';

const COLLECTION_NAME = 'suppliers';
let latestSuppliersCache: any[] = [];

function pushOneWayToFirebase(write: Promise<unknown>) {
  if (!isMasterCloudBackupNode()) return;
  trackCloudWrite(write);
  write.catch((err) => console.warn('Respaldo unidireccional de proveedores a Firebase pospuesto:', err));
}

async function persistLocalState(items: any[]) {
  latestSuppliersCache = items;
  notifyCollectionChanged(COLLECTION_NAME, items);
  if (getLanConfig().role !== 'secondary') {
    await mirrorCollectionToDisk(COLLECTION_NAME, items);
  }
  try {
    localStorage.setItem('schopy_suppliers', JSON.stringify(items));
  } catch {
    /* noop */
  }
}

function filterByCompany(items: any[], companyId: string): any[] {
  return items.filter((s) => !s.companyId || s.companyId === companyId);
}

export const subscribeToSuppliers = (companyId: string, callback: (data: any[]) => void) => {
  let unsubscribed = false;

  const loadAuthoritative = async () => {
    const diskOrLan = await loadCollectionFromDiskOrLan<any>(COLLECTION_NAME);
    if (unsubscribed) return;

    if (diskOrLan !== null) {
      const scoped = filterByCompany(diskOrLan, companyId);
      latestSuppliersCache = scoped;
      callback(scoped);
      return;
    }

    if (getLanConfig().role !== 'secondary') {
      const legacyLocal = filterByCompany(getLocalData<any>(COLLECTION_NAME), companyId);
      latestSuppliersCache = legacyLocal;
      if (legacyLocal.length > 0) {
        void mirrorCollectionToDisk(COLLECTION_NAME, legacyLocal);
      }
      callback(legacyLocal);
    } else {
      callback(latestSuppliersCache);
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

export const addSupplier = async (companyId: string, supplierData: any) => {
  const newId = Date.now().toString() + Math.random().toString(36).substr(2, 9);
  const payload = {
    ...supplierData,
    companyId,
    createdAt: new Date().toISOString(),
  };
  const fullItem = { id: newId, ...payload };
  const nextList = [...latestSuppliersCache.filter((s) => s.id !== newId), fullItem];

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanUpsert(COLLECTION_NAME, fullItem);
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para guardar el proveedor.');
    }
    await persistLocalState(nextList);
    return newId;
  }

  await persistLocalState(nextList);

  const docRef = doc(db, COLLECTION_NAME, newId);
  pushOneWayToFirebase(setDoc(docRef, payload));
  triggerAutoBackup(2500);
  return newId;
};

export const updateSupplier = async (id: string, supplierData: any) => {
  const { id: _, companyId, createdAt, ...updateData } = supplierData;
  const nextList = latestSuppliersCache.map((s) => (s.id === id ? { ...s, ...updateData } : s));

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanUpsert(COLLECTION_NAME, { id, ...updateData });
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para actualizar el proveedor.');
    }
    await persistLocalState(nextList);
    return;
  }

  await persistLocalState(nextList);

  const updated = nextList.find((s) => s.id === id);
  const docRef = doc(db, COLLECTION_NAME, id);
  const { id: _ignore, ...cloudData } = updated || updateData;
  pushOneWayToFirebase(setDoc(docRef, cloudData, { merge: true }));
  triggerAutoBackup(2500);
};

export const deleteSupplier = async (id: string) => {
  const nextList = latestSuppliersCache.filter((s) => s.id !== id);

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanDelete(COLLECTION_NAME, id);
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para eliminar el proveedor.');
    }
    await persistLocalState(nextList);
    return;
  }

  await persistLocalState(nextList);

  const docRef = doc(db, COLLECTION_NAME, id);
  pushOneWayToFirebase(deleteDoc(docRef));
  triggerAutoBackup(2500);
};
