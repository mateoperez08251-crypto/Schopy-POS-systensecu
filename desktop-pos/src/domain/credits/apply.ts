import { StorageBatchError } from '../../services/repository';
import { store, type PosStore } from '../../services/store';
import type { CreditPlan, CreditResult } from './ledger';

export type CreditCommitErrorCode =
  | 'SALE_NOT_FOUND'
  | 'CONFLICT_RETURNED'
  | 'CONFLICT_STALE'
  | 'CONFLICT_IN_FLIGHT'
  | 'COMMIT_FAILED';

export interface CreditCommitError {
  code: CreditCommitErrorCode;
  message: string;
  cause?: unknown;
}

const inFlightSaleKeys = new Set<string>();

/**
 * Ejecutor ACID mínimo para cualquier `CreditPlan` sobre `PosStore.batch()`.
 * - Bloqueo `inFlight` en memoria contra doble clic en la misma pestaña.
 * - Precondiciones atómicas en SQLite WAL / LAN HTTP (`expectExists`, `status !== 'returned'`
 *   y verificación optimista de `balanceDue` cuando existe en el registro).
 * - Auditoría best-effort disparada únicamente tras el commit exitoso.
 */
export async function applyCreditPlan<P extends CreditPlan>(
  plan: P,
  posStore: Pick<PosStore, 'batch' | 'auditLogs'> = store
): Promise<CreditResult<P, CreditCommitError>> {
  const keys = plan.updates.map((u) => u.saleKey);
  for (const key of keys) {
    if (inFlightSaleKeys.has(key)) {
      return {
        ok: false,
        error: {
          code: 'CONFLICT_IN_FLIGHT',
          message: 'Ya hay una operación de crédito en curso para esta factura. Espera un momento.',
        },
      };
    }
  }

  keys.forEach((k) => inFlightSaleKeys.add(k));
  try {
    const tx = posStore.batch();
    for (const op of plan.updates) {
      tx.expectExists(
        'sales',
        op.saleKey,
        'SALE_NOT_FOUND',
        `La Venta #${op.saleId} ya no existe.`
      );
      tx.expectNotEquals(
        'sales',
        op.saleKey,
        'status',
        'returned',
        'CONFLICT_RETURNED',
        `La Venta #${op.saleId} figura como devuelta y no admite cambios de crédito.`
      );
      if (op.expectedBalanceDue !== undefined) {
        tx.expectEquals(
          'sales',
          op.saleKey,
          'balanceDue',
          op.expectedBalanceDue,
          'CONFLICT_STALE',
          `El saldo de la Venta #${op.saleId} cambió desde otra caja. Actualiza e intenta nuevamente.`
        );
      }
      tx.sales.update(op.saleKey, op.patch);
    }

    await tx.commit(plan.commitErrorLabel);

    if (plan.audit.companyId) {
      void posStore.auditLogs.log(plan.audit);
    }

    return { ok: true, value: plan };
  } catch (err: any) {
    if (err instanceof StorageBatchError && err.errorKind === 'precondition_failed') {
      const code: CreditCommitErrorCode =
        err.code === 'SALE_NOT_FOUND'
          ? 'SALE_NOT_FOUND'
          : err.code === 'CONFLICT_RETURNED'
          ? 'CONFLICT_RETURNED'
          : err.code === 'CONFLICT_STALE'
          ? 'CONFLICT_STALE'
          : 'COMMIT_FAILED';
      return {
        ok: false,
        error: {
          code,
          message: err.message || plan.commitErrorLabel,
          cause: err,
        },
      };
    }

    return {
      ok: false,
      error: {
        code: 'COMMIT_FAILED',
        message: err?.message || plan.commitErrorLabel,
        cause: err,
      },
    };
  } finally {
    keys.forEach((k) => inFlightSaleKeys.delete(k));
  }
}

