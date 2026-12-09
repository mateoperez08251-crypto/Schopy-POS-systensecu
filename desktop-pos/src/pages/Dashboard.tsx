import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  BarChart2, MoreHorizontal, ArrowUpRight, ArrowDownRight,
  Info, CheckCircle2, FileSpreadsheet, FolderOpen,
  X
} from 'lucide-react';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, 
  ResponsiveContainer, Cell
} from 'recharts';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useDashboardData, TimeFilter } from '../hooks/useDashboardData';
import { useAuth } from '../context/AuthContext';
import { useBusiness } from '../context/BusinessContext';
import { loadPdfLogoAsset } from '../utils/storeLogo';
import ExcelExportModal, { type ExcelReportOption } from '../components/excel/ExcelExportModal';
import type { DashboardReportId, ExcelDeliveryMode, ExcelStyleMode } from '../utils/excelExportPro';
import {
  openDataFolderInExplorer,
  revealFileInExplorer,
  saveExportedFileToDisk,
  type ExportSubfolder,
} from '../services/diskStorage';

const DASHBOARD_EXCEL_REPORTS: ExcelReportOption[] = [
  {
    id: 'dash_resumen',
    label: 'Resumen Ejecutivo y KPIs',
    description: 'Facturas, ingresos totales, subtotal neto, ITBIS, costos, ganancia neta, crédito pendiente y gráfica de barras.',
    defaultExecutive: true,
  },
  {
    id: 'dash_financiero',
    label: 'Estado Financiero por Período',
    description: 'Desglose mensual/periódico con ingresos, costos, ganancia neta y margen porcentual real (sin recortes).',
    defaultExecutive: true,
  },
  {
    id: 'dash_productos_pagos',
    label: 'Top Productos y Métodos de Pago',
    description: 'Ranking de productos más vendidos (con descuentos aplicados) y distribución por método de pago.',
    defaultExecutive: false,
  },
];

const Dashboard = () => {
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('1 A');
  const { userData, companyId } = useAuth();
  const { hasFeature } = useBusiness();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const { data, loading } = useDashboardData(effectiveCompanyId, timeFilter);
  const navigate = useNavigate();
  
  // Estados para las interacciones
  const [toast, setToast] = useState<{ title: string; detail?: string; savedPath?: string | null; subfolder?: ExportSubfolder } | null>(null);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExcelModalOpen, setIsExcelModalOpen] = useState(false);

  const showToast = (message: string, detail?: string, savedPath?: string | null, subfolder?: ExportSubfolder) => {
    setToast({ title: message, detail, savedPath, subfolder });
    setTimeout(() => setToast(null), 6500);
  };

  const getPeriodLabel = () => {
    if (timeFilter === '1 D') return 'Diario';
    if (timeFilter === '1 S') return 'Semanal';
    if (timeFilter === '1 M') return 'Mensual';
    if (timeFilter === '6 M') return 'Semestral';
    if (timeFilter === '1 A') return 'Anual';
    return 'Histórico Completo';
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
      const { exportDashboardExcelPro } = await import('../utils/excelExportPro');
      const res = await exportDashboardExcelPro(
        data,
        getPeriodLabel(),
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
          reports: excelConfig.reports as DashboardReportId[],
          includeBarChart: excelConfig.includeBarChart,
        }
      );
      const countFiles = res.files.length;
      const modeLabel = excelConfig.style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
      showToast(
        countFiles > 1 ? `${countFiles} archivos Excel generados` : `Excel ${modeLabel} generado`,
        countFiles > 1
          ? `Guardados en Documentos\\SchopyPOS\\Reportes_Excel (${res.files.map((f) => f.fileName).join(', ')})`
          : `${res.fileName} · ${excelConfig.reports.length} reporte(s)`,
        res.savedPath,
        'Reportes_Excel'
      );
    } catch (err) {
      console.error('Error exportando Dashboard a Excel:', err);
      showToast('Error al exportar Excel', 'Intenta nuevamente en unos segundos.');
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleExport = async () => {
    showToast("Generando reporte PDF profesional...");

    const now = new Date();
    const fecha = now.toLocaleDateString('es-DO');
    const hora = now.toLocaleTimeString('es-DO');

    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.width;
    const pageHeight = doc.internal.pageSize.height;
    
    // Cargar logo global de la tienda (con fallback a /app-icon.png)
    const logoAsset = await loadPdfLogoAsset(userData?.logoUrl, 18, 18);
    
    // --- FUNCIÓN DE CABECERA Y PIE DE PÁGINA GLOBAL ---
    const addHeaderFooter = (data: any) => {
      // Cabecera en todas las páginas
      if (logoAsset) {
        try {
          doc.addImage(
            logoAsset.img,
            logoAsset.format,
            14 + logoAsset.offsetX,
            10 + logoAsset.offsetY,
            logoAsset.drawW,
            logoAsset.drawH
          );
        } catch (e) {
          console.error(e);
        }
      }
      
      doc.setTextColor(0, 0, 0);
      doc.setFontSize(16);
      doc.setFont('helvetica', 'bold');
      doc.text(userData?.companyName || 'SCHOPY POS', 36, 18);
      
      doc.setFontSize(10);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(0, 0, 0); 
      doc.text('REPORTE EJECUTIVO', pageWidth - 14, 18, { align: 'right' });

      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.5);
      doc.line(14, 25, pageWidth - 14, 25);

      // Pie de página en todas las páginas
      doc.setTextColor(0, 0, 0);
      doc.setFontSize(9);
      doc.setLineWidth(0.2);
      doc.line(14, pageHeight - 15, pageWidth - 14, pageHeight - 15);
      doc.text(`Generado el: ${fecha} a las ${hora}`, 14, pageHeight - 8);
      doc.text(`Página ${data.pageNumber} de ${data.pageCount || 1}`, pageWidth - 14, pageHeight - 8, { align: 'right' });
    };

    // --- METADATA INICIAL ---
    let startY = 35;
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(14);
    doc.setFont('helvetica', 'bold');
    
    let tipoReporte = 'Mensual';
    if (timeFilter === '1 D') tipoReporte = 'Diario';
    if (timeFilter === '1 M') tipoReporte = 'Mensual';
    if (timeFilter === '1 A') tipoReporte = 'Anual';
    if (timeFilter === '6 M') tipoReporte = 'Semestral';
    if (timeFilter === 'TODO') tipoReporte = 'Histórico Completo';

    doc.text(`Resumen Ejecutivo ${tipoReporte}`, 14, startY);
    
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'normal');
    doc.text(`El siguiente documento detalla las métricas financieras, operativas y de seguridad correspondientes al período ${tipoReporte.toLowerCase()}.`, 14, startY + 6);
    
    startY += 20;

    // ==========================================
    // SECCIÓN 1: MÉTRICAS GENERALES
    // ==========================================
    doc.setFontSize(12);
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text('1. MÉTRICAS CLAVE', 14, startY);
    
    autoTable(doc, {
      startY: startY + 4,
      head: [['Indicador', 'Valor Actual', 'Descripción']],
      body: [
        ['Facturas Emitidas', data.metrics.invoices, 'Volumen de transacciones procesadas'],
        ['Ticket Promedio', data.metrics.avgTicket, 'Gasto medio por cliente en el período'],
        ['Ingresos Totales', data.metrics.totalRevenue, 'Recaudación bruta general'],
        ['Ganancia Neta', data.metrics.netProfit, 'Beneficio después de costos operativos']
      ],
      theme: 'plain',
      headStyles: { textColor: 0, fontStyle: 'bold', lineWidth: { bottom: 0.5 }, lineColor: 0 },
      styles: { fontSize: 10, cellPadding: 4, textColor: 0 },
      didDrawPage: addHeaderFooter
    });

    // @ts-ignore
    startY = doc.lastAutoTable.finalY + 15;

    // ==========================================
    // SECCIÓN 2: DESGLOSE FINANCIERO (GANANCIAS Y COSTOS)
    // ==========================================
    doc.setFontSize(12);
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text(`2. ESTADO FINANCIERO ${tipoReporte.toUpperCase()}`, 14, startY);
    
    const currencySymbol = userData?.currency || '$';
    let totalIngresos = 0;
    let totalCostos = 0;
    let totalGanancias = 0;

    // Usar los datos financieros ya filtrados por el período seleccionado (sin romper si está vacío)
    const financialData = Array.isArray(data.financials) ? data.financials.filter(Boolean) : [];

    const bodyFinancials = financialData.map(f => {
      const margen = f.ingresos > 0 ? ((f.ganancia / f.ingresos) * 100).toFixed(1) : '0.0';
      totalIngresos += Number(f.ingresos) || 0;
      totalCostos += Number(f.costos) || 0;
      totalGanancias += Number(f.ganancia) || 0;
      return [
        f.name,
        `${currencySymbol}${(Number(f.ingresos) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        `${currencySymbol}${(Number(f.costos) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        `${currencySymbol}${(Number(f.ganancia) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        `${margen}%`,
      ];
    });

    const margenTotal = totalIngresos > 0 ? ((totalGanancias / totalIngresos) * 100).toFixed(1) : '0.0';
    bodyFinancials.push([
      'TOTAL ACUMULADO',
      `${currencySymbol}${totalIngresos.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      `${currencySymbol}${totalCostos.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      `${currencySymbol}${totalGanancias.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      `${margenTotal}%`,
    ]);

    autoTable(doc, {
      startY: startY + 4,
      head: [['Período', 'Ingresos Brutos', 'Costos Operativos', 'Ganancia Neta', 'Margen']],
      body: bodyFinancials,
      theme: 'plain',
      headStyles: { textColor: 0, fontStyle: 'bold', lineWidth: { bottom: 0.5 }, lineColor: 0 },
      styles: { fontSize: 9, cellPadding: 4, halign: 'center', textColor: 0 },
      columnStyles: { 0: { halign: 'left', fontStyle: 'bold' } },
      didParseCell: (hookData) => {
        if (hookData.row.index === bodyFinancials.length - 1) {
          hookData.cell.styles.fontStyle = 'bold';
          hookData.cell.styles.lineWidth = { top: 0.5 };
          hookData.cell.styles.lineColor = 0;
        }
      },
      didDrawPage: addHeaderFooter
    });

    // @ts-ignore
    startY = doc.lastAutoTable.finalY + 15;
    
    if (startY > 230) { doc.addPage(); startY = 35; }

    // ==========================================
    // SECCIÓN 3: RENDIMIENTO DE PRODUCTOS
    // ==========================================
    doc.setFontSize(12);
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text('3. TOP 5 PRODUCTOS MÁS VENDIDOS', 14, startY);
    
    const bodyProducts = data.topProducts.map((p, index) => {
      const avgPrice = p.sold > 0 ? (p.revenue / p.sold).toFixed(2) : '0.00';
      return [
        `#${index + 1}`,
        p.name,
        p.sold.toString(),
        `${currencySymbol}${p.revenue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        `${currencySymbol}${avgPrice}`,
      ];
    });

    autoTable(doc, {
      startY: startY + 4,
      head: [['Rank', 'Producto', 'Unidades', 'Revenue Generado', 'Precio Promedio']],
      body: bodyProducts,
      theme: 'plain',
      headStyles: { textColor: 0, fontStyle: 'bold', lineWidth: { bottom: 0.5 }, lineColor: 0 },
      styles: { fontSize: 9, cellPadding: 4, textColor: 0 },
      didDrawPage: addHeaderFooter
    });

    // @ts-ignore
    startY = doc.lastAutoTable.finalY + 15;

    if (startY > 230) { doc.addPage(); startY = 35; }

    // ==========================================
    // SECCIÓN 4: AUDITORÍA Y SEGURIDAD IA
    // ==========================================
    doc.setFontSize(12);
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.text('4. AUDITORÍA DE SEGURIDAD IA', 14, startY);
    
    const bodyRetention = data.retention.map(r => {
      const total = r.falsosPositivos + r.verificados + r.pendientes;
      return [r.name, r.verificados.toString(), r.pendientes.toString(), r.falsosPositivos.toString(), total.toString()];
    });

    autoTable(doc, {
      startY: startY + 4,
      head: [['Período', 'Fraudes Evitados', 'En Revisión', 'Falsas Alarmas', 'Total Detectado']],
      body: bodyRetention,
      theme: 'plain',
      headStyles: { textColor: 0, fontStyle: 'bold', lineWidth: { bottom: 0.5 }, lineColor: 0 },
      styles: { fontSize: 9, halign: 'center', cellPadding: 4, textColor: 0 },
      columnStyles: { 0: { halign: 'left', fontStyle: 'bold' } },
      didDrawPage: addHeaderFooter
    });

    // --- MENSAJE FINAL ---
    // @ts-ignore
    startY = doc.lastAutoTable.finalY + 20;
    if (startY > 260) { doc.addPage(); startY = 35; }

    doc.setFontSize(10);
    doc.setFont('helvetica', 'italic');
    doc.setTextColor(0, 0, 0);
    doc.text('*** Fin del Reporte ***', pageWidth / 2, startY, { align: 'center' });
    doc.text('Este documento fue generado automáticamente por el sistema de inteligencia artificial de Schopy POS.', pageWidth / 2, startY + 6, { align: 'center' });

    // Guardar físicamente en Documentos\SchopyPOS\Reportes_PDF\ (con fallback web)
    const pdfFileName = `Reporte_Ejecutivo_Schopy_${now.toISOString().split('T')[0]}.pdf`;
    const pdfRes = await saveExportedFileToDisk(
      'Reportes_PDF',
      pdfFileName,
      doc.output('arraybuffer'),
      'application/pdf'
    );
    showToast(
      'Reporte PDF profesional guardado',
      pdfRes.savedPath ? `Guardado en Documentos\\SchopyPOS\\Reportes_PDF\\${pdfFileName}` : pdfFileName,
      pdfRes.savedPath,
      'Reportes_PDF'
    );
  };

  if (loading) {
    return (
      <main className="main-content" style={{ display: 'flex', flexDirection: 'row', justifyContent: 'center', alignItems: 'center', height: '80vh', gap: '40px' }}>
        <div className="loader">
          <svg viewBox="0 0 80 80">
            <circle r="32" cy="40" cx="40" id="test"></circle>
          </svg>
        </div>
        <div className="loader triangle">
          <svg viewBox="0 0 86 80">
            <polygon points="43 8 79 72 7 72"></polygon>
          </svg>
        </div>
        <div className="loader">
          <svg viewBox="0 0 80 80">
            <rect height="64" width="64" y="8" x="8"></rect>
          </svg>
        </div>
      </main>
    );
  }

  const filteredRevenue = data.revenue;

  return (
    <div style={{ position: 'relative' }}>

      {/* Toast Notification */}
      {toast && (
        <div style={{ position: 'fixed', bottom: 30, right: 30, background: 'var(--bg-card)', color: 'var(--text-primary)', border: '1px solid var(--border-medium)', padding: '14px 20px', borderRadius: '14px', zIndex: 1000, display: 'flex', alignItems: 'center', gap: '12px', boxShadow: 'var(--shadow-lg)', maxWidth: '460px', animation: 'popIn 0.3s ease-out' }}>
          <CheckCircle2 size={20} color="var(--accent-success)" style={{ flexShrink: 0 }} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, flex: 1 }}>
            <span style={{ fontSize: '0.9rem', fontWeight: 700 }}>{toast.title}</span>
            {toast.detail && (
              <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>{toast.detail}</span>
            )}
            {(toast.savedPath || toast.subfolder) && (
              <button
                type="button"
                onClick={() => {
                  if (toast.savedPath) {
                    void revealFileInExplorer(toast.savedPath);
                  } else if (toast.subfolder) {
                    void openDataFolderInExplorer(toast.subfolder);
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
          <X size={16} style={{ cursor: 'pointer', opacity: 0.7, flexShrink: 0 }} onClick={() => setToast(null)} />
        </div>
      )}

      {/* Barra de Acciones */}
      <div className="flex-between" style={{ marginBottom: '24px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-success)', fontSize: '0.85rem', fontWeight: 500 }}>
          <CheckCircle2 size={16} /> Base de datos actualizada ahora
        </div>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
          {/* Botón Exportar Excel Modular (Ejecutivo o Completo) */}
          <button
            type="button"
            data-excel-btn="true"
            className="btn"
            onClick={() => setIsExcelModalOpen(true)}
            disabled={isExportingExcel}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              padding: '10px 16px',
              borderRadius: '999px',
              background: 'var(--bg-card)',
              border: '1px solid var(--accent-success)',
              color: 'var(--accent-success)',
              fontWeight: 700,
              fontSize: '0.85rem',
              opacity: isExportingExcel ? 0.65 : 1,
              cursor: isExportingExcel ? 'wait' : 'pointer',
              boxShadow: 'var(--shadow-sm)',
            }}
            title="Configurar y exportar Excel Ejecutivo o Completo (unido o en archivos separados)"
          >
            <FileSpreadsheet size={17} />
            {isExportingExcel ? 'Generando Excel...' : 'Exportar Excel'}
          </button>

          {/* Animated Download Button (PDF) */}
          <div className="container-dl" title="Descargar reporte ejecutivo en PDF">
            <label className="label">
              <input type="checkbox" className="input" onChange={(e) => {
                if (e.target.checked) {
                  handleExport();
                  setTimeout(() => {
                    if(e.target) e.target.checked = false;
                  }, 2500); // Se reinicia el botón después de exportar
                }
              }} />
              <span className="circle">
                <svg className="icon" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M12 19V5m0 14-4-4m4 4 4-4"></path>
                </svg>
                <div className="square"></div>
              </span>
              <p className="title">PDF</p>
              <p className="title">Listo</p>
            </label>
          </div>
        </div>
      </div>

      <div className="dashboard-grid">
        {/* Fila de Métricas */}
        <div className="metrics-row">
          {[
            { title: 'Facturas Emitidas', value: data.metrics.invoices, trend: '+12%', isPositive: true },
            { title: 'Ticket Promedio', value: data.metrics.avgTicket, trend: '-2%', isPositive: false },
            { title: 'Ingresos Totales', value: data.metrics.totalRevenue, trend: '+15%', isPositive: true },
            { title: 'Ganancias Netas', value: data.metrics.netProfit, trend: '+18%', isPositive: true }
          ].map((metric, i) => (
            <div key={i} className="card animate-item" style={{ padding: '20px', animationDelay: `${i * 0.1}s` }}>
              <div className="flex-between" style={{ marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div style={{ padding: '6px', background: 'var(--bg-app)', borderRadius: '50%' }}><BarChart2 size={16} color="var(--accent-primary)" /></div>
                  <span style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-secondary)' }}>{metric.title}</span>
                </div>
                <Info size={16} color="var(--text-muted)" style={{ cursor: 'pointer' }} onClick={() => showToast(`Mostrando detalles de ${metric.title}`)} />
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '12px' }}>
                <span style={{ fontSize: '2rem', fontWeight: 700 }}>{metric.value}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', color: metric.isPositive ? 'var(--accent-success)' : 'var(--accent-danger)', fontWeight: 600 }}>
                  {metric.isPositive ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                  {metric.trend}
                </div>
              </div>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '8px' }}>vs semana pasada</p>
            </div>
          ))}
        </div>

        {/* Fila Central */}
        <div className="middle-row">
          {/* Gráfico de Ingresos */}
          <div className="card animate-item" style={{ padding: '24px', animationDelay: '0.4s' }}>
            <div className="flex-between" style={{ marginBottom: '24px' }}>
              <div>
                <h3 style={{ fontSize: '1.1rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px' }}>Ingresos</h3>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '12px', marginTop: '8px' }}>
                  <span style={{ fontSize: '1.5rem', fontWeight: 700 }}>{data.metrics.totalRevenue}</span>
                  <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: 600 }}>0% vs mes pasado</span>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '16px', fontSize: '0.8rem', fontWeight: 500, color: 'var(--text-muted)' }}>
                {['1 D', '1 S', '1 M', '6 M', '1 A', 'TODO'].map(tf => (
                  <span 
                    key={tf} 
                    style={{ cursor: 'pointer', color: timeFilter === tf ? 'var(--text-primary)' : 'var(--text-muted)', fontWeight: timeFilter === tf ? 700 : 500 }}
                    onClick={() => setTimeFilter(tf as TimeFilter)}
                  >
                    {tf}
                  </span>
                ))}
              </div>
            </div>
            <div style={{ height: '240px', width: '100%' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={filteredRevenue}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-light)" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: 'var(--text-muted)' }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: 'var(--text-muted)' }} tickFormatter={(value) => `${Math.round(value/1000)}k`} />
                  <RechartsTooltip cursor={{ fill: 'var(--bg-app)' }} />
                  <Bar dataKey="uv" radius={[6, 6, 0, 0]}>
                    {filteredRevenue.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={index === filteredRevenue.length - 3 ? 'url(#colorUv)' : 'var(--chart-bar-muted)'} />
                    ))}
                  </Bar>
                  <defs>
                    <linearGradient id="colorUv" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--accent-primary)" stopOpacity={0.9}/>
                      <stop offset="95%" stopColor="var(--accent-primary)" stopOpacity={0.3}/>
                    </linearGradient>
                  </defs>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Comparativo Financiero */}
          <div className="card animate-item" style={{ padding: '24px', animationDelay: '0.5s' }}>
            <div className="flex-between" style={{ marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '4px' }}>Comparativo Financiero</h3>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontWeight: 500 }}>Período {getPeriodLabel()}</span>
              </div>
              <div style={{ display: 'flex', gap: '16px', fontSize: '0.75rem', fontWeight: 500 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <div style={{ width: '10px', height: '10px', borderRadius: '3px', background: '#6366F1' }}></div>
                  <span style={{ color: 'var(--text-secondary)' }}>Ingresos</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <div style={{ width: '10px', height: '10px', borderRadius: '3px', background: 'var(--chart-bar-muted)' }}></div>
                  <span style={{ color: 'var(--text-secondary)' }}>Costos</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <div style={{ width: '10px', height: '10px', borderRadius: '3px', background: 'var(--accent-success)' }}></div>
                  <span style={{ color: 'var(--text-secondary)' }}>Ganancia</span>
                </div>
              </div>
            </div>
            <div style={{ height: '200px', width: '100%' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.financials} barGap={2} barCategoryGap="20%">
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-light)" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: 'var(--text-muted)', fontWeight: 500 }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: 'var(--text-muted)' }} tickFormatter={(v) => `${Math.round(v/1000)}k`} />
                  <RechartsTooltip 
                    cursor={{ fill: 'var(--bg-app)' }} 
                    formatter={(value: any) => [`$${Number(value).toLocaleString()}`, '']}
                    contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border-medium)', borderRadius: '8px', fontSize: '0.85rem' }}
                  />
                  <Bar dataKey="ingresos" fill="#6366F1" radius={[4, 4, 0, 0]} name="Ingresos" />
                  <Bar dataKey="costos" fill="var(--chart-bar-muted)" radius={[4, 4, 0, 0]} name="Costos" />
                  <Bar dataKey="ganancia" fill="var(--accent-success)" radius={[4, 4, 0, 0]} name="Ganancia" />
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Top Productos del Mes */}
            <div style={{ marginTop: '20px', borderTop: '1px solid var(--border-light)', paddingTop: '16px' }}>
              <h4 style={{ fontSize: '0.85rem', fontWeight: 700, marginBottom: '12px', color: 'var(--text-secondary)' }}>Top 5 Productos del Mes</h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {data.topProducts.map((product, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-muted)', width: '18px' }}>{i + 1}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '0.85rem', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{product.name}</div>
                    </div>
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>{product.sold} uds</span>
                    <span style={{ fontSize: '0.8rem', color: '#10B981', fontWeight: 700, whiteSpace: 'nowrap' }}>${product.revenue.toFixed(0)}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Mecánico del Mes */}
            {hasFeature('mechanics') && data.topMechanic && (
              <div style={{ marginTop: '20px', borderTop: '1px solid var(--border-light)', paddingTop: '16px' }}>
                <div className="flex-between" style={{ marginBottom: '12px' }}>
                  <h4 style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Mecánico del Mes</h4>
                  <div style={{ padding: '2px 8px', background: 'rgba(245, 158, 11, 0.1)', color: '#F59E0B', borderRadius: '12px', fontSize: '0.7rem', fontWeight: 700 }}>Destacado</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', background: 'var(--bg-app)', padding: '12px', borderRadius: '8px' }}>
                  <div style={{ width: '40px', height: '40px', background: 'var(--accent-primary)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', fontWeight: 700 }}>
                    {data.topMechanic.name ? data.topMechanic.name.charAt(0).toUpperCase() : 'N'}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '0.9rem', fontWeight: 700 }}>{data.topMechanic.name}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{data.topMechanic.salesCount} servicios</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.95rem', fontWeight: 800, color: 'var(--accent-success)' }}>${data.topMechanic.totalSales.toLocaleString()}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>en ventas</div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Fila Inferior */}
        <div className="bottom-row">
          {/* Gestión de Alertas IA */}
          <div className="card animate-item" style={{ padding: '24px', animationDelay: '0.6s' }}>
            <div className="flex-between" style={{ marginBottom: '24px' }}>
              <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Gestión de Alertas IA</h3>
              <MoreHorizontal size={16} color="var(--text-muted)" style={{ cursor: 'pointer' }} onClick={() => showToast("Opciones de alertas")} />
            </div>
            <div style={{ display: 'flex', gap: '16px', borderBottom: '1px solid var(--border-light)', paddingBottom: '12px', marginBottom: '24px' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>Estado</span>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: 500 }}>Tipo</span>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: 500 }}>Severidad</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
              {[
                { label: 'Justificadas', width: '0%', color: 'var(--accent-primary)' },
                { label: 'Pendientes', width: '0%', color: 'var(--accent-warning, #F59E0B)' },
                { label: 'Falsas Alarmas', width: '0%', color: 'var(--text-muted)' },
                { label: 'Sancionadas', width: '0%', color: 'var(--accent-danger)' }
              ].map(item => (
                <div key={item.label} style={{ display: 'grid', gridTemplateColumns: '95px 1fr', alignItems: 'center', gap: '16px', cursor: 'pointer' }} onClick={() => showToast(`Mostrando lista de Alertas: ${item.label}`)}>
                  <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 500 }}>{item.label}</span>
                  <div style={{ height: '12px', background: 'var(--bg-app)', borderRadius: '6px', overflow: 'hidden' }}>
                    <div className="animate-pop" style={{ height: '100%', width: item.width, background: item.color, borderRadius: '6px' }}></div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Zonas Críticas */}
          <div className="card animate-item" style={{ padding: '24px', animationDelay: '0.7s', display: 'flex', gap: '16px' }}>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <div style={{ width: '100%', height: '160px', background: 'var(--bg-app)', borderRadius: '12px', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px dashed var(--border-medium)', cursor: 'pointer' }} onClick={() => showToast("Abriendo cámara en vivo...")}>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', fontWeight: 500 }}>Plano del Local</span>
                <div className="animate-pop" style={{ position: 'absolute', top: '40%', left: '30%', width: '14px', height: '14px', background: 'var(--accent-danger)', borderRadius: '50%', boxShadow: '0 0 0 4px rgba(239, 68, 68, 0.2)' }}></div>
                <div className="animate-pop" style={{ position: 'absolute', top: '70%', left: '60%', width: '10px', height: '10px', background: 'var(--accent-success)', borderRadius: '50%' }}></div>
              </div>
            </div>
            <div style={{ flex: 1.2, display: 'flex', flexDirection: 'column' }}>
              <div className="flex-between" style={{ marginBottom: '16px' }}>
                <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Zonas Auditadas</h3>
                <MoreHorizontal size={16} color="var(--text-muted)" style={{ cursor: 'pointer' }} onClick={() => showToast("Opciones de zonas")} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', flex: 1 }}>
                {[
                  { rank: 1, name: 'Caja Principal', val: '0%' },
                  { rank: 2, name: 'Pasillo 3', val: '0%' },
                  { rank: 3, name: 'Puerta Salida', val: '0%' },
                  { rank: 4, name: 'Almacén', val: '0%' }
                ].map(c => (
                  <div key={c.rank} className="flex-between" style={{ fontSize: '0.85rem', cursor: 'pointer' }} onClick={() => showToast(`Mostrando métricas de ${c.name}`)}>
                    <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>{c.rank}</span>
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{c.name}</span>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>{c.val}</span>
                  </div>
                ))}
              </div>
              <button className="btn btn-outline" style={{ width: '100%', marginTop: 'auto', padding: '8px', fontSize: '0.8rem' }} onClick={() => navigate('/audit')}>Ver todas las cámaras</button>
            </div>
          </div>

          {/* Efectividad del Modelo IA */}
          <div className="card animate-item" style={{ padding: '24px', animationDelay: '0.8s' }}>
            <div className="flex-between" style={{ marginBottom: '16px' }}>
              <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Precisión del Modelo IA</h3>
              <MoreHorizontal size={16} color="var(--text-muted)" style={{ cursor: 'pointer' }} onClick={() => showToast("Opciones de modelo IA")} />
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginBottom: '8px' }}>
              <span style={{ fontSize: '1.5rem', fontWeight: 700 }}>0%</span>
              <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}><span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>0%</span> vs mes pasado</span>
            </div>
            <div style={{ display: 'flex', gap: '16px', fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '16px', fontWeight: 500 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><div style={{ width: '8px', height: '8px', background: 'var(--chart-bar-muted)', borderRadius: '50%' }}></div> Falsos +</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><div style={{ width: '8px', height: '8px', background: 'var(--chart-bar-mid)', borderRadius: '50%' }}></div> Revisión</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}><div style={{ width: '8px', height: '8px', background: '#6366F1', borderRadius: '50%' }}></div> Verificados</div>
            </div>
            <div style={{ height: '140px', width: '100%', cursor: 'crosshair' }} onClick={() => showToast("Analizando gráfico de retención...")}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.retention}>
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: 'var(--text-muted)', fontWeight: 500 }} />
                  <RechartsTooltip cursor={{ fill: 'transparent' }} />
                  <Bar dataKey="verificados" stackId="a" fill="#6366F1" radius={[0, 0, 4, 4]} />
                  <Bar dataKey="pendientes" stackId="a" fill="var(--chart-bar-mid)" />
                  <Bar dataKey="falsosPositivos" stackId="a" fill="var(--chart-bar-muted)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      </div>

      <ExcelExportModal
        isOpen={isExcelModalOpen}
        onClose={() => setIsExcelModalOpen(false)}
        title="Exportar Reporte Financiero a Excel"
        subtitle={`Período activo: ${getPeriodLabel()} · Cálculos verificados sin ITBIS en ganancia neta`}
        reports={DASHBOARD_EXCEL_REPORTS}
        isExporting={isExportingExcel}
        onConfirm={handleConfirmExportExcel}
      />
    </div>
  );
};

export default Dashboard;
