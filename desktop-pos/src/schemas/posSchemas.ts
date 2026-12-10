import { z } from 'zod';
import { roundMoney, roundQty } from '../utils/money';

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
    stock: safeNumber(0).transform((n) => Math.max(0, roundQty(n))),
    minStock: safeNumber(1).transform((n) => Math.max(0, roundQty(n))).optional(),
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
  };
  const schema = schemaMap[collection] || GenericRecordSchema;
  const parsed = schema.safeParse(cleaned);
  if (parsed.success) {
    return stripUndefinedDeep(parsed.data as Record<string, any>);
  }
  console.warn(`Validación Zod ajustada en '${collection}':`, parsed.error.issues);
  return cleaned;
}

