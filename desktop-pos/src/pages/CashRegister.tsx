import React, { useState, useEffect } from 'react';
import { Calculator, Wallet, DollarSign, Save, AlertTriangle, CheckCircle, Printer, Download, ArrowLeft, Receipt, Package, TrendingUp, CreditCard } from 'lucide-react';
import { collection, addDoc, serverTimestamp, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import { getLocalStoreSettings } from '../services/localDb';
import { getSaleDayKey, toDayKey } from '../utils/dateRanges';
import { addPdfHeaderLogo } from '../utils/storeLogo';
import { getCreditPayments, getSaleBalanceDue, isCreditSale, roundMoney } from '../utils/creditHelpers';
import { saveExportedFileToDisk } from '../services/diskStorage';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

interface CashRegisterProps {
  salesHistory?: any[];
  setSalesHistory?: (val: any[]) => void;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const CashRegister: React.FC<CashRegisterProps> = ({ salesHistory = [], showToast }) => {
  const { currentUser, userData, companyId } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  
  const [todaysSales, setTodaysSales] = useState<any[]>([]);
  const [salesCount, setSalesCount] = useState(0);
  const [estimatedProfit, setEstimatedProfit] = useState(0);
  
  const [salesByMethod, setSalesByMethod] = useState({ Efectivo: 0, Tarjeta: 0, Transferencia: 0, Crédito: 0 });
  const [creditCollections, setCreditCollections] = useState({
    Efectivo: 0,
    Tarjeta: 0,
    Transferencia: 0,
    total: 0,
    count: 0,
    paymentIds: [] as string[],
  });
  const [creditPendingToday, setCreditPendingToday] = useState(0);
  const [totalsSummary, setTotalsSummary] = useState({ grossTotal: 0, discounts: 0, taxes: 0, netTotal: 0 });
  
  const [baseCash, setBaseCash] = useState<string>('50');
  const [countedCash, setCountedCash] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  
  const [closedRegisterData, setClosedRegisterData] = useState<any>(null);
  const [showWarningModal, setShowWarningModal] = useState(false);
  // Ventas y abonos que ya entraron en un corte: un segundo corte del día no debe contarlos otra vez.
  const [closedSaleIds, setClosedSaleIds] = useState<Set<string>>(new Set());
  const [closedCreditPaymentIds, setClosedCreditPaymentIds] = useState<Set<string>>(new Set());
  const [cutsLoaded, setCutsLoaded] = useState(false);

  const currency = userData?.currency || '$';

  const fetchCompanyCuts = () => getDocs(query(collection(db, 'cash_registers'), where('companyId', '==', effectiveCompanyId)));

  useEffect(() => {
    fetchCompanyCuts()
      .then(snapshot => {
        const ids = snapshot.docs.flatMap(cut => (cut.data().salesDetails || []).map((sale: any) => sale.id));
        const payIds = snapshot.docs.flatMap(cut => (cut.data().closedCreditPaymentIds || []) as string[]);
        setClosedSaleIds(new Set(ids));
        setClosedCreditPaymentIds(new Set(payIds));
      })
      .catch(error => console.error('Error cargando cortes anteriores:', error))
      .finally(() => setCutsLoaded(true));
  }, [effectiveCompanyId]);

  useEffect(() => {
    if (!showWarningModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        setShowWarningModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showWarningModal]);

  useEffect(() => {
    fetchTodaysSales();
  }, [salesHistory, closedSaleIds, closedCreditPaymentIds]);

  const fetchTodaysSales = () => {
    setLoading(true);
    try {
      const today = toDayKey(new Date());
      const todaySalesFiltered = salesHistory.filter(sale =>
        getSaleDayKey(sale) === today && sale.status !== 'returned' && !closedSaleIds.has(sale.id)
      );
      
      let profit = 0;
      let pendingCredit = 0;
      const methods = { Efectivo: 0, Tarjeta: 0, Transferencia: 0, Crédito: 0 };
      const summary = { grossTotal: 0, discounts: 0, taxes: 0, netTotal: 0 };
      
      todaySalesFiltered.forEach((sale) => {
        if (isCreditSale(sale)) {
          // Las ventas a crédito NO se suman como efectivo en gaveta; su abono inicial entra vía creditPayments.
          methods.Crédito = roundMoney(methods.Crédito + (Number(sale.total) || 0));
          pendingCredit = roundMoney(pendingCredit + getSaleBalanceDue(sale));
        } else {
          // Ventas antiguas guardaron el método escrito a mano ("tarjeta", " Tarjeta").
          const saleMethod = String(sale.paymentMethod || 'Efectivo').trim().toLowerCase();
          const methodKey =
            (['Efectivo', 'Tarjeta', 'Transferencia'] as const).find(key => key.toLowerCase() === saleMethod) || 'Efectivo';
          methods[methodKey] = roundMoney(methods[methodKey] + (Number(sale.total) || 0));
        }
        
        let saleGross = 0;
        let saleDiscountAmount = 0;

        sale.items?.forEach((item: any) => {
          const rawTotal = (Number(item.price) || 0) * (Number(item.quantity) || 0);
          const disc = rawTotal * ((Number(item.discount) || 0) / 100);
          saleGross += rawTotal;
          saleDiscountAmount += disc;
          
          const itemCost = Number(item.costPrice) > 0 ? Number(item.costPrice) : (Number(item.price) || 0) * 0.6;
          profit += (rawTotal - disc) - (itemCost * (Number(item.quantity) || 0));
        });
        
        const saleSubtotal = saleGross - saleDiscountAmount;
        // El impuesto real de la factura: la tasa pudo cambiar o estar desactivada.
        const saleTax = Math.max(0, (Number(sale.total) || 0) - saleSubtotal);
        
        summary.grossTotal += saleGross;
        summary.discounts += saleDiscountAmount;
        summary.taxes += saleTax;
        summary.netTotal += Number(sale.total) || 0;
      });

      // Abonos de crédito cobrados HOY (tanto abonos iniciales de hoy como abonos a facturas de días anteriores)
      const collections = { Efectivo: 0, Tarjeta: 0, Transferencia: 0, total: 0, count: 0, paymentIds: [] as string[] };
      salesHistory.forEach((sale) => {
        if (sale.status === 'returned' || !isCreditSale(sale)) return;
        const payments = getCreditPayments(sale);
        payments.forEach((p) => {
          if (p.date !== today) return;
          if (closedCreditPaymentIds.has(p.id)) return;
          collections[p.method] = roundMoney(collections[p.method] + p.amount);
          collections.total = roundMoney(collections.total + p.amount);
          collections.count += 1;
          collections.paymentIds.push(p.id);
        });
      });
      
      setTodaysSales(todaySalesFiltered);
      setSalesByMethod(methods);
      setCreditCollections(collections);
      setCreditPendingToday(pendingCredit);
      setTotalsSummary(summary);
      setEstimatedProfit(roundMoney(profit));
      setSalesCount(todaySalesFiltered.length);
    } catch (error) {
      console.error("Error cargando ventas:", error);
    } finally {
      setLoading(false);
    }
  };

  const parsedBase = parseFloat(baseCash || '0');
  const expectedCashInDrawer = roundMoney(salesByMethod.Efectivo + creditCollections.Efectivo + parsedBase);
  const difference = roundMoney((parseFloat(countedCash || '0')) - expectedCashInDrawer);
  const hasDifference = Math.abs(difference) > 0.01;

  const handleCloseRegister = async () => {
    if (!countedCash || isNaN(Number(countedCash))) {
      setShowWarningModal(true);
      if (showToast) showToast("Ingresa una cantidad válida de efectivo físico", 'error');
      return;
    }

    setSubmitting(true);
    try {
      const snapshot = await fetchCompanyCuts();
      const lastTicketNumber = Math.max(0, ...snapshot.docs.map(cut => parseInt(String(cut.data().displayId || '').replace('Z-', ''), 10) || 0));
      const nextTicketNumber = lastTicketNumber + 1;
      const displayId = `Z-${nextTicketNumber.toString().padStart(4, '0')}`;

      const dataToSave = {
        // Los usuarios locales con PIN tienen id, no uid; Firestore rechaza undefined.
        cashierId: currentUser?.uid || currentUser?.id || 'local',
        cashierName: userData?.name || currentUser?.email || 'Administrador',
        companyId: effectiveCompanyId,
        baseCash: parsedBase,
        expectedAmount: expectedCashInDrawer,
        reportedAmount: parseFloat(countedCash),
        difference: difference,
        salesCount: salesCount,
        estimatedProfit: estimatedProfit,
        methods: salesByMethod,
        creditCollections: {
          Efectivo: creditCollections.Efectivo,
          Tarjeta: creditCollections.Tarjeta,
          Transferencia: creditCollections.Transferencia,
          total: creditCollections.total,
          count: creditCollections.count,
        },
        creditPendingToday: creditPendingToday,
        closedCreditPaymentIds: creditCollections.paymentIds,
        totalsSummary: totalsSummary,
        notes: notes,
        // Solo lo que usan los reportes: copiar los productos completos podría pasar el límite de 1 MB de Firestore.
        salesDetails: todaysSales.map(sale => ({
          id: sale.id,
          time: sale.time || '',
          total: sale.total,
          paymentMethod: sale.paymentMethod || 'Efectivo',
          client: sale.client || '',
          items: (sale.items || []).map((item: any) => ({
            id: item.id,
            name: item.name,
            quantity: item.quantity,
            price: item.price,
            discount: item.discount || 0
          }))
        })),
        timestamp: serverTimestamp(),
        displayId: displayId
      };
      
      const docRef = await addDoc(collection(db, 'cash_registers'), dataToSave);
      if (showToast) showToast("Cierre de caja guardado con éxito", 'success');
      
      setClosedRegisterData({ ...dataToSave, id: docRef.id });
      setClosedSaleIds(prev => new Set([...prev, ...todaysSales.map(sale => sale.id)]));
      setClosedCreditPaymentIds(prev => new Set([...prev, ...creditCollections.paymentIds]));
      setCountedCash('');
      setNotes('');
    } catch (error) {
      console.error("Error cerrando caja:", error);
      if (showToast) showToast("Error al procesar el cierre", 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintTicket = () => {
    if (!closedRegisterData) return;
    
    // Usar un iframe oculto para evitar el bloqueo de ventanas emergentes (popups)
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);
    
    const printDocument = iframe.contentWindow?.document;
    if (!printDocument) {
      document.body.removeChild(iframe);
      if (showToast) showToast('Error al inicializar la impresión', 'error');
      return;
    }

    const settings = getLocalStoreSettings();
    const ticketLogo = settings.logoUrl || userData?.logoUrl || '';
    printDocument.write(`
      <html>
        <head>
          <title>Corte de Caja</title>
          <style>
            @page { margin: 0; }
            body { font-family: 'Courier New', Courier, monospace; font-size: 12px; margin: 0; padding: 10px; width: 80mm; color: #000; }
            .center { text-align: center; }
            .bold { font-weight: bold; }
            .line { border-bottom: 1px dashed #000; margin: 10px 0; }
            .row { display: flex; justify-content: space-between; margin-bottom: 5px; }
            .logo { max-width: 48mm; max-height: 20mm; width: auto; height: auto; object-fit: contain; margin: 0 auto 6px auto; display: block; filter: grayscale(100%) contrast(1.15); }
          </style>
        </head>
        <body>
          ${ticketLogo ? `<img src="${ticketLogo}" class="logo" alt="Logo" />` : `<img src="/app-icon.png" class="logo" style="width: 40px; height: 40px;" alt="Logo" />`}
          <div class="center bold" style="font-size:16px;">${settings.companyName || 'SCHOPY POS'}</div>
          <div class="center">CORTE DE CAJA (Z)</div>
          <div class="line"></div>
          <div class="row"><span>Fecha:</span><span>${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()}</span></div>
          <div class="row"><span>Cajero:</span><span>${closedRegisterData.cashierName}</span></div>
          <div class="row"><span>Corte Z:</span><span>${closedRegisterData.displayId || closedRegisterData.id}</span></div>
          <div class="line"></div>
          <div class="row"><span>Ventas (Tickets):</span><span>${closedRegisterData.salesCount}</span></div>
          <div class="row"><span>Ventas Efectivo:</span><span>${currency}${(closedRegisterData.methods.Efectivo || 0).toFixed(2)}</span></div>
          <div class="row"><span>Ventas Tarjeta/Otros:</span><span>${currency}${((closedRegisterData.methods.Tarjeta || 0) + (closedRegisterData.methods.Transferencia || 0)).toFixed(2)}</span></div>
          <div class="row"><span>Ventas a Crédito:</span><span>${currency}${(closedRegisterData.methods.Crédito || 0).toFixed(2)}</span></div>
          ${(closedRegisterData.creditCollections?.total || 0) > 0 ? `
          <div class="row"><span>Abonos Crédito (Efec):</span><span>${currency}${(closedRegisterData.creditCollections.Efectivo || 0).toFixed(2)}</span></div>
          <div class="row"><span>Abonos Crédito (Otros):</span><span>${currency}${((closedRegisterData.creditCollections.Tarjeta || 0) + (closedRegisterData.creditCollections.Transferencia || 0)).toFixed(2)}</span></div>
          ` : ''}
          <div class="line"></div>
          <div class="row"><span>Base Inicial:</span><span>${currency}${Number(closedRegisterData.baseCash).toFixed(2)}</span></div>
          <div class="row"><span>Esperado (Caja):</span><span>${currency}${closedRegisterData.expectedAmount.toFixed(2)}</span></div>
          <div class="row"><span>Contado Físico:</span><span>${currency}${closedRegisterData.reportedAmount.toFixed(2)}</span></div>
          <div class="line"></div>
          <div class="row bold" style="font-size:14px;">
            <span>DIFERENCIA:</span>
            <span>${currency}${closedRegisterData.difference.toFixed(2)}</span>
          </div>
          <div class="center" style="margin-top:40px;">
            <p>_______________________</p>
            <p>Firma del Cajero</p>
          </div>
        </body>
      </html>
    `);
    printDocument.close();
    
    // Llamar al print dialog usando el window del iframe
    const win = iframe.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }
    
    // Limpiar el iframe después de un tiempo razonable para que el diálogo de impresión haya terminado
    setTimeout(() => {
      if (document.body.contains(iframe)) {
        document.body.removeChild(iframe);
      }
    }, 5000);
  };

  const handleDownloadDetailedReport = async () => {
    if (!closedRegisterData) return;

    try {
      const doc = new jsPDF();
      const settings = getLocalStoreSettings();

      // Cabecera moderna
      doc.setFillColor(15, 23, 42);
      doc.rect(0, 0, doc.internal.pageSize.width, 28, 'F');
      
      await addPdfHeaderLogo(doc, settings.logoUrl || userData?.logoUrl, 14, 5, 18, 18);

      doc.setTextColor(255, 255, 255);
      doc.setFontSize(16);
      doc.setFont('helvetica', 'bold');
      doc.text(settings.companyName || 'SCHOPY POS', 36, 17);

      doc.setTextColor(15, 23, 42);
      doc.setFontSize(14);
      doc.text('Reporte de Cierre de Caja (Z)', 14, 42);
      
      doc.setFontSize(10);
      doc.setFont('helvetica', 'normal');
      doc.text(`Empresa: ${settings.companyName || 'SCHOPY POS'}`, 14, 50);
      doc.text(`Fecha: ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()}`, 14, 56);
      doc.text(`Cajero: ${closedRegisterData.cashierName}`, 14, 62);
      doc.text(`Corte Z ID: ${closedRegisterData.displayId || closedRegisterData.id}`, 14, 68);

      const base = Number(closedRegisterData.baseCash) || 0;
      const expected = Number(closedRegisterData.expectedAmount) || 0;
      const reported = Number(closedRegisterData.reportedAmount) || 0;
      const diff = Number(closedRegisterData.difference) || 0;
      const estProfit = Number(closedRegisterData.estimatedProfit) || 0;
      
      const methods = closedRegisterData.methods || { Efectivo: 0, Tarjeta: 0, Transferencia: 0, Crédito: 0 };
      const credCol = closedRegisterData.creditCollections || { Efectivo: 0, Tarjeta: 0, Transferencia: 0, total: 0, count: 0 };
      const totals = closedRegisterData.totalsSummary || { grossTotal: 0, discounts: 0, taxes: 0, netTotal: 0 };

      autoTable(doc, {
        startY: 75,
        head: [['Resumen Financiero', 'Monto']],
        body: [
          ['Total Transacciones (Tickets)', String(closedRegisterData.salesCount || 0)],
          ['Ingresos Brutos', `${currency}${Number(totals.grossTotal).toFixed(2)}`],
          ['Descuentos Otorgados', `-${currency}${Number(totals.discounts).toFixed(2)}`],
          ['Impuestos Retenidos', `${currency}${Number(totals.taxes).toFixed(2)}`],
          ['Ingresos Netos (Total Facturado)', `${currency}${Number(totals.netTotal).toFixed(2)}`],
          ['', ''],
          ['Ventas en Efectivo (Contado)', `${currency}${Number(methods.Efectivo || 0).toFixed(2)}`],
          ['Ventas en Tarjeta / Transferencia', `${currency}${(Number(methods.Tarjeta || 0) + Number(methods.Transferencia || 0)).toFixed(2)}`],
          ['Ventas a Crédito (Facturadas)', `${currency}${Number(methods.Crédito || 0).toFixed(2)}`],
          ['Abonos de Crédito Recibidos (Efectivo)', `${currency}${Number(credCol.Efectivo || 0).toFixed(2)}`],
          ['Abonos de Crédito Recibidos (Tarjeta/Transf.)', `${currency}${(Number(credCol.Tarjeta || 0) + Number(credCol.Transferencia || 0)).toFixed(2)}`],
        ],
        theme: 'grid',
        headStyles: { fillColor: [70, 70, 70] }
      });

      autoTable(doc, {
        startY: (doc as any).lastAutoTable.finalY + 10,
        head: [['Arqueo de Caja Física', 'Valor']],
        body: [
          ['Fondo de Caja (Base Inicial)', `${currency}${base.toFixed(2)}`],
          ['Efectivo de Ventas de Contado', `${currency}${Number(methods.Efectivo || 0).toFixed(2)}`],
          ['Abonos de Crédito en Efectivo', `${currency}${Number(credCol.Efectivo || 0).toFixed(2)}`],
          ['Efectivo Esperado en Gaveta', `${currency}${expected.toFixed(2)}`],
          ['Efectivo Contado (Reportado)', `${currency}${reported.toFixed(2)}`],
          ['Diferencia', `${currency}${diff.toFixed(2)}`],
          ['', ''],
          ['Ganancia Neta Estimada (Utilidad)', `${currency}${estProfit.toFixed(2)}`]
        ],
        theme: 'grid',
        headStyles: { fillColor: [0, 0, 0] }
      });

      const salesBody: any[] = [];
      if (closedRegisterData.salesDetails && closedRegisterData.salesDetails.length > 0) {
        closedRegisterData.salesDetails.forEach((sale: any, index: number) => {
          const saleTotal = Number(sale.total) || 0;
          salesBody.push([
            { content: `Ticket #${index + 1} | Hora: ${sale.time} | Pago: ${sale.paymentMethod || 'Efectivo'}`, colSpan: 2, styles: { fontStyle: 'bold', fillColor: [240, 240, 240] } },
            { content: `${currency}${saleTotal.toFixed(2)}`, styles: { fontStyle: 'bold', fillColor: [240, 240, 240], halign: 'right' } }
          ]);
          if (sale.items) {
            sale.items.forEach((item: any) => {
              const price = Number(item.price) || 0;
              const qty = Number(item.quantity) || 1;
              const discount = Number(item.discount) || 0;
              const rowTotal = ((price * qty) * (1 - discount/100)).toFixed(2);
              salesBody.push([
                `- ${item.name} (x${qty})`, 
                '', 
                { content: `${currency}${rowTotal}`, styles: { halign: 'right' } }
              ]);
            });
          }
        });

        autoTable(doc, {
          startY: (doc as any).lastAutoTable.finalY + 10,
          head: [['Desglose de Ventas (Productos)', '', 'Total']],
          body: salesBody,
          theme: 'grid',
          headStyles: { fillColor: [50, 50, 50] }
        });
      }

      if (closedRegisterData.notes) {
        const finalY = (doc as any).lastAutoTable ? (doc as any).lastAutoTable.finalY + 10 : 150;
        doc.text('Observaciones:', 14, finalY);
        const splitNotes = doc.splitTextToSize(closedRegisterData.notes, 180);
        doc.text(splitNotes, 14, finalY + 6);
      }

      // Guardar en Documentos\SchopyPOS\Reportes_PDF\ (con fallback web)
      const pdfName = `Corte_Z_${closedRegisterData.displayId || closedRegisterData.id}.pdf`;
      await saveExportedFileToDisk('Reportes_PDF', pdfName, doc.output('arraybuffer'), 'application/pdf');
      if (showToast) showToast(`Reporte PDF guardado: ${pdfName}`, 'success');
      
    } catch (error) {
      console.error("Error generando PDF:", error);
      if (showToast) showToast('Error al generar el PDF. Revisa la consola.', 'error');
    }
  };

  if (closedRegisterData) {
    return (
      <div style={{ padding: '24px', height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
        <div className="card" style={{ maxWidth: '600px', width: '100%', padding: '40px', textAlign: 'center' }}>
          <CheckCircle size={64} color="#10B981" style={{ margin: '0 auto 24px' }} />
          <h2 style={{ fontSize: '1.8rem', fontWeight: 800, marginBottom: '8px' }}>Cierre Exitoso</h2>
          <p style={{ color: 'var(--text-secondary)', marginBottom: '32px' }}>El corte de caja y detalle de ganancias se guardó correctamente.</p>
          
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '24px' }}>
            <button onClick={handlePrintTicket} className="btn btn-outline" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', padding: '20px' }}>
              <Printer size={32} />
              <div>
                <span style={{ fontWeight: 600, display: 'block' }}>Ticket Corto</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Impresora Térmica</span>
              </div>
            </button>
            <button onClick={handleDownloadDetailedReport} className="btn btn-outline" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', padding: '20px', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}>
              <Download size={32} />
              <div>
                <span style={{ fontWeight: 600, display: 'block' }}>Reporte Completo A4</span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Con ganancias y detalles (PDF)</span>
              </div>
            </button>
          </div>
          
          <button 
            onClick={() => setClosedRegisterData(null)}
            className="btn btn-primary" 
            style={{ width: '100%', display: 'flex', justifyContent: 'center', gap: '8px', padding: '16px' }}
          >
            <ArrowLeft size={18} /> Volver a Caja
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ padding: '24px', height: '100%', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div className="flex-between">
        <div>
          <h1 style={{ fontSize: '1.8rem', fontWeight: 800 }}>Caja & Cortes</h1>
          <p style={{ color: 'var(--text-secondary)' }}>Realiza el cierre Z diario, cuadra el efectivo y analiza ganancias</p>
        </div>
        <button className="btn btn-outline" onClick={fetchTodaysSales} disabled={loading}>
          Actualizar Datos
        </button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '24px', alignItems: 'start' }}>
        
        {/* Panel Izquierdo: Resumen y Detalle */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          
          <div className="card" style={{ padding: '24px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: 'rgba(59, 130, 246, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-primary)' }}>
                <Calculator size={20} />
              </div>
              <h3 style={{ fontSize: '1.2rem', fontWeight: 700 }}>Resumen Financiero del Turno</h3>
            </div>
            
            {loading ? (
              <p style={{ color: 'var(--text-secondary)' }}>Calculando transacciones...</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div style={{ padding: '16px', background: 'var(--bg-app)', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem' }}>Transacciones</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Receipt size={18} color="var(--accent-primary)" />
                      <span style={{ fontSize: '1.4rem', fontWeight: 800 }}>{salesCount}</span>
                    </div>
                  </div>
                  <div style={{ padding: '16px', background: 'var(--bg-app)', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.85rem' }}>Ventas Netas</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <TrendingUp size={18} color="var(--accent-primary)" />
                      <span style={{ fontSize: '1.4rem', fontWeight: 800 }}>{currency}{totalsSummary.netTotal.toFixed(2)}</span>
                    </div>
                  </div>
                </div>

                <div style={{ padding: '16px', border: '1px solid var(--border-light)', borderRadius: '12px' }}>
                  <h4 style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '12px', fontWeight: 600 }}>Desglose por Método de Pago</h4>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.9rem' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><DollarSign size={14}/> Efectivo (Contado)</span>
                    <span style={{ fontWeight: 700 }}>{currency}{salesByMethod.Efectivo.toFixed(2)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.9rem' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><CreditCard size={14}/> Tarjeta / Transferencia</span>
                    <span style={{ fontWeight: 700 }}>{currency}{(salesByMethod.Tarjeta + salesByMethod.Transferencia).toFixed(2)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: creditCollections.total > 0 ? '8px' : 0, fontSize: '0.9rem', color: '#B45309' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}><CreditCard size={14}/> Ventas a Crédito (No entran en gaveta)</span>
                    <span style={{ fontWeight: 700 }}>{currency}{salesByMethod.Crédito.toFixed(2)}</span>
                  </div>
                  {creditCollections.total > 0 && (
                    <div style={{ paddingTop: '8px', marginTop: '8px', borderTop: '1px dashed var(--border-medium)', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.85rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--accent-success)' }}>
                        <span>Abonos Crédito en Efectivo ({creditCollections.count})</span>
                        <span style={{ fontWeight: 700 }}>+{currency}{creditCollections.Efectivo.toFixed(2)}</span>
                      </div>
                      {(creditCollections.Tarjeta + creditCollections.Transferencia) > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)' }}>
                          <span>Abonos Crédito (Tarjeta / Transf.)</span>
                          <span style={{ fontWeight: 700 }}>{currency}{(creditCollections.Tarjeta + creditCollections.Transferencia).toFixed(2)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div style={{ padding: '16px', background: 'rgba(16, 185, 129, 0.05)', border: '1px solid rgba(16, 185, 129, 0.2)', borderRadius: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ color: 'var(--accent-success)', fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <TrendingUp size={16} /> Ganancia Estimada
                    </span>
                    <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: 0 }}>Margen estimado</p>
                  </div>
                  <span style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                    {currency}{estimatedProfit.toFixed(2)}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="card" style={{ padding: '24px', flex: 1, maxHeight: '400px', overflowY: 'auto' }}>
             <h3 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Package size={18} color="var(--accent-primary)" /> Detalle de Ventas
             </h3>
             {todaysSales.length === 0 ? (
               <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '20px' }}>No hay ventas registradas en este turno.</p>
             ) : (
               <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                 {todaysSales.map((sale, i) => (
                   <div key={sale.id} style={{ padding: '12px', border: '1px solid var(--border-light)', borderRadius: '8px', background: 'var(--bg-app)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                        <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>Ticket #{i + 1} ({sale.paymentMethod || 'Efectivo'})</span>
                        <span style={{ fontWeight: 800, color: 'var(--accent-success)' }}>{currency}{sale.total.toFixed(2)}</span>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {sale.items?.map((item: any) => (
                          <div key={item.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                            <span>{item.quantity}x {item.name}</span>
                            <span>{currency}{((item.price * item.quantity) * (1 - (item.discount || 0)/100)).toFixed(2)}</span>
                          </div>
                        ))}
                      </div>
                   </div>
                 ))}
               </div>
             )}
          </div>

        </div>

        {/* Panel Derecho: Ingreso de Datos */}
        <div className="card" style={{ padding: '32px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '24px' }}>
            <div style={{ width: '48px', height: '48px', borderRadius: '12px', background: 'var(--accent-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', boxShadow: '0 4px 12px rgba(59,130,246,0.3)' }}>
              <Wallet size={24} />
            </div>
            <div>
              <h2 style={{ fontSize: '1.4rem', fontWeight: 800 }}>Arqueo de Caja Física</h2>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem' }}>Declara el efectivo para cuadrar</p>
            </div>
          </div>

          <div style={{ marginBottom: '20px' }}>
            <label style={{ display: 'block', marginBottom: '8px', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Fondo de Caja (Base Inicial)
            </label>
            <div style={{ position: 'relative' }}>
              <DollarSign size={18} style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input 
                type="number" 
                onWheel={(e) => (e.target as HTMLInputElement).blur()}
                value={baseCash}
                onChange={(e) => setBaseCash(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const countedInput = document.querySelector('[data-guide="cash-counted-input"]') as HTMLInputElement | null;
                    countedInput?.focus();
                  }
                }}
                placeholder="50.00"
                style={{ width: '100%', padding: '14px 14px 14px 44px', fontSize: '1.1rem', fontWeight: 700, background: 'var(--bg-app)', border: '2px solid var(--border-light)', borderRadius: '12px', color: 'var(--text-primary)', outline: 'none' }}
              />
            </div>
            <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '6px' }}>Dinero que dejaste para cambio al abrir la caja.</p>
          </div>
          
          <div style={{ borderTop: '1px dashed var(--border-medium)', margin: '24px 0' }}></div>

          <div style={{ marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
             <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
               Efectivo Esperado (Base + Contado{creditCollections.Efectivo > 0 ? ' + Abonos Efec.' : ''}):
             </span>
             <span style={{ fontSize: '1.2rem', fontWeight: 800 }}>{currency}{expectedCashInDrawer.toFixed(2)}</span>
          </div>

          <div style={{ marginBottom: '24px' }}>
            <label style={{ display: 'block', marginBottom: '8px', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Efectivo Físico Contado ({currency})
            </label>
            <div style={{ position: 'relative' }}>
              <DollarSign size={24} style={{ position: 'absolute', left: '16px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input 
                data-guide="cash-counted-input"
                autoFocus
                type="number" 
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !submitting && !loading && cutsLoaded) {
                    e.preventDefault();
                    handleCloseRegister();
                  }
                }}
                placeholder="0.00"
                style={{
                  width: '100%',
                  padding: '20px 20px 20px 48px',
                  fontSize: '2rem',
                  fontWeight: 800,
                  background: 'var(--bg-app)',
                  border: '2px solid var(--border-medium)',
                  borderRadius: '16px',
                  color: 'var(--text-primary)',
                  outline: 'none',
                  transition: 'border-color 0.2s'
                }}
              />
            </div>
          </div>

          {countedCash !== '' && !isNaN(Number(countedCash)) && (
            <div style={{ 
              padding: '16px', 
              borderRadius: '12px', 
              marginBottom: '24px',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              background: hasDifference ? (difference > 0 ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)') : 'rgba(16, 185, 129, 0.1)',
              border: `1px solid ${hasDifference ? (difference > 0 ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)') : 'rgba(16, 185, 129, 0.3)'}`
            }}>
              {hasDifference ? (
                <AlertTriangle size={24} color={difference > 0 ? '#10B981' : '#EF4444'} />
              ) : (
                <CheckCircle size={24} color="#10B981" />
              )}
              
              <div>
                <p style={{ fontSize: '0.85rem', fontWeight: 600, color: hasDifference ? (difference > 0 ? '#10B981' : '#EF4444') : '#10B981' }}>
                  {hasDifference ? (difference > 0 ? 'Sobrante en caja' : 'Faltante en caja') : 'Caja Cuadrada Perfectamente'}
                </p>
                <p style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                  {currency}{Math.abs(difference).toFixed(2)}
                </p>
              </div>
            </div>
          )}

          <div style={{ marginBottom: '32px' }}>
            <label style={{ display: 'block', marginBottom: '8px', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Notas / Observaciones (Opcional)
            </label>
            <textarea 
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej: Faltan $2 por vuelto no entregado..."
              rows={3}
              style={{
                width: '100%',
                padding: '16px',
                fontSize: '0.95rem',
                background: 'var(--bg-app)',
                border: '1px solid var(--border-medium)',
                borderRadius: '12px',
                color: 'var(--text-primary)',
                outline: 'none',
                resize: 'none'
              }}
            />
          </div>

          <button 
            data-guide="cash-close-btn"
            className="btn btn-primary" 
            style={{ width: '100%', padding: '18px', fontSize: '1.1rem', display: 'flex', justifyContent: 'center', gap: '12px' }}
            onClick={handleCloseRegister}
            disabled={submitting || loading || !cutsLoaded}
          >
            {submitting ? 'Procesando...' : (
              <>
                <Save size={20} /> Ejecutar Cierre Z (Enter)
              </>
            )}
          </button>

        </div>
      </div>
      
      {/* Modal de Advertencia Personalizada */}
      {showWarningModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 9999, backdropFilter: 'blur(4px)' }}>
          <div className="card" style={{ maxWidth: '400px', width: '90%', padding: '32px', textAlign: 'center', position: 'relative', animation: 'popIn 0.3s ease-out' }}>
            <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'rgba(239, 68, 68, 0.1)', display: 'flex', justifyContent: 'center', alignItems: 'center', margin: '0 auto 16px' }}>
              <AlertTriangle size={32} color="#EF4444" />
            </div>
            <h3 style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--text-primary)', marginBottom: '12px' }}>Datos Incompletos</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '1rem', marginBottom: '24px', lineHeight: 1.5 }}>
              Para procesar el cierre Z es obligatorio declarar el <strong>Efectivo Físico Contado</strong> en caja.
            </p>
            <button 
              className="btn btn-primary" 
              style={{ width: '100%', padding: '14px', fontSize: '1rem', fontWeight: 700 }}
              onClick={() => setShowWarningModal(false)}
            >
              Entendido
            </button>
          </div>
        </div>
      )}

    </div>
  );
};

export default CashRegister;
