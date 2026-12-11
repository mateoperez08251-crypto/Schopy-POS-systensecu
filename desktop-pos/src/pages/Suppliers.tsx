import React, { useDeferredValue, useMemo, useState, useEffect } from 'react';
import { Search, Plus, Filter, Edit, Building2, Mail, Phone, MapPin, Truck, FileText, Trash2, PackageSearch, AlertTriangle, X, ArrowUpDown } from 'lucide-react';
import SupplierFormModal from '../components/suppliers/SupplierFormModal';
import { store } from '../services/store';
import { useAuth } from '../context/AuthContext';
import { filterSuppliers } from '../utils/suppliers';
import { normalizeString } from '../utils/searchEngine';

interface SuppliersProps {
  suppliers: any[];
  setSuppliers: (sups: any[]) => void;
  inventory?: any[];
  onOpenRestockForSupplier?: (supplierName: string) => void;
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}

const Suppliers: React.FC<SuppliersProps> = ({
  suppliers,
  inventory = [],
  onOpenRestockForSupplier,
  showToast,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<any>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'Activo' | 'Inactivo'>('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [onlyWithDebt, setOnlyWithDebt] = useState(false);
  const [onlyLowStock, setOnlyLowStock] = useState(false);
  const [sortBy, setSortBy] = useState<'name-asc' | 'name-desc' | 'debt-desc' | 'low-desc'>('name-asc');
  const { userData, companyId } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const currency = userData?.currency || '$';

  // Tecla ESC limpia búsqueda o cierra filtros
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isModalOpen) return;
      if (e.key === 'Escape') {
        if (showFilters) {
          e.preventDefault();
          setShowFilters(false);
        } else if (searchTerm.trim() !== '') {
          e.preventDefault();
          setSearchTerm('');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isModalOpen, showFilters, searchTerm]);

  // Mapa de productos y alertas de stock bajo por proveedor normalizado
  const stockStatsBySupplier = useMemo(() => {
    const map = new Map<string, { total: number; low: number; out: number }>();
    inventory.forEach((p) => {
      const key = normalizeString(String(p?.supplier || ''));
      if (!key) return;
      const entry = map.get(key) || { total: 0, low: 0, out: 0 };
      entry.total += 1;
      const s = Number(p?.stock) || 0;
      const m = Number(p?.minStock) || 0;
      if (s <= 0) {
        entry.out += 1;
        entry.low += 1;
      } else if (s <= m) {
        entry.low += 1;
      }
      map.set(key, entry);
    });
    return map;
  }, [inventory]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    suppliers.forEach((s) => {
      const cat = String(s?.category || '').trim();
      if (cat) set.add(cat);
    });
    return [...set].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  }, [suppliers]);

  const activeFiltersCount =
    (statusFilter !== 'all' ? 1 : 0) +
    (categoryFilter ? 1 : 0) +
    (onlyWithDebt ? 1 : 0) +
    (onlyLowStock ? 1 : 0);

  const clearAdvancedFilters = () => {
    setStatusFilter('all');
    setCategoryFilter('');
    setOnlyWithDebt(false);
    setOnlyLowStock(false);
    setSortBy('name-asc');
  };

  const handleAddSupplier = async (data: any) => {
    try {
      if (editingSupplier && editingSupplier.id && !editingSupplier.isFromInventory) {
        await store.suppliers.update(editingSupplier.id, data);
        if (showToast) showToast('Proveedor actualizado exitosamente', 'success');
      } else {
        const newSupplier = {
          name: data.name,
          rnc: data.rnc,
          contact: data.contact,
          phone: data.phone,
          email: data.email,
          category: data.category,
          status: 'Activo',
          pendingBalance: 0
        };
        await store.suppliers.create(effectiveCompanyId, newSupplier);
        if (showToast) {
          showToast(
            editingSupplier?.isFromInventory
              ? 'Ficha de proveedor guardada en el directorio'
              : 'Proveedor agregado exitosamente',
            'success'
          );
        }
      }
      setIsModalOpen(false);
      setEditingSupplier(null);
    } catch (error) {
      console.error(error);
      if (showToast) showToast('Error al guardar el proveedor', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    if (window.confirm('¿Estás seguro de que deseas eliminar este proveedor?')) {
      try {
        await store.suppliers.remove(id);
        if (showToast) showToast('Proveedor eliminado exitosamente', 'success');
      } catch (error) {
        console.error(error);
        if (showToast) showToast('Error al eliminar el proveedor', 'error');
      }
    }
  };

  const filteredSuppliers = useMemo(() => {
    let list = filterSuppliers(suppliers, deferredSearchTerm);
    if (statusFilter !== 'all') {
      list = list.filter((s) => (s.status || 'Activo') === statusFilter);
    }
    if (categoryFilter) {
      list = list.filter((s) => String(s.category || '').trim() === categoryFilter);
    }
    if (onlyWithDebt) {
      list = list.filter((s) => (Number(s.pendingBalance) || 0) > 0);
    }
    if (onlyLowStock) {
      list = list.filter((s) => {
        const st = stockStatsBySupplier.get(normalizeString(String(s.name || '')));
        return (st?.low || 0) > 0;
      });
    }

    return [...list].sort((a, b) => {
      if (sortBy === 'name-desc') {
        return String(b.name || '').localeCompare(String(a.name || ''), 'es', { sensitivity: 'base', numeric: true });
      }
      if (sortBy === 'debt-desc') {
        return (Number(b.pendingBalance) || 0) - (Number(a.pendingBalance) || 0);
      }
      if (sortBy === 'low-desc') {
        const la = stockStatsBySupplier.get(normalizeString(String(a.name || '')))?.low || 0;
        const lb = stockStatsBySupplier.get(normalizeString(String(b.name || '')))?.low || 0;
        return lb - la || String(a.name || '').localeCompare(String(b.name || ''), 'es', { sensitivity: 'base' });
      }
      return String(a.name || '').localeCompare(String(b.name || ''), 'es', { sensitivity: 'base', numeric: true });
    });
  }, [suppliers, deferredSearchTerm, statusFilter, categoryFilter, onlyWithDebt, onlyLowStock, sortBy, stockStatsBySupplier]);

  return (
    <div style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto', width: '100%' }}>
      <div className="flex-between" style={{ marginBottom: '24px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <Truck size={28} color="var(--accent-primary)" /> Directorio de Proveedores
          </h1>
          <p style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>Administra tus proveedores, consulta por nombre o RNC y planifica compras</p>
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {onOpenRestockForSupplier && (
            <button
              className="btn btn-outline"
              style={{ display: 'flex', alignItems: 'center', gap: '8px', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)', fontWeight: 700 }}
              onClick={() => onOpenRestockForSupplier('')}
            >
              <PackageSearch size={18} /> Planificador de Pedidos
            </button>
          )}
          <button 
            className="btn btn-primary" 
            style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
            onClick={() => {
              setEditingSupplier(null);
              setIsModalOpen(true);
            }}
          >
            <Plus size={18} /> Nuevo Proveedor
          </button>
        </div>
      </div>

      <div style={{ marginBottom: showFilters ? '12px' : '24px', display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ position: 'relative', flex: '1 1 320px' }}>
          <div style={{ 
            position: 'absolute', left: 0, top: 0, bottom: 0, width: '48px', 
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'transparent', borderTopLeftRadius: '12px', borderBottomLeftRadius: '12px'
          }}>
            <Search size={20} color="var(--text-muted)" />
          </div>
          <input 
            type="text" 
            placeholder="Buscar por nombre, RNC, contacto o teléfono..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ 
              width: '100%', padding: '16px 46px 16px 48px', 
              fontSize: '1rem', color: 'var(--text-primary)', 
              background: 'var(--bg-card)', 
              border: '1px solid var(--border-light)', 
              borderRadius: '12px',
              outline: 'none',
              boxShadow: searchTerm ? '0 0 0 2px var(--accent-primary)' : '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
              transition: 'all 0.2s ease'
            }}
            onFocus={(e) => e.target.style.boxShadow = '0 0 0 2px var(--accent-primary)'}
            onBlur={(e) => e.target.style.boxShadow = searchTerm ? '0 0 0 2px var(--accent-primary)' : 'var(--shadow-sm)'}
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              title="Limpiar búsqueda (ESC)"
              style={{
                position: 'absolute',
                right: '14px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'var(--bg-app)',
                border: '1px solid var(--border-medium)',
                borderRadius: '6px',
                padding: '4px 7px',
                fontSize: '0.74rem',
                fontWeight: 700,
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px',
              }}
            >
              <X size={13} /> ESC
            </button>
          )}
        </div>
        
        <button 
          type="button"
          onClick={() => setShowFilters((v) => !v)}
          style={{ 
            display: 'flex', alignItems: 'center', gap: '8px', 
            padding: '0 20px', height: '54px',
            background: showFilters || activeFiltersCount > 0 ? 'var(--accent-primary-light)' : 'var(--bg-card)',
            border: `1px solid ${showFilters || activeFiltersCount > 0 ? 'var(--accent-primary)' : 'var(--border-light)'}`, 
            borderRadius: '12px',
            color: showFilters || activeFiltersCount > 0 ? 'var(--accent-primary)' : 'var(--text-primary)',
            fontWeight: 700, cursor: 'pointer', transition: 'all 0.2s ease',
            boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.08)'
          }}
        >
          <Filter size={18} /> Filtros Avanzados
          {activeFiltersCount > 0 && (
            <span style={{ background: 'var(--accent-primary)', color: '#fff', borderRadius: '999px', padding: '1px 7px', fontSize: '0.74rem', fontWeight: 800 }}>
              {activeFiltersCount}
            </span>
          )}
        </button>
      </div>

      {/* Panel de Filtros Avanzados */}
      {showFilters && (
        <div className="card" style={{ padding: '16px 20px', marginBottom: '22px', display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', fontSize: '0.84rem', fontWeight: 600 }}
            >
              <option value="all">Estado: Todos</option>
              <option value="Activo">Solo Activos</option>
              <option value="Inactivo">Solo Inactivos</option>
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              style={{ padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', fontSize: '0.84rem', fontWeight: 600 }}
            >
              <option value="">Categoría: Todas</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)' }}>
              <ArrowUpDown size={14} color="var(--accent-primary)" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: '0.84rem', fontWeight: 600, outline: 'none' }}
              >
                <option value="name-asc">Nombre (A-Z)</option>
                <option value="name-desc">Nombre (Z-A)</option>
                <option value="low-desc">Más productos en stock bajo</option>
                <option value="debt-desc">Mayor deuda pendiente</option>
              </select>
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer' }}>
              <input type="checkbox" checked={onlyLowStock} onChange={(e) => setOnlyLowStock(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
              Con stock bajo
            </label>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer' }}>
              <input type="checkbox" checked={onlyWithDebt} onChange={(e) => setOnlyWithDebt(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
              Con deuda pendiente
            </label>
          </div>

          <button type="button" onClick={clearAdvancedFilters} style={{ background: 'none', border: 'none', color: 'var(--accent-primary)', fontWeight: 700, fontSize: '0.82rem', cursor: 'pointer' }}>
            Limpiar filtros
          </button>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '20px' }}>
        {filteredSuppliers.length === 0 && (() => {
          const unassignedCount = inventory.filter((p) => !String(p?.supplier || '').trim()).length;
          return (
            <div style={{ gridColumn: '1 / -1', padding: '40px 24px', textAlign: 'center', color: 'var(--text-secondary)', border: '1px solid var(--border-light)', borderRadius: '12px', background: 'var(--bg-card)' }}>
              <p style={{ margin: '0 0 8px 0', fontWeight: 700, color: 'var(--text-primary)' }}>
                {searchTerm || activeFiltersCount > 0 ? 'No se encontraron proveedores con esos filtros.' : 'Aún no hay proveedores registrados.'}
              </p>
              {!searchTerm && activeFiltersCount === 0 && unassignedCount > 0 && (
                <p style={{ margin: '0 0 16px 0', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                  Tienes {unassignedCount} {unassignedCount === 1 ? 'producto' : 'productos'} en inventario sin proveedor asignado. Crea tus proveedores aquí o asígnalos al editar cada artículo.
                </p>
              )}
              {!searchTerm && activeFiltersCount === 0 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setEditingSupplier(null);
                    setIsModalOpen(true);
                  }}
                >
                  <Plus size={16} /> Registrar primer proveedor
                </button>
              )}
            </div>
          );
        })()}
        {filteredSuppliers.map(supplier => {
          const st = stockStatsBySupplier.get(normalizeString(String(supplier.name || ''))) || { total: 0, low: 0, out: 0 };
          const pendingBal = Number(supplier.pendingBalance) || 0;
          return (
          <div key={supplier.id} className="card" style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div className="flex-between" style={{ alignItems: 'flex-start' }}>
              <div style={{ display: 'flex', gap: '12px' }}>
                <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: 'var(--bg-app)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                  <Building2 size={22} color="var(--accent-primary)" />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)' }}>{supplier.name}</h3>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 600, color: supplier.isFromInventory ? 'var(--accent-warning)' : supplier.status === 'Activo' ? 'var(--accent-success)' : 'var(--text-muted)', background: 'var(--bg-app)', padding: '2px 8px', borderRadius: '6px', display: 'inline-block' }}>
                      {supplier.isFromInventory ? 'Detectado en inventario' : (supplier.status || 'Activo')}
                    </span>
                    {supplier.rnc && (
                      <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)', background: 'var(--bg-app)', padding: '2px 8px', borderRadius: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <FileText size={10} /> RNC: {supplier.rnc}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button 
                  onClick={() => {
                    setEditingSupplier(supplier);
                    setIsModalOpen(true);
                  }}
                  title={supplier.isFromInventory ? 'Completar ficha del proveedor' : 'Editar proveedor'}
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: supplier.isFromInventory ? 'var(--accent-primary)' : 'var(--text-muted)' }}
                >
                  <Edit size={18} />
                </button>
                {userData?.role === 'admin' && !supplier.isFromInventory && (
                  <button 
                    onClick={() => handleDelete(supplier.id)}
                    title="Eliminar proveedor"
                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--accent-danger)' }}
                  >
                    <Trash2 size={18} />
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div style={{ width: '20px' }}><Mail size={14} /></div>
                <span>{supplier.email || '—'}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div style={{ width: '20px' }}><Phone size={14} /></div>
                <span>{supplier.phone || '—'}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div style={{ width: '20px' }}><MapPin size={14} /></div>
                <span>Contacto: {supplier.contact || '—'}</span>
              </div>
            </div>

            <div style={{ marginTop: 'auto', paddingTop: '14px', borderTop: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Deuda Pendiente</p>
                  <p style={{ fontSize: '1.1rem', fontWeight: 700, color: pendingBal > 0 ? 'var(--accent-danger)' : 'var(--text-primary)' }}>
                    {currency}{pendingBal.toLocaleString()}
                  </p>
                </div>
                <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--accent-primary)', background: 'var(--bg-app)', padding: '4px 10px', borderRadius: '6px' }}>
                  {supplier.category || 'General'}
                </span>
              </div>

              {onOpenRestockForSupplier && (
                <button
                  type="button"
                  onClick={() => onOpenRestockForSupplier(supplier.name)}
                  className="btn btn-outline"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '7px',
                    borderColor: st.low > 0 ? 'var(--accent-danger)' : 'var(--border-medium)',
                    color: st.low > 0 ? 'var(--accent-danger)' : 'var(--text-primary)',
                    background: st.low > 0 ? 'rgba(239, 68, 68, 0.06)' : 'var(--bg-app)',
                  }}
                >
                  {st.low > 0 ? <AlertTriangle size={15} /> : <PackageSearch size={15} />}
                  {st.low > 0
                    ? `Pedir Mercancía (${st.low} en stock bajo)`
                    : `Planificar Pedido (${st.total} prod.)`}
                </button>
              )}
            </div>
          </div>
          );
        })}
      </div>

      <SupplierFormModal 
        isOpen={isModalOpen} 
        onClose={() => {
          setIsModalOpen(false);
          setEditingSupplier(null);
        }} 
        onSubmit={handleAddSupplier}
        initialData={editingSupplier}
      />
    </div>
  );
};

export default Suppliers;
