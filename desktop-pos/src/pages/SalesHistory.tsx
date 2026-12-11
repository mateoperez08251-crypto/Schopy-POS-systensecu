import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  Search,
  Receipt,
  Printer,
  Calendar as CalendarIcon,
  Download,
  Edit,
  ShoppingCart,
  RotateCcw,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  X,
  FolderOpen,
  CreditCard,
  FileText,
  Phone,
  MapPin,
  Package,
} from 'lucide-react';
import { store } from '../services/store';
import EditSaleModal from '../components/sales/EditSaleModal';
import CustomerCreditsModal from '../components/customers/CustomerCreditsModal';
import ExcelExportModal, { type ExcelReportOption } from '../components/excel/ExcelExportModal';
import type { ExcelDeliveryMode, ExcelStyleMode, SalesReportId } from '../utils/excelExportPro';
import { openDataFolderInExplorer, revealFileInExplorer } from '../services/diskStorage';
import { saleModule } from '../domain/sales';
import {
  getCreditStatus,
  getDaysBetweenIso,
  getSaleBalanceDue,
  getSalePaidAmount,
  isCreditSale,
} from '../domain/credits';
import { addMoney, calcLineTotal, divMoney, roundMoney } from '../utils/money';
import { normalizeString } from '../utils/searchEngine';
import { toDayKey } from '../utils/dateRanges';
import RadixSelect from '../components/ui/RadixSelect';

const SALES_EXCEL_REPORTS: ExcelReportOption[] = [
  {
    id: 'sales_resumen',
    label: 'Resumen de Ventas',
    description: 'Totales del período, créditos pendientes y desglose por método de pago.',
    defaultExecutive: true,
  },
  {
    id: 'sales_detalle',
    label: 'Detalle de Ventas',
    description: 'Listado completo de facturas, clientes, NCF, abonos y estado.',
    defaultExecutive: true,
  },
];

const PAYMENT_FILTER_OPTIONS = [
  { value: 'all', label: 'Todos los métodos' },
  { value: 'Efectivo', label: 'Efectivo' },
  { value: 'Tarjeta', label: 'Tarjeta' },
  { value: 'Transferencia', label: 'Transferencia' },
  { value: 'Crédito', label: 'Crédito' },
];

type StatusFilter = 'all' | 'cash' | 'credit_pending' | 'credit_paid' | 'returned';
const SALES_ROWS_PER_PAGE = 80;

interface SalesHistoryProps {
  salesHistory: any[];
  inventory: any[];
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const SalesHistory: React.FC<SalesHistoryProps> = ({ salesHistory, inventory, showToast }) => {
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [visibleRows, setVisibleRows] = useState(SALES_ROWS_PER_PAGE);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [paymentFilter, setPaymentFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeSaleId, setActiveSaleId] = useState<string | null>(null);

  const [returnModalSale, setReturnModalSale] = useState<any | null>(null);
  const [isReturning, setIsReturning] = useState(false);
  const [editingSale, setEditingSale] = useState<any | null>(null);
  const [creditSaleModal, setCreditSaleModal] = useState<any | null>(null);
  const [returnUnits, setReturnUnits] = useState<Record<string, number>>({});

  const todayIso = toDayKey(new Date());
  const { userData, companyId, currentUser } = useAuth();
  const currency = userData?.currency || '$';
  const anyUserData = userData as any;

  const [exportNotice, setExportNotice] = useState<{
    title: string;
    detail: string;
    isError?: boolean;
    savedPath?: string | null;
  } | null>(null);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !returnModalSale && !editingSale && !creditSaleModal && !isExcelModalOpen) {
        if (searchTerm.trim()) {
          e.preventDefault();
          setSearchTerm('');
          searchRef.current?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchTerm, returnModalSale, editingSale, creditSaleModal, isExcelModalOpen]);

  const showExportNotice = (title: string, detail: string, isError = false, savedPath?: string | null) => {
    setExportNotice({ title, detail, isError, savedPath });
    setTimeout(() => setExportNotice(null), 6500);
  };

  const handlePrintTicket = (sale: any) => {
    if (!sale) return;

    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);

    const printDocument = iframe.contentWindow?.document;
    if (!printDocument) {
      document.body.removeChild(iframe);
      return;
    }

    let itemsHtml = '';
    (sale.items || []).forEach((item: any) => {
      itemsHtml += `
        <tr>
          <td style="padding: 4px 0; font-size: 12px;">${item.name} x${item.quantity}</td>
          <td style="padding: 4px 0; text-align: right; font-size: 12px;">${currency}${calcLineTotal(item.price, item.quantity, item.discount || 0).toFixed(2)}</td>
        </tr>
      `;
    });

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Ticket de Compra - Copia</title>
        <style>
          @page { margin: 0; }
          body { font-family: 'Courier New', Courier, monospace; width: 80mm; margin: 0; padding: 10px; color: #000; font-size: 12px; }
          .center { text-align: center; }
          .bold { font-weight: bold; }
          .row { display: flex; justify-content: space-between; margin-bottom: 4px; }
          .line { border-top: 1px dashed #000; margin: 10px 0; }
          .logo { max-width: 52mm; max-height: 22mm; width: auto; height: auto; object-fit: contain; margin: 0 auto 8px; display: block; border-radius: 6px; filter: grayscale(100%) contrast(1.15); }
        </style>
      </head>
      <body>
        ${(userData?.logoUrl || anyUserData?.logoUrl) ? `<img src="${userData?.logoUrl || anyUserData?.logoUrl}" class="logo" alt="Logo" />` : ''}
        <div class="center bold" style="font-size: 16px; margin-bottom: 4px;">${anyUserData?.businessName || userData?.companyName || 'Mi Negocio'}</div>
        ${anyUserData?.rnc || userData?.taxId ? `<div class="center" style="font-size: 11px;">RNC: ${anyUserData?.rnc || userData?.taxId}</div>` : ''}
        ${userData?.phone ? `<div class="center" style="font-size: 11px;">Tel: ${userData.phone}</div>` : ''}
        ${userData?.address ? `<div class="center" style="font-size: 11px; margin-bottom: 10px;">${userData.address}</div>` : ''}
        <div class="center bold" style="margin: 10px 0; border: 1px solid #000; padding: 4px;">COPIA DE TICKET</div>
        <div class="row"><span>Ticket:</span> <span>#${sale.id}</span></div>
        <div class="row"><span>Fecha:</span> <span>${sale.date || (sale.createdAt ? sale.createdAt.split('T')[0] : '')} ${sale.time || ''}</span></div>
        ${sale.ncf ? `<div class="row"><span class="bold">NCF:</span> <span class="bold">${sale.ncf}</span></div>` : ''}
        ${sale.ncf ? `<div class="row"><span>Tipo:</span> <span>${sale.invoiceType === 'credito' ? 'Crédito Fiscal' : 'Consumo'}</span></div>` : ''}
        ${sale.client || sale.clientRnc ? '<div class="line"></div>' : ''}
        ${sale.client ? `<div class="row"><span>Cliente:</span> <span>${sale.client}</span></div>` : ''}
        ${sale.clientRnc ? `<div class="row"><span>RNC/Cédula:</span> <span>${sale.clientRnc}</span></div>` : ''}
        ${!sale.client && !sale.clientRnc ? `<div class="row"><span>Cliente:</span> <span>Público General</span></div>` : ''}
        ${sale.status === 'returned' ? '<div class="center bold" style="color: red; margin-top:5px;">*** VENTA DEVUELTA ***</div>' : ''}
        <div class="line"></div>
        <table style="width: 100%; border-collapse: collapse;"><tbody>${itemsHtml}</tbody></table>
        <div class="line"></div>
        <div class="row bold" style="font-size: 14px; margin-top: 5px;"><span>TOTAL:</span> <span>${currency}${(Number(sale.total) || 0).toFixed(2)}</span></div>
        <div class="row" style="font-size: 12px; margin-top: 5px;"><span>Método:</span> <span>${sale.paymentMethod}</span></div>
        ${isCreditSale(sale) ? `
        <div class="line"></div>
        <div class="center bold" style="margin-bottom: 4px;">*** VENTA A CRÉDITO ***</div>
        <div class="row"><span>Total Abonado:</span> <span>${currency}${getSalePaidAmount(sale).toFixed(2)}</span></div>
        <div class="row bold"><span>SALDO PENDIENTE:</span> <span>${currency}${getSaleBalanceDue(sale).toFixed(2)}</span></div>
        ` : ''}
        <div class="line"></div>
        <div class="center" style="margin-top: 15px; font-size: 11px;">
          <p>${userData?.ticketFooter || 'Gracias por su compra'}</p>
          <p style="font-size: 10px; margin-top: 10px;">Schopy POS</p>
        </div>
      </body>
      </html>
    `;

    printDocument.write(html);
    printDocument.close();

    const win = iframe.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }

    setTimeout(() => {
      if (document.body.contains(iframe)) document.body.removeChild(iframe);
    }, 1000);
  };

  const handlePrintSelected = () => {
    const selected = filteredSales.filter((s) => selectedIds.includes(s.id));
    if (selected.length === 0) return;
    handlePrintTicket(selected[0]);
  };

  const handleOpenExcelModal = () => {
    if (isExportingExcel) return;
    if (filteredSales.length === 0) {
      showExportNotice('Sin ventas para exportar', 'No hay transacciones con los filtros actuales.', true);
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
      const { exportSalesHistoryExcelPro } = await import('../utils/excelExportPro');
      const res = await exportSalesHistoryExcelPro(
        filteredSales,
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
          reports: excelConfig.reports as SalesReportId[],
          includeBarChart: excelConfig.includeBarChart,
        }
      );

      const countFiles = res.files.length;
      const modeLabel =
        excelConfig.style === 'simple' ? 'Simple' : excelConfig.style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
      showExportNotice(
        countFiles > 1 ? `${countFiles} archivos Excel de Ventas` : `Excel ${modeLabel} de Ventas`,
        countFiles > 1
          ? `${res.count} transacción(es) guardadas en Documentos\\SchopyPOS\\Reportes_Excel`
          : `${res.fileName} (${res.count} transacción(es), ${excelConfig.reports.length} hoja(s))`,
        false,
        res.savedPath
      );
    } catch (err) {
      console.error('Error exportando ventas a Excel:', err);
      showExportNotice('Error al exportar Excel', 'No se pudo generar el archivo. Intenta nuevamente.', true);
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleEditSale = (sale: any) => {
    if (sale.status === 'returned') {
      if (showToast) showToast('Esta venta ya fue devuelta y no se puede editar.', 'error');
      return;
    }
    setEditingSale(sale);
  };

  const handleSaveEditedSale = async (sale: any, updates: Record<string, any>) => {
    const userName = userData?.name || 'Usuario Local';
    const knownInventoryIds = new Set<string>(inventory.map((i: any) => String(i.id)));

    const res = await saleModule.editSale(sale, {
      companyId: userData?.companyId || companyId || 'local',
      actor: { id: currentUser?.uid || currentUser?.id || 'local', name: userName },
      currency,
      items: updates.items,
      knownInventoryIds,
      client: updates.client,
      clientRnc: updates.clientRnc,
      paymentMethod: updates.paymentMethod,
      mechanicId: updates.mechanicId,
      note: updates.note,
    });

    if (!res.ok) {
      throw new Error(res.error.message);
    }

    const stockWarning = res.value.warnings.find((w) => w.code === 'STOCK_ADJUST_FAILED');
    if (showToast) {
      showToast(
        stockWarning ? stockWarning.message : 'Venta actualizada correctamente.',
        stockWarning ? 'error' : 'success'
      );
    }
    setEditingSale(null);
  };

  const getMaxReturnUnits = (sale: any, item: any) => saleModule.getMaxReturnableQty(sale, item.id);

  const handleReturnItem = async (item: any) => {
    const sale = returnModalSale;
    const units = Math.min(returnUnits[item.id] || 1, getMaxReturnUnits(sale, item));
    const knownInventoryIds = new Set<string>(inventory.map((i: any) => String(i.id)));
    const supplierByProductId = new Map<string, string>(
      inventory.map((i: any) => [String(i.id), i.supplier || 'No especificado'])
    );

    setIsReturning(true);
    try {
      const res = await saleModule.partialReturn(sale, {
        companyId: userData?.companyId || companyId || 'local',
        actor: { id: currentUser?.uid || currentUser?.id || 'local', name: userData?.name || 'Usuario Local' },
        currency,
        itemId: String(item.id),
        returnQuantity: units,
        knownInventoryIds,
        supplierByProductId,
      });

      if (!res.ok) {
        if (showToast) showToast(res.error.message, 'error');
        return;
      }

      setReturnModalSale(res.value.sale);
      setReturnUnits((prev) => ({ ...prev, [item.id]: 1 }));
      const warn = res.value.warnings.find((w) => w.code === 'STOCK_ADJUST_FAILED' || w.code === 'RETURN_LOG_FAILED');
      if (showToast) showToast(warn ? warn.message : 'Artículo devuelto y stock actualizado.', warn ? 'error' : 'success');
    } catch (e) {
      console.error('Error devolviendo artículo:', e);
      if (showToast) showToast('No se pudo devolver el artículo.', 'error');
    } finally {
      setIsReturning(false);
    }
  };

  useEffect(() => {
    setVisibleRows((prev) => (prev === SALES_ROWS_PER_PAGE ? prev : SALES_ROWS_PER_PAGE));
  }, [deferredSearchTerm, statusFilter, paymentFilter, dateFrom, dateTo]);

  // Pre-normalizar el texto buscable una sola vez por historial (evita miles de normalizeString por tecla)
  const indexedSales = useMemo(
    () =>
      salesHistory.map((sale) => ({
        sale,
        searchBlob: normalizeString(
          [
            sale.id,
            sale.ncf,
            sale.client || 'Público General',
            sale.clientRnc,
            sale.clientPhone,
            sale.note,
            ...(Array.isArray(sale.items) ? sale.items.map((i: any) => i.name) : []),
          ]
            .filter(Boolean)
            .join(' ')
        ),
        dateKey: String(sale.date || (sale.createdAt ? sale.createdAt.split('T')[0] : '')).slice(0, 10),
      })),
    [salesHistory]
  );

  const filteredSales = useMemo(() => {
    const q = normalizeString(deferredSearchTerm.trim());
    const out: any[] = [];
    for (let i = 0; i < indexedSales.length; i++) {
      const { sale, searchBlob, dateKey } = indexedSales[i];
      if (q && !searchBlob.includes(q)) continue;

      if (dateFrom || dateTo) {
        if (dateKey) {
          if (dateFrom && dateKey < dateFrom) continue;
          if (dateTo && dateKey > dateTo) continue;
        }
      }

      if (paymentFilter !== 'all') {
        const isCred = isCreditSale(sale);
        if (paymentFilter === 'Crédito' && !isCred) continue;
        if (paymentFilter !== 'Crédito' && String(sale.paymentMethod || '') !== paymentFilter) continue;
      }

      if (statusFilter === 'cash') {
        if (sale.status === 'returned' || isCreditSale(sale)) continue;
      } else if (statusFilter === 'credit_pending') {
        if (sale.status === 'returned' || !isCreditSale(sale) || getSaleBalanceDue(sale) <= 0) continue;
      } else if (statusFilter === 'credit_paid') {
        if (sale.status === 'returned' || !isCreditSale(sale) || getSaleBalanceDue(sale) > 0) continue;
      } else if (statusFilter === 'returned') {
        if (sale.status !== 'returned') continue;
      }

      out.push(sale);
    }
    return out;
  }, [indexedSales, deferredSearchTerm, dateFrom, dateTo, paymentFilter, statusFilter]);

  const activeSale = useMemo(
    () => filteredSales.find((s) => s.id === activeSaleId) || filteredSales[0] || null,
    [filteredSales, activeSaleId]
  );

  const completedFilteredSales = useMemo(() => filteredSales.filter((s) => s.status !== 'returned'), [filteredSales]);
  const returnedFilteredCount = filteredSales.length - completedFilteredSales.length;
  const totalNetFiltered = useMemo(
    () => addMoney(...completedFilteredSales.map((s) => Number(s.total) || 0)),
    [completedFilteredSales]
  );
  const totalPendingCreditFiltered = useMemo(
    () => addMoney(...completedFilteredSales.filter((s) => isCreditSale(s)).map((s) => getSaleBalanceDue(s))),
    [completedFilteredSales]
  );
  const avgTicket = completedFilteredSales.length > 0 ? divMoney(totalNetFiltered, completedFilteredSales.length) : 0;

  const hasFilters = Boolean(searchTerm.trim() || dateFrom || dateTo || paymentFilter !== 'all' || statusFilter !== 'all');

  const handleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]));
  };

  const handleSelectAll = () => {
    if (selectedIds.length > 0 && selectedIds.length === filteredSales.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredSales.map((s) => s.id));
    }
  };

  const handleDeleteSales = async () => {
    if (!window.confirm(`¿Eliminar ${selectedIds.length} transacción(es)? Esta acción no se puede deshacer.`)) return;
    try {
      for (const id of selectedIds) {
        const sale = salesHistory.find((s) => s.id === id);
        await store.sales.remove(sale ? sale.docId || sale.id : id);
      }
      setSelectedIds([]);
      if (showToast) showToast('Transacciones eliminadas correctamente.', 'info');
    } catch (error) {
      console.error(error);
      if (showToast) showToast('Error al eliminar las ventas.', 'error');
    }
  };

  return (
    <div className="module-flush">
      {/* Barra de herramientas superior al ras */}
      <div
        style={{
          padding: '8px 18px',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-strip-bg)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div className="pos-segment" style={{ gridTemplateColumns: 'repeat(5, auto)' }}>
          {(
            [
              { id: 'all', label: 'Todas' },
              { id: 'cash', label: 'Contado' },
              { id: 'credit_pending', label: 'Créd. Pend.' },
              { id: 'credit_paid', label: 'Créd. Sald.' },
              { id: 'returned', label: 'Devueltas' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setStatusFilter(item.id)}
              className={`pos-segment-btn${statusFilter === item.id ? ' is-active' : ''}`}
              style={{ padding: '0 12px' }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          {selectedIds.length > 0 && (
            <button
              type="button"
              className="btn btn-outline"
              onClick={handlePrintSelected}
              style={{ height: '32px', padding: '0 12px', fontSize: '0.78rem' }}
            >
              <Printer size={14} /> Imprimir ({selectedIds.length})
            </button>
          )}
          {selectedIds.length > 0 && userData?.role === 'admin' && (
            <button
              type="button"
              onClick={handleDeleteSales}
              className="btn btn-outline"
              style={{ height: '32px', padding: '0 12px', fontSize: '0.78rem', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)' }}
            >
              <Trash2 size={14} /> Eliminar ({selectedIds.length})
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline"
            onClick={handleOpenExcelModal}
            disabled={isExportingExcel}
            style={{ height: '32px', padding: '0 12px', fontSize: '0.78rem' }}
          >
            <Download size={14} /> {isExportingExcel ? 'Generando...' : 'Exportar Excel'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => navigate('/pos')}
            style={{ height: '32px', padding: '0 13px', fontSize: '0.78rem' }}
          >
            <ShoppingCart size={14} /> Punto de Venta
          </button>
        </div>
      </div>

      {/* Franja KPI de 4 columnas separadas solo por líneas finas */}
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
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Total ventas netas</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '2px' }}>
            {currency}{totalNetFiltered.toFixed(2)}
          </div>
        </div>
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Por cobrar (crédito)</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: totalPendingCreditFiltered > 0 ? 'var(--pos-credit-text)' : 'var(--accent-success)', marginTop: '2px' }}>
            {currency}{totalPendingCreditFiltered.toFixed(2)}
          </div>
        </div>
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Transacciones</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '2px' }}>
            {filteredSales.length}
            {returnedFilteredCount > 0 && (
              <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--accent-danger)', marginLeft: '8px' }}>
                ({returnedFilteredCount} dev.)
              </span>
            )}
          </div>
        </div>
        <div style={{ padding: '10px 18px' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Ticket promedio</div>
          <div className="pos-num" style={{ fontSize: '1.22rem', fontWeight: 800, color: 'var(--pos-accent-text)', marginTop: '2px' }}>
            {currency}{avgTicket.toFixed(2)}
          </div>
        </div>
      </div>

      {/* Franja de búsqueda y filtros */}
      <div
        style={{
          padding: '10px 18px',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-strip-bg)',
          display: 'grid',
          gridTemplateColumns: 'minmax(220px, 1.8fr) minmax(160px, 0.95fr) minmax(140px, 0.8fr) minmax(140px, 0.8fr) auto',
          gap: '8px',
          alignItems: 'end',
          flexShrink: 0,
        }}
      >
        <div>
          <label className="pos-form-label">Buscar por factura, NCF, cliente, RNC o artículo</label>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input
              ref={searchRef}
              type="text"
              placeholder="#TRX, B01..., cliente, producto..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pos-input"
              style={{ paddingLeft: '32px' }}
            />
          </div>
        </div>

        <div>
          <label className="pos-form-label">Método de pago</label>
          <RadixSelect
            value={paymentFilter}
            onValueChange={setPaymentFilter}
            options={PAYMENT_FILTER_OPTIONS}
            ariaLabel="Filtrar por método de pago"
          />
        </div>

        <div>
          <label className="pos-form-label"><CalendarIcon size={11} /> Desde</label>
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="pos-input pos-num" />
        </div>

        <div>
          <label className="pos-form-label"><CalendarIcon size={11} /> Hasta</label>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="pos-input pos-num" />
        </div>

        <div>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setDateFrom('');
                setDateTo('');
                setPaymentFilter('all');
                setStatusFilter('all');
              }}
              className="btn btn-outline"
              style={{ height: '33px', padding: '0 12px', fontSize: '0.78rem' }}
            >
              <RotateCcw size={13} /> Limpiar
            </button>
          )}
        </div>
      </div>

      {/* Área Maestro-Detalle pegada con una sola línea vertical de 1px */}
      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1.55fr) minmax(320px, 0.95fr)' }}>
        {/* Tabla principal */}
        <div style={{ borderRight: '1px solid var(--border-medium)', overflowY: 'auto', background: 'var(--pos-surface)', display: 'flex', flexDirection: 'column' }}>
          <table className="pos-table">
            <thead>
              <tr>
                <th style={{ width: '38px', paddingLeft: '16px' }}>
                  <input
                    type="checkbox"
                    aria-label="Seleccionar todas las ventas"
                    checked={filteredSales.length > 0 && selectedIds.length === filteredSales.length}
                    onChange={handleSelectAll}
                  />
                </th>
                <th>Factura / Fecha</th>
                <th>Cliente</th>
                <th>Pago / Estado</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th style={{ textAlign: 'right', paddingRight: '16px', width: '132px' }}>Acciones</th>
              </tr>
            </thead>
            {filteredSales.length > 0 && (
              <tbody>
                {filteredSales.slice(0, visibleRows).map((sale) => {
                  const isChecked = selectedIds.includes(sale.id);
                  const isActive = activeSale?.id === sale.id;
                  const credit = isCreditSale(sale) && sale.status !== 'returned';
                  const creditBal = credit ? getSaleBalanceDue(sale) : 0;
                  const creditStat = credit ? getCreditStatus(sale) : null;
                  const debtDays = credit && creditBal > 0 && sale.date ? Math.max(0, getDaysBetweenIso(sale.date, todayIso) || 0) : 0;

                  return (
                    <tr
                      key={sale.id}
                      onClick={() => setActiveSaleId(sale.id)}
                      style={{
                        cursor: 'pointer',
                        background: isActive ? 'var(--accent-primary-light)' : undefined,
                      }}
                    >
                      <td style={{ padding: '9px 8px 9px 16px' }} onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Seleccionar factura ${sale.id}`}
                          checked={isChecked}
                          onChange={() => handleSelect(sale.id)}
                        />
                      </td>
                      <td style={{ padding: '9px 12px' }}>
                        <div className="pos-num" style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                          #{sale.id}
                          {sale.ncf && (
                            <span style={{ marginLeft: '6px', fontSize: '0.7rem', fontWeight: 700, color: 'var(--pos-accent-text)' }}>
                              {sale.ncf}
                            </span>
                          )}
                        </div>
                        <div className="pos-num" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                          {sale.date || ''} {sale.time || ''}
                          {sale.editedAt ? ' (Editada)' : ''}
                        </div>
                      </td>
                      <td style={{ padding: '9px 12px' }}>
                        <div style={{ fontWeight: 600, fontSize: '0.83rem', color: 'var(--text-primary)' }}>
                          {sale.client || 'Público General'}
                        </div>
                        <div className="pos-num" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {(sale.items || []).length} art.{sale.clientRnc ? ` / ${sale.clientRnc}` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '9px 12px' }}>
                        {sale.status === 'returned' ? (
                          <span style={{ fontSize: '0.7rem', fontWeight: 700, padding: '2px 7px', borderRadius: '4px', background: 'var(--accent-danger-light)', color: 'var(--accent-danger)' }}>
                            Devuelta
                          </span>
                        ) : credit ? (
                          <span
                            className="pos-num"
                            style={{
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              padding: '2px 7px',
                              borderRadius: '4px',
                              background: creditStat === 'paid' ? 'var(--accent-success-light)' : 'var(--accent-warning-light)',
                              color: creditStat === 'paid' ? 'var(--accent-success)' : 'var(--pos-credit-text)',
                            }}
                          >
                            {creditStat === 'paid'
                              ? 'Crédito saldado'
                              : `Pend. ${currency}${creditBal.toFixed(2)} (${debtDays}d)`}
                          </span>
                        ) : (
                          <span style={{ fontSize: '0.76rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                            {sale.paymentMethod || 'Efectivo'}
                          </span>
                        )}
                      </td>
                      <td className="pos-num" style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 800, fontSize: '0.86rem', color: sale.status === 'returned' ? 'var(--text-muted)' : credit && creditBal > 0 ? 'var(--pos-credit-text)' : 'var(--text-primary)', textDecoration: sale.status === 'returned' ? 'line-through' : 'none' }}>
                        {currency}{(Number(sale.total) || 0).toFixed(2)}
                      </td>
                      <td style={{ padding: '9px 16px 9px 8px', textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
                          {credit && (
                            <button
                              type="button"
                              onClick={() => setCreditSaleModal(sale)}
                              title={creditBal > 0 ? 'Registrar abono' : 'Ver abonos'}
                              style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: creditBal > 0 ? 'var(--pos-credit-text)' : 'var(--accent-success)' }}
                            >
                              <CreditCard size={13} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handlePrintTicket(sale)}
                            title="Reimprimir Ticket"
                            style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--text-primary)' }}
                          >
                            <Printer size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditSale(sale)}
                            title="Editar Factura"
                            style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--text-primary)' }}
                          >
                            <Edit size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setReturnModalSale(sale)}
                            title="Devolver Venta"
                            style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--accent-danger)' }}
                          >
                            <RotateCcw size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            )}
          </table>

          {filteredSales.length > visibleRows && (
            <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border-light)', display: 'flex', justifyContent: 'center', gap: '10px', background: 'var(--pos-strip-bg)' }}>
              <button type="button" className="btn btn-outline" onClick={() => setVisibleRows((r) => r + SALES_ROWS_PER_PAGE)}>
                Mostrar más (+{Math.min(SALES_ROWS_PER_PAGE, filteredSales.length - visibleRows)})
              </button>
              <button type="button" className="btn btn-outline" onClick={() => setVisibleRows(filteredSales.length)}>
                Mostrar todas ({filteredSales.length})
              </button>
            </div>
          )}

          {filteredSales.length === 0 && (
            <div className="pos-cart-empty">
              <Receipt size={32} style={{ opacity: 0.28, marginBottom: '8px' }} />
              <p style={{ margin: '0 0 4px', fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                No hay transacciones registradas
              </p>
              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Ajusta el rango de fechas o los filtros para ver otras facturas.
              </p>
            </div>
          )}
        </div>

        {/* Panel derecho: Detalle de factura seleccionada */}
        <aside style={{ background: 'var(--pos-panel-bg)', display: 'flex', flexDirection: 'column', minHeight: 0, overflowY: 'auto' }}>
          {!activeSale ? (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '24px', color: 'var(--text-muted)', textAlign: 'center' }}>
              <FileText size={30} style={{ opacity: 0.28, marginBottom: '8px' }} />
              <div style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                Selecciona una factura para inspeccionar su detalle
              </div>
            </div>
          ) : (
            <>
              <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-medium)', background: 'var(--pos-surface)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <span className="pos-num" style={{ fontSize: '0.96rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                    Factura #{activeSale.id}
                  </span>
                  <span className="pos-num" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    {activeSale.date} {activeSale.time}
                  </span>
                </div>
                {activeSale.ncf && (
                  <div className="pos-num" style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--pos-accent-text)', marginTop: '3px' }}>
                    NCF: {activeSale.ncf} ({activeSale.invoiceType === 'credito' ? 'Crédito Fiscal' : 'Consumo'})
                  </div>
                )}
              </div>

              <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.8rem' }}>
                <div className="flex-between">
                  <span style={{ color: 'var(--text-secondary)' }}>Cliente</span>
                  <strong style={{ color: 'var(--text-primary)' }}>{activeSale.client || 'Público General'}</strong>
                </div>
                {activeSale.clientRnc && (
                  <div className="flex-between">
                    <span style={{ color: 'var(--text-secondary)' }}>RNC / Cédula</span>
                    <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{activeSale.clientRnc}</span>
                  </div>
                )}
                {activeSale.clientPhone && (
                  <div className="flex-between">
                    <span style={{ color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Phone size={11} /> Teléfono</span>
                    <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{activeSale.clientPhone}</span>
                  </div>
                )}
                {activeSale.address && (
                  <div className="flex-between">
                    <span style={{ color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}><MapPin size={11} /> Dirección</span>
                    <span style={{ fontWeight: 500, color: 'var(--text-primary)', textAlign: 'right' }}>{activeSale.address}</span>
                  </div>
                )}
                <div className="flex-between">
                  <span style={{ color: 'var(--text-secondary)' }}>Método de pago</span>
                  <strong style={{ color: isCreditSale(activeSale) ? 'var(--pos-credit-text)' : 'var(--text-primary)' }}>
                    {activeSale.paymentMethod}
                  </strong>
                </div>
                {activeSale.note && (
                  <div style={{ marginTop: '4px', padding: '7px 10px', borderRadius: '6px', background: 'var(--pos-surface)', border: '1px solid var(--border-light)', fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                    Nota: {activeSale.note}
                  </div>
                )}
              </div>

              <div style={{ flex: 1, background: 'var(--pos-surface)', borderBottom: '1px solid var(--border-medium)' }}>
                <div style={{ padding: '7px 18px', borderBottom: '1px solid var(--border-light)', background: 'var(--pos-strip-bg)', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Package size={12} /> Artículos ({(activeSale.items || []).length})
                </div>
                <table className="pos-table">
                  <thead>
                    <tr>
                      <th style={{ paddingLeft: '18px' }}>Producto</th>
                      <th style={{ textAlign: 'center', width: '54px' }}>Cant</th>
                      <th style={{ textAlign: 'right', paddingRight: '18px', width: '92px' }}>Importe</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(activeSale.items || []).map((it: any, idx: number) => (
                      <tr key={`${it.id || idx}-${idx}`}>
                        <td style={{ padding: '7px 8px 7px 18px', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                          {it.name}
                          {Number(it.discount) > 0 && (
                            <span style={{ marginLeft: '5px', fontSize: '0.7rem', color: 'var(--accent-success)' }}>(-{it.discount}%)</span>
                          )}
                        </td>
                        <td className="pos-num" style={{ padding: '7px 6px', textAlign: 'center', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                          {it.quantity}
                        </td>
                        <td className="pos-num" style={{ padding: '7px 18px 7px 6px', textAlign: 'right', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          {currency}{calcLineTotal(it.price, it.quantity, it.discount || 0).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div className="flex-between" style={{ alignItems: 'baseline' }}>
                  <span style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>Total Factura</span>
                  <span className="pos-num" style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--pos-accent-text)' }}>
                    {currency}{(Number(activeSale.total) || 0).toFixed(2)}
                  </span>
                </div>
                {isCreditSale(activeSale) && activeSale.status !== 'returned' && (
                  <>
                    <div className="flex-between" style={{ fontSize: '0.8rem' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>Total abonado</span>
                      <strong className="pos-num" style={{ color: 'var(--accent-success)' }}>{currency}{getSalePaidAmount(activeSale).toFixed(2)}</strong>
                    </div>
                    <div className="flex-between" style={{ fontSize: '0.84rem' }}>
                      <span style={{ fontWeight: 700, color: 'var(--pos-credit-text)' }}>Saldo pendiente</span>
                      <strong className="pos-num" style={{ color: 'var(--pos-credit-text)' }}>{currency}{getSaleBalanceDue(activeSale).toFixed(2)}</strong>
                    </div>
                  </>
                )}
              </div>

              <div style={{ padding: '12px 18px', background: 'var(--pos-surface)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button type="button" className="btn btn-primary" onClick={() => handlePrintTicket(activeSale)} style={{ height: '35px', fontSize: '0.78rem' }}>
                  <Printer size={14} /> Reimprimir
                </button>
                <button type="button" className="btn btn-outline" onClick={() => handleEditSale(activeSale)} disabled={activeSale.status === 'returned'} style={{ height: '35px', fontSize: '0.78rem' }}>
                  <Edit size={14} /> Editar
                </button>
                {isCreditSale(activeSale) && activeSale.status !== 'returned' && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => setCreditSaleModal(activeSale)}
                    style={{ height: '35px', fontSize: '0.78rem', gridColumn: '1 / -1', borderColor: 'var(--pos-credit-solid)', color: 'var(--pos-credit-text)' }}
                  >
                    <CreditCard size={14} /> Gestionar Abonos de esta Factura
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setReturnModalSale(activeSale)}
                  disabled={activeSale.status === 'returned'}
                  style={{ height: '35px', fontSize: '0.78rem', gridColumn: '1 / -1', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)' }}
                >
                  <RotateCcw size={14} /> Devolver Venta / Artículos
                </button>
              </div>
            </>
          )}
        </aside>
      </div>

      {/* Modal plano de Devolución */}
      {returnModalSale && createPortal(
        <div className="checkout-modal-overlay" onClick={() => setReturnModalSale(null)} style={{ zIndex: 10000, padding: '14px' }}>
          <div className="checkout-modal pos-modal-flat" onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '580px' }}>
            <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--border-medium)', background: 'var(--pos-strip-bg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 800, color: 'var(--text-primary)' }}>Devolver Venta #{returnModalSale.id}</h3>
              <button type="button" onClick={() => setReturnModalSale(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}><X size={18} /></button>
            </div>

            <div style={{ padding: '16px 18px' }}>
              {returnModalSale.status === 'returned' ? (
                <div style={{ padding: '12px', background: 'var(--accent-danger-light)', color: 'var(--accent-danger)', borderRadius: '6px', fontSize: '0.84rem', fontWeight: 600 }}>
                  Esta venta ya fue devuelta completamente.
                </div>
              ) : (
                <>
                  <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: '0 0 12px' }}>
                    Devuelve unidades específicas o la venta completa. El inventario se repondrá de forma atómica en SQLite.
                  </p>
                  <div style={{ maxHeight: '220px', overflowY: 'auto', border: '1px solid var(--border-medium)', borderRadius: '6px' }}>
                    {(returnModalSale.items || []).map((item: any, idx: number) => (
                      <div key={idx} style={{ padding: '10px 12px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{item.name}</div>
                          <div className="pos-num" style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Cantidad: {item.quantity}</div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <strong className="pos-num" style={{ fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                            {currency}{calcLineTotal(item.price, item.quantity, item.discount || 0).toFixed(2)}
                          </strong>
                          {getMaxReturnUnits(returnModalSale, item) > 0 && (
                            <>
                              <input
                                type="number"
                                min="1"
                                max={getMaxReturnUnits(returnModalSale, item)}
                                aria-label={`Unidades de ${item.name} a devolver`}
                                value={Math.min(returnUnits[item.id] || 1, getMaxReturnUnits(returnModalSale, item))}
                                onChange={(e) => {
                                  const max = getMaxReturnUnits(returnModalSale, item);
                                  setReturnUnits((prev) => ({
                                    ...prev,
                                    [item.id]: Math.min(max, Math.max(1, parseInt(e.target.value, 10) || 1)),
                                  }));
                                }}
                                onWheel={(e) => e.currentTarget.blur()}
                                className="pos-num"
                                style={{ width: '56px', height: '30px', textAlign: 'center', fontWeight: 700, borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--pos-input-bg)', color: 'var(--text-primary)' }}
                              />
                              <button type="button" onClick={() => handleReturnItem(item)} disabled={isReturning} className="btn btn-outline" style={{ height: '30px', padding: '0 10px', fontSize: '0.75rem', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)' }}>
                                Devolver
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--pos-strip-bg)', display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setReturnModalSale(null)} className="btn btn-outline">Cerrar</button>
              {returnModalSale.status !== 'returned' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const sale = returnModalSale;
                      setReturnModalSale(null);
                      handleEditSale(sale);
                    }}
                    disabled={isReturning}
                    className="btn btn-outline"
                  >
                    Editar Factura
                  </button>
                  <button
                    type="button"
                    disabled={isReturning}
                    onClick={async () => {
                      setIsReturning(true);
                      try {
                        const knownInventoryIds = new Set<string>(inventory.map((i: any) => String(i.id)));
                        const supplierByProductId = new Map<string, string>(
                          inventory.map((i: any) => [String(i.id), i.supplier || 'No especificado'])
                        );
                        const res = await saleModule.fullReturn(returnModalSale, {
                          companyId: userData?.companyId || companyId || 'local',
                          actor: { id: currentUser?.uid || currentUser?.id || 'local', name: userData?.name || 'Usuario Local' },
                          currency,
                          knownInventoryIds,
                          supplierByProductId,
                        });
                        if (!res.ok) {
                          if (showToast) showToast(res.error.message, 'error');
                          return;
                        }
                        if (showToast) showToast(`Venta #${returnModalSale.id} devuelta y stock repuesto.`, 'info');
                        setReturnModalSale(null);
                      } catch (e) {
                        console.error('Error devolviendo venta:', e);
                        if (showToast) showToast('Error devolviendo la venta.', 'error');
                      } finally {
                        setIsReturning(false);
                      }
                    }}
                    className="btn btn-primary"
                    style={{ background: 'var(--accent-danger)' }}
                  >
                    {isReturning ? 'Procesando...' : 'Devolver Toda la Venta'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {editingSale && (
        <EditSaleModal
          sale={editingSale}
          inventory={inventory}
          currency={currency}
          onClose={() => setEditingSale(null)}
          onSave={(updates) => handleSaveEditedSale(editingSale, updates)}
        />
      )}

      <CustomerCreditsModal
        isOpen={Boolean(creditSaleModal)}
        onClose={() => setCreditSaleModal(null)}
        singleSale={creditSaleModal}
        salesHistory={salesHistory}
        currency={currency}
        showToast={showToast}
      />

      <ExcelExportModal
        isOpen={isExcelModalOpen}
        onClose={() => setIsExcelModalOpen(false)}
        title="Exportar Historial de Ventas"
        subtitle={`${filteredSales.length} transacción(es) en el rango seleccionado`}
        reports={SALES_EXCEL_REPORTS}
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

export default SalesHistory;
