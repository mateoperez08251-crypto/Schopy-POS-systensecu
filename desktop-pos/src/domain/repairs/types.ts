export type RepairStatus =
  | 'recibido'
  | 'diagnostico'
  | 'en_reparacion'
  | 'esperando_repuesto'
  | 'listo'
  | 'entregado'
  | 'no_reparable';

export const REPAIR_STATUS_META: Record<
  RepairStatus,
  { label: string; color: string; active: boolean }
> = {
  recibido: { label: 'Recibido', color: '#0F4C81', active: true },
  diagnostico: { label: 'En Diagnóstico', color: '#3B82B8', active: true },
  en_reparacion: { label: 'En Reparación', color: '#0E7490', active: true },
  esperando_repuesto: { label: 'Esperando Repuesto', color: '#C26D1F', active: true },
  listo: { label: 'Listo para Entregar', color: '#137A58', active: true },
  entregado: { label: 'Entregado', color: '#64748B', active: false },
  no_reparable: { label: 'No Reparable', color: '#C8373B', active: true },
};

export const REPAIR_STATUS_ORDER: RepairStatus[] = [
  'recibido',
  'diagnostico',
  'en_reparacion',
  'esperando_repuesto',
  'listo',
  'entregado',
  'no_reparable',
];

export interface RepairOrder {
  id: string;
  companyId: string;
  orderNumber: number;
  barcode: string;
  brand: string;
  model: string;
  serialImei: string;
  devicePhoneNumber: string;
  quantity: number;
  unlockCode: string;
  accessories: string[];
  customerId?: string;
  customerName: string;
  customerPhone: string;
  reportedIssue: string;
  technicalDiagnosis: string;
  assignedTechnician: string;
  status: RepairStatus;
  receivedAt: string;
  estimatedDeliveryAt?: string;
  completedAt?: string;
  deliveredAt?: string;
  estimatedCost: number;
  deposit: number;
  finalCost: number;
  paid: boolean;
  saleId?: string;
  createdBy?: string;
  updatedAt?: string;
}

export type NewRepairInput = Omit<
  RepairOrder,
  | 'id'
  | 'companyId'
  | 'orderNumber'
  | 'barcode'
  | 'receivedAt'
  | 'status'
  | 'paid'
  | 'finalCost'
  | 'technicalDiagnosis'
> &
  Partial<Pick<RepairOrder, 'status' | 'finalCost' | 'technicalDiagnosis' | 'receivedAt'>>;

export type RepairPatch = Partial<
  Omit<RepairOrder, 'id' | 'companyId' | 'barcode' | 'orderNumber'>
>;

