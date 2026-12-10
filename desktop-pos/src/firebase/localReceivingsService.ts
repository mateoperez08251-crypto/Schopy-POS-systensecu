import {
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

export interface Receiving {
  id: string;
  date: string;
  supplier: string;
  supplierRnc?: string;
  invoiceNumber?: string;
  supplierNcf?: string;
  condition?: 'Contado' | 'Crédito';
  paymentMethod?: string;
  freightCost?: number;
  items: number;
  totalUnits?: number;
  totalCost: number;
  user: string;
  notes?: string;
  companyId?: string;
  receivedItems?: any[];
}

const COLLECTION_NAME = 'receivings';

export const subscribeToReceivings = (companyId: string, callback: (data: Receiving[]) => void) => {
  return subscribeToCollection<Receiving>(COLLECTION_NAME, companyId, callback);
};

export const addReceivingLocal = async (
  companyId: string,
  receiving: Omit<Receiving, 'id'>
): Promise<Receiving> => {
  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const newReceiving: Receiving = {
    ...receiving,
    companyId: companyId || 'local',
    id: newId,
  };
  await upsertCollectionRecord(COLLECTION_NAME, newReceiving, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar la recepción.',
  });
  return newReceiving;
};

export const getReceivingsLocal = (): Receiving[] => {
  return [];
};
