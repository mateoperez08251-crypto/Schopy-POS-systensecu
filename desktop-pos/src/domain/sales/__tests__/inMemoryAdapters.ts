import { roundQty } from '../../../utils/money';
import type {
  ClockAndIdPort,
  CommitExecutionResult,
  NcfSequencePort,
  PostCommitEffectsPort,
  SaleCommitPort,
  SalePorts,
} from '../ports';
import { formatNcf } from '../salePlanner';
import type {
  BestEffortEffect,
  CheckoutPlan,
  MutationPlan,
  NcfError,
  NcfKind,
  NcfSequences,
  PlanContext,
  Result,
  SaleCommitError,
  SaleRecord,
  SaleWarning,
} from '../types';

export interface InMemoryHarnessOptions {
  initialNcf?: NcfSequences;
  secondaryOffline?: boolean;
  initialStock?: Record<string, number>;
  initialSales?: SaleRecord[];
  todayIso?: string;
  failOnSaveSale?: boolean;
  failOnStockId?: string;
  failOnDrawer?: boolean;
  failOnAudit?: boolean;
}

export interface InMemorySalesHarness {
  ports: SalePorts;
  ncfState: NcfSequences;
  sales: Map<string, SaleRecord>;
  stock: Record<string, number>;
  deliveredRepairs: Array<{ repairId: string; saleId: string }>;
  recordedReturns: Array<{ companyId: string; productId: string; productName: string; supplier: string; note: string }>;
  drawerCalls: string[];
  auditLogs: Array<{ action: string; detail: string; severity: 'info' | 'warning' }>;
  flags: {
    secondaryOffline: boolean;
    failOnSaveSale: boolean;
    failOnStockId?: string;
    failOnDrawer: boolean;
    failOnAudit: boolean;
  };
}

export function createInMemorySalesHarness(opts: InMemoryHarnessOptions = {}): InMemorySalesHarness {
  const ncfState: NcfSequences = {
    credito: opts.initialNcf?.credito ?? 1,
    consumo: opts.initialNcf?.consumo ?? 1,
  };
  const sales = new Map<string, SaleRecord>();
  for (const s of opts.initialSales || []) {
    sales.set(String(s.docId || s.id), structuredClone(s));
  }
  const stock: Record<string, number> = { ...(opts.initialStock || {}) };
  const deliveredRepairs: Array<{ repairId: string; saleId: string }> = [];
  const recordedReturns: Array<{ companyId: string; productId: string; productName: string; supplier: string; note: string }> = [];
  const drawerCalls: string[] = [];
  const auditLogs: Array<{ action: string; detail: string; severity: 'info' | 'warning' }> = [];

  const flags = {
    secondaryOffline: Boolean(opts.secondaryOffline),
    failOnSaveSale: Boolean(opts.failOnSaveSale),
    failOnStockId: opts.failOnStockId,
    failOnDrawer: Boolean(opts.failOnDrawer),
    failOnAudit: Boolean(opts.failOnAudit),
  };

  let seqCounter = 100001;
  let payCounter = 1;
  const todayIso = opts.todayIso || '2026-12-10';

  const ncf: NcfSequencePort = {
    async readSequences(): Promise<Result<NcfSequences, NcfError>> {
      if (flags.secondaryOffline) {
        return {
          ok: false,
          error: {
            stage: 'ncf',
            code: 'NCF_PRIMARY_UNREACHABLE',
            message: 'Sin conexión LAN con la PC Principal.',
          },
        };
      }
      return { ok: true, value: { ...ncfState } };
    },

    async updateSequences(patch: Partial<NcfSequences>): Promise<Result<NcfSequences, NcfError>> {
      if (flags.secondaryOffline) {
        return {
          ok: false,
          error: {
            stage: 'ncf',
            code: 'NCF_PRIMARY_UNREACHABLE',
            message: 'Sin conexión LAN con la PC Principal.',
          },
        };
      }
      if (patch.credito !== undefined) ncfState.credito = patch.credito;
      if (patch.consumo !== undefined) ncfState.consumo = patch.consumo;
      return { ok: true, value: { ...ncfState } };
    },

    async allocateNext(kind: NcfKind): Promise<Result<string, NcfError>> {
      if (flags.secondaryOffline) {
        return {
          ok: false,
          error: {
            stage: 'ncf',
            code: 'NCF_PRIMARY_UNREACHABLE',
            kind,
            message: `Sin conexión LAN para emitir Comprobante Fiscal ${kind}.`,
          },
        };
      }
      const key = kind === 'B01' ? 'credito' : 'consumo';
      const current = ncfState[key];
      ncfState[key] = current + 1;
      return { ok: true, value: formatNcf(kind, current) };
    },
  };

  const commit: SaleCommitPort = {
    async commitCheckout(plan: CheckoutPlan): Promise<Result<CommitExecutionResult, NcfError | SaleCommitError>> {
      let assignedNcf = '';
      if (plan.ncfKind) {
        const alloc = await ncf.allocateNext(plan.ncfKind);
        if (!alloc.ok) return alloc;
        assignedNcf = alloc.value;
      }

      if (flags.failOnSaveSale) {
        return {
          ok: false,
          error: {
            stage: 'commit',
            code: 'COMMIT_FAILED',
            failedOpKind: 'upsert_sale',
            allocatedNcf: assignedNcf || undefined,
            partialAppliedOps: [],
            message: 'Fallo simulado guardando la Venta.',
          },
        };
      }

      const finalSale: SaleRecord = { ...structuredClone(plan.draftSale), ncf: assignedNcf };
      sales.set(String(finalSale.docId || finalSale.id), finalSale);

      const warnings: SaleWarning[] = [];
      for (const op of plan.postSaleOps) {
        if (op.kind === 'adjust_stock') {
          if (flags.failOnStockId && op.productId === flags.failOnStockId) {
            warnings.push({
              code: 'STOCK_ADJUST_FAILED',
              targetId: op.productId,
              message: `Error ajustando stock de ${op.productId}.`,
            });
          } else {
            const curr = Math.max(0, Number(stock[op.productId]) || 0);
            stock[op.productId] = Math.max(0, roundQty(curr + op.delta));
          }
        } else if (op.kind === 'deliver_repair') {
          deliveredRepairs.push({ repairId: op.repairId, saleId: finalSale.id });
        }
      }

      return { ok: true, value: { sale: structuredClone(finalSale), warnings } };
    },

    async commitMutation(plan: MutationPlan): Promise<Result<CommitExecutionResult, SaleCommitError>> {
      const existing = sales.get(plan.saleId);
      if (existing && existing.status === 'returned') {
        return {
          ok: false,
          error: {
            stage: 'commit',
            code: 'CONFLICT_ALREADY_RETURNED',
            message: `La Venta #${existing.id} ya figura como devuelta.`,
          },
        };
      }

      if (flags.failOnSaveSale) {
        return {
          ok: false,
          error: {
            stage: 'commit',
            code: 'COMMIT_FAILED',
            failedOpKind: 'upsert_sale',
            message: 'Fallo simulado actualizando la Venta.',
          },
        };
      }

      sales.set(plan.saleId, structuredClone(plan.nextSale));

      const warnings: SaleWarning[] = [];
      for (const op of plan.ops) {
        if (op.kind === 'adjust_stock') {
          if (flags.failOnStockId && op.productId === flags.failOnStockId) {
            warnings.push({ code: 'STOCK_ADJUST_FAILED', targetId: op.productId, message: 'Fallo stock.' });
          } else {
            const curr = Math.max(0, Number(stock[op.productId]) || 0);
            stock[op.productId] = Math.max(0, roundQty(curr + op.delta));
          }
        } else if (op.kind === 'append_return') {
          recordedReturns.push({
            companyId: op.companyId,
            productId: op.productId,
            productName: op.productName,
            supplier: op.supplier,
            note: op.note,
          });
        }
      }

      return { ok: true, value: { sale: structuredClone(plan.nextSale), warnings } };
    },
  };

  const effects: PostCommitEffectsPort = {
    async runBestEffort(list: readonly BestEffortEffect[]): Promise<SaleWarning[]> {
      const warnings: SaleWarning[] = [];
      for (const eff of list) {
        if (eff.kind === 'open_cash_drawer') {
          if (flags.failOnDrawer) {
            warnings.push({ code: 'DRAWER_FAILED', message: 'Fallo simulado de gaveta.' });
          } else {
            drawerCalls.push(eff.printerName);
          }
        } else if (eff.kind === 'log_audit') {
          if (flags.failOnAudit) {
            warnings.push({ code: 'AUDIT_FAILED', message: 'Fallo simulado de auditoría.' });
          } else {
            auditLogs.push({ action: eff.action, detail: eff.detail, severity: eff.severity });
          }
        }
      }
      return warnings;
    },
  };

  const clock: ClockAndIdPort = {
    nextPlanContext(explicitDate?: string): PlanContext {
      const id = `TRX-${seqCounter++}`;
      const payId = `ABP-${payCounter++}`;
      return {
        nowIso: `${todayIso}T14:30:00.000Z`,
        dateKey: explicitDate?.trim() || todayIso,
        timeLabel: '02:30 PM',
        saleId: id,
        paymentId: payId,
      };
    },
  };

  return {
    ports: { ncf, commit, effects, clock },
    ncfState,
    sales,
    stock,
    deliveredRepairs,
    recordedReturns,
    drawerCalls,
    auditLogs,
    flags,
  };
}

