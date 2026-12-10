import {
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'customers';

export const subscribeToCustomers = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const addCustomer = async (companyId: string, customerData: any) => {
  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const fullItem = {
    ...customerData,
    id: newId,
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
  await upsertCollectionRecord(COLLECTION_NAME, fullItem, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el cliente.',
  });
  return newId;
};

export const updateCustomer = async (id: string, customerData: any) => {
  const { id: _id, companyId: _companyId, createdAt: _createdAt, ...updateData } = customerData;
  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, ...updateData },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el cliente.',
    }
  );
};

export const deleteCustomer = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar el cliente.'
  );
};
