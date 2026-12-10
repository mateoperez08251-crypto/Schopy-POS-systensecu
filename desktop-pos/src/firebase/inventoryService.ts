import { stripUndefinedDeep } from '../schemas/posSchemas';
import {
  adjustInventoryRecordStock,
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'inventory';

export const sanitizeProductData = (raw: Record<string, any>): Record<string, any> => {
  const clean = stripUndefinedDeep(raw);
  if (clean.code !== undefined && clean.code !== null) clean.code = String(clean.code).trim();
  return clean;
};

export const subscribeToInventory = (companyId: string, callback: (data: any[]) => void) => {
  return subscribeToCollection<any>(COLLECTION_NAME, companyId, callback);
};

export const addInventoryItem = async (companyId: string, itemData: any) => {
  const sanitized = sanitizeProductData(itemData);
  delete sanitized.id;

  const newId = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const fullItem = {
    ...sanitized,
    id: newId,
    stock: Math.max(0, Number(sanitized.stock) || 0),
    minStock: sanitized.minStock === '' || sanitized.minStock === undefined ? 1 : Math.max(0, Number(sanitized.minStock) || 0),
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };

  await upsertCollectionRecord(COLLECTION_NAME, fullItem, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el producto.',
  });
  return newId;
};

export const updateInventoryItem = async (id: string, itemData: any) => {
  const sanitized = sanitizeProductData(itemData);
  delete sanitized.id;
  delete sanitized.companyId;
  delete sanitized.createdAt;
  delete sanitized.stock;

  if (Object.keys(sanitized).length === 0) return;

  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, ...sanitized },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el producto.',
    }
  );
};

export const adjustInventoryStock = async (id: string, delta: number) => {
  await adjustInventoryRecordStock(id, delta);
};

export const deleteInventoryItem = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar el producto.'
  );
};
