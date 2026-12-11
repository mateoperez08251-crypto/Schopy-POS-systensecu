import { z } from 'zod';
import { roundMoney, roundQty } from '../utils/money';

/** Catálogo único y autoritativo de las 12 colecciones operativas (espejo 1:1 con db.rs::ALL_COLLECTIONS). */
export const ALL_COLLECTIONS = [
  'inventory',
  'customers',
  'sales',
  'mechanics',
  'staff',
  'suppliers',
  'receivings',
  'quotes',
  'repairs',
  'returns',
  'cash_registers',
  'audit_logs',
] as const;

export type CollectionName = (typeof ALL_COLLECTIONS)[number];

export type AuditSeverity = 'info' | 'warning' | 'danger';

export type AuditTimestamp =
  | string
  | number
  | Date
  | { seconds: number; nanoseconds?: number }
  | { _seconds: number; _nanoseconds?: number }
  | { toMillis(): number };

export interface AuditEvent {
  id?: string;
  companyId: string;
  userId: string;
  userName: string;
  action: string;
  details: string;
  severity: AuditSeverity;
  timestamp?: AuditTimestamp;
}

export interface Receiving {
  id: string;
  date: string;
  supplier: string;
  supplierRnc?: string;
  invoiceNumber?: string;
  supplierNcf?: string;
  condition?: 'Contado' | 'Crédito';
  paymentMethod?: string;
  freightCost?: number;
  items: number;
  totalUnits?: number;
  totalCost: number;
  user: string;
  notes?: string;
  companyId?: string;
  receivedItems?: any[];
}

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

/** Fuente única de verdad para stock/minStock: redondeo a 4 decimales y piso estricto >= 0. */
export function clampStock(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return roundQty(n);
}

/** Fuente única de verdad para extraer el identificador canónico de cualquier registro. */
export function getRecordId(col: string, item: Record<string, any> | null | undefined): string {
  if (!item) return '';
  const raw = col === 'sales' ? item.docId ?? item.id : item.id ?? item.docId;
  return raw === undefined || raw === null ? '' : String(raw).trim();
}

export function generateRecordId(prefix?: string): string {
  const core = Date.now().toString() + Math.random().toString(36).slice(2, 11);
  return prefix ? `${prefix}-${core}` : core;
}

/** Convierte un timestamp (ISO, epoch, Date o Firestore Timestamp legado) a milisegundos epoch. */
export function parseAuditTimestampMs(ts: unknown): number | null {
  if (ts === null || ts === undefined) return null;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : null;
  if (ts instanceof Date) {
    const ms = ts.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts === 'string') {
    const ms = Date.parse(ts);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts === 'object') {
    const obj = ts as Record<string, any>;
    if (typeof obj.toMillis === 'function') {
      const ms = obj.toMillis();
      return Number.isFinite(ms) ? ms : null;
    }
    const secs = typeof obj.seconds === 'number' ? obj.seconds : typeof obj._seconds === 'number' ? obj._seconds : null;
    if (secs !== null && Number.isFinite(secs)) {
      return Math.round(secs * 1000);
    }
  }
  return null;
}

/** Normaliza cualquier timestamp (incluidos objetos Firestore legados) a ISO-8601 estable para SQLite/LAN. */
export function normalizeAuditTimestamp(ts: unknown): string {
  const ms = parseAuditTimestampMs(ts);
  return ms !== null ? new Date(ms).toISOString() : new Date().toISOString();
}

/** Formatea la hora de un evento de auditoría de forma segura tanto para ISO-8601 como Firestore legado. */
export function formatAuditTime(ts: unknown): string {
  const ms = parseAuditTimestampMs(ts);
  if (ms === null) return 'Ahora';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const safeNumber = (fallback = 0) =>
  z.preprocess((val) => {
    if (val === '' || val === null || val === undefined) return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }, z.number());

const safeString = (fallback = '') =>
  z.preprocess((val) => (val === null || val === undefined ? fallback : String(val)), z.string());

/** Elimina recursivamente campos `undefined` y NaN para garantizar integridad SQLite/Firestore. */
export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      if (typeof v === 'number' && !Number.isFinite(v)) {
        out[k] = 0;
      } else {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/** Limpia campos de stock negativos en inventario antes de guardar o devolver al consumidor. */
export function sanitizeRecordForStorage<T extends Record<string, any>>(col: string, item: T): T {
  const cleaned = stripUndefinedDeep(item);
  if (col !== 'inventory' || !cleaned) return cleaned;
  const next: Record<string, any> = { ...cleaned };
  if (next.code !== undefined && next.code !== null) {
    next.code = String(next.code).trim();
  }
  if (next.stock !== undefined) {
    next.stock = clampStock(next.stock);
  }
  if (next.minStock !== undefined) {
    next.minStock = clampStock(next.minStock);
  }
  return next as T;
}

/** Prepara un payload limpio para espejo unidireccional PC -> Firebase Firestore. */
export function toCloudPayload(col: string, record: Record<string, any>): Record<string, any> {
  const payload = stripUndefinedDeep({ ...record }) as Record<string, any>;
  if (col === 'sales') {
    delete payload.docId;
  } else {
    delete payload.id;
  }
  return payload;
}

/** Rehidrata un documento descargado desde Firestore al formato interno de Schopy POS. */
export function fromCloudDoc(col: string, docId: string, data: Record<string, any>): Record<string, any> {
  const base: Record<string, any> =
    col === 'sales' ? { ...data, docId, id: data.id || docId } : { id: docId, ...data };
  if (col === 'audit_logs' && base.timestamp !== undefined) {
    base.timestamp = normalizeAuditTimestamp(base.timestamp);
  }
  return validateRecordForCollection(col, base);
}

export const ProductRecordSchema = z
  .object({
    id: safeString().refine((s) => s.length > 0, 'ID requerido'),
    companyId: safeString('local'),
    name: safeString().transform((s) => s.trim()),
    code: safeString().transform((s) => s.trim()).optional(),
    price: safeNumber(0).transform(roundMoney),
    priceFrequent: safeNumber(0).transform(roundMoney).optional(),
    priceWholesale: safeNumber(0).transform(roundMoney).optional(),
    cost: safeNumber(0).transform(roundMoney).optional(),
    stock: safeNumber(0).transform(clampStock),
    minStock: safeNumber(1).transform(clampStock).optional(),
  })
  .passthrough();

export const CustomerRecordSchema = z
  .object({
    id: safeString().refine((s) => s.length > 0, 'ID requerido'),
    companyId: safeString('local'),
    name: safeString().transform((s) => s.trim()),
    documentId: safeString().transform((s) => s.trim()).optional(),
    phone: safeString().transform((s) => s.trim()).optional(),
    address: safeString().transform((s) => s.trim()).optional(),
    email: safeString().transform((s) => s.trim()).optional(),
    points: safeNumber(0).optional(),
    status: safeString('Activo').optional(),
  })
  .passthrough();

export const SupplierRecordSchema = z
  .object({
    id: safeString().refine((s) => s.length > 0, 'ID requerido'),
    companyId: safeString('local'),
    name: safeString().transform((s) => s.trim()),
    rnc: safeString().transform((s) => s.trim()).optional(),
    phone: safeString().transform((s) => s.trim()).optional(),
  })
  .passthrough();

export const MechanicRecordSchema = z
  .object({
    id: safeString().refine((s) => s.length > 0, 'ID requerido'),
    companyId: safeString('local'),
    name: safeString().transform((s) => s.trim()),
    commissionRate: safeNumber(5).transform((n) => Math.max(0, Math.min(100, roundMoney(n)))),
    status: safeString('Activo'),
    commissionPayouts: z.array(z.any()).default([]),
  })
  .passthrough();

export const SaleRecordSchema = z
  .object({
    id: safeString().refine((s) => s.length > 0, 'ID requerido'),
    docId: safeString().optional(),
    companyId: safeString('local'),
    total: safeNumber(0).transform(roundMoney),
    items: z.array(z.any()).default([]),
    isCredit: z.boolean().optional(),
    amountPaid: safeNumber(0).transform(roundMoney).optional(),
    balanceDue: safeNumber(0).transform(roundMoney).optional(),
  })
  .passthrough();

export const QuoteRecordSchema = z
  .object({
    id: safeString().refine((s) => s.length > 0, 'ID requerido'),
    companyId: safeString('local'),
    date: safeString(),
    time: safeString(),
    validDays: safeNumber(15),
    validUntil: safeString(),
    status: z.enum(['pending', 'converted', 'cancelled']).default('pending'),
    client: safeString('Público General'),
    items: z.array(z.any()).default([]),
    subtotal: safeNumber(0).transform(roundMoney),
    tax: safeNumber(0).transform(roundMoney),
    deliveryFee: safeNumber(0).transform(roundMoney).optional(),
    total: safeNumber(0).transform(roundMoney),
  })
  .passthrough();

export const AuditLogRecordSchema = z
  .object({
    id: safeString().refine((s) => s.length > 0, 'ID requerido'),
    companyId: safeString('local'),
    userId: safeString(''),
    userName: safeString('Sistema'),
    action: safeString(''),
    details: safeString(''),
    severity: z.enum(['info', 'warning', 'danger']).default('info'),
    timestamp: z.preprocess((val) => normalizeAuditTimestamp(val), z.string()),
  })
  .passthrough();

export const GenericRecordSchema = z
  .object({
    id: safeString().optional(),
    docId: safeString().optional(),
    companyId: safeString('local').optional(),
  })
  .passthrough();

export function validateRecordForCollection(collection: string, raw: Record<string, any>): Record<string, any> {
  const cleaned = stripUndefinedDeep(raw);
  const schemaMap: Record<string, z.ZodTypeAny> = {
    inventory: ProductRecordSchema,
    customers: CustomerRecordSchema,
    suppliers: SupplierRecordSchema,
    mechanics: MechanicRecordSchema,
    sales: SaleRecordSchema,
    quotes: QuoteRecordSchema,
    audit_logs: AuditLogRecordSchema,
  };
  const schema = schemaMap[collection] || GenericRecordSchema;
  const parsed = schema.safeParse(cleaned);
  if (parsed.success) {
    return sanitizeRecordForStorage(collection, parsed.data as Record<string, any>);
  }
  console.warn(`Validación Zod ajustada en '${collection}':`, parsed.error.issues);
  return sanitizeRecordForStorage(collection, cleaned);
}

/** Sanitiza un parche parcial protegiendo campos inmutables (y prohibiendo mutar `stock` en `inventory`). */
export function sanitizePartialPatch(
  collection: string,
  id: string,
  patch: Record<string, any>
): Record<string, any> {
  const cleaned = stripUndefinedDeep({ ...patch });
  delete cleaned.companyId;
  delete cleaned.createdAt;
  if (collection === 'inventory') {
    delete cleaned.stock;
    if (cleaned.code !== undefined && cleaned.code !== null) {
      cleaned.code = String(cleaned.code).trim();
    }
    if (cleaned.minStock !== undefined) {
      cleaned.minStock = clampStock(cleaned.minStock);
    }
  }
  if (collection === 'sales') {
    return { ...cleaned, id, docId: id };
  }
  return { ...cleaned, id };
}
