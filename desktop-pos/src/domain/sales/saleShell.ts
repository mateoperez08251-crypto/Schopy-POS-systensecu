import type { SalePorts } from './ports';
import {
  checkCompliance,
  computePricing,
  formatNcf,
  getMaxReturnableQty,
  planCheckout,
  planEditSale,
  planFullReturn,
  planPartialReturn,
  previewEditSale,
  repriceCart,
  resolvePrice,
} from './salePlanner';
import type {
  CheckoutCommand,
  CheckoutOutcome,
  EditSaleCommand,
  EditSalePreview,
  FullReturnCommand,
  MutationOutcome,
  NcfError,
  NcfKind,
  NcfSequences,
  NcfSequencesSnapshot,
  PartialReturnCommand,
  PaymentMethod,
  PricingSnapshot,
  Result,
  SaleFailure,
  SaleItem,
  SaleRecord,
} from './types';

export interface SaleModule {
  // Consultas puras síncronas (in-process, Decimal.js)
  resolvePrice: typeof resolvePrice;
  repriceCart: typeof repriceCart;
  checkCompliance: typeof checkCompliance;
  getMaxReturnableQty: typeof getMaxReturnableQty;
  previewCheckout(
    items: readonly SaleItem[],
    opts?: {
      taxEnabled?: boolean;
      taxRatePercent?: number;
      deliveryFee?: number | string;
      creditDownPayment?: number | string;
    }
  ): PricingSnapshot;
  previewEditSale(
    sale: SaleRecord,
    draftItems: readonly SaleItem[],
    knownInventoryIds: ReadonlySet<string>,
    nextPaymentMethod?: PaymentMethod
  ): EditSalePreview;

  // Operaciones asíncronas sobre los puertos del seam
  checkout(cmd: CheckoutCommand): Promise<Result<CheckoutOutcome, SaleFailure>>;
  editSale(sale: SaleRecord, cmd: EditSaleCommand): Promise<Result<MutationOutcome, SaleFailure>>;
  partialReturn(sale: SaleRecord, cmd: PartialReturnCommand): Promise<Result<MutationOutcome, SaleFailure>>;
  fullReturn(sale: SaleRecord, cmd: FullReturnCommand): Promise<Result<MutationOutcome, SaleFailure>>;

  // Administración NCF autoritativa (ADR-0001)
  ncf: {
    formatNcf: typeof formatNcf;
    readSequences(): Promise<Result<NcfSequencesSnapshot, NcfError>>;
    preview(kind: NcfKind): Promise<Result<{ ncf: string; sequence: number }, NcfError>>;
    /** Solo envía al adapter los contadores que cambiaron explícitamente respecto a `baseline`. */
    saveIfChanged(
      baseline: NcfSequences,
      next: NcfSequences
    ): Promise<Result<{ updated: NcfKind[]; snapshot: NcfSequencesSnapshot }, NcfError>>;
  };
}

function toSnapshot(seq: NcfSequences): NcfSequencesSnapshot {
  return {
    credito: seq.credito,
    consumo: seq.consumo,
    nextB01: formatNcf('B01', seq.credito),
    nextB02: formatNcf('B02', seq.consumo),
  };
}

function isValidSeqInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1;
}

export function createSaleModule(ports: SalePorts): SaleModule {
  const inFlightSales = new Set<string>();

  const runWithSaleLock = async <T>(
    saleId: string,
    fn: () => Promise<Result<T, SaleFailure>>
  ): Promise<Result<T, SaleFailure>> => {
    if (inFlightSales.has(saleId)) {
      return {
        ok: false,
        error: {
          stage: 'commit',
          code: 'CONFLICT_ALREADY_RETURNED',
          message: 'Ya existe una operación en curso sobre esta Venta.',
        },
      };
    }
    inFlightSales.add(saleId);
    try {
      return await fn();
    } finally {
      inFlightSales.delete(saleId);
    }
  };

  return {
    resolvePrice,
    repriceCart,
    checkCompliance,
    getMaxReturnableQty,
    previewCheckout: computePricing,
    previewEditSale,

    async checkout(cmd: CheckoutCommand): Promise<Result<CheckoutOutcome, SaleFailure>> {
      const ctx = ports.clock.nextPlanContext(cmd.explicitDate);
      const planned = planCheckout(cmd, ctx);
      if (!planned.ok) return planned;

      const committed = await ports.commit.commitCheckout(planned.value);
      if (!committed.ok) return committed;

      const effectWarnings = await ports.effects.runBestEffort(planned.value.bestEffort);
      return {
        ok: true,
        value: {
          sale: committed.value.sale,
          changeDue: planned.value.changeDue,
          warnings: [...planned.value.complianceWarnings, ...committed.value.warnings, ...effectWarnings],
        },
      };
    },

    async editSale(sale: SaleRecord, cmd: EditSaleCommand): Promise<Result<MutationOutcome, SaleFailure>> {
      const saleKey = String(sale.docId || sale.id);
      return runWithSaleLock(saleKey, async () => {
        const ctx = ports.clock.nextPlanContext();
        const planned = planEditSale(sale, cmd, ctx);
        if (!planned.ok) return planned;

        const committed = await ports.commit.commitMutation(planned.value);
        if (!committed.ok) return committed;

        const effectWarnings = await ports.effects.runBestEffort(planned.value.bestEffort);
        return {
          ok: true,
          value: {
            sale: committed.value.sale,
            stockDeltas: planned.value.stockDeltas,
            warnings: [...committed.value.warnings, ...effectWarnings],
          },
        };
      });
    },

    async partialReturn(sale: SaleRecord, cmd: PartialReturnCommand): Promise<Result<MutationOutcome, SaleFailure>> {
      const saleKey = String(sale.docId || sale.id);
      return runWithSaleLock(saleKey, async () => {
        const ctx = ports.clock.nextPlanContext();
        const planned = planPartialReturn(sale, cmd, ctx);
        if (!planned.ok) return planned;

        const committed = await ports.commit.commitMutation(planned.value);
        if (!committed.ok) return committed;

        const effectWarnings = await ports.effects.runBestEffort(planned.value.bestEffort);
        return {
          ok: true,
          value: {
            sale: committed.value.sale,
            stockDeltas: planned.value.stockDeltas,
            warnings: [...committed.value.warnings, ...effectWarnings],
          },
        };
      });
    },

    async fullReturn(sale: SaleRecord, cmd: FullReturnCommand): Promise<Result<MutationOutcome, SaleFailure>> {
      const saleKey = String(sale.docId || sale.id);
      return runWithSaleLock(saleKey, async () => {
        const ctx = ports.clock.nextPlanContext();
        const planned = planFullReturn(sale, cmd, ctx);
        if (!planned.ok) return planned;

        const committed = await ports.commit.commitMutation(planned.value);
        if (!committed.ok) return committed;

        const effectWarnings = await ports.effects.runBestEffort(planned.value.bestEffort);
        return {
          ok: true,
          value: {
            sale: committed.value.sale,
            stockDeltas: planned.value.stockDeltas,
            warnings: [...committed.value.warnings, ...effectWarnings],
          },
        };
      });
    },

    ncf: {
      formatNcf,

      async readSequences(): Promise<Result<NcfSequencesSnapshot, NcfError>> {
        const res = await ports.ncf.readSequences();
        if (!res.ok) return res;
        return { ok: true, value: toSnapshot(res.value) };
      },

      async preview(kind: NcfKind): Promise<Result<{ ncf: string; sequence: number }, NcfError>> {
        const res = await ports.ncf.readSequences();
        if (!res.ok) return res;
        const seq = kind === 'B01' ? res.value.credito : res.value.consumo;
        return { ok: true, value: { sequence: seq, ncf: formatNcf(kind, seq) } };
      },

      async saveIfChanged(
        baseline: NcfSequences,
        next: NcfSequences
      ): Promise<Result<{ updated: NcfKind[]; snapshot: NcfSequencesSnapshot }, NcfError>> {
        const patch: Partial<NcfSequences> = {};
        const updated: NcfKind[] = [];

        if (next.credito !== baseline.credito) {
          if (!isValidSeqInt(next.credito)) {
            return {
              ok: false,
              error: {
                stage: 'ncf',
                code: 'NCF_INVALID_SEQUENCE',
                kind: 'B01',
                message: 'La secuencia B01 (Crédito Fiscal) debe ser un número entero mayor o igual a 1.',
              },
            };
          }
          patch.credito = next.credito;
          updated.push('B01');
        }

        if (next.consumo !== baseline.consumo) {
          if (!isValidSeqInt(next.consumo)) {
            return {
              ok: false,
              error: {
                stage: 'ncf',
                code: 'NCF_INVALID_SEQUENCE',
                kind: 'B02',
                message: 'La secuencia B02 (Consumo Final) debe ser un número entero mayor o igual a 1.',
              },
            };
          }
          patch.consumo = next.consumo;
          updated.push('B02');
        }

        // No-op seguro si el usuario no tocó los contadores NCF (evita sobrescribir secuencias emitidas)
        if (updated.length === 0) {
          return { ok: true, value: { updated: [], snapshot: toSnapshot(baseline) } };
        }

        const res = await ports.ncf.updateSequences(patch);
        if (!res.ok) return res;
        return { ok: true, value: { updated, snapshot: toSnapshot(res.value) } };
      },
    },
  };
}

