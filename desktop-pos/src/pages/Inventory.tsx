import React, { useDeferredValue, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Search,
  Plus,
  Truck,
  Edit,
  Trash2,
  AlertTriangle,
  FileSpreadsheet,
  Download,
  Barcode,
  CheckCircle2,
  X,
  FolderOpen,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ScanSearch,
  RotateCcw,
} from 'lucide-react';
import { smartSearch } from '../utils/searchEngine';
import { createScanDetector, classifyScannedPayload, extractProductNameFromQr } from '../utils/scanDetector';
import ProductFormModal from '../components/inventory/ProductFormModal';
import ConfirmDeleteModal from '../components/inventory/ConfirmDeleteModal';
import ImportExcelModal from '../components/inventory/ImportExcelModal';
import ExcelExportModal, { type ExcelReportOption } from '../components/excel/ExcelExportModal';
import type { ExcelDeliveryMode, ExcelStyleMode, InventoryReportId } from '../utils/excelExportPro';
import { openDataFolderInExplorer, revealFileInExplorer } from '../services/diskStorage';
import { useAuth } from '../context/AuthContext';
import { useBusiness } from '../context/BusinessContext';
import { store } from '../services/store';
import { addMoney, mulMoney } from '../utils/money';
import RadixSelect from '../components/ui/RadixSelect';

const INVENTORY_EXCEL_REPORTS: ExcelReportOption[] = [
  {
    id: 'inv_resumen',
    label: 'Resumen de Inventario',
    description: 'Valorización por categoría, existencias, inversión y margen estimado.',
    defaultExecutive: true,
  },
  {
    id: 'inv_detalle',
    label: 'Listado de Productos',
    description: 'Catálogo completo con códigos, existencias, costos, precios y valoración.',
    defaultExecutive: true,
  },
  {
    id: 'inv_alertas',
    label: 'Alertas de Stock',
    description: 'Artículos agotados, bajo mínimo y próximos a vencer.',
    defaultExecutive: false,
  },
  {
    id: 'inv_compras',
    label: 'Compras por Suplidor',
    description: 'Reposición sugerida agrupada por suplidor.',
    defaultExecutive: false,
  },
];

const SORT_OPTIONS = [
  { value: 'name-asc', label: 'Nombre (A - Z)' },
  { value: 'name-desc', label: 'Nombre (Z - A)' },
  { value: 'date-desc', label: 'Más recientes' },
  { value: 'date-asc', label: 'Más antiguos' },
  { value: 'stock-asc', label: 'Menor stock' },
  { value: 'stock-desc', label: 'Mayor stock' },
  { value: 'price-asc', label: 'Menor precio' },
  { value: 'price-desc', label: 'Mayor precio' },
  { value: 'code-asc', label: 'Código' },
  { value: 'supplier-asc', label: 'Suplidor' },
];

const EXPIRATION_OPTIONS = [
  { value: 'all', label: 'Caducidad: Todas' },
  { value: 'soon', label: 'Por vencer (30 días)' },
  { value: 'expired', label: 'Vencidos' },
];

const ROWS_PER_PAGE = 80;
const EMPTY_CODES: string[] = [];
const INVENTORY_SEARCH_KEYS = [
  'name',
  'code',
  'referenceCode',
  'supplier',
  'category',
  'vehicleCompatibility',
  'imeiSerial',
  'activeIngredient',
  'batchNumber',
  'size',
  'color',
  'brand',
];
const ES_COLLATOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

type InventorySortKey =
  | 'name-asc'
  | 'name-desc'
  | 'date-desc'
  | 'date-asc'
  | 'stock-asc'
  | 'stock-desc'
  | 'price-asc'
  | 'price-desc'
  | 'code-asc'
  | 'code-desc'
  | 'supplier-asc'
  | 'supplier-desc';

const getItemTimestamp = (p: any): number => {
  const raw = p?.createdAt || p?.updatedAt || p?.dateAdded || '';
  if (!raw) return 0;
  if (typeof raw === 'number') return raw;
  if (typeof raw?.toMillis === 'function') return raw.toMillis();
  if (typeof raw?.seconds === 'number') return raw.seconds * 1000;
  const parsed = Date.parse(String(raw));
  return Number.isNaN(parsed) ? 0 : parsed;
};

const compareNameAsc = (a: any, b: any) =>
  ES_COLLATOR.compare(String(a?.name || ''), String(b?.name || ''));

const Inventory = ({
  inventory,
  suppliers,
  showToast,
}: {
  inventory: any[];
  setInventory: (inv: any[]) => void;
  suppliers?: any[];
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}) => {
  const { userData, companyId, firebaseUser } = useAuth();
  const { config } = useBusiness();
  const navigate = useNavigate();
  const location = useLocation();
  const currentCompanyId = userData?.companyId || companyId || (firebaseUser as any)?.uid || 'local';
  const currency = userData?.currency || '$';

  const [searchTerm, setSearchTerm] = useState('');
  const [supplierTerm, setSupplierTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const deferredSupplierTerm = useDeferredValue(supplierTerm);
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out' | 'ok'>('all');
  const [expirationFilter, setExpirationFilter] = useState<'all' | 'soon' | 'expired'>('all');
  const [sortBy, setSortBy] = useState<InventorySortKey>('name-asc');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<any | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [productToDelete, setProductToDelete] = useState<any | null>(null);
  const [visibleRows, setVisibleRows] = useState(ROWS_PER_PAGE);
  const [exportNotice, setExportNotice] = useState<{
    title: string;
    detail: string;
    isError?: boolean;
    savedPath?: string | null;
  } | null>(null);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);

  const toggleColumnSort = (field: 'name' | 'code' | 'supplier' | 'price' | 'stock') => {
    setSortBy((prev) => {
      const asc = `${field}-asc` as InventorySortKey;
      const desc = `${field}-desc` as InventorySortKey;
      return prev === asc ? desc : asc;
    });
  };

  const renderSortIcon = (field: 'name' | 'code' | 'supplier' | 'price' | 'stock') => {
    if (sortBy === `${field}-asc`) return <ArrowUp size={12} style={{ color: 'var(--accent-primary)' }} />;
    if (sortBy === `${field}-desc`) return <ArrowDown size={12} style={{ color: 'var(--accent-primary)' }} />;
    return <ArrowUpDown size={11} style={{ opacity: 0.35 }} />;
  };

  const showExportNotice = (title: string, detail: string, isError = false, savedPath?: string | null) => {
    setExportNotice({ title, detail, isError, savedPath });
    setTimeout(() => setExportNotice(null), 6500);
  };

  React.useEffect(() => {
    setVisibleRows((prev) => (prev === ROWS_PER_PAGE ? prev : ROWS_PER_PAGE));
  }, [deferredSearchTerm, deferredSupplierTerm, stockFilter, expirationFilter, sortBy]);

  React.useEffect(() => {
    const draft = (location.state as { newProductDraft?: any } | null)?.newProductDraft;
    if (!draft) return;
    setEditingProduct({
      name: draft.name,
      code: draft.code,
      referenceCode: '',
      category: config.defaultCategories[0],
      supplier: '',
      price: draft.price ?? '',
      priceFrequent: '',
      priceWholesale: '',
      costPrice: '',
      stock: '',
      minStock: 5,
      location: '',
      unitsPerPackage: 1,
    });
    setIsModalOpen(true);
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state]);

  const scanDetectorRef = useRef<ReturnType<typeof createScanDetector> | null>(null);
  const invKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  invKeyDownRef.current = async (e: KeyboardEvent) => {
    if (isModalOpen || isImportModalOpen || isDeleteModalOpen) return;
    if (e.key === 'Escape' && (searchTerm.trim() !== '' || supplierTerm.trim() !== '')) {
      e.preventDefault();
      setSearchTerm('');
      setSupplierTerm('');
      return;
    }
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
    if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;

    if (!scanDetectorRef.current) scanDetectorRef.current = createScanDetector();
    const { code: scannedRaw } = scanDetectorRef.current.push(e.key, e.timeStamp);
    if (!scannedRaw) return;
    e.preventDefault();
    const kind = classifyScannedPayload(scannedRaw);

    if (kind === 'qr-text') {
      const qrName = extractProductNameFromQr(scannedRaw);
      const byName = inventory.find((p) => String(p.name ?? '').trim().toLowerCase() === qrName.toLowerCase());
      if (byName) {
        showToast?.(`Producto encontrado por QR: ${byName.name}`, 'info');
        handleOpenModal(byName);
      } else {
        setEditingProduct({ code: '', name: qrName, price: '', costPrice: '', stock: '', minStock: 5, category: config.defaultCategories[0] });
        setIsModalOpen(true);
        showToast?.('QR detectado: se colocó en el Nombre del producto.', 'info');
      }
      return;
    }

    const existing = inventory.find((p) => String(p.code ?? '').trim().toLowerCase() === scannedRaw.toLowerCase());
    if (existing) {
      showToast?.(`El producto ${existing.name} ya existe.`, 'info');
      handleOpenModal(existing);
      return;
    }

    const isNumericBarcode = /^\d{8,14}$/.test(scannedRaw);
    setEditingProduct({
      code: scannedRaw,
      name: isNumericBarcode ? 'Buscando producto...' : '',
      price: '',
      costPrice: '',
      stock: '',
      minStock: 5,
      category: config.defaultCategories[0],
    });
    setIsModalOpen(true);

    if (isNumericBarcode) {
      try {
        const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${scannedRaw}.json`);
        const data = await res.json();
        if (data.status === 1 && data.product) {
          setEditingProduct((prev: any) => ({
            ...prev,
            name: data.product.product_name || data.product.generic_name || '',
          }));
        } else {
          setEditingProduct((prev: any) => ({ ...prev, name: '' }));
        }
      } catch {
        setEditingProduct((prev: any) => ({ ...prev, name: '' }));
      }
    }
  };

  React.useEffect(() => {
    const listener = (e: KeyboardEvent) => invKeyDownRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const handleOpenModal = (product: any | null = null) => {
    setEditingProduct(product);
    setIsModalOpen(true);
  };

  const openBarcodeGenerator = (product: any | null = null) => {
    navigate('/barcode-generator', { state: { product } });
  };

  const handleSaveBatch = async (items: any[]) => {
    const usedCodes = new Set(inventory.map((p) => String(p.code ?? '').trim()).filter(Boolean));
    const toAdd: any[] = [];
    let skippedDuplicates = 0;
    let skippedEmpty = 0;

    for (const item of items) {
      const name = String(item.name ?? '').trim();
      if (!name) {
        skippedEmpty++;
        continue;
      }
      const code = String(item.code ?? '').trim();
      if (code && usedCodes.has(code)) {
        skippedDuplicates++;
        continue;
      }
      if (code) usedCodes.add(code);
      toAdd.push({
        ...item,
        name,
        code,
        companyId: currentCompanyId,
        dateAdded: new Date().toISOString().split('T')[0],
      });
    }

    let addedCount = 0;
    let failedCount = 0;
    if (toAdd.length > 0) {
      try {
        const tx = store.batch();
        for (const p of toAdd) {
          tx.inventory.create(currentCompanyId, p);
        }
        await tx.commit('No se pudieron importar los productos.');
        addedCount = toAdd.length;
      } catch (err) {
        console.error('Error importando productos en lote:', err);
        failedCount = toAdd.length;
      }
    }
    const extras: string[] = [];
    if (skippedDuplicates) extras.push(`${skippedDuplicates} con código repetido`);
    if (skippedEmpty) extras.push(`${skippedEmpty} sin nombre`);
    if (failedCount) extras.push(`${failedCount} con error`);
    showToast?.(
      `Se importaron ${addedCount} productos${extras.length ? ` (omitidos: ${extras.join(', ')})` : ''}`,
      failedCount ? 'error' : 'success'
    );
  };

  const handleSaveProduct = async (productData: any) => {
    const cleanCode = String(productData.code ?? '').trim();
    if (cleanCode !== '') {
      const duplicate = inventory.find((p) => String(p.code ?? '').trim() === cleanCode && p.id !== productData.id);
      if (duplicate) {
        showToast?.(`El código de barras "${cleanCode}" ya pertenece a: ${duplicate.name}`, 'error');
        return false;
      }
    }

    try {
      if (productData.id) {
        const original =
          editingProduct && editingProduct.id === productData.id
            ? editingProduct
            : inventory.find((p) => p.id === productData.id);
        const originalStock = Math.max(0, Number(original?.stock) || 0);
        const newStock = Math.max(0, Number(productData.stock) || 0);
        const { stock: _ignored, ...otherFields } = productData;
        const needsStockAdjust = newStock !== originalStock || (Number(original?.stock) || 0) < 0;
        if (needsStockAdjust) {
          const tx = store.batch();
          tx.inventory.update(productData.id, otherFields);
          tx.inventory.adjustStock(productData.id, newStock - (Number(original?.stock) || 0));
          await tx.commit('No se pudo conectar con la PC Principal por LAN para actualizar el producto.');
        } else {
          await store.inventory.update(productData.id, otherFields);
        }
        showToast?.('Producto actualizado correctamente.', 'success');
      } else {
        await store.inventory.create(currentCompanyId, productData);
        showToast?.('Producto agregado exitosamente al inventario.', 'success');
      }
      setIsModalOpen(false);
      return true;
    } catch (error: any) {
      console.error('Error al guardar el producto:', error);
      showToast?.(error?.message ? `Error: ${error.message}` : 'Error al guardar el producto.', 'error');
      return false;
    }
  };

  const handleConfirmDelete = async () => {
    if (productToDelete?.id) {
      try {
        await store.inventory.remove(productToDelete.id);
        showToast?.('Producto eliminado.', 'success');
      } catch (error) {
        console.error(error);
        showToast?.('Error al eliminar el producto.', 'error');
      }
    }
    setIsDeleteModalOpen(false);
    setProductToDelete(null);
  };

  const handleConfirmExportExcel = async (excelConfig: {
    style: ExcelStyleMode;
    delivery: ExcelDeliveryMode;
    reports: string[];
    includeBarChart: boolean;
  }) => {
    if (isExportingExcel) return;
    setIsExportingExcel(true);
    try {
      const { exportInventoryExcelPro } = await import('../utils/excelExportPro');
      const res = await exportInventoryExcelPro(
        filteredInventory,
        {
          companyName: userData?.companyName,
          taxId: userData?.taxId,
          currency,
          generatedBy: userData?.name,
          logoUrl: userData?.logoUrl,
        },
        {
          style: excelConfig.style,
          delivery: excelConfig.delivery,
          reports: excelConfig.reports as InventoryReportId[],
          includeBarChart: excelConfig.includeBarChart,
        }
      );
      const countFiles = res.files.length;
      const modeLabel =
        excelConfig.style === 'simple' ? 'Simple' : excelConfig.style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
      showExportNotice(
        countFiles > 1 ? `${countFiles} archivos Excel de Inventario` : `Excel ${modeLabel} generado`,
        countFiles > 1
          ? `${res.count} producto(s) guardados en Documentos\\SchopyPOS\\Reportes_Excel`
          : `${res.fileName} (${res.count} producto(s), ${excelConfig.reports.length} hoja(s))`,
        false,
        res.savedPath
      );
    } catch (err) {
      console.error('Error exportando inventario a Excel:', err);
      showExportNotice('Error al exportar Excel', 'No se pudo generar el archivo.', true);
    } finally {
      setIsExportingExcel(false);
    }
  };

  const getMinStock = (p: any): number => {
    const raw = p?.minStock;
    if (raw === '' || raw === null || raw === undefined) return 1;
    return Math.max(0, Number(raw) || 0);
  };

  // KPIs de valorización con Decimal.js
  const invKpis = useMemo(() => {
    let totalUnits = 0;
    let totalCostValue = 0;
    let totalRetailValue = 0;
    let lowCount = 0;
    inventory.forEach((p) => {
      const stock = Math.max(0, Number(p.stock) || 0);
      const minStock = getMinStock(p);
      totalUnits += stock;
      totalCostValue = addMoney(totalCostValue, mulMoney(Number(p.costPrice) || 0, stock));
      totalRetailValue = addMoney(totalRetailValue, mulMoney(Number(p.price) || 0, stock));
      if (stock <= 0 || (minStock > 0 && stock < minStock)) lowCount += 1;
    });
    return { totalUnits, totalCostValue, totalRetailValue, lowCount };
  }, [inventory]);

  // Pre-filtrado estable independiente del texto de búsqueda para mantener hit 100% del caché de smartSearch
  const baseFilteredInventory = useMemo(() => {
    const supQuery = deferredSupplierTerm.trim().toLowerCase();
    const needsFilter = Boolean(supQuery || stockFilter !== 'all' || expirationFilter !== 'all');
    if (!needsFilter) return inventory;

    let result = inventory;
    if (supQuery) {
      result = result.filter((p) => String(p.supplier || '').toLowerCase().includes(supQuery));
    }

    if (stockFilter === 'out') {
      result = result.filter((p) => Math.max(0, Number(p.stock) || 0) <= 0);
    } else if (stockFilter === 'low') {
      result = result.filter((p) => {
        const s = Math.max(0, Number(p.stock) || 0);
        const m = getMinStock(p);
        return s <= 0 || (m > 0 && s < m);
      });
    } else if (stockFilter === 'ok') {
      result = result.filter((p) => {
        const s = Math.max(0, Number(p.stock) || 0);
        const m = getMinStock(p);
        return s > 0 && s >= m;
      });
    }

    if (expirationFilter !== 'all') {
      const today = new Date();
      const thirtyDays = new Date();
      thirtyDays.setDate(today.getDate() + 30);
      if (expirationFilter === 'soon') {
        result = result.filter((p) => {
          if (!p.expirationDate) return false;
          const exp = new Date(p.expirationDate);
          return exp > today && exp <= thirtyDays;
        });
      } else if (expirationFilter === 'expired') {
        result = result.filter((p) => {
          if (!p.expirationDate) return false;
          return new Date(p.expirationDate) <= today;
        });
      }
    }
    return result;
  }, [inventory, deferredSupplierTerm, stockFilter, expirationFilter]);

  const filteredInventory = useMemo(() => {
    const hasSearch = deferredSearchTerm.trim().length > 0;
    const result = hasSearch
      ? smartSearch(baseFilteredInventory, deferredSearchTerm, INVENTORY_SEARCH_KEYS)
      : baseFilteredInventory;

    // El orden alfabético A-Z es para navegar el catálogo; al buscar se respeta la relevancia inteligente
    if (hasSearch && sortBy === 'name-asc') {
      return result;
    }

    return [...result].sort((a, b) => {
      switch (sortBy) {
        case 'name-asc': return compareNameAsc(a, b);
        case 'name-desc': return compareNameAsc(b, a);
        case 'date-desc': return getItemTimestamp(b) - getItemTimestamp(a) || compareNameAsc(a, b);
        case 'date-asc': return getItemTimestamp(a) - getItemTimestamp(b) || compareNameAsc(a, b);
        case 'stock-asc': return Math.max(0, Number(a.stock) || 0) - Math.max(0, Number(b.stock) || 0) || compareNameAsc(a, b);
        case 'stock-desc': return Math.max(0, Number(b.stock) || 0) - Math.max(0, Number(a.stock) || 0) || compareNameAsc(a, b);
        case 'price-asc': return (Number(a.price) || 0) - (Number(b.price) || 0) || compareNameAsc(a, b);
        case 'price-desc': return (Number(b.price) || 0) - (Number(a.price) || 0) || compareNameAsc(a, b);
        case 'code-asc': return ES_COLLATOR.compare(String(a.code || ''), String(b.code || '')) || compareNameAsc(a, b);
        case 'code-desc': return ES_COLLATOR.compare(String(b.code || ''), String(a.code || '')) || compareNameAsc(a, b);
        case 'supplier-asc': return ES_COLLATOR.compare(String(a.supplier || 'zzz'), String(b.supplier || 'zzz')) || compareNameAsc(a, b);
        case 'supplier-desc': return ES_COLLATOR.compare(String(b.supplier || ''), String(a.supplier || '')) || compareNameAsc(a, b);
        default: return compareNameAsc(a, b);
      }
    });
  }, [baseFilteredInventory, deferredSearchTerm, sortBy]);

  const existingCodes = useMemo(
    () => (isModalOpen ? inventory.map((p) => p.code || '') : EMPTY_CODES),
    [isModalOpen, inventory]
  );
  const todayKey = useMemo(() => new Date().toISOString().split('T')[0], []);

  const hasFilters = Boolean(searchTerm.trim() || supplierTerm.trim() || stockFilter !== 'all' || expirationFilter !== 'all' || sortBy !== 'name-asc');

  return (
    <div className="module-flush">
      {/* Barra operativa superior al ras */}
      <div
        style={{
          padding: '8px 18px',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-strip-bg)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div className="pos-segment" style={{ gridTemplateColumns: 'repeat(4, auto)' }}>
          {(
            [
              { id: 'all', label: 'Todos' },
              { id: 'low', label: `Stock Bajo (${invKpis.lowCount})` },
              { id: 'out', label: 'Agotados' },
              { id: 'ok', label: 'En Stock' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStockFilter(item.id)}
              className={`pos-segment-btn${stockFilter === item.id ? ' is-active' : ''}`}
              style={{ padding: '0 12px' }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn btn-outline" onClick={() => navigate('/inventory-lookup')} style={{ height: '32px', padding: '0 11px', fontSize: '0.78rem' }}>
            <ScanSearch size={14} /> Consulta
          </button>
          <button type="button" className="btn btn-outline" onClick={() => openBarcodeGenerator(null)} style={{ height: '32px', padding: '0 11px', fontSize: '0.78rem', borderColor: 'var(--accent-primary)', color: 'var(--pos-accent-text)' }}>
            <Barcode size={14} /> Códigos de Barra
          </button>
          <button type="button" className="btn btn-outline" onClick={() => setIsImportModalOpen(true)} style={{ height: '32px', padding: '0 11px', fontSize: '0.78rem' }}>
            <FileSpreadsheet size={14} /> Importar
          </button>
          <button
            type="button"
            className="btn btn-outline"
            disabled={isExportingExcel}
            onClick={() => {
              if (filteredInventory.length === 0) {
                showExportNotice('Sin productos para exportar', 'No hay artículos visibles con los filtros actuales.', true);
                return;
              }
              setIsExcelModalOpen(true);
            }}
            style={{ height: '32px', padding: '0 11px', fontSize: '0.78rem' }}
          >
            <Download size={14} /> {isExportingExcel ? 'Generando...' : 'Exportar Excel'}
          </button>
          <button data-guide="inv-add-btn" type="button" className="btn btn-primary" onClick={() => handleOpenModal(null)} style={{ height: '32px', padding: '0 13px', fontSize: '0.78rem' }}>
            <Plus size={15} /> Nuevo Producto
          </button>
        </div>
      </div>

      {/* Franja KPI de 4 columnas */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-surface)',
          flexShrink: 0,
        }}
      >
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Catálogo activo</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '2px' }}>
            {inventory.length} <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-muted)' }}>({invKpis.totalUnits.toLocaleString()} uds.)</span>
          </div>
        </div>
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Inversión en costo</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '2px' }}>
            {currency}{invKpis.totalCostValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Valor de venta</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--pos-accent-text)', marginTop: '2px' }}>
            {currency}{invKpis.totalRetailValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
        <div style={{ padding: '10px 18px' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Alertas bajo mínimo</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: invKpis.lowCount > 0 ? 'var(--accent-danger)' : 'var(--accent-success)', marginTop: '2px' }}>
            {invKpis.lowCount}
          </div>
        </div>
      </div>

      {/* Franja de búsqueda y filtros pegada encima de la tabla */}
      <div
        style={{
          padding: '10px 18px',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-strip-bg)',
          display: 'grid',
          gridTemplateColumns: 'minmax(220px, 1.7fr) minmax(165px, 1fr) minmax(165px, 0.9fr) minmax(165px, 0.9fr) auto',
          gap: '8px',
          alignItems: 'end',
          flexShrink: 0,
        }}
      >
        <div>
          <label className="pos-form-label">Buscar por código, nombre, referencia o atributo</label>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              type="text"
              placeholder="Código, nombre, vehículo, IMEI, lote..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pos-input"
              style={{ paddingLeft: '32px' }}
            />
          </div>
        </div>

        <div>
          <label className="pos-form-label"><Truck size={11} /> Suplidor</label>
          <input
            type="text"
            placeholder="Filtrar por suplidor..."
            value={supplierTerm}
            onChange={(e) => setSupplierTerm(e.target.value)}
            className="pos-input"
          />
        </div>

        <div>
          <label className="pos-form-label">Ordenar catálogo</label>
          <RadixSelect
            value={sortBy}
            onValueChange={(v) => setSortBy(v as InventorySortKey)}
            options={SORT_OPTIONS}
            ariaLabel="Ordenar inventario"
          />
        </div>

        <div>
          <label className="pos-form-label">Caducidad</label>
          <RadixSelect
            value={expirationFilter}
            onValueChange={(v) => setExpirationFilter(v as 'all' | 'soon' | 'expired')}
            options={EXPIRATION_OPTIONS}
            ariaLabel="Filtrar por caducidad"
          />
        </div>

        <div>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setSupplierTerm('');
                setStockFilter('all');
                setExpirationFilter('all');
                setSortBy('name-asc');
              }}
              className="btn btn-outline"
              style={{ height: '33px', padding: '0 12px', fontSize: '0.78rem' }}
            >
              <RotateCcw size={13} /> Limpiar
            </button>
          )}
        </div>
      </div>

      {/* Tabla a pantalla completa pegada */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'var(--pos-surface)', display: 'flex', flexDirection: 'column' }}>
        <table className="pos-table">
          <thead>
            <tr>
              <th onClick={() => toggleColumnSort('code')} style={{ paddingLeft: '18px', cursor: 'pointer', userSelect: 'none' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>Código {renderSortIcon('code')}</span>
              </th>
              <th onClick={() => toggleColumnSort('name')} style={{ cursor: 'pointer', userSelect: 'none' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>Producto {renderSortIcon('name')}</span>
              </th>
              <th onClick={() => toggleColumnSort('supplier')} style={{ cursor: 'pointer', userSelect: 'none' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>Suplidor {renderSortIcon('supplier')}</span>
              </th>
              <th style={{ textAlign: 'right' }}>Costo</th>
              <th onClick={() => toggleColumnSort('price')} style={{ textAlign: 'right', cursor: 'pointer', userSelect: 'none' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', justifyContent: 'flex-end' }}>Precio {renderSortIcon('price')}</span>
              </th>
              <th style={{ textAlign: 'center' }}>Margen</th>
              <th onClick={() => toggleColumnSort('stock')} style={{ textAlign: 'center', cursor: 'pointer', userSelect: 'none' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', justifyContent: 'center' }}>Stock {renderSortIcon('stock')}</span>
              </th>
              <th style={{ textAlign: 'right', paddingRight: '18px', width: '116px' }}>Acciones</th>
            </tr>
          </thead>
          {filteredInventory.length > 0 && (
            <tbody>
              {filteredInventory.slice(0, visibleRows).map((product) => {
                const priceNum = Number(product.price) || 0;
                const costNum = Number(product.costPrice) || 0;
                const margin = costNum > 0 && priceNum > 0 ? ((priceNum - costNum) / priceNum) * 100 : 0;
                const marginColor = margin >= 30 ? 'var(--accent-success)' : margin >= 15 ? 'var(--accent-warning)' : 'var(--accent-danger)';
                const safeStock = Math.max(0, Number(product.stock) || 0);
                const minStock = getMinStock(product);
                const isLowStock = safeStock <= 0 || (minStock > 0 && safeStock < minStock);
                const expDateStr = String(product.expirationDate || '').trim().slice(0, 10);
                const isExpired = Boolean(expDateStr && expDateStr <= todayKey);
                const metaTags = [
                  product.vehicleCompatibility ? `Compat: ${product.vehicleCompatibility}` : '',
                  product.size ? `Talla ${product.size}` : '',
                  product.color || '',
                  product.brand || '',
                  product.imeiSerial ? `IMEI ${product.imeiSerial}` : '',
                  product.batchNumber ? `Lote ${product.batchNumber}` : '',
                ].filter(Boolean);
                const unitSuffix = product.unitOfMeasure && product.unitOfMeasure !== 'Unidad' ? ` ${product.unitOfMeasure}` : '';

                return (
                  <tr key={product.id}>
                    <td className="pos-num" style={{ padding: '9px 12px 9px 18px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      {product.code || '—'}
                    </td>
                    <td style={{ padding: '9px 12px' }}>
                      <div style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{product.name}</div>
                      {(metaTags.length > 0 || expDateStr) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '2px', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                          {metaTags.map((t, i) => <span key={i}>{t}</span>)}
                          {expDateStr && (
                            <span style={{ fontWeight: 700, color: isExpired ? 'var(--accent-danger)' : 'var(--accent-warning)' }}>
                              {isExpired ? `Vencido ${expDateStr}` : `Vence ${expDateStr}`}
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '9px 12px', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      {product.supplier || '—'}
                    </td>
                    <td className="pos-num" style={{ padding: '9px 12px', textAlign: 'right', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      {costNum > 0 ? `${currency}${costNum.toFixed(2)}` : '—'}
                    </td>
                    <td className="pos-num" style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 700, fontSize: '0.85rem', color: 'var(--pos-accent-text)' }}>
                      {currency}{priceNum.toFixed(2)}
                    </td>
                    <td className="pos-num" style={{ padding: '9px 12px', textAlign: 'center', fontSize: '0.76rem', fontWeight: 700, color: margin > 0 ? marginColor : 'var(--text-muted)' }}>
                      {margin > 0 ? `${margin.toFixed(0)}%` : '—'}
                    </td>
                    <td className="pos-num" style={{ padding: '9px 12px', textAlign: 'center' }}>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontWeight: 700,
                          fontSize: '0.78rem',
                          background: isLowStock ? 'var(--accent-danger-light)' : 'var(--accent-success-light)',
                          color: isLowStock ? 'var(--accent-danger)' : 'var(--accent-success)',
                        }}
                      >
                        {safeStock}{unitSuffix}
                      </span>
                    </td>
                    <td style={{ padding: '9px 18px 9px 8px', textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: '4px' }}>
                        <button type="button" onClick={() => openBarcodeGenerator(product)} title="Código de Barras" style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--pos-accent-text)' }}>
                          <Barcode size={14} />
                        </button>
                        <button type="button" onClick={() => handleOpenModal(product)} title="Editar" style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--text-primary)' }}>
                          <Edit size={14} />
                        </button>
                        <button type="button" onClick={() => { setProductToDelete(product); setIsDeleteModalOpen(true); }} title="Eliminar" style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--accent-danger)' }}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          )}
        </table>

        {filteredInventory.length === 0 && (
          <div className="pos-cart-empty">
            <p style={{ margin: '0 0 4px', fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              No se encontraron productos con estos filtros
            </p>
            <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
              Prueba otra búsqueda o presiona Nuevo Producto para agregar artículos.
            </p>
          </div>
        )}

        {filteredInventory.length > visibleRows && (
          <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border-light)', display: 'flex', justifyContent: 'center', gap: '10px', background: 'var(--pos-strip-bg)' }}>
            <button type="button" className="btn btn-outline" onClick={() => setVisibleRows((r) => r + ROWS_PER_PAGE)}>
              Mostrar más (+{Math.min(ROWS_PER_PAGE, filteredInventory.length - visibleRows)})
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setVisibleRows(filteredInventory.length)}>
              Mostrar todos ({filteredInventory.length})
            </button>
          </div>
        )}
      </div>

      <ProductFormModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSaveProduct}
        initialData={editingProduct}
        suppliers={suppliers}
        existingCodes={existingCodes}
        onOpenBarcodeModal={openBarcodeGenerator}
      />

      <ConfirmDeleteModal
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={handleConfirmDelete}
        itemName={productToDelete?.name || ''}
      />

      <ImportExcelModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onSaveBatch={handleSaveBatch}
      />

      <ExcelExportModal
        isOpen={isExcelModalOpen}
        onClose={() => setIsExcelModalOpen(false)}
        title="Exportar Inventario"
        subtitle={`${filteredInventory.length} artículo(s) seleccionados`}
        reports={INVENTORY_EXCEL_REPORTS}
        isExporting={isExportingExcel}
        onConfirm={handleConfirmExportExcel}
      />

      {exportNotice && (
        <div
          style={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            background: 'var(--pos-surface)',
            color: 'var(--text-primary)',
            border: `1px solid ${exportNotice.isError ? 'var(--accent-danger)' : 'var(--accent-success)'}`,
            padding: '12px 16px',
            borderRadius: '10px',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            boxShadow: 'var(--shadow-lg)',
            maxWidth: '440px',
          }}
        >
          {exportNotice.isError ? <AlertTriangle size={18} color="var(--accent-danger)" /> : <CheckCircle2 size={18} color="var(--accent-success)" />}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: '0.86rem', fontWeight: 700 }}>{exportNotice.title}</div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>{exportNotice.detail}</div>
            {!exportNotice.isError && (
              <button
                type="button"
                onClick={() => {
                  if (exportNotice.savedPath) void revealFileInExplorer(exportNotice.savedPath);
                  else void openDataFolderInExplorer('Reportes_Excel');
                }}
                className="btn btn-outline"
                style={{ marginTop: '6px', height: '26px', padding: '0 8px', fontSize: '0.72rem' }}
              >
                <FolderOpen size={12} /> Ver en Explorador
              </button>
            )}
          </div>
          <X size={16} style={{ cursor: 'pointer', color: 'var(--text-muted)' }} onClick={() => setExportNotice(null)} />
        </div>
      )}
    </div>
  );
};

export default Inventory;
