import {
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'mechanics';

export const subscribeToMechanics = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const addMechanic = async (companyId: string, mechanicData: any) => {
  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const fullItem = {
    ...mechanicData,
    id: newId,
    companyId: companyId || 'local',
    commissionRate: Number(mechanicData.commissionRate) >= 0 ? Number(mechanicData.commissionRate) : 5,
    status: mechanicData.status || 'Activo',
    commissionPayouts: Array.isArray(mechanicData.commissionPayouts) ? mechanicData.commissionPayouts : [],
    createdAt: new Date().toISOString(),
  };
  await upsertCollectionRecord(COLLECTION_NAME, fullItem, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el mecánico.',
  });
  return newId;
};

export const updateMechanic = async (id: string, mechanicData: any) => {
  const { id: _id, createdAt: _createdAt, companyId: _companyId, ...updateData } = mechanicData;
  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, ...updateData },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el mecánico.',
    }
  );
};

export const deleteMechanic = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar el mecánico.'
  );
};
