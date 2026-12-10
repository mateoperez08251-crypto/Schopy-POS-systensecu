import { stripUndefinedDeep } from '../schemas/posSchemas';
import {
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'sales';

export const subscribeToSales = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const addSale = async (companyId: string, saleData: any) => {
  const sanitized = stripUndefinedDeep(saleData);
  const newId = saleData.id
    ? String(saleData.id)
    : Date.now().toString() + Math.random().toString(36).slice(2, 11);

  const fullSale = {
    ...sanitized,
    id: newId,
    docId: newId,
    companyId: companyId || 'local',
    createdAt: saleData.createdAt || new Date().toISOString(),
  };

  await upsertCollectionRecord(COLLECTION_NAME, fullSale, {
    errorLabel: 'No se pudo enviar la venta a la PC Principal por LAN.',
  });
  return newId;
};

export const updateSale = async (id: string, saleData: any) => {
  const sanitized = stripUndefinedDeep(saleData);
  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, docId: id, ...sanitized },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar la venta.',
    }
  );
};

export const deleteSale = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar la venta.'
  );
};
