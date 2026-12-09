import { db } from './config';
import { doc, setDoc, deleteDoc } from 'firebase/firestore';
import { getLocalData, saveLocalData } from '../services/localDb';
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

const COLLECTION_NAME = 'sales';

// Fuente de verdad en disco físico visible (o PC Principal LAN). Firebase solo recibe copias hacia la nube.
let latestSalesCache: any[] = [];

const sanitizeSaleData = (raw: Record<string, any>): Record<string, any> => {
  const clean: Record<string, any> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    clean[key] = val;
  }
  return clean;
};

function pushOneWayToFirebase(write: Promise<unknown>) {
  if (!isMasterCloudBackupNode()) return;
  trackCloudWrite(write);
  write.catch((err) => console.warn('Respaldo unidireccional de venta a Firebase pospuesto (segura en disco):', err));
}

async function persistLocalState(items: any[]) {
  latestSalesCache = items;
  notifyCollectionChanged(COLLECTION_NAME, items);
  if (getLanConfig().role !== 'secondary') {
    await mirrorCollectionToDisk(COLLECTION_NAME, items);
  }
  try {
    localStorage.setItem('schopy_sales', JSON.stringify(items));
  } catch {
    /* disco físico ya tiene el dato */
  }
}

function filterByCompany(items: any[], companyId: string): any[] {
  return items.filter((s) => !s.companyId || s.companyId === companyId);
}

export const subscribeToSales = (companyId: string, callback: (data: any[]) => void) => {
  let unsubscribed = false;

  const loadAuthoritative = async () => {
    const diskOrLan = await loadCollectionFromDiskOrLan<any>(COLLECTION_NAME);
    if (unsubscribed) return;

    if (diskOrLan !== null) {
      const scoped = filterByCompany(diskOrLan, companyId);
      latestSalesCache = scoped;
      callback(scoped);
      return;
    }

    if (getLanConfig().role !== 'secondary') {
      const legacyLocal = filterByCompany(getLocalData<any>(COLLECTION_NAME), companyId);
      latestSalesCache = legacyLocal;
      if (legacyLocal.length > 0) {
        void mirrorCollectionToDisk(COLLECTION_NAME, legacyLocal);
      }
      callback(legacyLocal);
    } else {
      callback(latestSalesCache);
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

export const addSale = async (companyId: string, saleData: any) => {
  const sanitized = sanitizeSaleData(saleData);
  const newId = saleData.id ? String(saleData.id) : Date.now().toString() + Math.random().toString(36).substr(2, 9);

  const payload = {
    ...sanitized,
    companyId: companyId || 'local',
    createdAt: saleData.createdAt || new Date().toISOString(),
  };
  const fullSale = { ...payload, docId: newId };
  const nextList = [fullSale, ...latestSalesCache.filter((s) => (s.docId || s.id) !== newId)];

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanUpsert(COLLECTION_NAME, fullSale);
    if (!ok) {
      console.warn('No se pudo enviar la venta a la PC Principal por LAN.');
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

export const updateSale = async (id: string, saleData: any) => {
  const sanitized = sanitizeSaleData(saleData);
  const nextList = latestSalesCache.map((s) => (s.id === id || s.docId === id ? { ...s, ...sanitized } : s));

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanUpsert(COLLECTION_NAME, { docId: id, ...sanitized });
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para actualizar la venta.');
    }
    await persistLocalState(nextList);
    return;
  }

  await persistLocalState(nextList);

  const updated = nextList.find((s) => s.id === id || s.docId === id);
  const docRef = doc(db, COLLECTION_NAME, id);
  const cloudPayload = sanitizeSaleData(updated ? { ...updated } : sanitized);
  delete cloudPayload.docId;
  pushOneWayToFirebase(setDoc(docRef, cloudPayload, { merge: true }));
  triggerAutoBackup(2500);
};

export const deleteSale = async (id: string) => {
  const nextList = latestSalesCache.filter((s) => s.id !== id && s.docId !== id);

  if (getLanConfig().role === 'secondary') {
    const ok = await pushLanDelete(COLLECTION_NAME, id);
    if (!ok) {
      throw new Error('No se pudo conectar con la PC Principal por LAN para eliminar la venta.');
    }
    await persistLocalState(nextList);
    return;
  }

  await persistLocalState(nextList);
  try {
    saveLocalData('sales', nextList);
  } catch {
    /* noop */
  }

  const docRef = doc(db, COLLECTION_NAME, id);
  pushOneWayToFirebase(deleteDoc(docRef));
  triggerAutoBackup(2500);
};
