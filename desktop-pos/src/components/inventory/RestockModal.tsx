import React, { useDeferredValue, useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  PackageSearch,
  X,
  ShoppingCart,
  ArrowRight,
  Search,
  FileSpreadsheet,
  Copy,
  Check,
  Phone,
  FileText,
  User,
  FolderOpen,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { normalizeString } from '../../utils/searchEngine';
import { revealFileInExplorer } from '../../services/diskStorage';

interface RestockModalProps {
  isOpen: boolean;
  onClose: () => void;
  inventory: any[];
  suppliers: any[];
  initialSearch?: string;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type FilterMode = 'low' | 'out' | 'all';

const norm = (v: unknown) => normalizeString(String(v ?? ''));
const ES_COLLATOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

const RestockModal: React.FC<RestockModalProps> = ({
  isOpen,
  onClose,
  inventory,
  suppliers,
  initialSearch = '',
  showToast,
}) => {
  const navigate = useNavigate();
  const { userData } = useAuth();
  const currency = userData?.currency || '$';
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [filterMode, setFilterMode] = useState<FilterMode>('low');
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [excludedIds, setExcludedIds] = useState<Record<string, boolean>>({});
  const [copiedSupplier, setCopiedSupplier] = useState<string | null>(null);
  const [exportingSupplier, setExportingSupplier] = useState<string | null>(null);
  const [lastSavedExcelPath, setLastSavedExcelPath] = useState<string | null>(null);

  // Al abrir el modal, aplicar búsqueda inicial si se abrió desde un proveedor específico
  useEffect(() => {
    if (!isOpen) return;
    setSearchTerm(initialSearch || '');
    setFilterMode(initialSearch ? 'all' : 'low');
    setLastSavedExcelPath(null);
    setTimeout(() => {
      searchInputRef.current?.focus();
    }, 60);
  }, [isOpen, initialSearch]);

  // Tecla ESC segura: primero limpia búsqueda; segundo ESC cierra el modal
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (searchTerm.trim() !== '') {
          setSearchTerm('');
          searchInputRef.current?.focus();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, searchTerm, onClose]);

  const getMinStock = (product: any) => {
    const raw = product?.minStock;
    if (raw === '' || raw === null || raw === undefined) return 1;
    return Math.max(0, Number(raw) || 0);
  };

  const getSuggestedQuantity = (product: any) => {
    const stock = Math.max(0, Number(product.stock) || 0);
    const minStock = getMinStock(product);
    if (stock <= 0) return Math.max(minStock, 1);
    if (minStock > 0 && stock < minStock) return Math.max(1, Math.round(minStock - stock));
    return Math.max(minStock, 1);
  };

  const getQuantity = (product: any) => {
    if (quantities[product.id] !== undefined) return quantities[product.id];
    return getSuggestedQuantity(product);
  };

  const isIncluded = (product: any) => {
    if (excludedIds[product.id] !== undefined) return !excludedIds[product.id];
    // En modo "all", por defecto marcar solo agotados o los que están estrictamente bajo su stock mínimo
    if (filterMode === 'all') {
      const stock = Math.max(0, Number(product.stock) || 0);
      const minStock = getMinStock(product);
      return stock <= 0 || (minStock > 0 && stock < minStock);
    }
    return true;
  };

  const toggleItem = (product: any) => {
    const currentlyIncluded = isIncluded(product);
    setExcludedIds((prev) => ({ ...prev, [product.id]: currentlyIncluded }));
  };

  const setGroupSelection = (items: any[], selectAll: boolean) => {
    setExcludedIds((prev) => {
      const next = { ...prev };
      items.forEach((it) => {
        next[it.id] = !selectAll;
      });
      return next;
    });
  };

  // Agrupar productos por proveedor (enlazando ficha completa con RNC, contacto, teléfono)
  const supplierGroups = useMemo(() => {
    if (!isOpen) return [];
    const groupsMap = new Map<string, { supplier: any; items: any[]; lowCount: number; outCount: number }>();

    // Registrar mapa de proveedores por nombre normalizado
    const supplierByNormName = new Map<string, any>();
    suppliers.forEach((sup) => {
      const key = norm(sup.name);
      if (key) supplierByNormName.set(key, sup);
    });

    const ensureGroup = (supName: string) => {
      const cleanName = supName.trim() || 'Sin Proveedor';
      const normKey = norm(cleanName) || 'sin-proveedor';
      let existing = groupsMap.get(normKey);
      if (!existing) {
        const matched = supplierByNormName.get(normKey) || { name: cleanName };
        existing = { supplier: matched, items: [], lowCount: 0, outCount: 0 };
        groupsMap.set(normKey, existing);
      }
      return existing;
    };

    // En modo "all", incluir todos los proveedores registrados para poder buscar cualquiera por Nombre o RNC
    if (filterMode === 'all') {
      suppliers.forEach((sup) => {
        if (sup?.name) ensureGroup(sup.name);
      });
    }

    inventory.forEach((product) => {
      const stock = Math.max(0, Number(product.stock) || 0);
      const minStock = getMinStock(product);
      const isOut = stock <= 0;
      const isLow = isOut || (minStock > 0 && stock < minStock);

      if (filterMode === 'out' && !isOut) return;
      if (filterMode === 'low' && !isLow) return;

      const supName = String(product.supplier || '').trim() || 'Sin Proveedor';
      const group = ensureGroup(supName);
      group.items.push(product);
      if (isOut) group.outCount += 1;
      if (isLow) group.lowCount += 1;
    });

    const query = norm(deferredSearchTerm.trim());
    let list = [...groupsMap.values()].map((g) => ({
      ...g,
      items: [...g.items].sort((a, b) => ES_COLLATOR.compare(String(a.name || ''), String(b.name || ''))),
    }));

    if (query) {
      list = list
        .map((group) => {
          const sup = group.supplier;
          const supplierMatches = [sup.name, sup.rnc, sup.contact, sup.phone, sup.email, sup.category].some((field) =>
            norm(field).includes(query)
          );
          if (supplierMatches) {
            return group;
          }
          // Si no coincide el proveedor, filtrar por productos cuyo nombre o código coincidan
          const matchingItems = group.items.filter((it) =>
            [it.name, it.code, it.referenceCode].some((field) => norm(field).includes(query))
          );
          if (matchingItems.length > 0) {
            return { ...group, items: matchingItems };
          }
          return null;
        })
        .filter(Boolean) as typeof list;
    }

    return list.sort((a, b) => ES_COLLATOR.compare(String(a.supplier.name || ''), String(b.supplier.name || '')));
  }, [isOpen, inventory, suppliers, filterMode, deferredSearchTerm]);

  // Resumen global de los proveedores visibles
  const globalTotals = useMemo(() => {
    let selectedItems = 0;
    let totalUnits = 0;
    let totalCost = 0;
    supplierGroups.forEach((g) => {
      g.items.forEach((it) => {
        if (!isIncluded(it)) return;
        const qty = getQuantity(it);
        if (qty <= 0) return;
        selectedItems += 1;
        totalUnits += qty;
        totalCost += qty * (Number(it.costPrice) || 0);
      });
    });
    return { providers: supplierGroups.length, selectedItems, totalUnits, totalCost };
  }, [supplierGroups, quantities, excludedIds, filterMode]);

  const getSelectedItemsForGroup = (group: { supplier: any; items: any[] }) =>
    group.items
      .filter((item) => isIncluded(item))
      .map((item) => ({
        ...item,
        orderQuantity: getQuantity(item),
      }))
      .filter((item) => item.orderQuantity > 0);

  const handleGenerateOrder = (group: { supplier: any; items: any[] }) => {
    const itemsToOrder = getSelectedItemsForGroup(group);
    if (itemsToOrder.length === 0) {
      if (showToast) showToast('Marca al menos un producto con cantidad mayor a 0.', 'error');
      else alert('Debes seleccionar al menos un producto con cantidad mayor a 0.');
      return;
    }
    onClose();
    navigate('/receivings/new', { state: { supplier: group.supplier, itemsToOrder } });
  };

  const handleExportSupplierExcel = async (group: { supplier: any; items: any[] }) => {
    const itemsToOrder = getSelectedItemsForGroup(group);
    if (itemsToOrder.length === 0) {
      if (showToast) showToast('Selecciona al menos un producto con cantidad mayor a 0 para exportar.', 'error');
      return;
    }
    setExportingSupplier(group.supplier.name);
    try {
      const { exportSupplierOrderExcel } = await import('../../utils/excelExportPro');
      const res = await exportSupplierOrderExcel(
        {
          name: group.supplier.name,
          rnc: group.supplier.rnc,
          contact: group.supplier.contact,
          phone: group.supplier.phone,
        },
        itemsToOrder,
        {
          companyName: userData?.companyName,
          taxId: userData?.taxId,
          currency,
          generatedBy: userData?.name,
        }
      );
      setLastSavedExcelPath(res.savedPath);
      if (showToast) {
        showToast(`Orden Excel generada: ${res.fileName}`, 'success');
      }
    } catch (err) {
      console.error('Error exportando orden de compra:', err);
      if (showToast) showToast('No se pudo exportar la orden a Excel.', 'error');
    } finally {
      setExportingSupplier(null);
    }
  };

  const handleCopyWhatsApp = async (group: { supplier: any; items: any[] }) => {
    const itemsToOrder = getSelectedItemsForGroup(group);
    if (itemsToOrder.length === 0) {
      if (showToast) showToast('Selecciona al menos un producto para copiar el pedido.', 'error');
      return;
    }
    const totalUnits = itemsToOrder.reduce((sum, i) => sum + i.orderQuantity, 0);
    const lines = [
      `*PEDIDO DE MERCANCÍA* — ${userData?.companyName || 'Schopy POS'}`,
      `Proveedor: ${group.supplier.name}${group.supplier.rnc ? ` (RNC: ${group.supplier.rnc})` : ''}`,
      `Fecha: ${new Date().toLocaleDateString('es-DO')}`,
      `────────────────────`,
      ...itemsToOrder.map(
        (it, i) =>
          `${i + 1}. *${it.name}*${it.code ? ` [Cód: ${it.code}]` : ''} — Cant: *${it.orderQuantity}*`
      ),
      `────────────────────`,
      `Total: ${itemsToOrder.length} producto(s) · ${totalUnits} unidad(es)`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedSupplier(group.supplier.name);
      if (showToast) showToast(`Pedido de ${group.supplier.name} copiado para WhatsApp.`, 'success');
      setTimeout(() => setCopiedSupplier(null), 2500);
    } catch {
      if (showToast) showToast('No se pudo copiar al portapapeles.', 'error');
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      className="checkout-modal-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.65)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 99999,
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '980px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: '1.22rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <PackageSearch size={23} color="var(--accent-primary)" /> Planificador de Compras
            </h2>
            <p style={{ margin: '3px 0 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              Consulta proveedores por nombre o RNC y prepara órdenes de reposición
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'var(--bg-card)',
              border: '1px solid var(--border-medium)',
              borderRadius: '8px',
              padding: '8px',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
            }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Buscador por Nombre / RNC + Filtros de stock + Resumen */}
        <div
          style={{
            padding: '14px 24px',
            borderBottom: '1px solid var(--border-light)',
            background: 'var(--bg-card)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
            {/* Search by Supplier Name / RNC / Product */}
            <div
              style={{
                flex: '1 1 300px',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                background: 'var(--bg-app)',
                padding: '9px 14px',
                borderRadius: '10px',
                border: '1px solid var(--border-medium)',
              }}
            >
              <Search size={17} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
              <input
                ref={searchInputRef}
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar proveedor (nombre o RNC) o producto..."
                style={{
                  flex: 1,
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-primary)',
                  outline: 'none',
                  fontSize: '0.9rem',
                }}
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    searchInputRef.current?.focus();
                  }}
                  style={{
                    background: 'var(--bg-card)',
                    border: '1px solid var(--border-medium)',
                    borderRadius: '6px',
                    padding: '2px 6px',
                    fontSize: '0.72rem',
                    fontWeight: 700,
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '3px',
                  }}
                >
                  <X size={12} /> ESC
                </button>
              )}
            </div>

            {/* Filter Pills */}
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              {[
                { id: 'low' as const, label: 'Stock Bajo / Agotados' },
                { id: 'out' as const, label: 'Solo Agotados (0)' },
                { id: 'all' as const, label: 'Todos los Proveedores' },
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setFilterMode(pill.id)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: `1px solid ${filterMode === pill.id ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                    background: filterMode === pill.id ? 'var(--accent-primary-light)' : 'var(--bg-app)',
                    color: filterMode === pill.id ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                  }}
                >
                  {pill.label}
                </button>
              ))}
            </div>
          </div>

          {/* Barra de totales */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
              <span>Proveedores: <strong style={{ color: 'var(--text-primary)' }}>{globalTotals.providers}</strong></span>
              <span>Artículos marcados: <strong style={{ color: 'var(--text-primary)' }}>{globalTotals.selectedItems}</strong></span>
              <span>Unidades a pedir: <strong style={{ color: 'var(--accent-primary)' }}>{globalTotals.totalUnits}</strong></span>
              <span>
                Inversión estimada:{' '}
                <strong style={{ color: 'var(--accent-success)' }}>
                  {currency}{globalTotals.totalCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </strong>
              </span>
            </div>
            {lastSavedExcelPath && (
              <button
                type="button"
                onClick={() => void revealFileInExplorer(lastSavedExcelPath)}
                style={{
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--accent-success)',
                  background: 'rgba(16, 185, 129, 0.12)',
                  color: 'var(--accent-success)',
                  fontSize: '0.76rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <FolderOpen size={13} /> Abrir última orden Excel en Explorador
              </button>
            )}
          </div>
        </div>

        {/* Contenido */}
        <div style={{ padding: '20px 24px', overflowY: 'auto', flex: 1, minHeight: 0 }}>
          {supplierGroups.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '44px 20px', color: 'var(--text-muted)' }}>
              <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'var(--bg-app)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                <PackageSearch size={32} color="var(--accent-success)" />
              </div>
              <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                {searchTerm ? 'Sin coincidencias' : 'Todo bajo control'}
              </h3>
              <p style={{ maxWidth: '460px', margin: '6px auto 0' }}>
                {searchTerm
                  ? `No se encontraron proveedores (por nombre o RNC) ni productos para "${searchTerm}" con este filtro.`
                  : 'No hay productos con stock por debajo del mínimo actualmente. Cambia a "Todos los Proveedores" para crear un pedido manual.'}
              </p>
              {filterMode !== 'all' && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setFilterMode('all')}
                  style={{ marginTop: '14px' }}
                >
                  Ver todos los proveedores
                </button>
              )}
            </div>
          ) : (
            supplierGroups.map((group, index) => {
              const selectedList = getSelectedItemsForGroup(group);
              const groupUnits = selectedList.reduce((s, i) => s + i.orderQuantity, 0);
              const groupCost = selectedList.reduce((s, i) => s + i.orderQuantity * (Number(i.costPrice) || 0), 0);
              const allSelected = group.items.length > 0 && group.items.every((it) => isIncluded(it));

              return (
                <div
                  key={`${group.supplier.name}-${index}`}
                  style={{
                    border: '1px solid var(--border-medium)',
                    borderRadius: '12px',
                    overflow: 'hidden',
                    marginBottom: index === supplierGroups.length - 1 ? 0 : '20px',
                  }}
                >
                  {/* Header del Proveedor */}
                  <div
                    style={{
                      background: 'var(--bg-app)',
                      padding: '14px 20px',
                      borderBottom: '1px solid var(--border-medium)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '12px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                      <div style={{ width: '42px', height: '42px', borderRadius: '10px', background: 'var(--bg-card)', border: '1px solid var(--border-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <ShoppingCart size={20} color="var(--accent-primary)" />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                            {group.supplier.name}
                          </h3>
                          {group.supplier.rnc && (
                            <span style={{ fontSize: '0.73rem', fontWeight: 700, padding: '2px 8px', borderRadius: '999px', background: 'var(--bg-card)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <FileText size={11} /> RNC: {group.supplier.rnc}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '4px' }}>
                          {group.supplier.contact && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <User size={12} /> {group.supplier.contact}
                            </span>
                          )}
                          {group.supplier.phone && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <Phone size={12} /> {group.supplier.phone}
                            </span>
                          )}
                          <span>
                            {selectedList.length}/{group.items.length} marcados · <strong>{groupUnits} uds</strong> · Est.:{' '}
                            <strong style={{ color: 'var(--accent-success)' }}>
                              {currency}{groupCost.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </strong>
                          </span>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => void handleCopyWhatsApp(group)}
                        className="btn btn-outline"
                        disabled={selectedList.length === 0}
                        style={{ padding: '7px 11px', fontSize: '0.78rem', fontWeight: 700 }}
                        title="Copiar pedido listo para enviar por WhatsApp"
                      >
                        {copiedSupplier === group.supplier.name ? <Check size={14} color="var(--accent-success)" /> : <Copy size={14} />}
                        {copiedSupplier === group.supplier.name ? 'Copiado' : 'WhatsApp'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExportSupplierExcel(group)}
                        className="btn btn-outline"
                        disabled={selectedList.length === 0 || exportingSupplier === group.supplier.name}
                        style={{ padding: '7px 11px', fontSize: '0.78rem', fontWeight: 700, borderColor: 'var(--accent-success)', color: 'var(--accent-success)' }}
                        title="Exportar orden de compra en Excel"
                      >
                        <FileSpreadsheet size={14} />{' '}
                        {exportingSupplier === group.supplier.name ? 'Generando...' : 'Excel'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleGenerateOrder(group)}
                        className="btn btn-primary"
                        disabled={selectedList.length === 0}
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '7px 14px', fontSize: '0.82rem', fontWeight: 700 }}
                      >
                        Generar Entrada <ArrowRight size={15} />
                      </button>
                    </div>
                  </div>

                  {/* Lista de Productos */}
                  {group.items.length === 0 ? (
                    <div style={{ padding: '16px 20px', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                      Este proveedor aún no tiene productos asignados en el inventario.
                    </div>
                  ) : (
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                        <thead>
                          <tr style={{ borderBottom: '1px solid var(--border-light)', background: 'var(--bg-card)' }}>
                            <th style={{ padding: '10px 14px', width: '40px', textAlign: 'center' }}>
                              <input
                                type="checkbox"
                                checked={allSelected}
                                onChange={() => setGroupSelection(group.items, !allSelected)}
                                title={allSelected ? 'Desmarcar todos' : 'Marcar todos'}
                                style={{ width: '16px', height: '16px', accentColor: 'var(--accent-primary)', cursor: 'pointer' }}
                              />
                            </th>
                            <th style={{ padding: '10px 12px', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)' }}>PRODUCTO</th>
                            <th style={{ padding: '10px 12px', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textAlign: 'center' }}>STOCK / MÍN</th>
                            <th style={{ padding: '10px 12px', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textAlign: 'right' }}>COSTO</th>
                            <th style={{ padding: '10px 12px', fontSize: '0.76rem', fontWeight: 700, color: 'var(--accent-primary)', textAlign: 'center' }}>A PEDIR</th>
                            <th style={{ padding: '10px 16px', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)', textAlign: 'right' }}>SUBTOTAL EST.</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.items.map((item) => {
                            const checked = isIncluded(item);
                            const qty = getQuantity(item);
                            const stock = Number(item.stock) || 0;
                            const minStock = Number(item.minStock) || 0;
                            const cost = Number(item.costPrice) || 0;
                            const isOut = stock <= 0;
                            const isLow = stock <= minStock;
                            return (
                              <tr
                                key={item.id}
                                style={{
                                  borderBottom: '1px solid var(--border-light)',
                                  opacity: checked ? 1 : 0.55,
                                  background: checked ? 'transparent' : 'var(--bg-app)',
                                }}
                              >
                                <td style={{ padding: '11px 14px', textAlign: 'center' }}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleItem(item)}
                                    style={{ width: '16px', height: '16px', accentColor: 'var(--accent-primary)', cursor: 'pointer' }}
                                  />
                                </td>
                                <td style={{ padding: '11px 12px' }}>
                                  <div style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--text-primary)' }}>{item.name}</div>
                                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', display: 'flex', gap: '8px', alignItems: 'center', marginTop: '2px' }}>
                                    <span>SKU: {item.code || 'N/A'}</span>
                                    <span
                                      style={{
                                        padding: '1px 6px',
                                        borderRadius: '999px',
                                        fontSize: '0.68rem',
                                        fontWeight: 700,
                                        background: isOut
                                          ? 'rgba(239,68,68,0.14)'
                                          : isLow
                                          ? 'rgba(245,158,11,0.14)'
                                          : 'rgba(16,185,129,0.14)',
                                        color: isOut ? 'var(--accent-danger)' : isLow ? '#D97706' : 'var(--accent-success)',
                                      }}
                                    >
                                      {isOut ? 'AGOTADO' : isLow ? 'STOCK BAJO' : 'EN STOCK'}
                                    </span>
                                  </div>
                                </td>
                                <td style={{ padding: '11px 12px', textAlign: 'center' }}>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: isLow ? 'var(--accent-danger)' : 'var(--text-primary)', fontWeight: 700, fontSize: '0.86rem' }}>
                                    {isLow && <AlertTriangle size={13} />} {stock}
                                  </span>
                                  <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}> / {minStock}</span>
                                </td>
                                <td style={{ padding: '11px 12px', textAlign: 'right', fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                                  {cost > 0 ? `${currency}${cost.toFixed(2)}` : '—'}
                                </td>
                                <td style={{ padding: '11px 12px', textAlign: 'center' }}>
                                  <input
                                    type="number"
                                    min="0"
                                    value={qty}
                                    onChange={(e) => {
                                      const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                                      setQuantities((prev) => ({ ...prev, [item.id]: val }));
                                      if (val > 0 && !checked) {
                                        setExcludedIds((prev) => ({ ...prev, [item.id]: false }));
                                      }
                                    }}
                                    onWheel={(e) => e.currentTarget.blur()}
                                    style={{
                                      width: '74px',
                                      padding: '6px 8px',
                                      borderRadius: '8px',
                                      border: '1px solid var(--accent-primary)',
                                      background: 'var(--bg-app)',
                                      color: 'var(--text-primary)',
                                      outline: 'none',
                                      fontWeight: 700,
                                      textAlign: 'center',
                                    }}
                                  />
                                </td>
                                <td style={{ padding: '11px 16px', textAlign: 'right', fontWeight: 700, fontSize: '0.86rem', color: checked ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                                  {currency}{(checked ? qty * cost : 0).toFixed(2)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default RestockModal;
