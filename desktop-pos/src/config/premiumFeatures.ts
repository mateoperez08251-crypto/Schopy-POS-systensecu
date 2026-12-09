export type PremiumFeatureKey =
  | 'voiceAI'
  | 'voucherNCF'
  | 'cloudBackup'
  | 'auditAI'
  | 'multiCashier'
  | 'mobileApp';

export type PremiumFeatureMap = Record<PremiumFeatureKey, boolean>;

export const DEFAULT_PREMIUM_FEATURES: PremiumFeatureMap = {
  voiceAI: true,
  voucherNCF: true,
  cloudBackup: true,
  auditAI: true,
  multiCashier: true,
  mobileApp: true,
};

export const PREMIUM_FEATURE_LABELS: Record<PremiumFeatureKey, { label: string; description: string }> = {
  voiceAI: {
    label: 'Asistente de Voz IA + Guía Interactiva',
    description: 'Facturación y consultas por micrófono con modelo local optimizado y guía visual paso a paso.',
  },
  voucherNCF: {
    label: 'Comprobantes Fiscales (NCF B01/B02)',
    description: 'Facturación con comprobante fiscal y búsqueda automática de RNC.',
  },
  cloudBackup: {
    label: 'Respaldo Automático en la Nube',
    description: 'Copias de seguridad cifradas y sincronización permanente.',
  },
  auditAI: {
    label: 'Auditoría IA y Cámaras',
    description: 'Detección de alertas y registro inteligente de seguridad en caja.',
  },
  multiCashier: {
    label: 'Múltiples Cajeros y Roles',
    description: 'Perfiles separados para cajeros con control de permisos y PIN.',
  },
  mobileApp: {
    label: 'App Móvil de Monitoreo',
    description: 'Acceso en tiempo real a ventas e inventario desde el teléfono del dueño.',
  },
};
