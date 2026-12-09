import { db } from './config';
import { collection, query, where, onSnapshot, doc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { getLocalData, saveLocalData } from '../services/localDb';
import { triggerAutoBackup } from '../services/autoBackup';

/**
 * Servicio Técnico (Tienda de Celulares): órdenes de reparación de equipos.
 * Igual que el inventario: Firestore en tiempo real + copia local para trabajar sin internet.
 */
const COLLECTION_NAME = 'repairs';
const LOCAL_KEY = 'repairs';

export type RepairStatus =
  | 'recibido'
  | 'diagnostico'
  | 'en_reparacion'
  | 'esperando_repuesto'
  | 'listo'
  | 'entregado'
  | 'no_reparable';

export const REPAIR_STATUS_META: Record<RepairStatus, { label: string; color: string; active: boolean }> = {
  recibido: { label: 'Recibido', color: '#6366F1', active: true },
  diagnostico: { label: 'En Diagnóstico', color: '#8B5CF6', active: true },
  en_reparacion: { label: 'En Reparación', color: '#06B6D4', active: true },
  esperando_repuesto: { label: 'Esperando Repuesto', color: '#F59E0B', active: true },
  listo: { label: 'Listo para Entregar', color: '#10B981', active: true },
  entregado: { label: 'Entregado', color: '#64748B', active: false },
  no_reparable: { label: 'No Reparable', color: '#EF4444', active: true },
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
  // Equipo
  brand: string;
  model: string;
  serialImei: string;
  devicePhoneNumber: string;
  quantity: number;
  unlockCode: string;
  accessories: string[];
  // Cliente
  customerId?: string;
  customerName: string;
  customerPhone: string;
  // Diagnóstico
  reportedIssue: string;
  technicalDiagnosis: string;
  assignedTechnician: string;
  status: RepairStatus;
  // Tiempos (ISO)
  receivedAt: string;
  estimatedDeliveryAt?: string;
  completedAt?: string;
  deliveredAt?: string;
  // Cobro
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
const LOCAL_CHANGE_EVENT = 'schopy:repairs-changed';

const emitLocalRepairsChanged = () => {
  try {
    window.dispatchEvent(new CustomEvent(LOCAL_CHANGE_EVENT));
  } catch {
    /* entorno sin window */
  }
};

/** ¿El código escaneado es de una orden de reparación? (RP-123456, tolera caracteres de teclado ES) */
export const isRepairBarcode = (code: string): boolean => REPAIR_BARCODE_RE.test(String(code || '').trim());

/** Normaliza lo que entrega un lector (algunos teclados cambian "-" por "'" o "?"). */
export const normalizeRepairBarcode = (code: string): string => {
  const trimmed = String(code || '').trim().toUpperCase();
  if (isRepairBarcode(trimmed)) {
    const digits = trimmed.replace(/\D/g, '').slice(-6);
    if (digits.length === 6) return `RP-${digits}`;
  }
  return trimmed;
};

const sanitize = (raw: Record<string, any>): Record<string, any> => {
  const clean: Record<string, any> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (val === undefined) continue;
    if (typeof val === 'number') clean[key] = isNaN(val) ? 0 : val;
    else clean[key] = val;
  }
  return clean;
};

const waitForWrite = (write: Promise<void>, timeoutMs = 4000): Promise<void> => {
  write.catch((err) => console.error('Error sincronizando reparaciones con la nube:', err));
  return Promise.race([write, new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
};

const readLocal = (companyId?: string): RepairOrder[] => {
  const all = getLocalData<RepairOrder>(LOCAL_KEY);
  return companyId ? all.filter((r) => !r.companyId || r.companyId === companyId) : all;
};

const sortRepairs = (items: RepairOrder[]) =>
  [...items].sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')));

export const subscribeToRepairs = (companyId: string, callback: (data: RepairOrder[]) => void) => {
  const q = query(collection(db, COLLECTION_NAME), where('companyId', '==', companyId));
  let snapshotActive = true;

  const onLocalChange = () => {
    if (!snapshotActive) {
      callback(sortRepairs(readLocal(companyId)));
    }
  };
  try {
    window.addEventListener(LOCAL_CHANGE_EVENT, onLocalChange);
  } catch {
    /* noop */
  }

  const unsub = onSnapshot(
    q,
    (snapshot) => {
      snapshotActive = true;
      const items = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) })) as RepairOrder[];

      if (snapshot.metadata.fromCache && items.length === 0) {
        const local = readLocal(companyId);
        if (local.length > 0) {
          callback(sortRepairs(local));
          return;
        }
      }

      // Conservar en la copia local las órdenes de otras empresas (por si se comparte la PC)
      try {
        const others = getLocalData<RepairOrder>(LOCAL_KEY).filter((r) => r.companyId && r.companyId !== companyId);
        saveLocalData(LOCAL_KEY, [...others, ...items]);
      } catch {
        /* sin espacio local: seguir con la nube */
      }
      callback(sortRepairs(items));
    },
    (error) => {
      snapshotActive = false;
      console.error('Error subscribing to repairs:', error);
      callback(sortRepairs(readLocal(companyId)));
    }
  );

  return () => {
    unsub();
    try {
      window.removeEventListener(LOCAL_CHANGE_EVENT, onLocalChange);
    } catch {
      /* noop */
    }
  };
};

export const getLocalRepairs = (companyId?: string): RepairOrder[] => sortRepairs(readLocal(companyId));

/** Busca una orden por su código de barras, número de orden o IMEI en la copia local. */
export const findRepairByCode = (companyId: string, rawCode: string): RepairOrder | undefined => {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return undefined;
  const normalized = normalizeRepairBarcode(code);
  const strippedNum = code.replace(/^#/, '');
  return readLocal(companyId).find(
    (r) =>
      String(r.barcode || '').toUpperCase() === normalized ||
      String(r.barcode || '').toUpperCase() === code ||
      `#${String(r.orderNumber).padStart(4, '0')}` === code ||
      String(r.orderNumber).padStart(4, '0') === strippedNum ||
      String(r.orderNumber) === strippedNum ||
      (r.serialImei && String(r.serialImei).trim().toUpperCase() === code)
  );
};

/** Genera un código RP-XXXXXX que no choca con otras órdenes ni con el inventario. */
export const generateRepairBarcode = (existing: string[] = []): string => {
  const used = new Set(
    [...existing, ...getLocalData<RepairOrder>(LOCAL_KEY).map((r) => r.barcode)].map((c) => String(c || '').toUpperCase())
  );
  for (let i = 0; i < 300; i++) {
    const candidate = `RP-${String(Math.floor(100000 + Math.random() * 900000))}`;
    if (!used.has(candidate)) return candidate;
  }
  return `RP-${String(Date.now()).slice(-6)}`;
};

const nextOrderNumber = (companyId: string): number => {
  const max = readLocal(companyId).reduce((acc, r) => Math.max(acc, Number(r.orderNumber) || 0), 0);
  return max + 1;
};

export const getRepairTotal = (r: Pick<RepairOrder, 'finalCost' | 'estimatedCost'>): number =>
  Number(r.finalCost) > 0 ? Number(r.finalCost) : Number(r.estimatedCost) || 0;

/** Lo que falta por cobrar (total - abono). Nunca negativo. */
export const getRepairBalance = (r: Pick<RepairOrder, 'finalCost' | 'estimatedCost' | 'deposit' | 'paid'>): number => {
  if (r.paid) return 0;
  return Math.max(0, getRepairTotal(r) - (Number(r.deposit) || 0));
};

export const addRepair = async (companyId: string, input: NewRepairInput, createdBy?: string): Promise<RepairOrder> => {
  const cid = companyId || 'local';
  const id = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  const nowIso = new Date().toISOString();

  const order: RepairOrder = sanitize({
    ...input,
    id,
    companyId: cid,
    orderNumber: nextOrderNumber(cid),
    barcode: generateRepairBarcode(),
    quantity: Math.max(1, Math.floor(Number(input.quantity) || 1)),
    accessories: Array.isArray(input.accessories) ? input.accessories : [],
    status: input.status || 'recibido',
    technicalDiagnosis: input.technicalDiagnosis || '',
    estimatedCost: Number(input.estimatedCost) || 0,
    deposit: Number(input.deposit) || 0,
    finalCost: Number(input.finalCost) || 0,
    paid: false,
    receivedAt: input.receivedAt || nowIso,
    createdBy: createdBy || '',
    updatedAt: nowIso,
  }) as RepairOrder;

  const { id: _omit, ...payload } = order;
  const write = setDoc(doc(db, COLLECTION_NAME, id), payload);

  try {
    const local = getLocalData<RepairOrder>(LOCAL_KEY);
    local.push(order);
    saveLocalData(LOCAL_KEY, local);
    emitLocalRepairsChanged();
  } catch (e) {
    console.warn('Error guardando reparación local:', e);
  }

  await waitForWrite(write);
  triggerAutoBackup(2000);
  return order;
};

export const updateRepair = async (id: string, updates: Partial<RepairOrder>) => {
  const clean = sanitize({ ...updates, updatedAt: new Date().toISOString() });
  delete clean.id;
  delete clean.companyId;
  delete clean.barcode;
  delete clean.orderNumber;

  // Sellar tiempos automáticamente al cambiar de estado
  if (clean.status === 'listo' && !clean.completedAt) clean.completedAt = new Date().toISOString();
  if (clean.status === 'entregado' && !clean.deliveredAt) {
    clean.deliveredAt = new Date().toISOString();
  }

  const write = updateDoc(doc(db, COLLECTION_NAME, id), clean);

  try {
    const local = getLocalData<RepairOrder>(LOCAL_KEY);
    const idx = local.findIndex((r) => r.id === id);
    if (idx !== -1) {
      const merged = { ...local[idx], ...clean };
      if (merged.status === 'entregado' && !merged.completedAt) merged.completedAt = merged.deliveredAt;
      local[idx] = merged;
      saveLocalData(LOCAL_KEY, local);
      emitLocalRepairsChanged();
    }
  } catch (e) {
    console.warn('Error actualizando reparación local:', e);
  }

  await waitForWrite(write);
  triggerAutoBackup(2000);
};

/** Marca la orden como cobrada y entregada (lo llama el POS al terminar la venta). */
export const markRepairDelivered = async (id: string, saleId?: string) => {
  await updateRepair(id, {
    status: 'entregado',
    paid: true,
    ...(saleId ? { saleId } : {}),
  });
};

export const deleteRepair = async (id: string) => {
  const write = deleteDoc(doc(db, COLLECTION_NAME, id));
  try {
    saveLocalData(
      LOCAL_KEY,
      getLocalData<RepairOrder>(LOCAL_KEY).filter((r) => r.id !== id)
    );
    emitLocalRepairsChanged();
  } catch (e) {
    console.warn('Error eliminando reparación local:', e);
  }
  await waitForWrite(write);
  triggerAutoBackup(2000);
};
