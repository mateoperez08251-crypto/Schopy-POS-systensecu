import { normalizeString } from './searchEngine';

const normalize = (value: unknown) => normalizeString(String(value ?? ''));

export const sortSuppliers = <T extends { name?: string }>(suppliers: T[]): T[] =>
  [...suppliers].sort((a, b) =>
    (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base', numeric: true })
  );

/**
 * Unifica los proveedores registrados con cualquier proveedor asignado directamente
 * en productos del inventario (evitando duplicados y excluyendo "Sin Proveedor").
 */
export const mergeSuppliersWithInventory = (suppliers: any[], inventory: any[] = []): any[] => {
  const byNorm = new Map<string, any>();

  (suppliers || []).forEach((sup) => {
    const cleanName = String(sup?.name || '').trim();
    const key = normalize(cleanName);
    if (!key) return;
    byNorm.set(key, sup);
  });

  (inventory || []).forEach((product) => {
    const cleanName = String(product?.supplier || '').trim();
    const key = normalize(cleanName);
    if (!key || key === 'sin proveedor' || key === 'ninguno' || key === 'n/a') return;
    if (!byNorm.has(key)) {
      byNorm.set(key, {
        id: `inv-sup-${key}`,
        name: cleanName,
        rnc: '',
        contact: '',
        phone: '',
        email: '',
        category: String(product?.category || 'General').trim() || 'General',
        status: 'Activo',
        pendingBalance: 0,
        isFromInventory: true,
      });
    }
  });

  return sortSuppliers([...byNorm.values()]);
};

/** Filtra sin distinguir tildes ni mayúsculas y conserva el orden recibido. */
export const filterSuppliers = <T extends Record<string, any>>(suppliers: T[], term: string): T[] => {
  const query = normalize(term.trim());
  if (!query) return suppliers;
  return suppliers.filter(supplier =>
    [supplier.name, supplier.contact, supplier.rnc, supplier.phone].some(field => normalize(field).includes(query))
  );
};
