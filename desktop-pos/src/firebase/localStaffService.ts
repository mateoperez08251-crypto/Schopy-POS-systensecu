import {
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'staff';

export const subscribeToStaffLocal = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const getStaffByPin = (_pin: string): any | undefined => {
  return undefined;
};

export const getAllStaffLocal = (): any[] => {
  return [];
};

export const addStaffLocal = async (companyId: string, staffData: any) => {
  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const fullItem = {
    ...staffData,
    id: newId,
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
  await upsertCollectionRecord(COLLECTION_NAME, fullItem, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el usuario.',
  });
  return newId;
};

export const updateStaffLocal = async (id: string, staffData: any) => {
  const { id: _id, createdAt: _createdAt, companyId: _companyId, ...updateData } = staffData;
  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, ...updateData },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el usuario.',
    }
  );
};

export const deleteStaffLocal = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar el usuario.'
  );
};

export const hasAdminLocal = (): boolean => {
  return false;
};
