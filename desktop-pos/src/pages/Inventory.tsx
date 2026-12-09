import React, { useState, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Search, Plus, Filter, Truck, Edit, Trash2, ChevronDown, AlertTriangle, FileSpreadsheet, Download, Barcode, CheckCircle2, X, FolderOpen, ArrowUpDown, ArrowUp, ArrowDown, ScanSearch } from 'lucide-react';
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
import { addInventoryItem, updateInventoryItem, deleteInventoryItem, adjustInventoryStock } from '../firebase/inventoryService';

const INVENTORY_EXCEL_REPORTS: ExcelReportOption[] = [
  {
    id: 'inv_resumen',
    label: 'Resumen Ejecutivo de Inventario',
    description: 'KPIs de inversión, valor de venta, ganancia potencial, categorías y 1 gráfica de barras sobria.',
    defaultExecutive: true,
  },
  {
    id: 'inv_detalle',
    label: 'Detalle de Productos (Orden A-Z)',
    description: 'Catálogo completo ordenado alfabéticamente con stock, costos, precios y fórmulas verificadas.',
    defaultExecutive: true,
  },
  {
    id: 'inv_alertas',
    label: 'Alertas de Stock Bajo y Vencimientos',
    description: 'Lista de productos agotados, por debajo del mínimo y próximos a vencer o vencidos.',
    defaultExecutive: false,
  },
  {
    id: 'inv_compras',
    label: 'Plan de Compras por Proveedor',
    description: 'Sugerencia de reabastecimiento agrupada por suplidor con inversión estimada.',
    defaultExecutive: false,
  },
];

// Pintar miles de filas a la vez traba la entrada a la pantalla; la búsqueda sigue cubriendo todo.
const ROWS_PER_PAGE = 100;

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
  String(a?.name || '').localeCompare(String(b?.name || ''), 'es', { sensitivity: 'base', numeric: true });

const Inventory = ({ inventory, suppliers, showToast }: { inventory: any[], setInventory: (inv: any[]) => void, suppliers?: any[], showToast?: (m: string, t?: 'success'|'error'|'info') => void }) => {
  const { userData, companyId, firebaseUser } = useAuth();
  const { config } = useBusiness();
  const navigate = useNavigate();
  const location = useLocation();
  const currentCompanyId = userData?.companyId || companyId || (firebaseUser as any)?.uid || 'local';
  const [searchTerm, setSearchTerm] = useState('');
  const [supplierTerm, setSupplierTerm] = useState('');
  const [stockFilter, setStockFilter] = useState(''); // 'low' | 'ok' | ''
  const [expirationFilter, setExpirationFilter] = useState(''); // 'soon' | 'expired' | ''
  const [sortBy, setSortBy] = useState<InventorySortKey>('name-asc'); // Alfabético A-Z por defecto siempre
  const [showFilters, setShowFilters] = useState(false);

  const toggleColumnSort = (field: 'name' | 'code' | 'supplier' | 'price' | 'stock') => {
    setSortBy((prev) => {
      const asc = `${field}-asc` as InventorySortKey;
      const desc = `${field}-desc` as InventorySortKey;
      return prev === asc ? desc : asc;
    });
  };

  const renderSortIcon = (field: 'name' | 'code' | 'supplier' | 'price' | 'stock') => {
    if (sortBy === `${field}-asc`) return <ArrowUp size={13} style={{ color: 'var(--accent-primary)' }} />;
    if (sortBy === `${field}-desc`) return <ArrowDown size={13} style={{ color: 'var(--accent-primary)' }} />;
    return <ArrowUpDown size={12} style={{ opacity: 0.35 }} />;
  };

  const activeFilterCount = [stockFilter, expirationFilter].filter(Boolean).length;
  
  // Estados para el Modal de Formulario
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<any | null>(null);
  // Estados para el Modal de Confirmación de Eliminación
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [productToDelete, setProductToDelete] = useState<any | null>(null);
  const [visibleRows, setVisibleRows] = useState(ROWS_PER_PAGE);
  const [exportNotice, setExportNotice] = useState<{ title: string; detail: string; isError?: boolean; savedPath?: string | null } | null>(null);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);

  const showExportNotice = (title: string, detail: string, isError = false, savedPath?: string | null) => {
    setExportNotice({ title, detail, isError, savedPath });
    setTimeout(() => setExportNotice(null), 6500);
  };

  React.useEffect(() => {
    setVisibleRows(ROWS_PER_PAGE);
  }, [searchTerm, supplierTerm, stockFilter, expirationFilter, sortBy]);

  // Producto nuevo pedido desde la pantalla de códigos de barras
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

  // Escáner Inteligente (Barcode 1D vs QR con nombre) + Tecla ESC para volver a buscar otro ítem
  React.useEffect(() => {
    const detector = createScanDetector();

    const handleKeyDown = async (e: KeyboardEvent) => {
      if (isModalOpen || isImportModalOpen || isDeleteModalOpen) return;

      if (e.key === 'Escape') {
        if (showFilters) {
          e.preventDefault();
          setShowFilters(false);
          return;
        }
        if (searchTerm.trim() !== '' || supplierTerm.trim() !== '') {
          e.preventDefault();
          setSearchTerm('');
          setSupplierTerm('');
          return;
        }
      }

      // Ignorar si el usuario está escribiendo en un input
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;

      const { code: scannedRaw } = detector.push(e.key, e.timeStamp);
      if (!scannedRaw) return;

      e.preventDefault();
      const kind = classifyScannedPayload(scannedRaw);

      if (kind === 'qr-text') {
        // El QR contiene un nombre/descripción: buscar si existe por nombre o abrir nuevo con ese nombre (NO en código)
        const qrName = extractProductNameFromQr(scannedRaw);
        const byName = inventory.find(p => String(p.name ?? '').trim().toLowerCase() === qrName.toLowerCase());
        if (byName) {
          if (showToast) showToast(`Producto encontrado por QR: ${byName.name}`, 'info');
          handleOpenModal(byName);
        } else {
          setEditingProduct({ code: '', name: qrName, price: '', costPrice: '', stock: '', minStock: 5, category: config.defaultCategories[0] });
          setIsModalOpen(true);
          if (showToast) showToast('QR detectado: se colocó en el Nombre del producto.', 'info');
        }
        return;
      }

      const scannedCode = scannedRaw;
      const existing = inventory.find(p => String(p.code ?? '').trim().toLowerCase() === scannedCode.toLowerCase());
      if (existing) {
        if (showToast) showToast(`El producto ${existing.name} ya existe.`, 'info');
        handleOpenModal(existing);
        return;
      }

      // Producto nuevo por código de barras -> Abrir modal y buscar autocompletado solo si es numérico
      const isNumericBarcode = /^\d{8,14}$/.test(scannedCode);
      setEditingProduct({
        code: scannedCode,
        name: isNumericBarcode ? 'Buscando con IA...' : '',
        price: '',
        costPrice: '',
        stock: '',
        minStock: 5,
        category: config.defaultCategories[0]
      });
      setIsModalOpen(true);

      if (isNumericBarcode) {
        if (showToast) showToast('Escaneado. Buscando producto en la nube...', 'info');
        try {
          const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${scannedCode}.json`);
          const data = await res.json();
          if (data.status === 1 && data.product) {
            setEditingProduct((prev: any) => ({
              ...prev,
              name: data.product.product_name || data.product.generic_name || '',
            }));
            if (showToast) showToast('¡Producto autocompletado con éxito!', 'success');
          } else {
            setEditingProduct((prev: any) => ({ ...prev, name: '' }));
          }
        } catch (err) {
          console.error(err);
          setEditingProduct((prev: any) => ({ ...prev, name: '' }));
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [inventory, showToast, isModalOpen, isImportModalOpen, isDeleteModalOpen, showFilters, searchTerm, supplierTerm, config.defaultCategories]);

  const handleOpenModal = (product: any | null = null) => {
    setEditingProduct(product);
    setIsModalOpen(true);
  };

  const openBarcodeGenerator = (product: any | null = null) => {
    navigate('/barcode-generator', { state: { product } });
  };

  const handleSaveBatch = async (items: any[]) => {
    // Códigos ya usados (inventario actual + los que vienen antes en el mismo Excel)
    const usedCodes = new Set(inventory.map(p => String(p.code ?? '').trim()).filter(Boolean));
    const toAdd: any[] = [];
    let skippedDuplicates = 0;
    let skippedEmpty = 0;

    for (const item of items) {
      const name = String(item.name ?? '').trim();
      if (!name) { skippedEmpty++; continue; }
      const code = String(item.code ?? '').trim();
      if (code && usedCodes.has(code)) { skippedDuplicates++; continue; }
      if (code) usedCodes.add(code);

      toAdd.push({
        ...item,
        name,
        code,
        companyId: currentCompanyId,
        dateAdded: new Date().toISOString().split('T')[0]
      });
    }

    // En paralelo: antes iba uno por uno y sin internet cada producto se quedaba esperando
    const results = await Promise.allSettled(toAdd.map(p => addInventoryItem(currentCompanyId, p)));
    const addedCount = results.filter(r => r.status === 'fulfilled').length;
    const failedCount = results.length - addedCount;
    results.forEach(r => { if (r.status === 'rejected') console.error('Error importing item:', r.reason); });

    if (showToast) {
      const extras: string[] = [];
      if (skippedDuplicates) extras.push(`${skippedDuplicates} con código repetido`);
      if (skippedEmpty) extras.push(`${skippedEmpty} sin nombre`);
      if (failedCount) extras.push(`${failedCount} con error`);
      showToast(
        `Se importaron ${addedCount} productos${extras.length ? ` (omitidos: ${extras.join(', ')})` : ''}`,
        failedCount ? 'error' : 'success'
      );
    }
  };

  const handleSaveProduct = async (productData: any) => {
    // Validación de código de barras duplicado con normalización
    const cleanCode = String(productData.code ?? '').trim();
    if (cleanCode !== '') {
      const duplicate = inventory.find(p => String(p.code ?? '').trim() === cleanCode && p.id !== productData.id);
      if (duplicate) {
        if (showToast) showToast(`El código de barras "${cleanCode}" ya pertenece a: ${duplicate.name}`, 'error');
        return false;
      }
    }

    try {
      if (productData.id) {
        // Editar producto existente. El stock se aplica como DIFERENCIA respecto al valor
        // que tenía cuando se abrió el formulario: así no se pisan las ventas/entradas
        // que ocurrieron mientras el formulario estaba abierto.
        const original = (editingProduct && editingProduct.id === productData.id)
          ? editingProduct
          : inventory.find(p => p.id === productData.id);
        const originalStock = Number(original?.stock) || 0;
        const newStock = Number(productData.stock) || 0;
        const { stock: _ignored, ...otherFields } = productData;
        await updateInventoryItem(productData.id, otherFields);
        if (newStock !== originalStock) {
          await adjustInventoryStock(productData.id, newStock - originalStock);
        }
        if (showToast) showToast('Producto actualizado correctamente', 'success');
      } else {
        // Guardar nuevo producto
        await addInventoryItem(currentCompanyId, productData);
        if (showToast) showToast('Producto agregado exitosamente al inventario', 'success');
      }
      setIsModalOpen(false);
      return true;
    } catch (error: any) {
      console.error('Error al guardar el producto:', error);
      const errorMsg = error?.message ? `Error: ${error.message}` : 'Error al guardar el producto';
      if (showToast) showToast(errorMsg, 'error');
      return false;
    }
  };

  const handleDeleteRequest = (product: any) => {
    setProductToDelete(product);
    setIsDeleteModalOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (productToDelete?.id) {
      try {
        await deleteInventoryItem(productToDelete.id);
        if (showToast) showToast('Producto eliminado', 'success');
      } catch (error) {
        console.error(error);
        if (showToast) showToast('Error al eliminar', 'error');
      }
    }
    setIsDeleteModalOpen(false);
    setProductToDelete(null);
  };

  const handleOpenExcelModal = () => {
    if (isExportingExcel) return;
    if (filteredInventory.length === 0) {
      showExportNotice('Sin productos para exportar', 'No hay artículos visibles con los filtros actuales.', true);
      return;
    }
    setIsExcelModalOpen(true);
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
          currency: userData?.currency || '$',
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
      const modeLabel = excelConfig.style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
      showExportNotice(
        countFiles > 1 ? `${countFiles} archivos Excel de Inventario` : `Excel ${modeLabel} generado`,
        countFiles > 1
          ? `${res.count} producto(s) · Guardados en Documentos\\SchopyPOS\\Reportes_Excel`
          : `${res.fileName} · ${res.count} producto(s) · ${excelConfig.reports.length} hoja(s)`,
        false,
        res.savedPath
      );
    } catch (err) {
      console.error('Error exportando inventario a Excel:', err);
      showExportNotice('Error al exportar Excel', 'No se pudo generar el archivo. Intenta nuevamente.', true);
    } finally {
      setIsExportingExcel(false);
    }
  };

  const clearAllFilters = () => {
    setSearchTerm('');
    setSupplierTerm('');
    setStockFilter('');
    setExpirationFilter('');
  };

  // Lógica de filtrado y ordenamiento (Alfabético A-Z por defecto siempre, con alternancia)
  const filteredInventory = useMemo(() => {
    let result = [...inventory];

    // Filtro por proveedor (seguro ante productos sin suplidor)
    if (supplierTerm.trim()) {
      const supQuery = supplierTerm.trim().toLowerCase();
      result = result.filter(p => String(p.supplier || '').toLowerCase().includes(supQuery));
    }

    // Filtro por estado de stock
    if (stockFilter === 'low') {
      result = result.filter(p => (Number(p.stock) || 0) < (Number(p.minStock) || 20));
    } else if (stockFilter === 'ok') {
      result = result.filter(p => (Number(p.stock) || 0) >= (Number(p.minStock) || 20));
    }

    // Filtro por caducidad
    if (expirationFilter) {
      const today = new Date();
      const thirtyDays = new Date();
      thirtyDays.setDate(today.getDate() + 30);
      if (expirationFilter === 'soon') {
        result = result.filter(p => {
          if (!p.expirationDate) return false;
          const exp = new Date(p.expirationDate);
          return exp > today && exp <= thirtyDays;
        });
      } else if (expirationFilter === 'expired') {
        result = result.filter(p => {
          if (!p.expirationDate) return false;
          return new Date(p.expirationDate) <= today;
        });
      }
    }

    // Búsqueda inteligente estricta para códigos de barras y tolerante para texto
    if (searchTerm.trim()) {
      result = smartSearch(result, searchTerm, ['name', 'code', 'referenceCode', 'supplier', 'category']);
    }

    // Ordenamiento determinista (evita saltos visuales y mantiene A-Z por defecto)
    result = [...result].sort((a, b) => {
      switch (sortBy) {
        case 'name-asc':
          return compareNameAsc(a, b);
        case 'name-desc':
          return compareNameAsc(b, a);
        case 'date-desc': {
          const diff = getItemTimestamp(b) - getItemTimestamp(a);
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'date-asc': {
          const diff = getItemTimestamp(a) - getItemTimestamp(b);
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'stock-asc': {
          const diff = (Number(a.stock) || 0) - (Number(b.stock) || 0);
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'stock-desc': {
          const diff = (Number(b.stock) || 0) - (Number(a.stock) || 0);
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'price-asc': {
          const diff = (Number(a.price) || 0) - (Number(b.price) || 0);
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'price-desc': {
          const diff = (Number(b.price) || 0) - (Number(a.price) || 0);
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'code-asc': {
          const diff = String(a.code || '').localeCompare(String(b.code || ''), 'es', { sensitivity: 'base', numeric: true });
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'code-desc': {
          const diff = String(b.code || '').localeCompare(String(a.code || ''), 'es', { sensitivity: 'base', numeric: true });
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'supplier-asc': {
          const diff = String(a.supplier || 'zzz').localeCompare(String(b.supplier || 'zzz'), 'es', { sensitivity: 'base', numeric: true });
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        case 'supplier-desc': {
          const diff = String(b.supplier || '').localeCompare(String(a.supplier || ''), 'es', { sensitivity: 'base', numeric: true });
          return diff !== 0 ? diff : compareNameAsc(a, b);
        }
        default:
          return compareNameAsc(a, b);
      }
    });

    return result;
  }, [inventory, searchTerm, supplierTerm, stockFilter, expirationFilter, sortBy]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Contenedor Principal */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '24px', overflow: 'hidden' }}>
        
        {/* Cabecera del Inventario */}
        <div className="flex-between" style={{ marginBottom: '24px' }}>
          <div>
            <h1 style={{ fontSize: '1.75rem', fontWeight: 800 }}>Inventario</h1>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Gestión de productos y existencias</p>
          </div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button
              className="btn btn-outline"
              onClick={() => navigate('/inventory-lookup')}
              style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700 }}
              title="Abrir módulo dedicado de consulta rápida y conteo físico"
            >
              <ScanSearch size={18} /> Consulta / Conteo
            </button>
            <button
              className="btn btn-outline"
              onClick={() => openBarcodeGenerator(null)}
              style={{ display: 'flex', alignItems: 'center', gap: '8px', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)', fontWeight: 700 }}
            >
              <Barcode size={18} /> Crear Código de Barras
            </button>
            <button className="btn" onClick={() => setIsImportModalOpen(true)} style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--bg-app)', border: '1px solid var(--border-medium)' }}>
              <FileSpreadsheet size={18} /> Importar
            </button>
            <button
              className="btn"
              onClick={handleOpenExcelModal}
              disabled={isExportingExcel}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                background: 'var(--bg-app)',
                border: '1px solid var(--border-medium)',
                opacity: isExportingExcel ? 0.65 : 1,
                cursor: isExportingExcel ? 'wait' : 'pointer',
              }}
            >
              <Download size={18} /> {isExportingExcel ? 'Generando Excel...' : 'Exportar Excel'}
            </button>
            <button data-guide="inv-add-btn" className="btn btn-primary" onClick={() => handleOpenModal()} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Plus size={18} /> Nuevo Producto
            </button>
          </div>
        </div>

        {/* Toolbar de Filtros y Búsqueda */}
        <div className="card" style={{ padding: '16px', marginBottom: '24px', display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
          
          {/* Búsqueda por Nombre / Código */}
          <div className="search-bar" style={{ flex: '1 1 240px', display: 'flex', alignItems: 'center', background: 'var(--bg-app)', padding: '10px 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-medium)', gap: '8px' }}>
            <Search size={18} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
            <input 
              type="text" 
              placeholder="Buscar por código o nombre (ESC limpia)..." 
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{ background: 'transparent', border: 'none', color: 'var(--text-primary)', width: '100%', outline: 'none' }}
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                title="Limpiar búsqueda (ESC)"
                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '2px', display: 'flex' }}
              >
                <X size={15} />
              </button>
            )}
          </div>

          {/* Búsqueda por Proveedor (Suplidor) */}
          <div className="search-bar" style={{ flex: '1 1 190px', display: 'flex', alignItems: 'center', background: 'var(--bg-app)', padding: '10px 14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-medium)', gap: '8px' }}>
            <Truck size={18} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
            <input 
              type="text" 
              placeholder="Buscar suplidor..." 
              value={supplierTerm}
              onChange={(e) => setSupplierTerm(e.target.value)}
              style={{ background: 'transparent', border: 'none', color: 'var(--text-primary)', width: '100%', outline: 'none' }}
            />
            {supplierTerm && (
              <button
                type="button"
                onClick={() => setSupplierTerm('')}
                title="Limpiar suplidor"
                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '2px', display: 'flex' }}
              >
                <X size={15} />
              </button>
            )}
          </div>

          {/* Selector de Ordenamiento (A-Z por defecto siempre) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--bg-app)', padding: '8px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-medium)' }}>
            <ArrowUpDown size={16} style={{ color: 'var(--accent-primary)', flexShrink: 0 }} />
            <select
              aria-label="Ordenar inventario por"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as InventorySortKey)}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-primary)',
                fontSize: '0.86rem',
                fontWeight: 600,
                outline: 'none',
                cursor: 'pointer',
              }}
            >
              <option value="name-asc">Nombre (A → Z)</option>
              <option value="name-desc">Nombre (Z → A)</option>
              <option value="date-desc">Fecha (Más recientes)</option>
              <option value="date-asc">Fecha (Más antiguos)</option>
              <option value="stock-asc">Stock (Menor → Mayor)</option>
              <option value="stock-desc">Stock (Mayor → Menor)</option>
              <option value="price-asc">Precio (Menor → Mayor)</option>
              <option value="price-desc">Precio (Mayor → Menor)</option>
              <option value="code-asc">Código (A → Z)</option>
              <option value="supplier-asc">Suplidor (A → Z)</option>
            </select>
          </div>

          {/* Botón Filtros Avanzados */}
          <div style={{ position: 'relative' }}>
            <button 
              className="btn btn-outline" 
              style={{ padding: '10px 16px', display: 'flex', alignItems: 'center', gap: '8px', borderColor: showFilters ? 'var(--accent-primary)' : undefined, color: showFilters ? 'var(--accent-primary)' : undefined }} 
              onClick={() => setShowFilters(!showFilters)}
            >
              <Filter size={18} /> Filtros
              {activeFilterCount > 0 && (
                <span style={{ background: 'var(--accent-primary)', color: 'white', borderRadius: '50%', width: '18px', height: '18px', fontSize: '0.7rem', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>{activeFilterCount}</span>
              )}
              <ChevronDown size={14} style={{ transform: showFilters ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }} />
            </button>

            {showFilters && (
              <div style={{
                position: 'absolute',
                top: 'calc(100% + 8px)',
                right: 0,
                background: 'var(--bg-card)',
                border: '1px solid var(--border-medium)',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'var(--shadow-lg)',
                zIndex: 50,
                padding: '16px',
                width: '280px',
                display: 'flex',
                flexDirection: 'column',
                gap: '16px'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>Filtros Avanzados</span>
                  <button 
                    onClick={clearAllFilters} 
                    style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600 }}
                  >
                    Limpiar Todo
                  </button>
                </div>

                {/* Filtro por Estado de Stock */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Estado de Stock</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    {[
                      { value: 'low', label: 'Stock Bajo', color: 'var(--accent-danger)' },
                      { value: 'ok', label: 'En Stock', color: '#10B981' }
                    ].map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setStockFilter(stockFilter === opt.value ? '' : opt.value)}
                        style={{
                          flex: 1,
                          padding: '6px 10px',
                          borderRadius: '8px',
                          fontSize: '0.75rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          border: '1px solid',
                          borderColor: stockFilter === opt.value ? opt.color : 'var(--border-medium)',
                          background: stockFilter === opt.value ? `${opt.color}15` : 'transparent',
                          color: stockFilter === opt.value ? opt.color : 'var(--text-secondary)',
                          transition: 'all 0.2s',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        {opt.value === 'low' && <AlertTriangle size={12} />}
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Filtro por Caducidad */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Caducidad</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    {[
                      { value: 'soon', label: 'Por Vencer (30d)', color: '#f59e0b' },
                      { value: 'expired', label: 'Vencido', color: 'var(--accent-danger)' }
                    ].map(opt => (
                      <button
                        key={opt.value}
                        onClick={() => setExpirationFilter(expirationFilter === opt.value ? '' : opt.value)}
                        style={{
                          flex: 1,
                          padding: '6px 10px',
                          borderRadius: '8px',
                          fontSize: '0.75rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          border: '1px solid',
                          borderColor: expirationFilter === opt.value ? opt.color : 'var(--border-medium)',
                          background: expirationFilter === opt.value ? `${opt.color}15` : 'transparent',
                          color: expirationFilter === opt.value ? opt.color : 'var(--text-secondary)',
                          transition: 'all 0.2s',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px'
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Resumen de filtros activos */}
                {activeFilterCount > 0 && (
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', borderTop: '1px solid var(--border-light)', paddingTop: '8px' }}>
                    {filteredInventory.length} producto{filteredInventory.length !== 1 ? 's' : ''} encontrado{filteredInventory.length !== 1 ? 's' : ''}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Tabla de Productos */}
        <div className="card" style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--border-light)', background: 'var(--bg-app)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            <span>
              Mostrando <strong style={{ color: 'var(--text-primary)' }}>{Math.min(visibleRows, filteredInventory.length)}</strong> de{' '}
              <strong style={{ color: 'var(--text-primary)' }}>{filteredInventory.length}</strong> producto(s)
              {filteredInventory.length !== inventory.length && ` (de ${inventory.length} totales en catálogo)`}
            </span>
            {sortBy !== 'name-asc' && (
              <button
                type="button"
                onClick={() => setSortBy('name-asc')}
                style={{ background: 'none', border: 'none', color: 'var(--accent-primary)', fontWeight: 700, fontSize: '0.78rem', cursor: 'pointer' }}
              >
                Volver a orden A → Z
              </button>
            )}
          </div>
          <div style={{ overflowX: 'auto', flex: 1 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
              <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-card)', zIndex: 1, boxShadow: '0 1px 2px rgba(0,0,0,0.1)' }}>
                <tr>
                  <th onClick={() => toggleColumnSort('code')} style={{ padding: '16px', borderBottom: '1px solid var(--border-medium)', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem', cursor: 'pointer', userSelect: 'none' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>Código {renderSortIcon('code')}</span>
                  </th>
                  <th onClick={() => toggleColumnSort('name')} style={{ padding: '16px', borderBottom: '1px solid var(--border-medium)', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem', cursor: 'pointer', userSelect: 'none' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>Producto {renderSortIcon('name')}</span>
                  </th>
                  <th onClick={() => toggleColumnSort('supplier')} style={{ padding: '16px', borderBottom: '1px solid var(--border-medium)', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem', cursor: 'pointer', userSelect: 'none' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>Suplidor {renderSortIcon('supplier')}</span>
                  </th>
                  <th onClick={() => toggleColumnSort('price')} style={{ padding: '16px', borderBottom: '1px solid var(--border-medium)', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem', textAlign: 'right', cursor: 'pointer', userSelect: 'none' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', justifyContent: 'flex-end' }}>Precio {renderSortIcon('price')}</span>
                  </th>
                  <th style={{ padding: '16px', borderBottom: '1px solid var(--border-medium)', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem', textAlign: 'center' }}>Margen</th>
                  <th onClick={() => toggleColumnSort('stock')} style={{ padding: '16px', borderBottom: '1px solid var(--border-medium)', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem', textAlign: 'center', cursor: 'pointer', userSelect: 'none' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', justifyContent: 'center' }}>Stock {renderSortIcon('stock')}</span>
                  </th>
                  <th style={{ padding: '16px', borderBottom: '1px solid var(--border-medium)', color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem', textAlign: 'right' }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filteredInventory.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ padding: '40px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                      No se encontraron productos con esos filtros.
                    </td>
                  </tr>
                ) : (
                  filteredInventory.slice(0, visibleRows).map(product => {
                    const margin = product.costPrice > 0 ? ((product.price - product.costPrice) / product.price) * 100 : 0;
                    const marginColor = margin >= 30 ? '#10B981' : margin >= 15 ? '#f59e0b' : 'var(--accent-danger)';
                    const isLowStock = product.stock < (product.minStock || 20);
                    return (
                    <tr key={product.id} style={{ borderBottom: '1px solid var(--border-light)', transition: 'background 0.2s' }} className="table-row-hover">
                      <td style={{ padding: '16px', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>{product.code}</td>
                      <td style={{ padding: '16px', fontWeight: 600 }}>{product.name}</td>
                      <td style={{ padding: '16px', fontSize: '0.9rem' }}>{product.supplier}</td>
                      <td style={{ padding: '16px', fontWeight: 700, color: 'var(--accent-primary)', textAlign: 'right' }}>${product.price.toFixed(2)}</td>
                      <td style={{ padding: '16px', textAlign: 'center' }}>
                        <span style={{ 
                          padding: '4px 10px', 
                          borderRadius: '20px', 
                          fontWeight: 700,
                          fontSize: '0.8rem',
                          background: `${marginColor}18`,
                          color: marginColor
                        }}>
                          {margin > 0 ? `${margin.toFixed(0)}%` : '—'}
                        </span>
                      </td>
                      <td style={{ padding: '16px', textAlign: 'center' }}>
                        <span style={{ 
                          padding: '4px 12px', 
                          borderRadius: '20px', 
                          fontWeight: 700,
                          fontSize: '0.85rem',
                          background: isLowStock ? 'rgba(239, 68, 68, 0.1)' : 'rgba(16, 185, 129, 0.1)',
                          color: isLowStock ? 'var(--accent-danger)' : '#10B981'
                        }}>
                          {product.stock}
                        </span>
                      </td>
                      <td style={{ padding: '16px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                          <button className="btn btn-outline" onClick={() => openBarcodeGenerator(product)} style={{ padding: '6px', color: 'var(--accent-primary)' }} title="Crear / Imprimir Código de Barras">
                            <Barcode size={16} />
                          </button>
                          <button className="btn btn-outline" onClick={() => handleOpenModal(product)} style={{ padding: '6px', color: 'var(--text-primary)' }} title="Editar">
                            <Edit size={16} />
                          </button>
                          <button className="btn btn-outline" onClick={() => handleDeleteRequest(product)} style={{ padding: '6px', color: 'var(--accent-danger)' }} title="Eliminar">
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            {filteredInventory.length > visibleRows && (
              <div style={{ padding: '16px', textAlign: 'center', borderTop: '1px solid var(--border-light)', display: 'flex', justifyContent: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <button className="btn btn-outline" onClick={() => setVisibleRows(rows => rows + ROWS_PER_PAGE)}>
                  Mostrar más (+{Math.min(ROWS_PER_PAGE, filteredInventory.length - visibleRows)})
                </button>
                <button className="btn btn-outline" onClick={() => setVisibleRows(filteredInventory.length)}>
                  Mostrar todos ({filteredInventory.length})
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <ProductFormModal 
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={handleSaveProduct}
        initialData={editingProduct}
        suppliers={suppliers}
        existingCodes={inventory.map(p => p.code || '')}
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
        title="Exportar Inventario a Excel"
        subtitle={`${filteredInventory.length} producto(s) seleccionados · Orden alfabético A-Z`}
        reports={INVENTORY_EXCEL_REPORTS}
        isExporting={isExportingExcel}
        onConfirm={handleConfirmExportExcel}
      />

      {/* Aviso personalizado de Exportación Excel (estilo Dashboard) */}
      {exportNotice && (
        <div
          style={{
            position: 'fixed',
            bottom: 30,
            right: 30,
            background: 'var(--bg-card)',
            color: 'var(--text-primary)',
            border: `1px solid ${exportNotice.isError ? 'var(--accent-danger)' : 'var(--accent-success)'}`,
            padding: '14px 20px',
            borderRadius: '14px',
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            boxShadow: 'var(--shadow-lg)',
            animation: 'popIn 0.3s ease-out',
            maxWidth: '460px',
          }}
        >
          <div
            style={{
              width: '34px',
              height: '34px',
              borderRadius: '10px',
              background: exportNotice.isError ? 'var(--accent-danger-light)' : 'var(--accent-success-light)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {exportNotice.isError ? (
              <AlertTriangle size={18} color="var(--accent-danger)" />
            ) : (
              <CheckCircle2 size={18} color="var(--accent-success)" />
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--text-primary)' }}>{exportNotice.title}</div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
              {exportNotice.detail}
            </div>
            {!exportNotice.isError && (
              <button
                type="button"
                onClick={() => {
                  if (exportNotice.savedPath) {
                    void revealFileInExplorer(exportNotice.savedPath);
                  } else {
                    void openDataFolderInExplorer('Reportes_Excel');
                  }
                }}
                style={{
                  alignSelf: 'flex-start',
                  marginTop: '2px',
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--accent-primary)',
                  background: 'var(--accent-primary-light)',
                  color: 'var(--accent-primary)',
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <FolderOpen size={13} /> Ver en Explorador
              </button>
            )}
          </div>
          <X size={16} style={{ cursor: 'pointer', color: 'var(--text-muted)', flexShrink: 0 }} onClick={() => setExportNotice(null)} />
        </div>
      )}
    </div>
  );
};

export default Inventory;
