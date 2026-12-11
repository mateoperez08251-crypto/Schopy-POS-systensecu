export type PriceLevel = 'normal' | 'frequent' | 'wholesale';
export type InvoiceKind = 'ticket' | 'consumo' | 'credito'; // Recibo Simple | B02 Consumo Final | B01 Crédito Fiscal
export type NcfKind = 'B01' | 'B02';
export type PaymentChannel = 'Efectivo' | 'Tarjeta' | 'Transferencia';
export type PaymentMethod = PaymentChannel | 'Crédito';
export type CreditStatus = 'paid' | 'partial' | 'pending';
export type SaleStatus = 'completed' | 'returned';

export interface SaleItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  discount?: number; // 0..100
  regularPrice?: number;
  isCustomPrice?: boolean;
  isRepair?: boolean;
  repairId?: string;
  note?: string;
  expirationDate?: string;
  requiresPrescription?: boolean;
  unitOfMeasure?: string;
  [extra: string]: any;
}

export interface CreditPaymentRecord {
  id: string;
  date: string;
  time: string;
  amount: number;
  method: PaymentChannel;
  receivedBy?: string;
  note?: string;
  isDownPayment?: boolean;
}

export interface SaleRecord {
  id: string;
  docId?: string;
  companyId?: string;
  items: SaleItem[];
  subtotal?: number;
  taxRate?: number; // porcentaje persistido (ej. 16, 18, 0)
  tax?: number;
  deliveryFee?: number;
  total: number;
  invoiceType?: InvoiceKind;
  ncf?: string; // '' para Recibo Simple; 'B0100000001' o 'B0200000001' para Comprobante Fiscal
  paymentMethod?: PaymentMethod | string;
  isCredit?: boolean;
  creditCustomerId?: string | null;
  amountPaid?: number;
  balanceDue?: number;
  creditStatus?: CreditStatus;
  creditPayments?: CreditPaymentRecord[];
  dueDate?: string | null;
  creditTermDays?: number | null;
  status?: SaleStatus | string;
  client?: string;
  customerId?: string | null;
  clientRnc?: string;
  clientPhone?: string;
  address?: string;
  note?: string;
  mechanicId?: string | null;
  priceLevel?: PriceLevel;
  date?: string;
  time?: string;
  createdAt?: string;
  editedAt?: string;
  editedBy?: string;
  returnedAt?: string;
  returnedBy?: string;
  voucherDocument?: string | null;
  vehiclePlate?: string;
  saleImei?: string;
  saleWarrantyDays?: number;
  prescriptionRef?: string;
  deliveryDriver?: string;
  cashReceived?: number;
  [extra: string]: any;
}

export interface PricingSnapshot {
  subtotal: number;
  taxRate: number; // porcentaje canónico (ej. 16, 18, 0)
  tax: number;
  deliveryFee: number;
  total: number;
  creditDownPayment: number;
  creditBalancePreview: number;
}

export interface ResolvedPrice {
  price: number;
  regularPrice: number;
  isCustomPrice: boolean;
}

export interface ComplianceCheckResult {
  allowed: boolean;
  blockingReason?: string;
  warnings: SaleWarning[];
}

export interface NcfSequences {
  credito: number; // B01 Crédito Fiscal (>= 1)
  consumo: number; // B02 Consumo Final (>= 1)
}

export interface NcfSequencesSnapshot extends NcfSequences {
  nextB01: string;
  nextB02: string;
}

export interface ActorInfo {
  id: string;
  name: string;
}

export interface ComplianceFeatures {
  expirationBatch?: boolean;
  pharmacyRx?: boolean;
}

export interface CheckoutCommand {
  companyId: string;
  actor: ActorInfo;
  currency: string;
  items: readonly SaleItem[];
  knownInventoryIds: ReadonlySet<string>;
  taxEnabled: boolean;
  taxRatePercent: number;
  deliveryFee?: number | string;
  invoiceType: InvoiceKind;
  paymentMethod: PaymentMethod;
  cashReceived?: number;
  creditDownPayment?: number | string;
  creditDownPaymentMethod?: PaymentChannel;
  client: string;
  customerId?: string | null;
  clientRnc?: string;
  clientPhone?: string;
  address?: string;
  note?: string;
  mechanicId?: string | null;
  priceLevel?: PriceLevel;
  explicitDate?: string;
  complianceFeatures?: ComplianceFeatures;
  drawerConfig?: { autoOpen: boolean; printerName?: string };
  auditActionLabel?: string; // permite 'Venta por Voz IA' manteniendo paridad 100% de cobro
  extraMetadata?: Partial<
    Pick<
      SaleRecord,
      'voucherDocument' | 'vehiclePlate' | 'saleImei' | 'saleWarrantyDays' | 'prescriptionRef' | 'deliveryDriver'
    >
  >;
}

export interface EditSaleCommand {
  companyId: string;
  actor: ActorInfo;
  currency: string;
  items: readonly SaleItem[];
  knownInventoryIds: ReadonlySet<string>;
  client: string;
  clientRnc: string;
  paymentMethod: PaymentMethod;
  mechanicId?: string | null;
  note?: string;
}

export interface PartialReturnCommand {
  companyId: string;
  actor: ActorInfo;
  currency: string;
  itemId: string;
  returnQuantity: number;
  knownInventoryIds: ReadonlySet<string>;
  supplierByProductId?: ReadonlyMap<string, string>;
}

export interface FullReturnCommand {
  companyId: string;
  actor: ActorInfo;
  currency: string;
  knownInventoryIds: ReadonlySet<string>;
  supplierByProductId?: ReadonlyMap<string, string>;
}

export type SaleCommitOp =
  | { kind: 'upsert_sale'; record: SaleRecord; isPartialUpdate?: boolean }
  | { kind: 'adjust_stock'; productId: string; delta: number }
  | { kind: 'deliver_repair'; repairId: string; saleId: string }
  | {
      kind: 'append_return';
      companyId: string;
      productId: string;
      productName: string;
      supplier: string;
      note: string;
    };

export type BestEffortEffect =
  | { kind: 'open_cash_drawer'; printerName: string }
  | {
      kind: 'log_audit';
      companyId: string;
      actorId: string;
      actorName: string;
      action: string;
      detail: string;
      severity: 'info' | 'warning';
    };

export interface CheckoutPlan {
  kind: 'checkout';
  companyId: string;
  ncfKind: NcfKind | null; // null para Recibo Simple ('ticket')
  draftSale: SaleRecord;
  postSaleOps: readonly Exclude<SaleCommitOp, { kind: 'upsert_sale' }>[];
  changeDue: number;
  bestEffort: readonly BestEffortEffect[];
  complianceWarnings: readonly SaleWarning[];
}

export interface MutationPlan {
  kind: 'edit' | 'partial_return' | 'full_return';
  saleId: string;
  expectedStatus: 'completed';
  nextSale: SaleRecord;
  stockDeltas: Record<string, number>;
  ops: readonly SaleCommitOp[];
  bestEffort: readonly BestEffortEffect[];
}

export interface PlanContext {
  nowIso: string;
  dateKey: string; // YYYY-MM-DD
  timeLabel: string;
  saleId: string;
  paymentId: string;
}

export type SaleDomainErrorCode =
  | 'EMPTY_CART'
  | 'PRODUCT_EXPIRED'
  | 'B01_REQUIRES_RNC'
  | 'CREDIT_REQUIRES_CLIENT'
  | 'INSUFFICIENT_CASH'
  | 'INVALID_ITEM_QUANTITY'
  | 'SALE_ALREADY_RETURNED'
  | 'EMPTY_ITEMS_AFTER_EDIT'
  | 'INVALID_RETURN_QUANTITY'
  | 'USE_FULL_RETURN';

export type SaleDomainError = {
  stage: 'validation';
  code: SaleDomainErrorCode;
  message: string;
  itemId?: string;
  maxAllowed?: number;
};

export type NcfError = {
  stage: 'ncf';
  code: 'NCF_PRIMARY_UNREACHABLE' | 'NCF_INVALID_SEQUENCE';
  kind?: NcfKind;
  message: string;
};

export type SaleCommitError = {
  stage: 'commit';
  code: 'COMMIT_FAILED' | 'CONFLICT_ALREADY_RETURNED' | 'SALE_NOT_FOUND';
  failedOpKind?: SaleCommitOp['kind'] | 'allocate_ncf';
  allocatedNcf?: string;
  partialAppliedOps?: readonly SaleCommitOp['kind'][];
  message: string;
  cause?: unknown;
};

export type SaleFailure = SaleDomainError | NcfError | SaleCommitError;

export type SaleWarningCode =
  | 'PRODUCT_EXPIRING_SOON'
  | 'PRESCRIPTION_REQUIRED'
  | 'STOCK_ADJUST_FAILED'
  | 'REPAIR_DELIVERY_FAILED'
  | 'RETURN_LOG_FAILED'
  | 'DRAWER_FAILED'
  | 'AUDIT_FAILED';

export interface SaleWarning {
  code: SaleWarningCode;
  message: string;
  targetId?: string;
}

export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

export interface CheckoutOutcome {
  sale: SaleRecord;
  changeDue: number;
  warnings: SaleWarning[];
}

export interface MutationOutcome {
  sale: SaleRecord;
  stockDeltas: Record<string, number>;
  warnings: SaleWarning[];
}

export interface EditSalePreview {
  pricing: PricingSnapshot;
  stockDeltas: Record<string, number>;
  netUnitsDelta: number;
  creditPreview: {
    isCredit: boolean;
    amountPaid: number;
    balanceDue: number;
    creditStatus: CreditStatus;
  };
}

