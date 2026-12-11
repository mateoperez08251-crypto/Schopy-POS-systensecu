import { invoke } from '@tauri-apps/api/core';
import {
  getActiveRepository,
  StorageBatchError,
  type PosRepository,
} from '../../services/repository';
import { createPosStore } from '../../services/store';
import { toDayKey } from '../../utils/dateRanges';
import type {
  ClockAndIdPort,
  CommitExecutionResult,
  NcfSequencePort,
  PostCommitEffectsPort,
  SaleCommitPort,
} from './ports';
import { createSaleModule, type SaleModule } from './saleShell';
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
} from './types';

function mapNcfError(err: unknown, fallbackMsg: string, kind?: NcfKind): NcfError {
  if (err instanceof StorageBatchError && err.errorKind === 'unavailable') {
    return {
      stage: 'ncf',
      code: 'NCF_PRIMARY_UNREACHABLE',
      kind,
      message: kind
        ? `No hay conexión LAN con la PC Principal. No se puede emitir Comprobante Fiscal ${kind} sin conexión (puedes emitir un Recibo Simple).`
        : err.message || fallbackMsg,
    };
  }
  if (err instanceof StorageBatchError && err.errorKind === 'validation') {
    return {
      stage: 'ncf',
      code: 'NCF_INVALID_SEQUENCE',
      kind,
      message: err.message || fallbackMsg,
    };
  }
  return {
    stage: 'ncf',
    code: 'NCF_PRIMARY_UNREACHABLE',
    kind,
    message: err instanceof Error ? err.message : fallbackMsg,
  };
}

export function createRepositoryNcfAdapter(
  getRepo: () => PosRepository = getActiveRepository
): NcfSequencePort {
  return {
    async readSequences(): Promise<Result<NcfSequences, NcfError>> {
      try {
        const seq = await getRepo().ncf.readSequences();
        return { ok: true, value: seq };
      } catch (err) {
        return {
          ok: false,
          error: mapNcfError(
            err,
            'Sin conexión LAN con la PC Principal para consultar secuencias de Comprobante Fiscal.'
          ),
        };
      }
    },

    async updateSequences(patch: Partial<NcfSequences>): Promise<Result<NcfSequences, NcfError>> {
      try {
        const updated = await getRepo().ncf.updateSequences(patch);
        return { ok: true, value: updated };
      } catch (err) {
        return {
          ok: false,
          error: mapNcfError(
            err,
            'No se pudo conectar con la PC Principal por LAN para actualizar las secuencias NCF.'
          ),
        };
      }
    },

    async allocateNext(kind: NcfKind): Promise<Result<string, NcfError>> {
      try {
        const allocated = await getRepo().ncf.allocateNext(kind);
        return { ok: true, value: allocated.ncf };
      } catch (err) {
        return {
          ok: false,
          error: mapNcfError(
            err,
            `No se pudo asignar el Comprobante Fiscal ${kind}.`,
            kind
          ),
        };
      }
    },
  };
}

export const sqliteWalLanNcfAdapter: NcfSequencePort = createRepositoryNcfAdapter();

export function createRepositorySaleCommitAdapter(
  ncfPort: NcfSequencePort,
  getRepo: () => PosRepository = getActiveRepository
): SaleCommitPort {
  const posStore = createPosStore(getRepo);

  return {
    async commitCheckout(
      plan: CheckoutPlan
    ): Promise<Result<CommitExecutionResult, NcfError | SaleCommitError>> {
      // Asignación NCF separada y atómica en la PC Principal (ADR-0001)
      let assignedNcf = '';
      if (plan.ncfKind) {
        const alloc = await ncfPort.allocateNext(plan.ncfKind);
        if (!alloc.ok) return alloc;
        assignedNcf = alloc.value;
      }

      // Todo el cobro (Venta + descuentos de stock + entrega de reparaciones) en UNA transacción ACID
      const tx = posStore.batch();
      const persistedSale = tx.sales.create(plan.companyId, {
        ...plan.draftSale,
        ncf: assignedNcf,
      }) as SaleRecord;

      for (const op of plan.postSaleOps) {
        if (op.kind === 'adjust_stock') {
          tx.inventory.adjustStock(op.productId, op.delta);
        } else if (op.kind === 'deliver_repair') {
          tx.repairs.markDelivered(op.repairId, persistedSale.id);
        }
      }

      try {
        await tx.commit('No se pudo guardar la Venta en el almacenamiento local/LAN.');
        return { ok: true, value: { sale: persistedSale, warnings: [] } };
      } catch (err: any) {
        return {
          ok: false,
          error: {
            stage: 'commit',
            code: 'COMMIT_FAILED',
            failedOpKind: 'upsert_sale',
            allocatedNcf: assignedNcf || undefined,
            partialAppliedOps: [],
            message: err?.message || 'No se pudo guardar la Venta en el almacenamiento local/LAN.',
            cause: err,
          },
        };
      }
    },

    async commitMutation(plan: MutationPlan): Promise<Result<CommitExecutionResult, SaleCommitError>> {
      // Precondición anti-doble devolución + actualización de Venta + ajustes de stock + devoluciones en UNA transacción ACID
      const tx = posStore.batch();
      tx.expectNotEquals(
        'sales',
        plan.saleId,
        'status',
        'returned',
        'CONFLICT_ALREADY_RETURNED',
        `La Venta #${plan.saleId} ya figura como devuelta.`
      );

      for (const op of plan.ops) {
        if (op.kind === 'upsert_sale') {
          tx.sales.update(plan.saleId, op.record);
        } else if (op.kind === 'adjust_stock') {
          tx.inventory.adjustStock(op.productId, op.delta);
        } else if (op.kind === 'append_return') {
          tx.returns.create(op.companyId, {
            productId: op.productId,
            productName: op.productName,
            supplier: op.supplier,
            note: op.note,
          });
        }
      }

      try {
        await tx.commit('No se pudo actualizar la Venta.');
        return { ok: true, value: { sale: plan.nextSale, warnings: [] } };
      } catch (err: any) {
        if (
          err instanceof StorageBatchError &&
          err.errorKind === 'precondition_failed' &&
          err.code === 'CONFLICT_ALREADY_RETURNED'
        ) {
          return {
            ok: false,
            error: {
              stage: 'commit',
              code: 'CONFLICT_ALREADY_RETURNED',
              message: err.message || `La Venta #${plan.saleId} ya figura como devuelta.`,
              cause: err,
            },
          };
        }
        return {
          ok: false,
          error: {
            stage: 'commit',
            code: 'COMMIT_FAILED',
            failedOpKind: 'upsert_sale',
            partialAppliedOps: [],
            message: err?.message || 'No se pudo actualizar la Venta.',
            cause: err,
          },
        };
      }
    },
  };
}

export function createBestEffortEffectsAdapter(
  getRepo: () => PosRepository = getActiveRepository
): PostCommitEffectsPort {
  const posStore = createPosStore(getRepo);
  return {
    async runBestEffort(effects: readonly BestEffortEffect[]): Promise<SaleWarning[]> {
      const warnings: SaleWarning[] = [];
      for (const effect of effects) {
        if (effect.kind === 'open_cash_drawer') {
          try {
            await invoke('open_cash_drawer', { printerName: effect.printerName });
          } catch {
            warnings.push({
              code: 'DRAWER_FAILED',
              message: 'La Venta se guardó, pero no se pudo abrir la gaveta de efectivo.',
            });
          }
        } else if (effect.kind === 'log_audit') {
          try {
            await posStore.auditLogs.log({
              companyId: effect.companyId,
              userId: effect.actorId,
              userName: effect.actorName,
              action: effect.action,
              details: effect.detail,
              severity: effect.severity,
            });
          } catch {
            warnings.push({
              code: 'AUDIT_FAILED',
              message: 'No se pudo registrar el evento de auditoría.',
            });
          }
        }
      }
      return warnings;
    },
  };
}

export const tauriBestEffortEffectsAdapter: PostCommitEffectsPort = createBestEffortEffectsAdapter();

export const systemClockAndIdAdapter: ClockAndIdPort = {
  nextPlanContext(explicitDate?: string): PlanContext {
    const now = new Date();
    return {
      nowIso: now.toISOString(),
      dateKey: explicitDate?.trim() || toDayKey(now),
      timeLabel: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      saleId: `TRX-${Math.floor(100000 + Math.random() * 900000)}`,
      paymentId: `ABP-${Date.now()}`,
    };
  },
};

export const saleModule: SaleModule = createSaleModule({
  ncf: sqliteWalLanNcfAdapter,
  commit: createRepositorySaleCommitAdapter(sqliteWalLanNcfAdapter),
  effects: tauriBestEffortEffectsAdapter,
  clock: systemClockAndIdAdapter,
});
