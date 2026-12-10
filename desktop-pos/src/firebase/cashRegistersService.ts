import {
  loadAllRecords,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'cash_registers';

export const subscribeToCashRegisters = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const loadCashRegisters = async (companyId: string): Promise<any[]> => {
  return await loadAllRecords<any>(COLLECTION_NAME, companyId);
};

export const addCashRegisterCut = async (companyId: string, cutData: Record<string, any>) => {
  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const fullRecord = {
    ...cutData,
    id: newId,
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
  return await upsertCollectionRecord(COLLECTION_NAME, fullRecord, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el corte de caja.',
  });
};

