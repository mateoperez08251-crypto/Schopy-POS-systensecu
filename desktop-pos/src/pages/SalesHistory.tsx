import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Search, Clock, Receipt, Printer, Calendar as CalendarIcon, Download, Edit, ShoppingCart, RotateCcw, Trash2, CheckCircle, CheckCircle2, AlertTriangle, X, FolderOpen, CreditCard } from 'lucide-react';
import { updateSale, deleteSale } from '../firebase/localSalesService';
import { adjustInventoryStock } from '../firebase/inventoryService';
import { addReturn } from '../firebase/returnsService';
import { logAuditEvent } from '../firebase/auditService';
import EditSaleModal from '../components/sales/EditSaleModal';
import CustomerCreditsModal from '../components/customers/CustomerCreditsModal';
import ExcelExportModal, { type ExcelReportOption } from '../components/excel/ExcelExportModal';
import type { ExcelDeliveryMode, ExcelStyleMode, SalesReportId } from '../utils/excelExportPro';
import { openDataFolderInExplorer, revealFileInExplorer } from '../services/diskStorage';
import { getInvoiceTotal, getStockChanges, getTaxFactor } from '../utils/invoice';
import { getCreditStatus, getSaleBalanceDue, getSalePaidAmount, isCreditOverdue, isCreditSale } from '../utils/creditHelpers';
import { toDayKey } from '../utils/dateRanges';

const SALES_EXCEL_REPORTS: ExcelReportOption[] = [
  {
    id: 'sales_resumen',
    label: 'Resumen Ejecutivo de Ventas',
    description: 'Totales netos (excluyendo devueltas), créditos pendientes, métodos de pago y 1 gráfica de barras.',
    defaultExecutive: true,
  },
  {
    id: 'sales_detalle',
    label: 'Detalle de Transacciones',
    description: 'Listado factura por factura con fórmulas SUMIF que separan ventas completadas de devoluciones.',
    defaultExecutive: true,
  },
];

interface SalesHistoryProps {
  salesHistory: any[];
  inventory: any[];
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const AnimatedCheckbox = ({ checked, onChange }: { checked: boolean, onChange: () => void }) => (
  <div className="checkbox-wrapper">
    <input type="checkbox" checked={checked} onChange={onChange} />
    <svg viewBox="0 0 40 40">
      <rect className="background" width="40" height="40" rx="8" />
      <rect className="stroke" width="40" height="40" rx="8" />
      <path className="check" d="M12,20 l6,6 l12,-12" />
    </svg>
  </div>
);

const SalesHistory: React.FC<SalesHistoryProps> = ({ salesHistory, inventory, showToast }) => {
  const navigate = useNavigate();
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'credit_pending' | 'credit_paid' | 'returned'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [returnModalSale, setReturnModalSale] = useState<any | null>(null);
  const [isReturning, setIsReturning] = useState(false);
  const [editingSale, setEditingSale] = useState<any | null>(null);
  const [creditSaleModal, setCreditSaleModal] = useState<any | null>(null);
  const [returnUnits, setReturnUnits] = useState<Record<string, number>>({});
  const todayIso = toDayKey(new Date());
  const { userData, companyId, currentUser } = useAuth();
  const currency = userData?.currency || '$';
  const anyUserData = userData as any;
  const [exportNotice, setExportNotice] = useState<{ title: string; detail: string; isError?: boolean; savedPath?: string | null } | null>(null);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);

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
    sale.items.forEach((item: any) => {
      itemsHtml += `
        <tr>
          <td style="padding: 4px 0; font-size: 12px;">${item.name} x${item.quantity}</td>
          <td style="padding: 4px 0; text-align: right; font-size: 12px;">${currency}${((item.price * item.quantity) * (1 - (item.discount || 0)/100)).toFixed(2)}</td>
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
        <div class="row"><span>Fecha:</span> <span>${sale.date || (sale.createdAt ? sale.createdAt.split('T')[0] : '')} ${sale.time}</span></div>
        ${sale.ncf ? `<div class="row"><span class="bold">NCF:</span> <span class="bold">${sale.ncf}</span></div>` : ''}
        ${sale.ncf ? `<div class="row"><span>Tipo:</span> <span>${sale.invoiceType === 'credito' ? 'Crédito Fiscal' : 'Consumo'}</span></div>` : ''}
        ${sale.client || sale.clientRnc ? '<div class="line"></div>' : ''}
        ${sale.client ? `<div class="row"><span>Cliente:</span> <span>${sale.client}</span></div>` : ''}
        ${sale.clientRnc ? `<div class="row"><span>RNC/Cédula:</span> <span>${sale.clientRnc}</span></div>` : ''}
        ${!sale.client && !sale.clientRnc ? `<div class="row"><span>Cliente:</span> <span>Público en General</span></div>` : ''}
        ${sale.status === 'returned' ? '<div class="center bold" style="color: red; margin-top:5px;">*** VENTA DEVUELTA ***</div>' : ''}
        
        <div class="line"></div>
        <table style="width: 100%; border-collapse: collapse;">
          <tbody>${itemsHtml}</tbody>
        </table>
        <div class="line"></div>
        
        <div class="row bold" style="font-size: 14px; margin-top: 5px;"><span>TOTAL:</span> <span>${currency}${sale.total.toFixed(2)}</span></div>
        <div class="row" style="font-size: 12px; margin-top: 5px;"><span>Método:</span> <span>${sale.paymentMethod}</span></div>
        ${isCreditSale(sale) ? `
        <div class="line"></div>
        <div class="center bold" style="margin-bottom: 4px;">*** VENTA A CRÉDITO ***</div>
        <div class="row"><span>Total Abonado:</span> <span>${currency}${getSalePaidAmount(sale).toFixed(2)}</span></div>
        <div class="row bold"><span>SALDO PENDIENTE:</span> <span>${currency}${getSaleBalanceDue(sale).toFixed(2)}</span></div>
        ${sale.dueDate ? `<div class="row"><span>Fecha Límite:</span> <span>${sale.dueDate}</span></div>` : ''}
        ` : ''}
        
        <div class="line"></div>
        <div class="center" style="margin-top: 15px; font-size: 11px;">
          <p>${userData?.ticketFooter || '¡Gracias por su compra!'}</p>
          <p style="font-size: 10px; margin-top: 10px;">Schopy POS System</p>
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
      if (document.body.contains(iframe)) {
        document.body.removeChild(iframe);
      }
    }, 1000);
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
      const modeLabel = excelConfig.style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
      showExportNotice(
        countFiles > 1 ? `${countFiles} archivos Excel de Ventas` : `Excel ${modeLabel} de Ventas`,
        countFiles > 1
          ? `${res.count} transacción(es) · Guardados en Documentos\\SchopyPOS\\Reportes_Excel`
          : `${res.fileName} · ${res.count} transacción(es) · ${excelConfig.reports.length} hoja(s)`,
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
    // Una venta devuelta ya repuso su stock; editarla lo ajustaría por segunda vez.
    if (sale.status === 'returned') {
      if (showToast) showToast('Esta venta ya fue devuelta y no se puede editar', 'error');
      return;
    }
    setEditingSale(sale);
  };

  const handleSaveEditedSale = async (sale: any, updates: Record<string, any>) => {
    const userName = userData?.name || 'Usuario Local';

    await updateSale(sale.docId || sale.id, {
      ...updates,
      editedAt: new Date().toISOString(),
      editedBy: userName
    });

    // La factura ya quedó guardada: un fallo aquí no debe invitar a guardarla (y ajustar el stock) otra vez.
    try {
      const stockChanges = getStockChanges(sale.items || [], updates.items);
      for (const [productId, units] of Object.entries(stockChanges)) {
        const invItem = inventory.find((i: any) => i.id === productId);
        if (invItem) {
          await adjustInventoryStock(productId, Number(units) || 0);
        }
      }
      if (showToast) showToast('Factura actualizada', 'success');
    } catch (e) {
      console.error('Error ajustando stock de la factura editada:', e);
      if (showToast) showToast('La factura se guardó, pero revisa el stock de sus artículos', 'error');
    }

    const removedNames = (sale.items || [])
      .filter((item: any) => !updates.items.some((other: any) => other.id === item.id))
      .map((item: any) => item.name);
    logAuditEvent(
      userData?.companyId || companyId || 'local',
      currentUser?.uid || currentUser?.id || 'local',
      userName,
      'Factura Editada',
      `Factura #${sale.id}: total de ${currency}${(sale.total || 0).toFixed(2)} a ${currency}${updates.total.toFixed(2)}.${removedNames.length > 0 ? ` Artículos eliminados: ${removedNames.join(', ')}.` : ''}`,
      'warning'
    );

    setEditingSale(null);
  };

  // Una factura no queda vacía: devolverlo todo es "Devolver Toda la Venta".
  const getMaxReturnUnits = (sale: any, item: any) => (sale.items.length > 1 ? item.quantity : item.quantity - 1);

  // Devuelve unidades de un artículo: su stock vuelve al inventario y el resto de la factura queda igual.
  const handleReturnItem = async (item: any) => {
    const sale = returnModalSale;
    const units = Math.min(returnUnits[item.id] || 1, getMaxReturnUnits(sale, item));
    const remaining = sale.items
      .map((other: any) => (other.id === item.id ? { ...other, quantity: other.quantity - units } : other))
      .filter((other: any) => other.quantity > 0);
    const total = getInvoiceTotal(remaining, getTaxFactor(sale.items, sale.total || 0));

    setIsReturning(true);
    try {
      await handleSaveEditedSale(sale, { items: remaining, total });
      if (companyId) {
        const invItem = inventory.find((i: any) => i.id === item.id);
        await addReturn(companyId, {
          productId: item.id,
          productName: item.name,
          supplier: invItem?.supplier || 'No especificado',
          note: `Devolución parcial de Venta #${sale.id} (${units} unidad(es))`
        });
      }
      setReturnModalSale({ ...sale, items: remaining, total });
      setReturnUnits(prev => ({ ...prev, [item.id]: 1 }));
    } catch (e) {
      console.error('Error devolviendo artículo:', e);
      if (showToast) showToast('No se pudo devolver el artículo', 'error');
    }
    setIsReturning(false);
  };
  
  const filteredSales = salesHistory.filter(sale => {
    const clientName = sale.client || 'Público en General';
    const matchesSearch =
      String(sale.id || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      clientName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      String(sale.clientRnc || '').toLowerCase().includes(searchTerm.toLowerCase());
                          
    let matchesDate = true;
    if (dateFrom || dateTo) {
      // Intentar obtener la fecha en formato YYYY-MM-DD
      const sDate = sale.date || (sale.createdAt ? sale.createdAt.split('T')[0] : '');
      if (sDate) {
        if (dateFrom && sDate < dateFrom) matchesDate = false;
        if (dateTo && sDate > dateTo) matchesDate = false;
      }
    }

    let matchesStatus = true;
    if (statusFilter === 'credit_pending') {
      matchesStatus = sale.status !== 'returned' && isCreditSale(sale) && getSaleBalanceDue(sale) > 0;
    } else if (statusFilter === 'credit_paid') {
      matchesStatus = sale.status !== 'returned' && isCreditSale(sale) && getSaleBalanceDue(sale) <= 0.01;
    } else if (statusFilter === 'returned') {
      matchesStatus = sale.status === 'returned';
    }

    return matchesSearch && matchesDate && matchesStatus;
  });

  const completedFilteredSales = filteredSales.filter((s) => s.status !== 'returned');
  const totalNetFiltered = completedFilteredSales.reduce((acc, s) => acc + (Number(s.total) || 0), 0);
  const totalPendingCreditFiltered = completedFilteredSales
    .filter((s) => isCreditSale(s))
    .reduce((acc, s) => acc + getSaleBalanceDue(s), 0);

  const handleSelect = (id: string) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]);
  };

  const handleSelectAll = () => {
    if (selectedIds.length === filteredSales.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredSales.map(s => s.id));
    }
  };

  const handleDeleteSales = async () => {
    if (!window.confirm(`¿Estás seguro de que deseas eliminar ${selectedIds.length} transacción(es)? Esta acción no se puede deshacer.`)) return;
    
    try {
      for (const id of selectedIds) {
        const sale = salesHistory.find(s => s.id === id);
        if (sale) {
          await deleteSale(sale.docId || sale.id);
        } else {
          await deleteSale(id);
        }
      }
      setSelectedIds([]);
      alert('Venta(s) eliminada(s) exitosamente');
    } catch (error) {
      console.error(error);
      alert('Error al eliminar las ventas');
    }
  };

  return (
    <div style={{ padding: '24px', height: '100%', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      
      <div className="flex-between">
        <div>
          <h1 style={{ fontSize: '1.5rem', fontWeight: 800 }}>Historial de Ventas</h1>
          <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Consulta, edita y reimprime transacciones</p>
        </div>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <button className="btn btn-primary" onClick={() => navigate('/pos')} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ShoppingCart size={18} /> Ir a Ventas (POS)
          </button>
          {selectedIds.length > 0 && (
            <button className="btn btn-primary" style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'var(--accent-primary)' }}>
              <Printer size={18} /> Imprimir ({selectedIds.length})
            </button>
          )}
          <button
            className="btn btn-outline"
            onClick={handleOpenExcelModal}
            disabled={isExportingExcel}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              opacity: isExportingExcel ? 0.65 : 1,
              cursor: isExportingExcel ? 'wait' : 'pointer',
            }}
          >
            <Download size={18} /> {isExportingExcel ? 'Generando Excel...' : 'Exportar Excel'}
          </button>
          {selectedIds.length > 0 && userData?.role === 'admin' && (
            <button onClick={handleDeleteSales} className="btn btn-outline" style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)' }}>
              <Trash2 size={18} /> Eliminar ({selectedIds.length})
            </button>
          )}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '16px' }}>
        <div className="card" style={{ padding: '18px 20px' }}>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, marginBottom: '6px' }}>Total Ventas Netas</p>
          <h2 style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>{currency}{totalNetFiltered.toFixed(2)}</h2>
        </div>
        <div className="card" style={{ padding: '18px 20px' }}>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, marginBottom: '6px' }}>Por Cobrar (Crédito)</p>
          <h2 style={{ fontSize: '1.75rem', fontWeight: 800, color: totalPendingCreditFiltered > 0 ? '#D97706' : 'var(--accent-success)', margin: 0 }}>
            {currency}{totalPendingCreditFiltered.toFixed(2)}
          </h2>
        </div>
        <div className="card" style={{ padding: '18px 20px' }}>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, marginBottom: '6px' }}>Transacciones</p>
          <h2 style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>{filteredSales.length}</h2>
        </div>
        <div className="card" style={{ padding: '18px 20px' }}>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, marginBottom: '6px' }}>Ticket Promedio</p>
          <h2 style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0 }}>
            {currency}{completedFilteredSales.length > 0 ? (totalNetFiltered / completedFilteredSales.length).toFixed(2) : '0.00'}
          </h2>
        </div>
      </div>

      {/* Filtros rápidos de estado / crédito */}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        {[
          { id: 'all' as const, label: 'Todas las ventas' },
          { id: 'credit_pending' as const, label: 'Crédito Pendiente' },
          { id: 'credit_paid' as const, label: 'Crédito Saldado' },
          { id: 'returned' as const, label: 'Devueltas' },
        ].map((pill) => (
          <button
            key={pill.id}
            type="button"
            onClick={() => setStatusFilter(pill.id)}
            style={{
              padding: '7px 14px',
              borderRadius: '999px',
              border: `1px solid ${statusFilter === pill.id ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
              background: statusFilter === pill.id ? 'var(--accent-primary-light)' : 'var(--bg-card)',
              color: statusFilter === pill.id ? 'var(--accent-primary)' : 'var(--text-secondary)',
              fontWeight: 700,
              fontSize: '0.8rem',
              cursor: 'pointer',
            }}
          >
            {pill.label}
          </button>
        ))}
      </div>

      <div className="card" style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '0', overflow: 'hidden' }}>
        
        <div style={{ padding: '20px', borderBottom: '1px solid var(--border-light)', display: 'flex', gap: '16px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
          
          <div style={{ display: 'flex', alignItems: 'center', paddingBottom: '10px' }}>
             <button 
                onClick={handleSelectAll} 
                className="btn btn-outline" 
                style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 12px' }}
             >
                <div style={{ transform: 'scale(0.6)', transformOrigin: 'left center' }}>
                  <AnimatedCheckbox checked={selectedIds.length > 0 && selectedIds.length === filteredSales.length} onChange={() => {}} />
                </div>
                Seleccionar Todo
             </button>
          </div>

          <div style={{ flex: 1, minWidth: '250px' }}>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>Buscar Transacción</label>
            <div style={{ position: 'relative' }}>
              <Search size={18} style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input 
                type="text" 
                placeholder="ID de ticket o Cliente..." 
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                style={{
                  width: '100%', padding: '10px 16px 10px 42px', borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-light)', background: 'var(--bg-app)',
                  fontSize: '0.9rem', color: 'var(--text-primary)', outline: 'none',
                }}
              />
            </div>
          </div>
          
          <div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>Fecha Desde</label>
            <div style={{ position: 'relative' }}>
              <CalendarIcon size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input 
                type="date" 
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                style={{
                  padding: '10px 16px 10px 36px', borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-light)', background: 'var(--bg-app)',
                  fontSize: '0.9rem', color: 'var(--text-primary)', outline: 'none',
                }}
              />
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>Fecha Hasta</label>
            <div style={{ position: 'relative' }}>
              <CalendarIcon size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input 
                type="date" 
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                style={{
                  padding: '10px 16px 10px 36px', borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-light)', background: 'var(--bg-app)',
                  fontSize: '0.9rem', color: 'var(--text-primary)', outline: 'none',
                }}
              />
            </div>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '20px' }}>
          {filteredSales.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-muted)' }}>
              <Receipt size={64} style={{ margin: '0 auto 16px', opacity: 0.3 }} />
              <h3 style={{ fontSize: '1.2rem', fontWeight: 600, marginBottom: '8px' }}>No hay transacciones</h3>
              <p>No se encontraron ventas con los filtros actuales.</p>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '16px' }}>
              {filteredSales.map((sale) => {
                const isSelected = selectedIds.includes(sale.id);
                const credit = isCreditSale(sale) && sale.status !== 'returned';
                const creditBal = credit ? getSaleBalanceDue(sale) : 0;
                const creditStat = credit ? getCreditStatus(sale) : null;
                const overdue = credit && isCreditOverdue(sale, todayIso);
                return (
                  <div key={sale.id} onClick={() => handleSelect(sale.id)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '20px', background: isSelected ? 'rgba(24, 94, 224, 0.05)' : 'var(--bg-app)', border: `1px solid ${isSelected ? 'var(--accent-primary)' : 'var(--border-light)'}`, borderRadius: 'var(--radius-lg)', cursor: 'pointer', transition: 'all 0.2s', flexWrap: 'wrap', gap: '12px' }}>
                    
                    <div style={{ display: 'flex', gap: '20px', alignItems: 'center' }}>
                      <div onClick={(e) => { e.stopPropagation(); handleSelect(sale.id); }} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <AnimatedCheckbox checked={isSelected} onChange={() => handleSelect(sale.id)} />
                      </div>
                      <div style={{ width: '48px', height: '48px', background: 'var(--bg-card)', border: '1px solid var(--border-medium)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: credit ? '#D97706' : 'var(--accent-primary)' }}>
                        {credit ? <CreditCard size={22} /> : <Clock size={24} />}
                      </div>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px', flexWrap: 'wrap' }}>
                          <h4 style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0 }}>{sale.id}</h4>
                          <span style={{ fontSize: '0.75rem', fontWeight: 600, color: sale.status === 'returned' ? 'var(--accent-danger)' : 'var(--accent-primary)', background: sale.status === 'returned' ? 'rgba(239,68,68,0.1)' : 'rgba(59,130,246,0.1)', padding: '2px 8px', borderRadius: '12px' }}>
                            {sale.date ? `${sale.date} · ` : ''}{sale.time} {sale.status === 'returned' && '• DEVUELTA'} {sale.editedAt && '• EDITADA'}
                          </span>
                          {credit && (
                            <span
                              style={{
                                fontSize: '0.73rem',
                                fontWeight: 800,
                                padding: '2px 9px',
                                borderRadius: '12px',
                                background:
                                  creditStat === 'paid'
                                    ? 'rgba(16, 185, 129, 0.14)'
                                    : overdue
                                    ? 'rgba(239, 68, 68, 0.14)'
                                    : 'rgba(245, 158, 11, 0.16)',
                                color:
                                  creditStat === 'paid'
                                    ? 'var(--accent-success)'
                                    : overdue
                                    ? 'var(--accent-danger)'
                                    : '#B45309',
                              }}
                            >
                              {creditStat === 'paid'
                                ? 'CRÉDITO SALDADO'
                                : overdue
                                ? `VENCIDO · Pend: ${currency}${creditBal.toFixed(2)}`
                                : `CRÉDITO · Pend: ${currency}${creditBal.toFixed(2)}`}
                            </span>
                          )}
                        </div>
                        <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', margin: 0 }}>
                          {sale.items.length} productos • Cliente: <b>{sale.client || 'Público en General'}</b> • Pago: {sale.paymentMethod}
                          {credit && sale.dueDate ? ` • Vence: ${sale.dueDate}` : ''}
                        </p>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
                      <div style={{ textAlign: 'right' }}>
                        <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '2px' }}>Total</p>
                        <h3 style={{ fontSize: '1.4rem', fontWeight: 800, color: credit && creditBal > 0 ? '#D97706' : 'var(--accent-success)', margin: 0 }}>
                          {currency}{(Number(sale.total) || 0).toFixed(2)}
                        </h3>
                      </div>
                      <div style={{ width: '1px', height: '40px', background: 'var(--border-light)' }}></div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        {credit && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setCreditSaleModal(sale);
                            }}
                            className="btn btn-outline"
                            title={creditBal > 0 ? 'Registrar abono a crédito' : 'Ver historial de abonos'}
                            style={{
                              padding: '10px 12px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              fontWeight: 700,
                              borderColor: creditBal > 0 ? '#D97706' : 'var(--accent-success)',
                              color: creditBal > 0 ? '#B45309' : 'var(--accent-success)',
                            }}
                          >
                            <CreditCard size={16} /> {creditBal > 0 ? 'Abonar' : 'Abonos'}
                          </button>
                        )}
                        <button onClick={(e) => { e.stopPropagation(); handlePrintTicket(sale); }} className="btn btn-outline" title="Re-imprimir Ticket" style={{ padding: '10px' }}>
                          <Printer size={18} />
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); handleEditSale(sale); }} className="btn btn-outline" title="Editar factura: cambiar, quitar o añadir artículos" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}>
                          <Edit size={18} /> Editar
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); setReturnModalSale(sale); }} className="btn btn-outline" title="Devolver Venta" style={{ padding: '10px', color: 'var(--accent-danger)', borderColor: 'var(--border-light)' }}>
                          <RotateCcw size={18} />
                        </button>
                      </div>
                    </div>

                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Modal de Devolución */}
      {returnModalSale && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <div className="card" style={{ width: '90%', maxWidth: '620px', padding: '24px', position: 'relative' }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '16px' }}>Devolver Venta #{returnModalSale.id}</h3>
            
            {returnModalSale.status === 'returned' ? (
              <div style={{ padding: '16px', background: 'rgba(239,68,68,0.1)', color: 'var(--accent-danger)', borderRadius: '8px', marginBottom: '16px' }}>
                Esta venta ya ha sido devuelta completamente.
              </div>
            ) : (
              <>
                <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '16px' }}>
                  Devuelve un artículo específico o toda la venta. El stock regresará al inventario y se agregarán notas al Gestor de Devoluciones.
                </p>
                <div style={{ maxHeight: '200px', overflowY: 'auto', marginBottom: '24px', border: '1px solid var(--border-light)', borderRadius: '8px' }}>
                  {returnModalSale.items.map((item: any, idx: number) => (
                    <div key={idx} style={{ padding: '12px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between' }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{item.name}</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Cant: {item.quantity}</div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <div style={{ fontWeight: 700 }}>
                          ${((item.price * item.quantity) * (1 - (item.discount || 0)/100)).toFixed(2)}
                        </div>
                        {getMaxReturnUnits(returnModalSale, item) > 0 && (
                          <>
                            <input
                              type="number"
                              min="1"
                              max={getMaxReturnUnits(returnModalSale, item)}
                              aria-label={`Unidades de ${item.name} a devolver`}
                              value={Math.min(returnUnits[item.id] || 1, getMaxReturnUnits(returnModalSale, item))}
                              onChange={e => {
                                const max = getMaxReturnUnits(returnModalSale, item);
                                setReturnUnits(prev => ({ ...prev, [item.id]: Math.min(max, Math.max(1, parseInt(e.target.value) || 1)) }));
                              }}
                              onWheel={e => e.currentTarget.blur()}
                              style={{ width: '60px', padding: '6px', textAlign: 'center', fontWeight: 700, borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }}
                            />
                            <button onClick={() => handleReturnItem(item)} disabled={isReturning} className="btn btn-outline" style={{ padding: '6px 10px', color: 'var(--accent-danger)' }}>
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

            <div style={{ display: 'flex', gap: '12px', justifyContent: 'flex-end' }}>
              <button onClick={() => setReturnModalSale(null)} className="btn btn-outline">Cerrar</button>
              {returnModalSale.status !== 'returned' && (
                <button onClick={() => { const sale = returnModalSale; setReturnModalSale(null); handleEditSale(sale); }} disabled={isReturning} className="btn btn-outline">
                  Editar Factura
                </button>
              )}
              {returnModalSale.status !== 'returned' && (
                <button 
                  disabled={isReturning}
                  onClick={async () => {
                    setIsReturning(true);
                    try {
                      // 1. Restaurar stock
                      for (const item of returnModalSale.items) {
                        const invItem = inventory.find((i: any) => i.id === item.id);
                        if (invItem) {
                          await adjustInventoryStock(item.id, Number(item.quantity) || 0);
                        }
                      }

                      // 2. Marcar venta como devuelta
                      await updateSale(returnModalSale.docId || returnModalSale.id, { status: 'returned' });

                      // 3. Agregar al Gestor de Devoluciones en Firestore
                      if (companyId) {
                        for (const item of returnModalSale.items) {
                          const invItem = inventory.find((i: any) => i.id === item.id);
                          await addReturn(companyId, {
                            productId: item.id,
                            productName: item.name,
                            supplier: invItem?.supplier || 'No especificado',
                            note: `Devolución de Venta #${returnModalSale.id}`
                          });
                        }
                      }

                      setReturnModalSale(null);
                    } catch (e) {
                      console.error("Error devolviendo venta:", e);
                    }
                    setIsReturning(false);
                  }} 
                  className="btn btn-primary" 
                  style={{ background: 'var(--accent-danger)', border: 'none' }}
                >
                  {isReturning ? 'Procesando...' : 'Devolver Toda la Venta'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {editingSale && (
        <EditSaleModal
          sale={editingSale}
          inventory={inventory}
          currency={currency}
          onClose={() => setEditingSale(null)}
          onSave={updates => handleSaveEditedSale(editingSale, updates)}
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
        title="Exportar Historial de Ventas a Excel"
        subtitle={`${filteredSales.length} transacción(es) en el rango actual · Devueltas excluidas de totales`}
        reports={SALES_EXCEL_REPORTS}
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

export default SalesHistory;
