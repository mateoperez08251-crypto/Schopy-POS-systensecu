import Decimal from 'decimal.js';
import { addMoney, calcLineTotal, mulMoney, roundMoney, roundQty, subMoney } from '../../utils/money';
import type {
  BestEffortEffect,
  CheckoutCommand,
  CheckoutPlan,
  ComplianceCheckResult,
  ComplianceFeatures,
  CreditPaymentRecord,
  CreditStatus,
  EditSaleCommand,
  EditSalePreview,
  FullReturnCommand,
  InvoiceKind,
  MutationPlan,
  NcfKind,
  PartialReturnCommand,
  PaymentMethod,
  PlanContext,
  PriceLevel,
  PricingSnapshot,
  ResolvedPrice,
  Result,
  SaleCommitOp,
  SaleDomainError,
  SaleItem,
  SaleRecord,
  SaleWarning,
} from './types';

function parseNonNegativeMoney(value: number | string | undefined | null): number {
  if (value === undefined || value === null || value === '') return 0;
  const parsed = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return roundMoney(parsed);
}

function getSalePaidBefore(sale: SaleRecord): number {
  if (Array.isArray(sale.creditPayments) && sale.creditPayments.length > 0) {
    return addMoney(...sale.creditPayments.map((p) => Number(p?.amount) || 0));
  }
  const paid = Number(sale.amountPaid);
  if (Number.isFinite(paid) && paid >= 0) return roundMoney(paid);
  if (sale.isCredit || sale.paymentMethod === 'Crédito') return 0;
  return roundMoney(Number(sale.total) || 0);
}

function isSaleCredit(sale: SaleRecord): boolean {
  return Boolean(sale.isCredit) || sale.paymentMethod === 'Crédito';
}

export function formatNcf(kind: NcfKind, sequence: number): string {
  const safeSeq = Math.max(1, Math.floor(Number(sequence) || 1));
  return `${kind}${String(safeSeq).padStart(8, '0')}`;
}

export function invoiceKindToNcfKind(kind: InvoiceKind | undefined): NcfKind | null {
  if (kind === 'credito') return 'B01';
  if (kind === 'consumo') return 'B02';
  return null;
}

/** Resuelve tarifa del catálogo + precio personalizado por cliente (Decimal.js). */
export function resolvePrice(
  product: Record<string, any>,
  opts?: { priceLevel?: PriceLevel; customPrices?: Record<string, number> | null }
): ResolvedPrice {
  const level = opts?.priceLevel ?? 'normal';
  const basePrice = roundMoney(Math.max(0, Number(product?.price) || 0));
  const freqPrice = Number(product?.priceFrequent);
  const wholesalePrice = Number(product?.priceWholesale);

  let regularPrice = basePrice;
  if (level === 'frequent' && Number.isFinite(freqPrice) && freqPrice > 0) {
    regularPrice = roundMoney(freqPrice);
  } else if (level === 'wholesale' && Number.isFinite(wholesalePrice) && wholesalePrice > 0) {
    regularPrice = roundMoney(wholesalePrice);
  }

  const productId = product?.id !== undefined && product?.id !== null ? String(product.id) : '';
  const customRaw = productId && opts?.customPrices ? opts.customPrices[productId] : undefined;
  const hasCustom = typeof customRaw === 'number' && Number.isFinite(customRaw) && customRaw > 0;

  return {
    price: hasCustom ? roundMoney(customRaw) : regularPrice,
    regularPrice,
    isCustomPrice: hasCustom,
  };
}

/** Recalcula los precios de un carrito al cambiar nivel de tarifa o cliente seleccionado. */
export function repriceCart(
  items: readonly SaleItem[],
  catalog: readonly Record<string, any>[],
  opts: { priceLevel: PriceLevel; customPrices?: Record<string, number> | null }
): SaleItem[] {
  const byId = new Map<string, Record<string, any>>();
  for (const prod of catalog) {
    if (prod?.id !== undefined && prod?.id !== null) byId.set(String(prod.id), prod);
  }
  return items.map((item) => {
    if (item.isRepair) return item;
    const product = byId.get(String(item.id)) || item;
    const resolved = resolvePrice(product, opts);
    return {
      ...item,
      price: resolved.price,
      regularPrice: resolved.regularPrice,
      isCustomPrice: resolved.isCustomPrice,
    };
  });
}

/** Verifica cumplimiento de vencimiento y receta médica para un artículo. */
export function checkCompliance(
  product: Record<string, any>,
  opts?: { features?: ComplianceFeatures; todayIso?: string }
): ComplianceCheckResult {
  const warnings: SaleWarning[] = [];
  const features = opts?.features;
  const todayIso = opts?.todayIso || new Date().toISOString().slice(0, 10);
  const expStr = String(product?.expirationDate || '').trim().slice(0, 10);

  if (expStr && (features?.expirationBatch || features?.pharmacyRx)) {
    if (expStr <= todayIso) {
      return {
        allowed: false,
        blockingReason: `Producto vencido (${expStr}): "${product?.name || 'Artículo'}" no debe venderse.`,
        warnings,
      };
    }
    const diffDays = Math.round(
      (new Date(`${expStr}T12:00:00Z`).getTime() - new Date(`${todayIso}T12:00:00Z`).getTime()) / 86_400_000
    );
    if (Number.isFinite(diffDays) && diffDays <= 30) {
      warnings.push({
        code: 'PRODUCT_EXPIRING_SOON',
        targetId: product?.id ? String(product.id) : undefined,
        message: `Aviso de vencimiento: "${product?.name || 'Artículo'}" vence el ${expStr} (en ${diffDays} días).`,
      });
    }
  }

  if (product?.requiresPrescription && features?.pharmacyRx) {
    warnings.push({
      code: 'PRESCRIPTION_REQUIRED',
      targetId: product?.id ? String(product.id) : undefined,
      message: `"${product?.name || 'Artículo'}" requiere receta médica. Verifica o registra la referencia de receta.`,
    });
  }

  return { allowed: true, warnings };
}

/** Calcula subtotal, ITBIS, delivery, total y vista previa de crédito usando Decimal.js. */
export function computePricing(
  items: readonly SaleItem[],
  opts?: {
    taxEnabled?: boolean;
    taxRatePercent?: number;
    deliveryFee?: number | string;
    creditDownPayment?: number | string;
  }
): PricingSnapshot {
  const subtotal = addMoney(
    ...items.map((item) => calcLineTotal(Number(item.price) || 0, Number(item.quantity) || 0, Number(item.discount) || 0))
  );
  const taxRate =
    opts?.taxEnabled === false ? 0 : Math.max(0, Math.min(100, Number(opts?.taxRatePercent) || 0));
  const tax = taxRate > 0 ? mulMoney(subtotal, new Decimal(taxRate).div(100).toNumber()) : 0;
  const deliveryFee = parseNonNegativeMoney(opts?.deliveryFee);
  const total = addMoney(subtotal, tax, deliveryFee);
  const rawDown = parseNonNegativeMoney(opts?.creditDownPayment);
  const creditDownPayment = Math.min(total, rawDown);
  const creditBalancePreview = Math.max(0, subMoney(total, creditDownPayment));

  return {
    subtotal,
    taxRate,
    tax,
    deliveryFee,
    total,
    creditDownPayment,
    creditBalancePreview: creditBalancePreview <= 0.01 ? 0 : creditBalancePreview,
  };
}

/**
 * Resuelve la tasa de ITBIS (%) de una Venta existente:
 * - Si la Venta ya guarda `taxRate` (toda Venta nueva), la usa directamente.
 * - En Ventas históricas sin `taxRate`, la deduce con Decimal.js descontando `deliveryFee`.
 */
export function resolveEffectiveTaxRate(
  sale: Pick<SaleRecord, 'items' | 'total' | 'subtotal' | 'tax' | 'taxRate' | 'deliveryFee'>
): number {
  if (typeof sale.taxRate === 'number' && Number.isFinite(sale.taxRate) && sale.taxRate >= 0) {
    return sale.taxRate;
  }
  const items = Array.isArray(sale.items) ? sale.items : [];
  const computedSub = addMoney(
    ...items.map((it) => calcLineTotal(Number(it.price) || 0, Number(it.quantity) || 0, Number(it.discount) || 0))
  );
  const baseSubtotal =
    typeof sale.subtotal === 'number' && Number.isFinite(sale.subtotal) && sale.subtotal > 0
      ? sale.subtotal
      : computedSub;
  if (baseSubtotal <= 0) return 0;

  if (typeof sale.tax === 'number' && Number.isFinite(sale.tax) && sale.tax >= 0) {
    const derived = new Decimal(sale.tax).div(baseSubtotal).times(100).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber();
    return Math.max(0, Math.min(100, derived));
  }

  const delivery = parseNonNegativeMoney(sale.deliveryFee);
  const goodsTotal = subMoney(Number(sale.total) || 0, delivery);
  if (goodsTotal <= baseSubtotal) return 0;

  const rate = new Decimal(goodsTotal)
    .minus(baseSubtotal)
    .div(baseSubtotal)
    .times(100)
    .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
    .toNumber();
  return Math.max(0, Math.min(100, rate));
}

/**
 * Calcula deltas de stock al pasar de `original` a `next`:
 * - Positivo: unidades que vuelven al inventario.
 * - Negativo: unidades adicionales que salen del inventario.
 * - Excluye reparaciones (`isRepair`) y artículos que no existen en `knownInventoryIds`.
 */
export function computeStockDeltas(
  original: readonly SaleItem[],
  next: readonly SaleItem[],
  knownInventoryIds: ReadonlySet<string>
): Record<string, number> {
  const deltas: Record<string, number> = {};
  const add = (id: string, delta: number) => {
    deltas[id] = roundQty((deltas[id] || 0) + delta);
  };

  for (const item of original) {
    if (item.isRepair) continue;
    const id = String(item.id);
    if (!knownInventoryIds.has(id)) continue;
    add(id, Number(item.quantity) || 0);
  }
  for (const item of next) {
    if (item.isRepair) continue;
    const id = String(item.id);
    if (!knownInventoryIds.has(id)) continue;
    add(id, -(Number(item.quantity) || 0));
  }

  for (const id of Object.keys(deltas)) {
    if (Math.abs(deltas[id]) < 0.0001) delete deltas[id];
  }
  return deltas;
}

export function getMaxReturnableQty(sale: Pick<SaleRecord, 'items'> | null | undefined, itemId: string): number {
  const items = Array.isArray(sale?.items) ? sale.items : [];
  const item = items.find((i) => String(i.id) === String(itemId));
  if (!item) return 0;
  const qty = roundQty(Number(item.quantity) || 0);
  // Si es el único artículo en la Venta, devolverlo por completo corresponde a Devolución Total
  return items.length > 1 ? qty : Math.max(0, roundQty(qty - 1));
}

function computeCreditState(
  nextIsCredit: boolean,
  nextTotal: number,
  existingPaid: number
): { isCredit: boolean; amountPaid: number; balanceDue: number; creditStatus: CreditStatus } {
  if (!nextIsCredit) {
    return { isCredit: false, amountPaid: nextTotal, balanceDue: 0, creditStatus: 'paid' };
  }
  const paid = roundMoney(Math.max(0, Math.min(nextTotal, existingPaid)));
  const rawBal = Math.max(0, subMoney(nextTotal, paid));
  const balanceDue = rawBal <= 0.01 ? 0 : rawBal;
  const creditStatus: CreditStatus = balanceDue === 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';
  return { isCredit: true, amountPaid: paid, balanceDue, creditStatus };
}

export function previewEditSale(
  sale: SaleRecord,
  draftItems: readonly SaleItem[],
  knownInventoryIds: ReadonlySet<string>,
  nextPaymentMethod?: PaymentMethod
): EditSalePreview {
  const effectiveTaxRate = resolveEffectiveTaxRate(sale);
  const pricing = computePricing(draftItems, {
    taxEnabled: effectiveTaxRate > 0,
    taxRatePercent: effectiveTaxRate,
    deliveryFee: sale.deliveryFee || 0,
  });
  const stockDeltas = computeStockDeltas(sale.items || [], draftItems, knownInventoryIds);
  const netUnitsDelta = roundQty(Object.values(stockDeltas).reduce((sum, u) => sum + u, 0));
  const targetIsCredit = nextPaymentMethod ? nextPaymentMethod === 'Crédito' : isSaleCredit(sale);
  const existingPaid = isSaleCredit(sale) ? getSalePaidBefore(sale) : 0;
  const creditPreview = computeCreditState(targetIsCredit, pricing.total, existingPaid);

  return { pricing, stockDeltas, netUnitsDelta, creditPreview };
}

export function planCheckout(cmd: CheckoutCommand, ctx: PlanContext): Result<CheckoutPlan, SaleDomainError> {
  if (!Array.isArray(cmd.items) || cmd.items.length === 0) {
    return {
      ok: false,
      error: { stage: 'validation', code: 'EMPTY_CART', message: 'El carrito está vacío. Agrega al menos un producto.' },
    };
  }

  const complianceWarnings: SaleWarning[] = [];
  for (const item of cmd.items) {
    const qty = Number(item.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      return {
        ok: false,
        error: {
          stage: 'validation',
          code: 'INVALID_ITEM_QUANTITY',
          itemId: String(item.id),
          message: `La cantidad de "${item.name}" debe ser mayor a 0.`,
        },
      };
    }
    const comp = checkCompliance(item, { features: cmd.complianceFeatures, todayIso: ctx.dateKey });
    if (!comp.allowed) {
      return {
        ok: false,
        error: {
          stage: 'validation',
          code: 'PRODUCT_EXPIRED',
          itemId: String(item.id),
          message: comp.blockingReason || `Producto vencido: "${item.name}".`,
        },
      };
    }
    complianceWarnings.push(...comp.warnings);
  }

  const cleanRnc = String(cmd.clientRnc || '').trim();
  const cleanClient = String(cmd.client || '').trim();
  const isCreditMethod = cmd.paymentMethod === 'Crédito';

  if (cmd.invoiceType === 'credito' && !cleanRnc) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'B01_REQUIRES_RNC',
        message: 'Para Comprobante Fiscal B01 (Crédito Fiscal) es obligatorio ingresar el RNC / Cédula del cliente.',
      },
    };
  }

  if (isCreditMethod && !cleanClient) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'CREDIT_REQUIRES_CLIENT',
        message: 'Para registrar una Venta a Crédito es obligatorio identificar al cliente.',
      },
    };
  }

  const pricing = computePricing(cmd.items, {
    taxEnabled: cmd.taxEnabled,
    taxRatePercent: cmd.taxRatePercent,
    deliveryFee: cmd.deliveryFee,
    creditDownPayment: isCreditMethod ? cmd.creditDownPayment : 0,
  });

  if (
    cmd.paymentMethod === 'Efectivo' &&
    cmd.cashReceived !== undefined &&
    Number.isFinite(cmd.cashReceived) &&
    roundMoney(cmd.cashReceived) < pricing.total
  ) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'INSUFFICIENT_CASH',
        message: `El monto recibido (${cmd.currency}${roundMoney(cmd.cashReceived).toFixed(2)}) es menor al total (${cmd.currency}${pricing.total.toFixed(2)}).`,
      },
    };
  }

  const saleDateStr = cmd.explicitDate?.trim() || ctx.dateKey;
  const downPaymentMethod = cmd.creditDownPaymentMethod || 'Efectivo';
  const paidNow = isCreditMethod ? pricing.creditDownPayment : pricing.total;
  const creditState = computeCreditState(isCreditMethod, pricing.total, paidNow);

  const creditPayments: CreditPaymentRecord[] =
    isCreditMethod && creditState.amountPaid > 0
      ? [
          {
            id: ctx.paymentId,
            date: saleDateStr,
            time: ctx.timeLabel,
            amount: creditState.amountPaid,
            method: downPaymentMethod,
            receivedBy: cmd.actor.name || 'Caja',
            note: 'Abono inicial en punto de venta',
            isDownPayment: true,
          },
        ]
      : [];

  const cashReceived =
    cmd.paymentMethod === 'Efectivo' && cmd.cashReceived !== undefined && Number.isFinite(cmd.cashReceived)
      ? roundMoney(cmd.cashReceived)
      : undefined;
  const changeDue =
    cmd.paymentMethod === 'Efectivo' && cashReceived !== undefined && cashReceived > pricing.total
      ? subMoney(cashReceived, pricing.total)
      : 0;

  const draftSale: SaleRecord = {
    id: ctx.saleId,
    docId: ctx.saleId,
    companyId: cmd.companyId || 'local',
    items: cmd.items.map((it) => ({ ...it })),
    subtotal: pricing.subtotal,
    taxRate: pricing.taxRate,
    tax: pricing.tax,
    deliveryFee: pricing.deliveryFee,
    total: pricing.total,
    client: cleanClient,
    customerId: cmd.customerId || null,
    clientRnc: cleanRnc,
    clientPhone: String(cmd.clientPhone || '').trim(),
    ncf: '',
    invoiceType: cmd.invoiceType,
    address: String(cmd.address || '').trim(),
    note: String(cmd.note || '').trim(),
    paymentMethod: cmd.paymentMethod,
    cashReceived,
    isCredit: creditState.isCredit,
    creditCustomerId: isCreditMethod ? cmd.customerId || null : null,
    amountPaid: creditState.amountPaid,
    balanceDue: creditState.balanceDue,
    creditStatus: creditState.creditStatus,
    dueDate: null,
    creditTermDays: null,
    creditPayments,
    mechanicId: cmd.mechanicId || null,
    priceLevel: cmd.priceLevel || 'normal',
    status: 'completed',
    date: saleDateStr,
    time: ctx.timeLabel,
    createdAt: ctx.nowIso,
    ...(cmd.extraMetadata || {}),
  };

  // Operaciones atómicas posteriores al alta de la Venta: descuento de inventario + entrega de reparaciones
  const postSaleOps: Exclude<SaleCommitOp, { kind: 'upsert_sale' }>[] = [];
  const stockDeltas = computeStockDeltas([], cmd.items, cmd.knownInventoryIds);
  for (const [productId, delta] of Object.entries(stockDeltas)) {
    postSaleOps.push({ kind: 'adjust_stock', productId, delta });
  }
  for (const item of cmd.items) {
    if (item.isRepair && item.repairId) {
      postSaleOps.push({ kind: 'deliver_repair', repairId: String(item.repairId), saleId: ctx.saleId });
    }
  }

  // Efectos best-effort (no bloquean el cobro)
  const bestEffort: BestEffortEffect[] = [];
  const cashEntered =
    cmd.paymentMethod === 'Efectivo' || (isCreditMethod && creditState.amountPaid > 0 && downPaymentMethod === 'Efectivo');
  if (cashEntered && cmd.drawerConfig?.autoOpen && cmd.drawerConfig.printerName) {
    bestEffort.push({ kind: 'open_cash_drawer', printerName: cmd.drawerConfig.printerName });
  }

  const auditAction =
    cmd.auditActionLabel || (isCreditMethod ? 'Venta a Crédito Registrada' : 'Venta Completada');
  const auditDetail = isCreditMethod
    ? `Venta a Crédito #${ctx.saleId} para ${cleanClient} por ${cmd.currency}${pricing.total.toFixed(2)}. Abono inicial: ${cmd.currency}${creditState.amountPaid.toFixed(2)}, Saldo pendiente: ${cmd.currency}${creditState.balanceDue.toFixed(2)}.`
    : `Venta #${ctx.saleId} por ${cmd.currency}${pricing.total.toFixed(2)} (${cmd.paymentMethod}). ${cmd.items.length} artículo(s).`;

  bestEffort.push({
    kind: 'log_audit',
    companyId: cmd.companyId || 'local',
    actorId: cmd.actor.id || 'local',
    actorName: cmd.actor.name || 'Usuario Local',
    action: auditAction,
    detail: auditDetail,
    severity: 'info',
  });

  return {
    ok: true,
    value: {
      kind: 'checkout',
      companyId: cmd.companyId || 'local',
      ncfKind: invoiceKindToNcfKind(cmd.invoiceType),
      draftSale,
      postSaleOps,
      changeDue,
      bestEffort,
      complianceWarnings,
    },
  };
}

export function planEditSale(
  sale: SaleRecord,
  cmd: EditSaleCommand,
  ctx: PlanContext
): Result<MutationPlan, SaleDomainError> {
  if (sale.status === 'returned') {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'SALE_ALREADY_RETURNED',
        message: `La Venta #${sale.id} ya fue devuelta y no puede editarse.`,
      },
    };
  }
  if (!Array.isArray(cmd.items) || cmd.items.length === 0) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'EMPTY_ITEMS_AFTER_EDIT',
        message: 'La Venta debe conservar al menos un artículo. Para vaciarla usa Devolver Toda la Venta.',
      },
    };
  }

  const cleanRnc = String(cmd.clientRnc || '').trim();
  const cleanClient = String(cmd.client || '').trim();
  if (sale.invoiceType === 'credito' && !cleanRnc) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'B01_REQUIRES_RNC',
        message: 'Una Venta con Comprobante Fiscal B01 debe conservar RNC / Cédula del cliente.',
      },
    };
  }
  if (cmd.paymentMethod === 'Crédito' && !cleanClient) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'CREDIT_REQUIRES_CLIENT',
        message: 'Una Venta a Crédito debe identificar al cliente.',
      },
    };
  }

  const preview = previewEditSale(sale, cmd.items, cmd.knownInventoryIds, cmd.paymentMethod);
  const saleKey = String(sale.docId || sale.id);
  const nextSale: SaleRecord = {
    ...sale,
    items: cmd.items.map((it) => ({ ...it })),
    subtotal: preview.pricing.subtotal,
    taxRate: preview.pricing.taxRate,
    tax: preview.pricing.tax,
    total: preview.pricing.total,
    client: cleanClient,
    clientRnc: cleanRnc,
    paymentMethod: cmd.paymentMethod,
    mechanicId: cmd.mechanicId !== undefined ? cmd.mechanicId : sale.mechanicId ?? null,
    note: cmd.note !== undefined ? String(cmd.note).trim() : sale.note || '',
    isCredit: preview.creditPreview.isCredit,
    amountPaid: preview.creditPreview.amountPaid,
    balanceDue: preview.creditPreview.balanceDue,
    creditStatus: preview.creditPreview.creditStatus,
    editedAt: ctx.nowIso,
    editedBy: cmd.actor.name || 'Usuario Local',
  };

  const ops: SaleCommitOp[] = [{ kind: 'upsert_sale', record: nextSale, isPartialUpdate: true }];
  for (const [productId, delta] of Object.entries(preview.stockDeltas)) {
    ops.push({ kind: 'adjust_stock', productId, delta });
  }

  const removedNames = (sale.items || [])
    .filter((oldIt) => !cmd.items.some((newIt) => String(newIt.id) === String(oldIt.id)))
    .map((it) => it.name);

  const bestEffort: BestEffortEffect[] = [
    {
      kind: 'log_audit',
      companyId: cmd.companyId || sale.companyId || 'local',
      actorId: cmd.actor.id || 'local',
      actorName: cmd.actor.name || 'Usuario Local',
      action: 'Venta Editada',
      detail: `Venta #${sale.id}: total de ${cmd.currency}${roundMoney(Number(sale.total) || 0).toFixed(2)} a ${cmd.currency}${preview.pricing.total.toFixed(2)}.${
        removedNames.length > 0 ? ` Artículos eliminados: ${removedNames.join(', ')}.` : ''
      }`,
      severity: 'warning',
    },
  ];

  return {
    ok: true,
    value: {
      kind: 'edit',
      saleId: saleKey,
      expectedStatus: 'completed',
      nextSale,
      stockDeltas: preview.stockDeltas,
      ops,
      bestEffort,
    },
  };
}

export function planPartialReturn(
  sale: SaleRecord,
  cmd: PartialReturnCommand,
  ctx: PlanContext
): Result<MutationPlan, SaleDomainError> {
  if (sale.status === 'returned') {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'SALE_ALREADY_RETURNED',
        message: `La Venta #${sale.id} ya fue devuelta.`,
      },
    };
  }

  const targetItem = (sale.items || []).find((i) => String(i.id) === String(cmd.itemId));
  const maxAllowed = getMaxReturnableQty(sale, cmd.itemId);
  const reqQty = roundQty(Number(cmd.returnQuantity) || 0);

  if (!targetItem) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'INVALID_RETURN_QUANTITY',
        itemId: cmd.itemId,
        maxAllowed: 0,
        message: 'El artículo seleccionado no pertenece a esta Venta.',
      },
    };
  }
  if (maxAllowed <= 0) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'USE_FULL_RETURN',
        itemId: cmd.itemId,
        maxAllowed: 0,
        message: 'Es la última unidad de la Venta; usa Devolver Toda la Venta.',
      },
    };
  }
  if (!Number.isFinite(reqQty) || reqQty <= 0 || reqQty > maxAllowed) {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'INVALID_RETURN_QUANTITY',
        itemId: cmd.itemId,
        maxAllowed,
        message: `Cantidad a devolver inválida (máximo permitido: ${maxAllowed}).`,
      },
    };
  }

  const remainingItems = (sale.items || [])
    .map((it) => (String(it.id) === String(cmd.itemId) ? { ...it, quantity: roundQty(it.quantity - reqQty) } : it))
    .filter((it) => it.quantity > 0);

  const preview = previewEditSale(sale, remainingItems, cmd.knownInventoryIds);
  const saleKey = String(sale.docId || sale.id);

  const nextSale: SaleRecord = {
    ...sale,
    items: remainingItems,
    subtotal: preview.pricing.subtotal,
    taxRate: preview.pricing.taxRate,
    tax: preview.pricing.tax,
    total: preview.pricing.total,
    isCredit: preview.creditPreview.isCredit,
    amountPaid: preview.creditPreview.amountPaid,
    balanceDue: preview.creditPreview.balanceDue,
    creditStatus: preview.creditPreview.creditStatus,
    editedAt: ctx.nowIso,
    editedBy: cmd.actor.name || 'Usuario Local',
  };

  const ops: SaleCommitOp[] = [{ kind: 'upsert_sale', record: nextSale, isPartialUpdate: true }];
  for (const [productId, delta] of Object.entries(preview.stockDeltas)) {
    ops.push({ kind: 'adjust_stock', productId, delta });
  }
  ops.push({
    kind: 'append_return',
    companyId: cmd.companyId || sale.companyId || 'local',
    productId: String(targetItem.id),
    productName: targetItem.name,
    supplier: cmd.supplierByProductId?.get(String(targetItem.id)) || 'No especificado',
    note: `Devolución parcial de Venta #${sale.id} (${reqQty} unidad(es))`,
  });

  const bestEffort: BestEffortEffect[] = [
    {
      kind: 'log_audit',
      companyId: cmd.companyId || sale.companyId || 'local',
      actorId: cmd.actor.id || 'local',
      actorName: cmd.actor.name || 'Usuario Local',
      action: 'Devolución Parcial',
      detail: `Venta #${sale.id}: devuelto ${reqQty}x ${targetItem.name}. Nuevo total: ${cmd.currency}${preview.pricing.total.toFixed(2)}.`,
      severity: 'warning',
    },
  ];

  return {
    ok: true,
    value: {
      kind: 'partial_return',
      saleId: saleKey,
      expectedStatus: 'completed',
      nextSale,
      stockDeltas: preview.stockDeltas,
      ops,
      bestEffort,
    },
  };
}

export function planFullReturn(
  sale: SaleRecord,
  cmd: FullReturnCommand,
  ctx: PlanContext
): Result<MutationPlan, SaleDomainError> {
  if (sale.status === 'returned') {
    return {
      ok: false,
      error: {
        stage: 'validation',
        code: 'SALE_ALREADY_RETURNED',
        message: `La Venta #${sale.id} ya fue devuelta anteriormente.`,
      },
    };
  }

  const saleKey = String(sale.docId || sale.id);
  const stockDeltas = computeStockDeltas(sale.items || [], [], cmd.knownInventoryIds);

  // Devolución total salda saldo pendiente en Cuentas por Cobrar y cierra la Venta primero
  const nextSale: SaleRecord = {
    ...sale,
    status: 'returned',
    balanceDue: 0,
    creditStatus: 'paid',
    returnedAt: ctx.nowIso,
    returnedBy: cmd.actor.name || 'Usuario Local',
  };

  const ops: SaleCommitOp[] = [{ kind: 'upsert_sale', record: nextSale, isPartialUpdate: true }];
  for (const [productId, delta] of Object.entries(stockDeltas)) {
    ops.push({ kind: 'adjust_stock', productId, delta });
  }
  for (const item of sale.items || []) {
    if (item.isRepair) continue;
    ops.push({
      kind: 'append_return',
      companyId: cmd.companyId || sale.companyId || 'local',
      productId: String(item.id),
      productName: item.name,
      supplier: cmd.supplierByProductId?.get(String(item.id)) || 'No especificado',
      note: `Devolución de Venta #${sale.id}`,
    });
  }

  const bestEffort: BestEffortEffect[] = [
    {
      kind: 'log_audit',
      companyId: cmd.companyId || sale.companyId || 'local',
      actorId: cmd.actor.id || 'local',
      actorName: cmd.actor.name || 'Usuario Local',
      action: 'Devolución Total',
      detail: `Venta #${sale.id} devuelta por completo (${cmd.currency}${roundMoney(Number(sale.total) || 0).toFixed(2)}).`,
      severity: 'warning',
    },
  ];

  return {
    ok: true,
    value: {
      kind: 'full_return',
      saleId: saleKey,
      expectedStatus: 'completed',
      nextSale,
      stockDeltas,
      ops,
      bestEffort,
    },
  };
}

export const salePlanner = {
  resolvePrice,
  repriceCart,
  checkCompliance,
  computePricing,
  resolveEffectiveTaxRate,
  computeStockDeltas,
  getMaxReturnableQty,
  formatNcf,
  previewEditSale,
  planCheckout,
  planEditSale,
  planPartialReturn,
  planFullReturn,
};

