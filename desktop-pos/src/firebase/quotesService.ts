import {
  deleteCollectionRecord,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

export interface SavedQuote {
  id: string;
  companyId?: string;
  date: string;
  time: string;
  validDays: number;
  validUntil: string;
  status: 'pending' | 'converted' | 'cancelled';
  client: string;
  customerId?: string | null;
  clientRnc?: string;
  clientPhone?: string;
  address?: string;
  note?: string;
  vehiclePlate?: string;
  items: any[];
  subtotal: number;
  tax: number;
  deliveryFee?: number;
  total: number;
  createdBy?: string;
  createdAt?: string;
}

const COLLECTION_NAME = 'quotes';

export const subscribeToQuotes = (companyId: string, callback: (data: SavedQuote[]) => void) => {
  return subscribeToCollection<SavedQuote>(COLLECTION_NAME, companyId, callback);
};

export const addQuote = async (
  companyId: string,
  quoteData: Omit<SavedQuote, 'id' | 'createdAt'> & { id?: string }
): Promise<SavedQuote> => {
  const newId = quoteData.id || `COT-${String(Date.now()).slice(-6)}`;
  const payload: SavedQuote = {
    ...quoteData,
    id: newId,
    companyId: companyId || 'local',
    status: quoteData.status || 'pending',
    createdAt: new Date().toISOString(),
  };
  return await upsertCollectionRecord<SavedQuote>(COLLECTION_NAME, payload, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar la cotización.',
  });
};

export const updateQuote = async (id: string, updates: Partial<SavedQuote>) => {
  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, ...updates },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar la cotización.',
    }
  );
};

export const deleteQuote = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar la cotización.'
  );
};
