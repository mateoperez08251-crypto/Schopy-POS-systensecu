import {
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'suppliers';

export const subscribeToSuppliers = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const addSupplier = async (companyId: string, supplierData: any) => {
  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const fullItem = {
    ...supplierData,
    id: newId,
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
  await upsertCollectionRecord(COLLECTION_NAME, fullItem, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el proveedor.',
  });
  return newId;
};

export const updateSupplier = async (id: string, supplierData: any) => {
  const { id: _id, companyId: _companyId, createdAt: _createdAt, ...updateData } = supplierData;
  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, ...updateData },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el proveedor.',
    }
  );
};

export const deleteSupplier = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar el proveedor.'
  );
};
