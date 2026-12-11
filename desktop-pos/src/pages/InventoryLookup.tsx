import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  ScanSearch,
  X,
  ArrowUpDown,
  MapPin,
  Package,
  Truck,
  Barcode,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Plus,
  Layers,
  Calendar,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { store } from '../services/store';
import {
  findExactBarcodeMatch,
  isBarcodeLikeQuery,
  smartSearch,
} from '../utils/searchEngine';
import {
  classifyScannedPayload,
  createScanDetector,
  extractProductNameFromQr,
} from '../utils/scanDetector';

interface InventoryLookupProps {
  inventory: any[];
  suppliers?: any[];
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type LookupSortKey =
  | 'name-asc'
  | 'name-desc'
  | 'date-desc'
  | 'date-asc'
  | 'stock-asc'
  | 'stock-desc'
  | 'price-asc'
  | 'price-desc'
  | 'location-asc';

const getTimestamp = (p: any): number => {
  const raw = p?.createdAt || p?.updatedAt || p?.dateAdded || '';
  if (!raw) return 0;
  if (typeof raw === 'number') return raw;
  if (typeof raw?.toMillis === 'function') return raw.toMillis();
  if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
  const parsed = Date.parse(String(raw));
  return Number.isNaN(parsed) ? 0 : parsed;
};

const ES_COLLATOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });
const LOOKUP_SEARCH_KEYS = ['name', 'code', 'referenceCode', 'supplier', 'category', 'location'];
const LOOKUP_VISIBLE_LIMIT = 120;

const cmpName = (a: any, b: any) =>
  ES_COLLATOR.compare(String(a?.name || ''), String(b?.name || ''));

const InventoryLookup: React.FC<InventoryLookupProps> = ({ inventory, showToast }) => {
  const { userData } = useAuth();
  const navigate = useNavigate();
  const currency = userData?.currency || '$';

  const searchInputRef = useRef<HTMLInputElement>(null);
  const countInputRef = useRef<HTMLInputElement>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [stockFilter, setStockFilter] = useState<'all' | 'out' | 'low' | 'ok'>('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('');
  const [sortBy, setSortBy] = useState<LookupSortKey>('name-asc');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [countedStock, setCountedStock] = useState<string>('');
  const [isApplyingCount, setIsApplyingCount] = useState(false);
  const [notFoundBarcode, setNotFoundBarcode] = useState<string | null>(null);

  const selectedProduct = useMemo(
    () => (selectedId ? inventory.find((p) => p.id === selectedId) || null : null),
    [inventory, selectedId]
  );

  // Sincronizar el campo de conteo físico al cambiar de producto
  useEffect(() => {
    if (selectedProduct) {
      setCountedStock(String(Number(selectedProduct.stock) || 0));
    } else {
      setCountedStock('');
    }
  }, [selectedProduct?.id, selectedProduct?.stock]);

  // Autofocus al entrar al módulo
  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  // Listas dinámicas para filtros rápidos
  const categories = useMemo(() => {
    const set = new Set<string>();
    inventory.forEach((p) => {
      const cat = String(p?.category || '').trim();
      if (cat) set.add(cat);
    });
    return [...set].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  }, [inventory]);

  const supplierNames = useMemo(() => {
    const set = new Set<string>();
    inventory.forEach((p) => {
      const sup = String(p?.supplier || '').trim();
      if (sup) set.add(sup);
    });
    return [...set].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  }, [inventory]);

  // Escáner global (1D vs QR) + tecla ESC segura (listener montado una sola vez)
  const lookupScanRef = useRef<ReturnType<typeof createScanDetector> | null>(null);
  const lookupKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  lookupKeyDownRef.current = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (selectedId) {
          setSelectedId(null);
          setNotFoundBarcode(null);
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
          return;
        }
        if (searchTerm.trim() !== '' || notFoundBarcode) {
          setSearchTerm('');
          setNotFoundBarcode(null);
          searchInputRef.current?.focus();
          return;
        }
        if (stockFilter !== 'all' || categoryFilter || supplierFilter) {
          setStockFilter('all');
          setCategoryFilter('');
          setSupplierFilter('');
          searchInputRef.current?.focus();
        }
        return;
      }

      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;

      if (!lookupScanRef.current) lookupScanRef.current = createScanDetector();
      const { code: scanned } = lookupScanRef.current.push(e.key, e.timeStamp);
      if (!scanned) return;

      e.preventDefault();
      const kind = classifyScannedPayload(scanned);
      if (kind === 'qr-text') {
        const extracted = extractProductNameFromQr(scanned);
        setNotFoundBarcode(null);
        setSearchTerm(extracted);
        searchInputRef.current?.focus();
        if (showToast) showToast(`QR leído como nombre: "${extracted}"`, 'info');
        return;
      }

      const exact = findExactBarcodeMatch(inventory, scanned);
      if (exact) {
        setNotFoundBarcode(null);
        setSearchTerm(scanned);
        setSelectedId(exact.id);
      } else {
        setSelectedId(null);
        setSearchTerm(scanned);
        setNotFoundBarcode(scanned);
        if (showToast) showToast(`Código "${scanned}" no está registrado en inventario.`, 'error');
      }
  };

  useEffect(() => {
    const listener = (e: KeyboardEvent) => lookupKeyDownRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const getMinStock = (p: any): number => {
    const raw = p?.minStock;
    if (raw === '' || raw === null || raw === undefined) return 1;
    return Math.max(0, Number(raw) || 0);
  };

  // Pre-filtrado estable para aprovechar al 100% el caché de smartSearch
  const baseFilteredProducts = useMemo(() => {
    if (!categoryFilter && !supplierFilter && stockFilter === 'all') return inventory;
    let list = inventory;
    if (categoryFilter) {
      list = list.filter((p) => String(p.category || '').trim() === categoryFilter);
    }
    if (supplierFilter) {
      list = list.filter((p) => String(p.supplier || '').trim() === supplierFilter);
    }
    if (stockFilter === 'out') {
      list = list.filter((p) => Math.max(0, Number(p.stock) || 0) <= 0);
    } else if (stockFilter === 'low') {
      list = list.filter((p) => {
        const s = Math.max(0, Number(p.stock) || 0);
        const m = getMinStock(p);
        return s > 0 && m > 0 && s < m;
      });
    } else if (stockFilter === 'ok') {
      list = list.filter((p) => {
        const s = Math.max(0, Number(p.stock) || 0);
        const m = getMinStock(p);
        return s > 0 && s >= m;
      });
    }
    return list;
  }, [inventory, stockFilter, categoryFilter, supplierFilter]);

  // Filtrado y ordenamiento (A-Z para explorar el catálogo; por relevancia al buscar)
  const filteredProducts = useMemo(() => {
    const hasSearch = deferredSearchTerm.trim().length > 0;
    const list = hasSearch
      ? smartSearch(baseFilteredProducts, deferredSearchTerm, LOOKUP_SEARCH_KEYS)
      : baseFilteredProducts;

    if (hasSearch && sortBy === 'name-asc') {
      return list;
    }

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'name-asc':
          return cmpName(a, b);
        case 'name-desc':
          return cmpName(b, a);
        case 'date-desc':
          return getTimestamp(b) - getTimestamp(a) || cmpName(a, b);
        case 'date-asc':
          return getTimestamp(a) - getTimestamp(b) || cmpName(a, b);
        case 'stock-asc':
          return Math.max(0, Number(a.stock) || 0) - Math.max(0, Number(b.stock) || 0) || cmpName(a, b);
        case 'stock-desc':
          return Math.max(0, Number(b.stock) || 0) - Math.max(0, Number(a.stock) || 0) || cmpName(a, b);
        case 'price-asc':
          return (Number(a.price) || 0) - (Number(b.price) || 0) || cmpName(a, b);
        case 'price-desc':
          return (Number(b.price) || 0) - (Number(a.price) || 0) || cmpName(a, b);
        case 'location-asc':
          return ES_COLLATOR.compare(String(a.location || 'zzz'), String(b.location || 'zzz')) || cmpName(a, b);
        default:
          return cmpName(a, b);
      }
    });
  }, [baseFilteredProducts, deferredSearchTerm, sortBy]);

  const stats = useMemo(() => {
    let out = 0;
    let low = 0;
    let units = 0;
    inventory.forEach((p) => {
      const s = Math.max(0, Number(p.stock) || 0);
      const m = getMinStock(p);
      units += s;
      if (s <= 0) out++;
      else if (m > 0 && s < m) low++;
    });
    return { total: inventory.length, out, low, units };
  }, [inventory]);

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const raw = searchTerm.trim();
      if (!raw) return;

      const kind = classifyScannedPayload(raw);
      if (kind === 'qr-text') {
        const extracted = extractProductNameFromQr(raw);
        if (extracted !== raw) setSearchTerm(extracted);
        const matches = smartSearch(inventory, extracted, ['name', 'code', 'referenceCode', 'supplier', 'category', 'location']);
        if (matches.length === 1) {
          setSelectedId(matches[0].id);
          setNotFoundBarcode(null);
        }
        return;
      }

      if (isBarcodeLikeQuery(raw)) {
        const exact = findExactBarcodeMatch(inventory, raw);
        if (exact) {
          setSelectedId(exact.id);
          setNotFoundBarcode(null);
        } else {
          setSelectedId(null);
          setNotFoundBarcode(raw);
          if (showToast) showToast(`Código "${raw}" no encontrado en el inventario.`, 'error');
        }
        return;
      }

      if (filteredProducts.length > 0) {
        setSelectedId(filteredProducts[0].id);
        setNotFoundBarcode(null);
      }
    }
  };

  const handleApplyPhysicalCount = async () => {
    if (!selectedProduct || isApplyingCount) return;
    const parsed = Number(countedStock);
    if (!Number.isFinite(parsed) || parsed < 0) {
      if (showToast) showToast('Ingresa una cantidad contada válida (0 o mayor).', 'error');
      return;
    }
    const current = Number(selectedProduct.stock) || 0;
    const diff = parsed - current;
    if (diff === 0) {
      if (showToast) showToast('El stock físico coincide exactamente con el sistema.', 'info');
      return;
    }

    setIsApplyingCount(true);
    try {
      await store.inventory.adjustStock(selectedProduct.id, diff);
      if (showToast) {
        showToast(
          `Stock ajustado para "${selectedProduct.name}": ${current} → ${parsed} (${diff > 0 ? `+${diff}` : diff})`,
          'success'
        );
      }
    } catch (err) {
      console.error('Error aplicando conteo físico:', err);
      if (showToast) showToast('No se pudo actualizar el stock.', 'error');
    } finally {
      setIsApplyingCount(false);
    }
  };

  const diffPreview = selectedProduct
    ? (Number(countedStock) || 0) - (Number(selectedProduct.stock) || 0)
    : 0;

  return (
    <div style={{ padding: '24px', height: '100%', display: 'flex', flexDirection: 'column', gap: '18px', overflow: 'hidden' }}>
      {/* Header */}
      <div className="flex-between" style={{ flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ fontSize: '1.6rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '10px', margin: 0 }}>
            <ScanSearch size={26} color="var(--accent-primary)" /> Consulta de Inventario
          </h1>
          <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: '4px 0 0 0' }}>
            Búsqueda rápida de artículos, consulta de precios y ajuste físico de existencias
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button className="btn btn-outline" onClick={() => navigate('/inventory')} style={{ fontWeight: 600 }}>
            <Package size={16} /> Catálogo
          </button>
          <button
            className="btn btn-primary"
            onClick={() => navigate('/inventory', { state: { newProductDraft: { name: '', code: notFoundBarcode || '' } } })}
            style={{ fontWeight: 700 }}
          >
            <Plus size={16} /> Nuevo Producto
          </button>
        </div>
      </div>

      {/* KPI rápidos */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '12px' }}>
        {[
          { label: 'Productos Registrados', value: stats.total.toLocaleString(), color: 'var(--accent-primary)', filter: 'all' as const },
          { label: 'Unidades Totales', value: stats.units.toLocaleString(), color: 'var(--accent-success)', filter: 'ok' as const },
          { label: 'Stock Bajo', value: stats.low.toLocaleString(), color: '#F59E0B', filter: 'low' as const },
          { label: 'Agotados (0)', value: stats.out.toLocaleString(), color: 'var(--accent-danger)', filter: 'out' as const },
        ].map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={() => setStockFilter(stockFilter === card.filter ? 'all' : card.filter)}
            className="card"
            style={{
              padding: '14px 16px',
              textAlign: 'left',
              cursor: 'pointer',
              border: stockFilter === card.filter && card.filter !== 'all' ? `2px solid ${card.color}` : '1px solid var(--border-light)',
            }}
          >
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{card.label}</div>
            <div style={{ fontSize: '1.45rem', fontWeight: 800, color: card.color, marginTop: '4px' }}>{card.value}</div>
          </button>
        ))}
      </div>

      {/* Barra de Búsqueda + Filtros + Orden */}
      <div className="card" style={{ padding: '14px 16px', display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
        <div
          style={{
            flex: '2 1 300px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            background: 'var(--bg-app)',
            padding: '10px 14px',
            borderRadius: '10px',
            border: `2px solid ${notFoundBarcode ? 'var(--accent-danger)' : 'var(--accent-primary)'}`,
          }}
        >
          <Search size={18} color="var(--accent-primary)" style={{ flexShrink: 0 }} />
          <input
            ref={searchInputRef}
            type="text"
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setNotFoundBarcode(null);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder="Buscar por código, nombre, referencia o ubicación..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              color: 'var(--text-primary)',
              outline: 'none',
              fontSize: '0.94rem',
              fontWeight: 500,
            }}
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setNotFoundBarcode(null);
                searchInputRef.current?.focus();
              }}
              style={{
                background: 'var(--bg-card)',
                border: '1px solid var(--border-medium)',
                borderRadius: '6px',
                padding: '3px 7px',
                fontSize: '0.72rem',
                fontWeight: 700,
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <X size={12} /> ESC
            </button>
          )}
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          style={{
            padding: '10px 12px',
            borderRadius: '10px',
            border: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
            color: 'var(--text-primary)',
            fontSize: '0.84rem',
            fontWeight: 600,
          }}
        >
          <option value="">Todas las categorías</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>

        <select
          value={supplierFilter}
          onChange={(e) => setSupplierFilter(e.target.value)}
          style={{
            padding: '10px 12px',
            borderRadius: '10px',
            border: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
            color: 'var(--text-primary)',
            fontSize: '0.84rem',
            fontWeight: 600,
          }}
        >
          <option value="">Todos los suplidores</option>
          {supplierNames.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '9px 12px', borderRadius: '10px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)' }}>
          <ArrowUpDown size={15} color="var(--accent-primary)" />
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as LookupSortKey)}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-primary)',
              fontSize: '0.84rem',
              fontWeight: 600,
              outline: 'none',
              cursor: 'pointer',
            }}
          >
            <option value="name-asc">Nombre (A-Z)</option>
            <option value="name-desc">Nombre (Z-A)</option>
            <option value="date-desc">Más recientes</option>
            <option value="date-asc">Más antiguos</option>
            <option value="stock-asc">Menor stock</option>
            <option value="stock-desc">Mayor stock</option>
            <option value="price-asc">Menor precio</option>
            <option value="price-desc">Mayor precio</option>
            <option value="location-asc">Ubicación</option>
          </select>
        </div>
      </div>

      {/* Aviso de código no registrado */}
      {notFoundBarcode && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: '12px',
            background: 'rgba(239, 68, 68, 0.1)',
            border: '1px solid var(--accent-danger)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: 'var(--accent-danger)', fontWeight: 700, fontSize: '0.88rem' }}>
            <AlertTriangle size={18} />
            El código "{notFoundBarcode}" no existe en el inventario.
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                setNotFoundBarcode(null);
                setSearchTerm('');
                searchInputRef.current?.focus();
              }}
              style={{ padding: '6px 12px', fontSize: '0.8rem' }}
            >
              Limpiar (ESC)
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                navigate('/inventory', {
                  state: { newProductDraft: { name: '', code: notFoundBarcode } },
                })
              }
              style={{ padding: '6px 12px', fontSize: '0.8rem' }}
            >
              <Plus size={14} /> Registrar con este código
            </button>
          </div>
        </div>
      )}

      {/* Cuerpo dividido: Lista (Izquierda) + Ficha & Conteo Físico (Derecha) */}
      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: selectedProduct ? '1.25fr 1fr' : '1fr', gap: '16px' }}>
        {/* Lista de Resultados */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border-light)', background: 'var(--bg-app)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            <span>
              <strong style={{ color: 'var(--text-primary)' }}>{filteredProducts.length}</strong> producto(s) encontrados
            </span>
            <span>Haz clic en un artículo para ver ficha y hacer conteo</span>
          </div>

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {filteredProducts.length === 0 ? (
              <div style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <ScanSearch size={48} style={{ opacity: 0.25, margin: '0 auto 12px' }} />
                <div style={{ fontWeight: 700, fontSize: '1rem', color: 'var(--text-primary)' }}>
                  No se encontró ningún producto
                </div>
                <p style={{ fontSize: '0.84rem', marginTop: '6px' }}>
                  {isBarcodeLikeQuery(searchTerm)
                    ? `El código "${searchTerm.trim()}" no está registrado.`
                    : 'Prueba cambiando el término de búsqueda o limpiando los filtros con ESC.'}
                </p>
              </div>
            ) : (
              filteredProducts.slice(0, LOOKUP_VISIBLE_LIMIT).map((p) => {
                const stock = Number(p.stock) || 0;
                const minStock = Number(p.minStock) || 5;
                const isOut = stock <= 0;
                const isLow = stock > 0 && stock <= minStock;
                const isActive = p.id === selectedId;
                return (
                  <div
                    key={p.id}
                    onClick={() => setSelectedId(p.id)}
                    style={{
                      padding: '12px 16px',
                      borderBottom: '1px solid var(--border-light)',
                      cursor: 'pointer',
                      background: isActive ? 'var(--accent-primary-light)' : 'transparent',
                      borderLeft: isActive ? '4px solid var(--accent-primary)' : '4px solid transparent',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.92rem', color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {p.name}
                      </div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '3px' }}>
                        <span>SKU: <strong>{p.code || 'N/A'}</strong></span>
                        {p.supplier && <span>• {p.supplier}</span>}
                        {p.location && <span>• Ubic: {p.location}</span>}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0 }}>
                      <span style={{ fontWeight: 800, color: 'var(--accent-primary)', fontSize: '0.92rem' }}>
                        {currency}{(Number(p.price) || 0).toFixed(2)}
                      </span>
                      <span
                        style={{
                          minWidth: '58px',
                          textAlign: 'center',
                          padding: '4px 10px',
                          borderRadius: '999px',
                          fontSize: '0.78rem',
                          fontWeight: 800,
                          background: isOut
                            ? 'rgba(239, 68, 68, 0.14)'
                            : isLow
                              ? 'rgba(245, 158, 11, 0.14)'
                              : 'rgba(16, 185, 129, 0.14)',
                          color: isOut ? 'var(--accent-danger)' : isLow ? '#D97706' : 'var(--accent-success)',
                        }}
                      >
                        {stock} uds
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Panel de Ficha y Conteo Físico */}
        {selectedProduct && (
          <div className="card" style={{ padding: '20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div className="flex-between" style={{ alignItems: 'flex-start', gap: '10px' }}>
              <div>
                <span style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: 'var(--accent-primary)', letterSpacing: '0.05em' }}>
                  Detalle del Producto
                </span>
                <h2 style={{ margin: '4px 0 0 0', fontSize: '1.2rem', fontWeight: 800 }}>{selectedProduct.name}</h2>
              </div>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => {
                  setSelectedId(null);
                  searchInputRef.current?.focus();
                }}
                title="Volver a buscar otro producto (ESC)"
                style={{ padding: '6px 10px', fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              >
                <X size={14} /> ESC
              </button>
            </div>

            {/* Metadatos del producto */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', background: 'var(--bg-app)', padding: '14px', borderRadius: '12px', fontSize: '0.82rem' }}>
              <div>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>Código / Barras</div>
                <div style={{ fontWeight: 700, fontFamily: 'monospace' }}>{selectedProduct.code || 'Sin código'}</div>
              </div>
              <div>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>Referencia</div>
                <div style={{ fontWeight: 700 }}>{selectedProduct.referenceCode || '—'}</div>
              </div>
              <div>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Layers size={12} /> Categoría
                </div>
                <div style={{ fontWeight: 700 }}>{selectedProduct.category || 'General'}</div>
              </div>
              <div>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Truck size={12} /> Suplidor
                </div>
                <div style={{ fontWeight: 700 }}>{selectedProduct.supplier || 'Sin asignar'}</div>
              </div>
              <div>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <MapPin size={12} /> Ubicación Física
                </div>
                <div style={{ fontWeight: 700 }}>{selectedProduct.location || 'No especificada'}</div>
              </div>
              <div>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Calendar size={12} /> Vencimiento
                </div>
                <div style={{ fontWeight: 700 }}>{selectedProduct.expirationDate || 'No aplica'}</div>
              </div>
            </div>

            {/* Precios */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
              {[
                { label: 'Costo', val: Number(selectedProduct.costPrice) || 0, color: 'var(--text-secondary)' },
                { label: 'Precio 1', val: Number(selectedProduct.price) || 0, color: 'var(--accent-primary)' },
                { label: 'Frecuente', val: Number(selectedProduct.priceFrequent) || 0, color: 'var(--accent-success)' },
                { label: 'Mayorista', val: Number(selectedProduct.priceWholesale) || 0, color: '#6366F1' },
              ].map((pr) => (
                <div key={pr.label} style={{ padding: '10px', borderRadius: '10px', border: '1px solid var(--border-light)', textAlign: 'center' }}>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 600 }}>{pr.label}</div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 800, color: pr.color, marginTop: '2px' }}>
                    {pr.val > 0 ? `${currency}${pr.val.toFixed(2)}` : '—'}
                  </div>
                </div>
              ))}
            </div>

            {/* Bloque de Conteo Físico */}
            <div style={{ padding: '16px', borderRadius: '12px', border: '1px solid var(--accent-primary)', background: 'var(--bg-app)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div className="flex-between">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800, fontSize: '0.92rem' }}>
                  <ClipboardCheck size={18} color="var(--accent-primary)" /> Ajuste de Inventario Físico
                </div>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  Sistema: <strong>{Number(selectedProduct.stock) || 0}</strong> · Mín: <strong>{Number(selectedProduct.minStock) || 0}</strong>
                </span>
              </div>

              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                    Cantidad contada en estante
                  </label>
                  <input
                    ref={countInputRef}
                    type="number"
                    min="0"
                    value={countedStock}
                    onChange={(e) => setCountedStock(e.target.value)}
                    onWheel={(e) => e.currentTarget.blur()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleApplyPhysicalCount();
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border-medium)',
                      background: 'var(--bg-card)',
                      color: 'var(--text-primary)',
                      fontSize: '1.05rem',
                      fontWeight: 800,
                      outline: 'none',
                    }}
                  />
                </div>

                <div style={{ textAlign: 'center', minWidth: '88px' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600 }}>Diferencia</div>
                  <div
                    style={{
                      fontSize: '1.1rem',
                      fontWeight: 800,
                      color:
                        diffPreview === 0
                          ? 'var(--accent-success)'
                          : diffPreview > 0
                            ? 'var(--accent-primary)'
                            : 'var(--accent-danger)',
                      marginTop: '4px',
                    }}
                  >
                    {diffPreview > 0 ? `+${diffPreview}` : diffPreview}
                  </div>
                </div>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                disabled={isApplyingCount || diffPreview === 0}
                onClick={() => void handleApplyPhysicalCount()}
                style={{ width: '100%', padding: '10px', fontWeight: 700 }}
              >
                <CheckCircle2 size={16} />{' '}
                {isApplyingCount
                  ? 'Guardando ajuste...'
                  : diffPreview === 0
                    ? 'Existencia cuadrada (sin diferencia)'
                    : `Aplicar Ajuste (${diffPreview > 0 ? `+${diffPreview}` : diffPreview} uds)`}
              </button>
            </div>

            {/* Accesos rápidos del producto */}
            <div style={{ display: 'flex', gap: '10px', marginTop: 'auto' }}>
              <button
                type="button"
                className="btn btn-outline"
                style={{ flex: 1, fontWeight: 600 }}
                onClick={() => navigate('/barcode-generator', { state: { product: selectedProduct } })}
              >
                <Barcode size={16} /> Imprimir Código
              </button>
              <button
                type="button"
                className="btn btn-outline"
                style={{ flex: 1, fontWeight: 600 }}
                onClick={() => {
                  setSelectedId(null);
                  setSearchTerm('');
                  searchInputRef.current?.focus();
                }}
              >
                Buscar otro (ESC)
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default InventoryLookup;

