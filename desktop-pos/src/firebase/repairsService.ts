import { stripUndefinedDeep } from '../schemas/posSchemas';
import { roundMoney, subMoney } from '../utils/money';
import {
  deleteCollectionRecord,
  loadAllRecords,
  subscribeToCollection,
  upsertCollectionRecord,
} from '../services/repository';

const COLLECTION_NAME = 'repairs';

export type RepairStatus =
  | 'recibido'
  | 'diagnostico'
  | 'en_reparacion'
  | 'esperando_repuesto'
  | 'listo'
  | 'entregado'
  | 'no_reparable';

export const REPAIR_STATUS_META: Record<RepairStatus, { label: string; color: string; active: boolean }> = {
  recibido: { label: 'Recibido', color: '#0F4C81', active: true },
  diagnostico: { label: 'En Diagnóstico', color: '#3B82B8', active: true },
  en_reparacion: { label: 'En Reparación', color: '#0E7490', active: true },
  esperando_repuesto: { label: 'Esperando Repuesto', color: '#C26D1F', active: true },
  listo: { label: 'Listo para Entregar', color: '#137A58', active: true },
  entregado: { label: 'Entregado', color: '#64748B', active: false },
  no_reparable: { label: 'No Reparable', color: '#C8373B', active: true },
};

export const REPAIR_STATUS_ORDER: RepairStatus[] = [
  'recibido',
  'diagnostico',
  'en_reparacion',
  'esperando_repuesto',
  'listo',
  'entregado',
  'no_reparable',
];

export interface RepairOrder {
  id: string;
  companyId: string;
  orderNumber: number;
  barcode: string;
  brand: string;
  model: string;
  serialImei: string;
  devicePhoneNumber: string;
  quantity: number;
  unlockCode: string;
  accessories: string[];
  customerId?: string;
  customerName: string;
  customerPhone: string;
  reportedIssue: string;
  technicalDiagnosis: string;
  assignedTechnician: string;
  status: RepairStatus;
  receivedAt: string;
  estimatedDeliveryAt?: string;
  completedAt?: string;
  deliveredAt?: string;
  estimatedCost: number;
  deposit: number;
  finalCost: number;
  paid: boolean;
  saleId?: string;
  createdBy?: string;
  updatedAt?: string;
}

export type NewRepairInput = Omit<
  RepairOrder,
  'id' | 'companyId' | 'orderNumber' | 'barcode' | 'receivedAt' | 'status' | 'paid' | 'finalCost' | 'technicalDiagnosis'
> &
  Partial<Pick<RepairOrder, 'status' | 'finalCost' | 'technicalDiagnosis' | 'receivedAt'>>;

const REPAIR_BARCODE_RE = /^RP[-'’?_/\s]?\d{6}$/i;

// Espejo en memoria solo de lectura rápida para el escáner síncrono del POS (hidratado desde SQLite/Dexie).
let inMemoryRepairs: RepairOrder[] = [];

export const isRepairBarcode = (code: string): boolean => REPAIR_BARCODE_RE.test(String(code || '').trim());

export const normalizeRepairBarcode = (code: string): string => {
  const trimmed = String(code || '').trim().toUpperCase();
  if (isRepairBarcode(trimmed)) {
    const digits = trimmed.replace(/\D/g, '').slice(-6);
    if (digits.length === 6) return `RP-${digits}`;
  }
  return trimmed;
};

const sortRepairs = (items: RepairOrder[]) =>
  [...items].sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')));

export const subscribeToRepairs = (companyId: string, callback: (data: RepairOrder[]) => void) => {
  return subscribeToCollection<RepairOrder>(COLLECTION_NAME, companyId, (items) => {
    const sorted = sortRepairs(items);
    inMemoryRepairs = sorted;
    callback(sorted);
  });
};

export const getLocalRepairs = (companyId?: string): RepairOrder[] => {
  const list = companyId
    ? inMemoryRepairs.filter((r) => !r.companyId || r.companyId === companyId)
    : inMemoryRepairs;
  return sortRepairs(list);
};

export const findRepairByCode = (companyId: string, rawCode: string): RepairOrder | undefined => {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return undefined;
  const normalized = normalizeRepairBarcode(code);
  const strippedNum = code.replace(/^#/, '');
  return getLocalRepairs(companyId).find(
    (r) =>
      String(r.barcode || '').toUpperCase() === normalized ||
      String(r.barcode || '').toUpperCase() === code ||
      `#${String(r.orderNumber).padStart(4, '0')}` === code ||
      String(r.orderNumber).padStart(4, '0') === strippedNum ||
      String(r.orderNumber) === strippedNum ||
      (r.serialImei && String(r.serialImei).trim().toUpperCase() === code)
  );
};

export const generateRepairBarcode = (existing: string[] = []): string => {
  const used = new Set(
    [...existing, ...inMemoryRepairs.map((r) => r.barcode)].map((c) => String(c || '').toUpperCase())
  );
  for (let i = 0; i < 300; i++) {
    const candidate = `RP-${String(Math.floor(100000 + Math.random() * 900000))}`;
    if (!used.has(candidate)) return candidate;
  }
  return `RP-${String(Date.now()).slice(-6)}`;
};

export const getRepairTotal = (r: Pick<RepairOrder, 'finalCost' | 'estimatedCost'>): number =>
  Number(r.finalCost) > 0 ? roundMoney(r.finalCost) : roundMoney(r.estimatedCost);

export const getRepairBalance = (
  r: Pick<RepairOrder, 'finalCost' | 'estimatedCost' | 'deposit' | 'paid'>
): number => {
  if (r.paid) return 0;
  return Math.max(0, subMoney(getRepairTotal(r), r.deposit || 0));
};

export const addRepair = async (
  companyId: string,
  input: NewRepairInput,
  createdBy?: string
): Promise<RepairOrder> => {
  const cid = companyId || 'local';
  const existing = await loadAllRecords<RepairOrder>(COLLECTION_NAME, cid);
  inMemoryRepairs = sortRepairs(existing);

  const maxOrderNum = existing.reduce((acc, r) => Math.max(acc, Number(r.orderNumber) || 0), 0);
  const id = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const nowIso = new Date().toISOString();

  const order: RepairOrder = stripUndefinedDeep({
    ...input,
    id,
    companyId: cid,
    orderNumber: maxOrderNum + 1,
    barcode: generateRepairBarcode(existing.map((r) => r.barcode)),
    quantity: Math.max(1, Math.floor(Number(input.quantity) || 1)),
    accessories: Array.isArray(input.accessories) ? input.accessories : [],
    status: input.status || 'recibido',
    technicalDiagnosis: input.technicalDiagnosis || '',
    estimatedCost: roundMoney(input.estimatedCost),
    deposit: roundMoney(input.deposit),
    finalCost: roundMoney(input.finalCost),
    paid: false,
    receivedAt: input.receivedAt || nowIso,
    createdBy: createdBy || '',
    updatedAt: nowIso,
  }) as RepairOrder;

  const saved = await upsertCollectionRecord<RepairOrder>(COLLECTION_NAME, order, {
    errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar la reparación.',
  });
  return saved;
};

export const updateRepair = async (id: string, updates: Partial<RepairOrder>) => {
  const clean: Record<string, any> = stripUndefinedDeep({
    ...updates,
    updatedAt: new Date().toISOString(),
  });
  delete clean.id;
  delete clean.companyId;
  delete clean.barcode;
  delete clean.orderNumber;

  if (clean.status === 'listo' && !clean.completedAt) clean.completedAt = new Date().toISOString();
  if (clean.status === 'entregado' && !clean.deliveredAt) {
    clean.deliveredAt = new Date().toISOString();
  }

  await upsertCollectionRecord(
    COLLECTION_NAME,
    { id, ...clean },
    {
      isPartialUpdate: true,
      errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar la reparación.',
    }
  );
};

export const markRepairDelivered = async (id: string, saleId?: string) => {
  await updateRepair(id, {
    status: 'entregado',
    paid: true,
    ...(saleId ? { saleId } : {}),
  });
};

export const deleteRepair = async (id: string) => {
  await deleteCollectionRecord(
    COLLECTION_NAME,
    id,
    'No se pudo conectar con la PC Principal por LAN para eliminar la reparación.'
  );
};
