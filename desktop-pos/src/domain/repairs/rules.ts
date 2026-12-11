import { generateRecordId, stripUndefinedDeep } from '../../schemas/posSchemas';
import { roundMoney, subMoney } from '../../utils/money';
import type { NewRepairInput, RepairOrder, RepairPatch } from './types';

const REPAIR_BARCODE_RE = /^RP[-'’?_/\s]?\d{6}$/i;

export const isRepairBarcode = (code: string): boolean =>
  REPAIR_BARCODE_RE.test(String(code || '').trim());

export const normalizeRepairBarcode = (code: string): string => {
  const trimmed = String(code || '').trim().toUpperCase();
  if (isRepairBarcode(trimmed)) {
    const digits = trimmed.replace(/\D/g, '').slice(-6);
    if (digits.length === 6) return `RP-${digits}`;
  }
  return trimmed;
};

export const sortRepairs = (items: readonly RepairOrder[]): RepairOrder[] =>
  [...items].sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')));

export const findRepairInList = (
  repairs: readonly RepairOrder[],
  rawCode: string,
  companyId?: string
): RepairOrder | undefined => {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return undefined;
  const normalized = normalizeRepairBarcode(code);
  const strippedNum = code.replace(/^#/, '');
  const list = companyId
    ? repairs.filter((r) => !r.companyId || r.companyId === companyId)
    : repairs;
  return sortRepairs(list).find(
    (r) =>
      String(r.barcode || '').toUpperCase() === normalized ||
      String(r.barcode || '').toUpperCase() === code ||
      `#${String(r.orderNumber).padStart(4, '0')}` === code ||
      String(r.orderNumber).padStart(4, '0') === strippedNum ||
      String(r.orderNumber) === strippedNum ||
      (r.serialImei && String(r.serialImei).trim().toUpperCase() === code)
  );
};

export const generateRepairBarcode = (existingBarcodes: readonly string[] = []): string => {
  const used = new Set(existingBarcodes.map((c) => String(c || '').toUpperCase()));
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

export const prepareNewRepair = (
  companyId: string,
  input: NewRepairInput,
  existing: readonly RepairOrder[],
  createdBy?: string,
  nowIso = new Date().toISOString()
): RepairOrder => {
  const cid = companyId || 'local';
  const maxOrderNum = existing.reduce((acc, r) => Math.max(acc, Number(r.orderNumber) || 0), 0);
  const id = generateRecordId();
  return stripUndefinedDeep({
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
};

export const prepareRepairPatch = (
  id: string,
  updates: RepairPatch,
  nowIso = new Date().toISOString()
): Record<string, any> => {
  const clean: Record<string, any> = stripUndefinedDeep({
    ...updates,
    updatedAt: nowIso,
  });
  delete clean.id;
  delete clean.companyId;
  delete clean.barcode;
  delete clean.orderNumber;

  if (clean.status === 'listo' && !clean.completedAt) {
    clean.completedAt = nowIso;
  }
  if (clean.status === 'entregado' && !clean.deliveredAt) {
    clean.deliveredAt = nowIso;
  }
  return { id, ...clean };
};

export const buildMarkDeliveredPatch = (
  id: string,
  saleId?: string,
  nowIso = new Date().toISOString()
): Record<string, any> =>
  prepareRepairPatch(
    id,
    {
      status: 'entregado',
      paid: true,
      ...(saleId ? { saleId } : {}),
    },
    nowIso
  );

