import {
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'returns';

export const subscribeToReturns = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const addReturn = async (companyId: string, returnData: any) => {
  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const fullItem = {
    ...returnData,
    id: newId,
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
  await upsertCollectionRecord(COLLECTION_NAME, fullItem, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para registrar la devolución.',
  });
  return newId;
};

export const deleteReturn = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar la devolución.'
  );
};
