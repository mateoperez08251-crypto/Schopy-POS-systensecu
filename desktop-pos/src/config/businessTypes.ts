import { Car, Hammer, Pill, Shirt, ShoppingBasket, Smartphone, Store } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * Registro de tipos de negocio. Es el único lugar que se toca para personalizar un rubro:
 *
 * - Función nueva solo para un tipo: añádela a `BusinessFeature`, ponla en `features`
 *   de ese tipo y protege su pantalla con `hasFeature('nombre')` (ver useBusiness).
 * - Tipo nuevo: añade su id a `BusinessTypeId` y su entrada en `BUSINESS_TYPES`;
 *   aparece solo en la pantalla inicial y en Configuración.
 */
export type BusinessFeature =
  | 'mechanics'
  | 'cellphoneRepairs'
  | 'vehicleCompatibility'
  | 'imeiWarranty'
  | 'expirationBatch'
  | 'pharmacyRx'
  | 'apparelVariants'
  | 'fractionalUnits'
  | 'delivery'
  | 'quotes';

export type BusinessTypeId =
  | 'repuestos'
  | 'celulares'
  | 'farmacia'
  | 'ropa'
  | 'colmado'
  | 'ferreteria'
  | 'general';

export const UNIT_OF_MEASURE_OPTIONS = [
  { value: 'Unidad', label: 'Unidad (und)', fractional: false },
  { value: 'lb', label: 'Libra (lb)', fractional: true },
  { value: 'kg', label: 'Kilogramo (kg)', fractional: true },
  { value: 'oz', label: 'Onza (oz)', fractional: true },
  { value: 'm', label: 'Metro (m)', fractional: true },
  { value: 'L', label: 'Litro (L)', fractional: true },
  { value: 'gal', label: 'Galón (gal)', fractional: true },
  { value: 'Saco', label: 'Saco', fractional: false },
  { value: 'Paquete', label: 'Paquete', fractional: false },
  { value: 'Caja', label: 'Caja', fractional: false },
] as const;

export const isFractionalUnit = (unit?: string): boolean => {
  const clean = String(unit || '').trim().toLowerCase();
  if (!clean) return false;
  return UNIT_OF_MEASURE_OPTIONS.some((u) => u.fractional && u.value.toLowerCase() === clean);
};

export interface BusinessTypeConfig {
  id: BusinessTypeId;
  label: string;
  description: string;
  icon: LucideIcon;
  features: BusinessFeature[];
  labels: {
    /** Cómo se llama un artículo en este negocio (Repuesto, Prenda, Producto...). */
    product: string;
    productExample: string;
    wholesalePrice: string;
  };
  defaultCategories: string[];
  /** Palabras en el nombre del producto que sugieren su categoría. */
  categoryHints: { category: string; keywords: string[] }[];
}

export const BUSINESS_TYPES: Record<BusinessTypeId, BusinessTypeConfig> = {
  repuestos: {
    id: 'repuestos',
    label: 'Repuestos y Taller',
    description: 'Piezas de vehículos con mecánicos, compatibilidad por modelo, placa y cotizaciones.',
    icon: Car,
    features: ['mechanics', 'vehicleCompatibility', 'quotes'],
    labels: {
      product: 'Repuesto',
      productExample: 'Pastillas de Freno Cerámicas',
      wholesalePrice: 'Mayorista / Talleres',
    },
    defaultCategories: ['Frenos', 'Suspensión y Dirección', 'Motor', 'Eléctrico', 'Líquidos y Lubricantes', 'Accesorios', 'Gomas', 'Tubos'],
    categoryHints: [
      { category: 'Frenos', keywords: ['pastilla', 'disco', 'balata', 'freno'] },
      { category: 'Suspensión y Dirección', keywords: ['amortiguador', 'rotula', 'buje'] },
      { category: 'Motor', keywords: ['bujia', 'piston', 'correa', 'valvula'] },
      { category: 'Líquidos y Lubricantes', keywords: ['aceite', 'refrigerante', 'anticongelante'] },
      { category: 'Eléctrico', keywords: ['foco', 'bateria', 'alternador', 'sensor'] },
    ],
  },
  celulares: {
    id: 'celulares',
    label: 'Tienda de Celulares y Servicio Técnico',
    description: 'Venta de celulares y accesorios con IMEI, garantía, órdenes de reparación y cotizaciones.',
    icon: Smartphone,
    features: ['cellphoneRepairs', 'imeiWarranty', 'quotes'],
    labels: {
      product: 'Artículo',
      productExample: 'Cargador USB-C 20W',
      wholesalePrice: 'Mayorista / Revendedores',
    },
    defaultCategories: ['Celulares', 'Pantallas y Repuestos', 'Baterías', 'Cargadores y Cables', 'Fundas y Protectores', 'Audífonos', 'Accesorios', 'Servicio Técnico'],
    categoryHints: [
      { category: 'Celulares', keywords: ['iphone', 'galaxy', 'redmi', 'xiaomi', 'motorola', 'celular', 'telefono'] },
      { category: 'Pantallas y Repuestos', keywords: ['pantalla', 'display', 'lcd', 'oled', 'tapa', 'flex', 'pin de carga'] },
      { category: 'Baterías', keywords: ['bateria', 'battery'] },
      { category: 'Cargadores y Cables', keywords: ['cargador', 'cable', 'adaptador', 'usb'] },
      { category: 'Fundas y Protectores', keywords: ['funda', 'case', 'cover', 'protector', 'mica', 'cristal templado'] },
      { category: 'Audífonos', keywords: ['audifono', 'airpods', 'auricular', 'bocina'] },
    ],
  },
  farmacia: {
    id: 'farmacia',
    label: 'Farmacia',
    description: 'Medicamentos con control de vencimiento, lote, principio activo y receta médica.',
    icon: Pill,
    features: ['expirationBatch', 'pharmacyRx'],
    labels: {
      product: 'Producto',
      productExample: 'Acetaminofén 500 mg',
      wholesalePrice: 'Mayorista',
    },
    defaultCategories: ['Medicamentos', 'Vitaminas', 'Cuidado Personal', 'Bebés', 'Primeros Auxilios', 'Otros'],
    categoryHints: [
      { category: 'Vitaminas', keywords: ['vitamina', 'suplemento', 'omega'] },
      { category: 'Bebés', keywords: ['pañal', 'bebe', 'formula'] },
      { category: 'Primeros Auxilios', keywords: ['venda', 'gasa', 'alcohol', 'curita'] },
    ],
  },
  ropa: {
    id: 'ropa',
    label: 'Tienda de Ropa y Calzado',
    description: 'Prendas y calzado con control por talla, color, marca y cotizaciones.',
    icon: Shirt,
    features: ['apparelVariants', 'quotes'],
    labels: {
      product: 'Prenda',
      productExample: 'Camisa de Algodón Azul',
      wholesalePrice: 'Mayorista',
    },
    defaultCategories: ['Damas', 'Caballeros', 'Niños', 'Calzado', 'Accesorios'],
    categoryHints: [
      { category: 'Calzado', keywords: ['zapato', 'tenis', 'sandalia', 'bota'] },
      { category: 'Accesorios', keywords: ['correa', 'gorra', 'cartera', 'bolso'] },
    ],
  },
  colmado: {
    id: 'colmado',
    label: 'Colmado y Minimarket',
    description: 'Alimentos y bebidas con venta fraccionada por peso, vencimiento y delivery.',
    icon: ShoppingBasket,
    features: ['fractionalUnits', 'expirationBatch', 'delivery'],
    labels: {
      product: 'Producto',
      productExample: 'Arroz Selecto 5 lb',
      wholesalePrice: 'Mayorista',
    },
    defaultCategories: ['Abarrotes', 'Bebidas', 'Lácteos', 'Embutidos', 'Limpieza', 'Otros'],
    categoryHints: [
      { category: 'Bebidas', keywords: ['refresco', 'jugo', 'agua', 'cerveza', 'malta'] },
      { category: 'Lácteos', keywords: ['leche', 'queso', 'yogurt', 'mantequilla'] },
      { category: 'Embutidos', keywords: ['salami', 'jamon', 'salchicha', 'longaniza'] },
      { category: 'Limpieza', keywords: ['jabon', 'detergente', 'cloro', 'suavizante'] },
    ],
  },
  ferreteria: {
    id: 'ferreteria',
    label: 'Ferretería y Materiales',
    description: 'Herramientas, plomería y construcción con venta por metro/peso, flete y cotizaciones.',
    icon: Hammer,
    features: ['fractionalUnits', 'delivery', 'quotes'],
    labels: {
      product: 'Material',
      productExample: 'Cemento Gris 42.5 kg',
      wholesalePrice: 'Contratistas / Mayorista',
    },
    defaultCategories: ['Herramientas', 'Plomería', 'Electricidad', 'Pinturas', 'Tornillería', 'Construcción', 'Cerrajería', 'Otros'],
    categoryHints: [
      { category: 'Plomería', keywords: ['tubo', 'pvc', 'llave', 'codo', 'valvula', 'grifo'] },
      { category: 'Electricidad', keywords: ['cable', 'breaker', 'tomacorriente', 'bombillo', 'interruptor'] },
      { category: 'Pinturas', keywords: ['pintura', 'brocha', 'rodillo', 'thinner', 'esmalte'] },
      { category: 'Tornillería', keywords: ['tornillo', 'clavo', 'tuerca', 'arandela', 'perno'] },
      { category: 'Construcción', keywords: ['cemento', 'varilla', 'block', 'arena', 'grava'] },
    ],
  },
  general: {
    id: 'general',
    label: 'Comercio General',
    description: 'Librerías, distribuidoras y otros comercios con unidades de medida y cotizaciones.',
    icon: Store,
    features: ['fractionalUnits', 'quotes'],
    labels: {
      product: 'Producto',
      productExample: 'Nombre del producto',
      wholesalePrice: 'Mayorista',
    },
    defaultCategories: ['General', 'Otros'],
    categoryHints: [],
  },
};

export const BUSINESS_TYPE_LIST = Object.values(BUSINESS_TYPES);

export const isBusinessTypeId = (value: unknown): value is BusinessTypeId =>
  BUSINESS_TYPE_LIST.some(type => type.id === value);

/** Repuestos conserva la clave original para no perder las categorías de quienes ya la usan. */
export const getCategoriesStorageKey = (id: BusinessTypeId) =>
  id === 'repuestos' ? 'inventoryCategories' : `inventoryCategories_${id}`;

export const predictCategory = (config: BusinessTypeConfig, productName: string, fallback: string) => {
  const name = productName.toLowerCase();
  const hint = config.categoryHints.find(({ keywords }) => keywords.some(keyword => name.includes(keyword)));
  return hint?.category ?? fallback;
};
