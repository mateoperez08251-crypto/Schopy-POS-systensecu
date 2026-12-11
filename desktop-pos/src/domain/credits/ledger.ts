import Decimal from 'decimal.js';
import { toDayKey } from '../../utils/dateRanges';
import { addMoney, roundMoney, subMoney } from '../../utils/money';
import { normalizeString } from '../../utils/searchEngine';

export type PaymentChannel = 'Efectivo' | 'Tarjeta' | 'Transferencia';
export type CreditStatus = 'paid' | 'partial' | 'pending';
export type PaymentScope = 'invoice' | 'all';
export type DebtAgeFilter = 'pending' | 'gt7' | 'gt15' | 'gt30' | 'today' | 'all';
export type DateFieldMode = 'any' | 'sale' | 'payment';
export type DebtorSortMode = 'balance_desc' | 'days_desc' | 'name_asc';

export interface CreditPayment {
  id: string;
  date: string;
  time: string;
  amount: number;
  method: PaymentChannel;
  note?: string;
  receivedBy?: string;
  isDownPayment?: boolean;
}

export interface CreditCustomerSummary {
  id: string;
  name: string;
  documentId: string;
  phone: string;
  address: string;
  isRegistered: boolean;
}

export interface DebtorAccount {
  key: string;
  customer: CreditCustomerSummary;
  sales: any[];
  pendingSales: any[];
  totalBilled: number;
  totalPaid: number;
  totalBalance: number;
  pendingCount: number;
  overdueCount: number;
  oldestPendingDate: string;
  debtDays: number;
  nextDueDate: string;
  lastPaymentDate: string;
  itemNames: string[];
  notes: string[];
}

export interface DebtorFilterInput {
  searchTerm?: string;
  statusFilter?: DebtAgeFilter;
  exactDate?: string;
  dateMode?: DateFieldMode;
  dateFrom?: string;
  dateTo?: string;
  minDays?: number | string | null;
  sortBy?: DebtorSortMode;
}

export interface PortfolioStats {
  totalPending: number;
  debtorsCount: number;
  pendingInvoices: number;
  maxDays: number;
}

export interface PaymentHistoryEntry {
  sale: any;
  payment: CreditPayment;
  remainingAfter: number;
}

export interface CreditPlanContext {
  date: string;
  time: string;
  idSeed: string;
}

export interface CreditActorContext {
  companyId: string;
  userId: string;
  userName: string;
  currency: string;
}

export interface CreditSaleMutation {
  saleKey: string;
  saleId: string;
  expectedBalanceDue?: number;
  patch: Record<string, any>;
}

export interface CreditReceiptData {
  sale: any;
  payment: CreditPayment;
  newBalance: number;
  label?: string;
}

export interface CreditAuditDraft {
  companyId: string;
  userId: string;
  userName: string;
  action: string;
  details: string;
  severity: 'info' | 'warning';
}

export interface CreditPaymentPlanBase {
  updates: CreditSaleMutation[];
  appliedAmount: number;
  remainingBalance: number;
  touchedSaleIds: string[];
  closedCount: number;
  receipt: CreditReceiptData;
  audit: CreditAuditDraft;
  toastMessage: string;
  commitErrorLabel: string;
}

export interface SinglePaymentPlan extends CreditPaymentPlanBase {
  kind: 'single_payment';
}

export interface FifoPaymentPlan extends CreditPaymentPlanBase {
  kind: 'fifo_payment';
}

export interface DueDateUpdatePlan {
  kind: 'due_date_update';
  dueDate: string;
  updates: CreditSaleMutation[];
  touchedSaleIds: string[];
  audit: CreditAuditDraft;
  toastMessage: string;
  commitErrorLabel: string;
}

export type CreditPlan = SinglePaymentPlan | FifoPaymentPlan | DueDateUpdatePlan;

export type CreditValidationErrorCode =
  | 'INVALID_AMOUNT'
  | 'OVERPAYMENT'
  | 'NO_PENDING_BALANCE'
  | 'SALE_RETURNED'
  | 'SALE_NOT_CREDIT'
  | 'INVALID_DUE_DATE'
  | 'NO_TARGETS';

export interface CreditValidationError {
  code: CreditValidationErrorCode;
  message: string;
  maxPayable?: number;
}

export type CreditResult<T, E = CreditValidationError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

// ============================================================================
// PRIMITIVAS PURAS DE CRÉDITO (Decimal.js exacto — cero tolerancia 0.01)
// ============================================================================

export function isCreditSale(sale: any): boolean {
  if (!sale) return false;
  if (sale.isCredit === true) return true;
  const method = String(sale.paymentMethod || '').trim().toLowerCase();
  return method === 'crédito' || method === 'credito';
}

export function getCreditPayments(sale: any): CreditPayment[] {
  if (!sale || !Array.isArray(sale.creditPayments)) return [];
  return sale.creditPayments
    .filter((p: any) => p && Number(p.amount) > 0)
    .map((p: any, idx: number) => ({
      id: String(p.id || `ABP-${sale.id || 'S'}-${idx}`),
      date: String(p.date || sale.date || ''),
      time: String(p.time || ''),
      amount: roundMoney(Number(p.amount) || 0),
      method: (p.method === 'Tarjeta' || p.method === 'Transferencia'
        ? p.method
        : 'Efectivo') as PaymentChannel,
      note: p.note ? String(p.note) : '',
      receivedBy: p.receivedBy ? String(p.receivedBy) : '',
      isDownPayment: Boolean(p.isDownPayment),
    }));
}

export function getSalePaidAmount(sale: any): number {
  if (!sale || sale.status === 'returned') return 0;
  const total = roundMoney(Number(sale.total) || 0);
  if (!isCreditSale(sale)) return total;

  const payments = getCreditPayments(sale);
  if (payments.length > 0) {
    const sum = addMoney(...payments.map((p) => p.amount));
    return Math.min(total, Math.max(0, sum));
  }
  if (sale.amountPaid !== undefined && sale.amountPaid !== null) {
    return Math.min(total, Math.max(0, roundMoney(Number(sale.amountPaid) || 0)));
  }
  return 0;
}

/** Saldo pendiente exacto a 2 decimales con Decimal.js. Un saldo de $0.01 sigue siendo $0.01. */
export function getSaleBalanceDue(sale: any): number {
  if (!sale || sale.status === 'returned') return 0;
  if (!isCreditSale(sale)) return 0;
  const total = roundMoney(Number(sale.total) || 0);
  const paid = getSalePaidAmount(sale);
  return Math.max(0, subMoney(total, paid));
}

/** 'paid' exige saldo === 0.00 exacto; 'partial' si ya tiene abono > 0; 'pending' si paid === 0. */
export function getCreditStatus(sale: any): CreditStatus {
  const balance = getSaleBalanceDue(sale);
  if (balance === 0) return 'paid';
  const paid = getSalePaidAmount(sale);
  return paid > 0 ? 'partial' : 'pending';
}

export function isCreditOverdue(sale: any, todayIso?: string): boolean {
  if (!isCreditSale(sale) || sale.status === 'returned') return false;
  if (getSaleBalanceDue(sale) <= 0) return false;
  const due = String(sale.dueDate || '').trim().slice(0, 10);
  if (!due) return false;
  const today = (todayIso || toDayKey(new Date())).trim().slice(0, 10);
  return due < today;
}

export function getDaysBetweenIso(fromIso: string, toIso?: string): number | null {
  const fromStr = String(fromIso || '').trim().slice(0, 10);
  if (!fromStr) return null;
  const toStr = String(toIso || toDayKey(new Date())).trim().slice(0, 10);
  const fromDate = new Date(`${fromStr}T12:00:00`);
  const toDate = new Date(`${toStr}T12:00:00`);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return null;
  return Math.round((toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24));
}

export function addDaysToIsoDate(baseIso: string, days: number): string {
  const clean = String(baseIso || '').trim().slice(0, 10);
  const parsed = clean ? new Date(`${clean}T12:00:00`) : new Date();
  if (Number.isNaN(parsed.getTime())) {
    const now = new Date();
    now.setDate(now.getDate() + days);
    return toDayKey(now);
  }
  parsed.setDate(parsed.getDate() + days);
  return toDayKey(parsed);
}

export function saleBelongsToCustomer(sale: any, customer: any): boolean {
  if (!sale || !customer) return false;
  if (customer.id && (sale.creditCustomerId === customer.id || sale.customerId === customer.id)) {
    return true;
  }
  const custDoc = String(customer.documentId || '').replace(/[^0-9a-zA-Z]/g, '').toLowerCase();
  const saleDoc = String(sale.clientRnc || '').replace(/[^0-9a-zA-Z]/g, '').toLowerCase();
  if (custDoc && saleDoc && custDoc === saleDoc) {
    return true;
  }
  const custName = normalizeString(String(customer.name || ''));
  const saleName = normalizeString(String(sale.client || ''));
  if (custName && saleName && custName === saleName) {
    return true;
  }
  return false;
}

export function createCreditPlanContext(now: Date = new Date()): CreditPlanContext {
  return {
    date: toDayKey(now),
    time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    idSeed: String(now.getTime()),
  };
}

// ============================================================================
// AGRUPACIÓN CANÓNICA DE DEUDORES, FILTROS, ANTIGÜEDAD Y SALDO CORRIDO
// ============================================================================

function compareSalesChrono(a: any, b: any): number {
  const da = String(a?.date || a?.createdAt || '');
  const db = String(b?.date || b?.createdAt || '');
  const byDate = da.localeCompare(db);
  if (byDate !== 0) return byDate;
  const ca = String(a?.createdAt || '');
  const cb = String(b?.createdAt || '');
  const byCreated = ca.localeCompare(cb);
  if (byCreated !== 0) return byCreated;
  return String(a?.id || a?.docId || '').localeCompare(String(b?.id || b?.docId || ''));
}

export function sortCreditSalesCanonical(sales: readonly any[]): any[] {
  return [...sales].sort((a, b) => {
    const balA = getSaleBalanceDue(a);
    const balB = getSaleBalanceDue(b);
    if (balA > 0 && balB <= 0) return -1;
    if (balA <= 0 && balB > 0) return 1;
    return compareSalesChrono(a, b);
  });
}

export function buildDebtorAccountFromSales(
  key: string,
  customer: CreditCustomerSummary,
  rawSales: readonly any[],
  todayIso: string
): DebtorAccount {
  const sortedSales = sortCreditSalesCanonical(rawSales);
  const pendingSales = sortedSales.filter((s) => getSaleBalanceDue(s) > 0);

  let totalBilled = 0;
  let totalPaid = 0;
  let totalBalance = 0;
  let overdueCount = 0;
  let oldestPendingDate = '';
  let nextDueDate = '';
  let lastPaymentDate = '';
  const itemNames: string[] = [];
  const notes: string[] = [];

  for (const sale of sortedSales) {
    totalBilled = addMoney(totalBilled, roundMoney(Number(sale.total) || 0));
    totalPaid = addMoney(totalPaid, getSalePaidAmount(sale));
    const bal = getSaleBalanceDue(sale);
    totalBalance = addMoney(totalBalance, bal);

    if (bal > 0) {
      if (isCreditOverdue(sale, todayIso)) overdueCount += 1;
      const saleDate = String(sale.date || '').trim().slice(0, 10);
      if (saleDate && (!oldestPendingDate || saleDate < oldestPendingDate)) {
        oldestPendingDate = saleDate;
      }
      const dueDate = String(sale.dueDate || '').trim().slice(0, 10);
      if (dueDate && (!nextDueDate || dueDate < nextDueDate)) {
        nextDueDate = dueDate;
      }
    }

    for (const p of getCreditPayments(sale)) {
      const pd = String(p.date || '').trim().slice(0, 10);
      if (pd && (!lastPaymentDate || pd > lastPaymentDate)) {
        lastPaymentDate = pd;
      }
    }

    if (Array.isArray(sale.items)) {
      for (const it of sale.items) {
        const n = String(it?.name || '').trim();
        if (n && !itemNames.includes(n)) itemNames.push(n);
      }
    }
    if (sale.note) {
      const nt = String(sale.note).trim();
      if (nt && !notes.includes(nt)) notes.push(nt);
    }
  }

  const elapsed = oldestPendingDate ? getDaysBetweenIso(oldestPendingDate, todayIso) : 0;
  const debtDays = totalBalance > 0 && elapsed !== null ? Math.max(0, elapsed) : 0;

  return {
    key,
    customer,
    sales: sortedSales,
    pendingSales,
    totalBilled,
    totalPaid,
    totalBalance,
    pendingCount: pendingSales.length,
    overdueCount,
    oldestPendingDate,
    debtDays,
    nextDueDate,
    lastPaymentDate,
    itemNames,
    notes,
  };
}

/**
 * Agrupación canónica de todas las cuentas de crédito (clientes registrados + ventas directas en POS).
 * Garantiza que el badge de `App.tsx`, `CreditAccounts.tsx`, `Customers.tsx` y `Dashboard` cuadren exactamente.
 */
export function groupDebtorAccounts(
  salesHistory: readonly any[],
  customers: readonly any[],
  todayIso: string = toDayKey(new Date())
): DebtorAccount[] {
  const activeCreditSales = (salesHistory || []).filter(
    (s) => s && s.status !== 'returned' && isCreditSale(s)
  );

  const grouped = new Map<string, { customer: CreditCustomerSummary; sales: any[] }>();

  const findMatchingCustomer = (sale: any) => {
    for (const c of customers || []) {
      if (saleBelongsToCustomer(sale, c)) return c;
    }
    return null;
  };

  for (const sale of activeCreditSales) {
    const reg = findMatchingCustomer(sale);
    const cleanDoc = String(reg?.documentId || sale.clientRnc || '')
      .replace(/[^0-9a-zA-Z]/g, '')
      .toLowerCase();
    const cleanName = String(reg?.name || sale.client || 'Cliente sin nombre').trim();
    const normName = normalizeString(cleanName);
    const key = reg?.id
      ? `cid:${reg.id}`
      : cleanDoc
      ? `doc:${cleanDoc}`
      : normName
      ? `name:${normName}`
      : `sale:${sale.id || sale.docId}`;

    let entry = grouped.get(key);
    if (!entry) {
      entry = {
        customer: {
          id: reg?.id ? String(reg.id) : '',
          name: cleanName,
          documentId: String(reg?.documentId || sale.clientRnc || '').trim(),
          phone: String(reg?.phone || sale.clientPhone || '').trim(),
          address: String(reg?.address || sale.address || '').trim(),
          isRegistered: Boolean(reg?.id),
        },
        sales: [],
      };
      grouped.set(key, entry);
    } else {
      if (!entry.customer.documentId && sale.clientRnc) {
        entry.customer.documentId = String(sale.clientRnc).trim();
      }
      if (!entry.customer.phone && sale.clientPhone) {
        entry.customer.phone = String(sale.clientPhone).trim();
      }
      if (!entry.customer.address && sale.address) {
        entry.customer.address = String(sale.address).trim();
      }
    }

    entry.sales.push(sale);
  }

  return Array.from(grouped.entries()).map(([key, { customer, sales }]) =>
    buildDebtorAccountFromSales(key, customer, sales, todayIso)
  );
}

/** Construye la cuenta canónica para `CustomerCreditsModal` (por cliente o factura individual). */
export function buildCustomerCreditAccount(opts: {
  customer?: any | null;
  singleSale?: any | null;
  salesHistory: readonly any[];
  todayIso?: string;
}): DebtorAccount | null {
  const todayIso = opts.todayIso || toDayKey(new Date());
  if (opts.singleSale) {
    const live =
      (opts.salesHistory || []).find(
        (s) =>
          s.id === opts.singleSale.id ||
          (opts.singleSale.docId && s.docId === opts.singleSale.docId)
      ) || opts.singleSale;
    const customerSummary: CreditCustomerSummary = {
      id: opts.customer?.id ? String(opts.customer.id) : String(live.creditCustomerId || live.customerId || ''),
      name: String(opts.customer?.name || live.client || 'Cliente sin nombre').trim(),
      documentId: String(opts.customer?.documentId || live.clientRnc || '').trim(),
      phone: String(opts.customer?.phone || live.clientPhone || '').trim(),
      address: String(opts.customer?.address || live.address || '').trim(),
      isRegistered: Boolean(opts.customer?.id),
    };
    const activeList = live && live.status !== 'returned' && isCreditSale(live) ? [live] : [];
    return buildDebtorAccountFromSales(
      `sale:${live.docId || live.id}`,
      customerSummary,
      activeList,
      todayIso
    );
  }

  if (!opts.customer) return null;
  const matching = (opts.salesHistory || []).filter(
    (s) => s && s.status !== 'returned' && isCreditSale(s) && saleBelongsToCustomer(s, opts.customer)
  );
  const customerSummary: CreditCustomerSummary = {
    id: opts.customer.id ? String(opts.customer.id) : '',
    name: String(opts.customer.name || 'Cliente sin nombre').trim(),
    documentId: String(opts.customer.documentId || '').trim(),
    phone: String(opts.customer.phone || '').trim(),
    address: String(opts.customer.address || '').trim(),
    isRegistered: Boolean(opts.customer.id),
  };
  return buildDebtorAccountFromSales(
    opts.customer.id ? `cid:${opts.customer.id}` : `name:${normalizeString(customerSummary.name)}`,
    customerSummary,
    matching,
    todayIso
  );
}

export function countPendingDebtors(
  salesHistory: readonly any[],
  customers: readonly any[],
  todayIso: string = toDayKey(new Date())
): number {
  return groupDebtorAccounts(salesHistory, customers, todayIso).filter((a) => a.totalBalance > 0)
    .length;
}

export function getCustomerBalanceDue(salesHistory: readonly any[], customer: any): number {
  if (!customer) return 0;
  const balances = (salesHistory || [])
    .filter((s) => s && s.status !== 'returned' && isCreditSale(s) && saleBelongsToCustomer(s, customer))
    .map((s) => getSaleBalanceDue(s));
  return addMoney(...balances);
}

export function filterAndSortDebtorAccounts(
  accounts: readonly DebtorAccount[],
  filter: DebtorFilterInput,
  todayIso: string = toDayKey(new Date())
): DebtorAccount[] {
  const query = normalizeString(String(filter.searchTerm || '').trim());
  const statusFilter: DebtAgeFilter = filter.statusFilter || 'pending';
  const dateMode: DateFieldMode = filter.dateMode || 'any';
  const exactDate = String(filter.exactDate || '').trim();
  const dateFrom = String(filter.dateFrom || '').trim();
  const dateTo = String(filter.dateTo || '').trim();
  const minDaysVal =
    filter.minDays === '' || filter.minDays === null || filter.minDays === undefined
      ? 0
      : parseInt(String(filter.minDays), 10);
  const sortBy: DebtorSortMode = filter.sortBy || 'balance_desc';

  const matchesDateFilter = (account: DebtorAccount): boolean => {
    if (!exactDate && !dateFrom && !dateTo) return true;
    const dates: string[] = [];
    const targetSales = statusFilter === 'all' ? account.sales : account.pendingSales;
    for (const s of targetSales) {
      const sDate = String(s.date || '').trim().slice(0, 10);
      if ((dateMode === 'any' || dateMode === 'sale') && sDate) dates.push(sDate);
      if (dateMode === 'any' || dateMode === 'payment') {
        for (const p of getCreditPayments(s)) {
          const pd = String(p.date || '').trim().slice(0, 10);
          if (pd) dates.push(pd);
        }
      }
    }
    if (dates.length === 0) return false;
    return dates.some((d) => {
      if (exactDate && d !== exactDate) return false;
      if (dateFrom && d < dateFrom) return false;
      if (dateTo && d > dateTo) return false;
      return true;
    });
  };

  return accounts
    .filter((acc) => {
      if (statusFilter === 'pending' && acc.totalBalance <= 0) return false;
      if (statusFilter === 'gt7' && (acc.totalBalance <= 0 || acc.debtDays < 7)) return false;
      if (statusFilter === 'gt15' && (acc.totalBalance <= 0 || acc.debtDays < 15)) return false;
      if (statusFilter === 'gt30' && (acc.totalBalance <= 0 || acc.debtDays < 30)) return false;
      if (statusFilter === 'today') {
        const hasToday = acc.sales.some((s) => String(s.date || '').slice(0, 10) === todayIso);
        if (!hasToday) return false;
      }
      if (Number.isFinite(minDaysVal) && minDaysVal > 0 && acc.debtDays < minDaysVal) return false;
      if (!matchesDateFilter(acc)) return false;
      if (query) {
        const haystack = [
          acc.customer.name,
          acc.customer.documentId,
          acc.customer.phone,
          acc.customer.address,
          ...acc.sales.map((s) => String(s.id || '')),
          ...acc.itemNames,
          ...acc.notes,
        ];
        if (!haystack.some((h) => normalizeString(h).includes(query))) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (sortBy === 'days_desc') return b.debtDays - a.debtDays || b.totalBalance - a.totalBalance;
      if (sortBy === 'name_asc') {
        return a.customer.name.localeCompare(b.customer.name, 'es', { sensitivity: 'base' });
      }
      return b.totalBalance - a.totalBalance || b.debtDays - a.debtDays;
    });
}

export function computePortfolioStats(accounts: readonly DebtorAccount[]): PortfolioStats {
  const debtors = accounts.filter((a) => a.totalBalance > 0);
  const totalPending = addMoney(...debtors.map((a) => a.totalBalance));
  const pendingInvoices = debtors.reduce((acc, a) => acc + a.pendingCount, 0);
  const maxDays = debtors.reduce((acc, a) => Math.max(acc, a.debtDays), 0);
  return { totalPending, debtorsCount: debtors.length, pendingInvoices, maxDays };
}

/** Historial cronológico de abonos con saldo corrido exacto en Decimal.js (más recientes primero). */
export function buildPaymentHistory(sales: readonly any[]): PaymentHistoryEntry[] {
  const entries: PaymentHistoryEntry[] = [];
  for (const sale of sales || []) {
    const totalSale = roundMoney(Number(sale.total) || 0);
    let runningPaid = 0;
    for (const pay of getCreditPayments(sale)) {
      runningPaid = addMoney(runningPaid, pay.amount);
      const remainingAfter = Math.max(0, subMoney(totalSale, runningPaid));
      entries.push({ sale, payment: pay, remainingAfter });
    }
  }
  return entries.sort((a, b) =>
    `${b.payment.date} ${b.payment.time} ${b.payment.id}`.localeCompare(
      `${a.payment.date} ${a.payment.time} ${a.payment.id}`
    )
  );
}

// ============================================================================
// PLANIFICADORES DETERMINISTAS DE ABONO (INDIVIDUAL / FIFO) Y FECHA DE PAGO
// ============================================================================

function parseExactPaymentAmount(
  rawAmount: string | number,
  maxPayable: number,
  currency: string
): CreditResult<number> {
  const str = typeof rawAmount === 'number' ? String(rawAmount) : String(rawAmount || '').trim();
  if (!str) {
    return {
      ok: false,
      error: { code: 'INVALID_AMOUNT', message: 'Ingresa un monto de abono válido mayor a 0.' },
    };
  }
  let rawDec: Decimal;
  try {
    rawDec = new Decimal(str);
  } catch {
    return {
      ok: false,
      error: { code: 'INVALID_AMOUNT', message: 'Ingresa un monto de abono válido mayor a 0.' },
    };
  }

  if (!rawDec.isFinite() || rawDec.lte(0)) {
    return {
      ok: false,
      error: { code: 'INVALID_AMOUNT', message: 'Ingresa un monto de abono válido mayor a 0.' },
    };
  }

  const rounded = rawDec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  if (rounded <= 0) {
    return {
      ok: false,
      error: { code: 'INVALID_AMOUNT', message: 'Ingresa un monto de abono válido mayor a 0.' },
    };
  }

  if (maxPayable <= 0) {
    return {
      ok: false,
      error: { code: 'NO_PENDING_BALANCE', message: 'No hay saldo pendiente para abonar.' },
    };
  }

  // Rechazo estricto de sobrepago: ni $0.001 ni $0.01 por encima del saldo pendiente
  if (rawDec.gt(maxPayable) || rounded > maxPayable) {
    return {
      ok: false,
      error: {
        code: 'OVERPAYMENT',
        maxPayable,
        message: `El abono (${currency}${rounded.toFixed(2)}) supera el saldo pendiente (${currency}${maxPayable.toFixed(2)}).`,
      },
    };
  }

  return { ok: true, value: rounded };
}

/**
 * Si una venta legada tiene `amountPaid > 0` pero `creditPayments` vacío,
 * siembra ese pago histórico antes de añadir el nuevo para que `sum(creditPayments) === amountPaid`.
 */
function getBasePaymentsPreservingLegacy(sale: any): CreditPayment[] {
  const existing = getCreditPayments(sale);
  if (existing.length > 0) return existing;
  const legacyPaid = getSalePaidAmount(sale);
  if (legacyPaid <= 0) return [];
  return [
    {
      id: `ABP-INI-${sale.id || sale.docId || 'LEGACY'}`,
      date: String(sale.date || '').trim().slice(0, 10),
      time: String(sale.time || ''),
      amount: legacyPaid,
      method: 'Efectivo',
      note: 'Abono inicial registrado',
      receivedBy: '',
      isDownPayment: true,
    },
  ];
}

function expectedStoredBalance(sale: any): number | undefined {
  return typeof sale?.balanceDue === 'number' && Number.isFinite(sale.balanceDue)
    ? sale.balanceDue
    : undefined;
}

export function planSingleInvoicePayment(input: {
  sale: any;
  customerName: string;
  rawAmount: string | number;
  method: PaymentChannel;
  note?: string;
  actor: CreditActorContext;
  ctx: CreditPlanContext;
}): CreditResult<SinglePaymentPlan> {
  const { sale, customerName, rawAmount, method, actor, ctx } = input;
  if (!sale) {
    return { ok: false, error: { code: 'NO_TARGETS', message: 'Selecciona una factura para abonar.' } };
  }
  if (sale.status === 'returned') {
    return {
      ok: false,
      error: { code: 'SALE_RETURNED', message: `La factura #${sale.id} está devuelta y no admite abonos.` },
    };
  }
  if (!isCreditSale(sale)) {
    return {
      ok: false,
      error: { code: 'SALE_NOT_CREDIT', message: `La factura #${sale.id} no es una venta a crédito.` },
    };
  }

  const currentBalance = getSaleBalanceDue(sale);
  const parsed = parseExactPaymentAmount(rawAmount, currentBalance, actor.currency);
  if (!parsed.ok) return parsed;
  const amount = parsed.value;

  const newPayment: CreditPayment = {
    id: `ABP-${ctx.idSeed}`,
    date: ctx.date,
    time: ctx.time,
    amount,
    method,
    receivedBy: actor.userName,
    note: String(input.note || '').trim(),
  };

  const basePayments = getBasePaymentsPreservingLegacy(sale);
  const updatedPayments = [...basePayments, newPayment];
  const totalSale = roundMoney(Number(sale.total) || 0);
  const newPaid = Math.min(totalSale, addMoney(...updatedPayments.map((p) => p.amount)));
  const finalBal = Math.max(0, subMoney(totalSale, newPaid));
  const nextStatus: CreditStatus = finalBal === 0 ? 'paid' : 'partial';
  const saleKey = String(sale.docId || sale.id);
  const saleId = String(sale.id || saleKey);

  const patch = {
    isCredit: true,
    creditPayments: updatedPayments,
    amountPaid: newPaid,
    balanceDue: finalBal,
    creditStatus: nextStatus,
  };

  return {
    ok: true,
    value: {
      kind: 'single_payment',
      updates: [
        {
          saleKey,
          saleId,
          expectedBalanceDue: expectedStoredBalance(sale),
          patch,
        },
      ],
      appliedAmount: amount,
      remainingBalance: finalBal,
      touchedSaleIds: [saleId],
      closedCount: finalBal === 0 ? 1 : 0,
      receipt: {
        sale: { ...sale, ...patch },
        payment: newPayment,
        newBalance: finalBal,
      },
      audit: {
        companyId: actor.companyId,
        userId: actor.userId,
        userName: actor.userName,
        action: 'Abono a Factura a Crédito',
        details: `Abono de ${actor.currency}${amount.toFixed(2)} (${method}) a factura #${saleId} de ${customerName}. Saldo restante: ${actor.currency}${finalBal.toFixed(2)}.`,
        severity: 'info',
      },
      toastMessage:
        finalBal === 0
          ? `Factura #${saleId} saldada por completo.`
          : `Abono de ${actor.currency}${amount.toFixed(2)} registrado.`,
      commitErrorLabel: 'No se pudo registrar el abono a la factura.',
    },
  };
}

export function planFifoAccountPayment(input: {
  account: DebtorAccount;
  rawAmount: string | number;
  method: PaymentChannel;
  note?: string;
  actor: CreditActorContext;
  ctx: CreditPlanContext;
}): CreditResult<FifoPaymentPlan> {
  const { account, rawAmount, method, actor, ctx } = input;
  const pendingFifo = [...account.pendingSales]
    .filter((s) => s && s.status !== 'returned' && getSaleBalanceDue(s) > 0)
    .sort(compareSalesChrono);

  const maxPayable = addMoney(...pendingFifo.map((s) => getSaleBalanceDue(s)));
  const parsed = parseExactPaymentAmount(rawAmount, maxPayable, actor.currency);
  if (!parsed.ok) return parsed;
  const amount = parsed.value;

  const updates: CreditSaleMutation[] = [];
  const touchedSaleIds: string[] = [];
  let closedCount = 0;
  let remaining = new Decimal(amount);
  const noteTrimmed = String(input.note || '').trim();

  for (let i = 0; i < pendingFifo.length && remaining.gt(0); i += 1) {
    const sale = pendingFifo[i];
    const saleBal = new Decimal(getSaleBalanceDue(sale));
    if (saleBal.lte(0)) continue;

    const applyDec = Decimal.min(remaining, saleBal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const applyHere = applyDec.toNumber();
    if (applyHere <= 0) continue;

    const newPayment: CreditPayment = {
      id: `ABP-${ctx.idSeed}-${i}`,
      date: ctx.date,
      time: ctx.time,
      amount: applyHere,
      method,
      receivedBy: actor.userName,
      note: noteTrimmed || 'Pago global a cuenta (FIFO)',
    };

    const basePayments = getBasePaymentsPreservingLegacy(sale);
    const updatedPayments = [...basePayments, newPayment];
    const totalSale = roundMoney(Number(sale.total) || 0);
    const newPaid = Math.min(totalSale, addMoney(...updatedPayments.map((p) => p.amount)));
    const finalBal = Math.max(0, subMoney(totalSale, newPaid));
    const nextStatus: CreditStatus = finalBal === 0 ? 'paid' : 'partial';
    const saleKey = String(sale.docId || sale.id);
    const saleId = String(sale.id || saleKey);

    updates.push({
      saleKey,
      saleId,
      expectedBalanceDue: expectedStoredBalance(sale),
      patch: {
        isCredit: true,
        creditPayments: updatedPayments,
        amountPaid: newPaid,
        balanceDue: finalBal,
        creditStatus: nextStatus,
      },
    });
    touchedSaleIds.push(saleId);
    if (finalBal === 0) closedCount += 1;
    remaining = remaining.minus(applyDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  if (updates.length === 0) {
    return {
      ok: false,
      error: { code: 'NO_PENDING_BALANCE', message: 'No hay facturas pendientes para aplicar el abono.' },
    };
  }

  const appliedAmount = addMoney(...updates.map((u) => {
    const pays: CreditPayment[] = u.patch.creditPayments;
    return pays[pays.length - 1].amount;
  }));
  const remainingBalance = Math.max(0, subMoney(maxPayable, appliedAmount));
  const touchedLabels = touchedSaleIds.map((id) => `#${id}`);

  const summaryPayment: CreditPayment = {
    id: `ABP-ALL-${ctx.idSeed}`,
    date: ctx.date,
    time: ctx.time,
    amount: appliedAmount,
    method,
    receivedBy: actor.userName,
    note: noteTrimmed || `Aplicado a ${touchedLabels.join(', ')}`,
  };

  return {
    ok: true,
    value: {
      kind: 'fifo_payment',
      updates,
      appliedAmount,
      remainingBalance,
      touchedSaleIds,
      closedCount,
      receipt: {
        sale: {
          id:
            touchedSaleIds.length === 1
              ? touchedSaleIds[0]
              : `CUENTA (${touchedSaleIds.length} FACT.)`,
          client: account.customer.name,
          clientRnc: account.customer.documentId,
          total: account.totalBilled,
          amountPaid: addMoney(account.totalPaid, appliedAmount),
          balanceDue: remainingBalance,
        },
        payment: summaryPayment,
        newBalance: remainingBalance,
        label:
          remainingBalance === 0
            ? `Cuenta saldada por completo (${closedCount} factura(s))`
            : `Aplicado a ${touchedLabels.join(', ')}`,
      },
      audit: {
        companyId: actor.companyId,
        userId: actor.userId,
        userName: actor.userName,
        action: 'Abono Global a Crédito',
        details: `Abono global de ${actor.currency}${appliedAmount.toFixed(2)} (${method}) para ${account.customer.name} aplicado a ${touchedLabels.join(', ')}. Saldo restante: ${actor.currency}${remainingBalance.toFixed(2)}.`,
        severity: 'info',
      },
      toastMessage:
        remainingBalance === 0
          ? `Cuenta completa de ${account.customer.name} saldada.`
          : `Abono global de ${actor.currency}${appliedAmount.toFixed(2)} registrado.`,
      commitErrorLabel: 'No se pudo registrar el abono global a crédito.',
    },
  };
}

export function planDueDateUpdate(input: {
  targets: readonly any[];
  dueDate: string;
  customerName: string;
  scope: PaymentScope;
  actor: CreditActorContext;
}): CreditResult<DueDateUpdatePlan> {
  const cleanDate = String(input.dueDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    return {
      ok: false,
      error: { code: 'INVALID_DUE_DATE', message: 'Selecciona una fecha de pago válida (AAAA-MM-DD).' },
    };
  }
  const activeTargets = (input.targets || []).filter(
    (s) => s && s.status !== 'returned' && isCreditSale(s)
  );
  if (activeTargets.length === 0) {
    return {
      ok: false,
      error: { code: 'NO_TARGETS', message: 'No hay facturas válidas para actualizar la fecha de pago.' },
    };
  }

  const updates: CreditSaleMutation[] = activeTargets.map((sale) => {
    const saleKey = String(sale.docId || sale.id);
    const saleId = String(sale.id || saleKey);
    return {
      saleKey,
      saleId,
      patch: { dueDate: cleanDate },
    };
  });
  const touchedSaleIds = updates.map((u) => u.saleId);

  return {
    ok: true,
    value: {
      kind: 'due_date_update',
      dueDate: cleanDate,
      updates,
      touchedSaleIds,
      audit: {
        companyId: input.actor.companyId,
        userId: input.actor.userId,
        userName: input.actor.userName,
        action: 'Fecha de Pago Actualizada',
        details:
          input.scope === 'all' && updates.length > 1
            ? `Fecha límite actualizada a ${cleanDate} para ${updates.length} factura(s) pendiente(s) de ${input.customerName}.`
            : `Fecha límite de factura #${touchedSaleIds[0]} (${input.customerName}) cambiada a ${cleanDate}.`,
        severity: 'info',
      },
      toastMessage:
        updates.length > 1
          ? `Fecha de pago actualizada a ${cleanDate} en ${updates.length} factura(s).`
          : `Fecha de pago de factura #${touchedSaleIds[0]} actualizada a ${cleanDate}.`,
      commitErrorLabel: 'No se pudo actualizar la fecha de pago.',
    },
  };
}

