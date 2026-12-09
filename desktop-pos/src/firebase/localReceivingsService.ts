import { db } from './config';
import { collection, query, where, onSnapshot, doc, setDoc } from 'firebase/firestore';

export interface Receiving {
  id: string;
  date: string;
  supplier: string;
  items: number;
  totalCost: number;
  user: string;
  notes?: string;
  companyId?: string;
  receivedItems?: any[];
}

const COLLECTION_NAME = 'receivings';

export const subscribeToReceivings = (companyId: string, callback: (data: Receiving[]) => void) => {
  const q = query(collection(db, COLLECTION_NAME), where('companyId', '==', companyId));
  
  return onSnapshot(q, (snapshot) => {
    const items = snapshot.docs.map(d => ({
      id: d.id,
      ...d.data()
    } as Receiving));
    callback(items);
  }, (error) => {
    console.error("Error subscribing to receivings:", error);
  });
};

export const addReceivingLocal = async (companyId: string, receiving: Omit<Receiving, 'id'>): Promise<Receiving> => {
  const newId = Date.now().toString() + Math.random().toString(36).substr(2, 9);
  const docRef = doc(db, COLLECTION_NAME, newId);
  const newReceiving = { ...receiving, companyId, id: newId };
  // Sin internet la promesa no se resuelve hasta reconectar; la escritura ya quedó en cola local.
  const write = setDoc(docRef, newReceiving);
  write.catch(err => console.error('Error sincronizando recepción:', err));
  await Promise.race([write, new Promise<void>(resolve => setTimeout(resolve, 4000))]);
  return newReceiving;
};

// Keep old name for compatibility
export const getReceivingsLocal = (): Receiving[] => {
  // This is no longer used - data comes from subscription
  return [];
};
