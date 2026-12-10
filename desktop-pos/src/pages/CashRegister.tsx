import React, { useEffect, useMemo, useState } from 'react';
import {
  Calculator,
  Save,
  CheckCircle2,
  Printer,
  Download,
  ArrowLeft,
  Plus,
  Trash2,
  Coins,
  RefreshCw,
  ArrowDownCircle,
  ArrowUpCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getLocalStoreSettings } from '../services/localDb';
import { getSaleDayKey, toDayKey } from '../utils/dateRanges';
import { addPdfHeaderLogo } from '../utils/storeLogo';
import { getCreditPayments, getSaleBalanceDue, isCreditSale } from '../utils/creditHelpers';
import { addMoney, calcLineTotal, mulMoney, roundMoney, subMoney } from '../utils/money';
import { saveExportedFileToDisk } from '../services/diskStorage';
import {
  addCashRegisterCut,
  loadCashRegisters,
  subscribeToCashRegisters,
} from '../firebase/cashRegistersService';
import { logAuditEvent } from '../firebase/auditService';
import RadixSelect from '../components/ui/RadixSelect';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

interface CashRegisterProps {
  salesHistory?: any[];
  setSalesHistory?: (val: any[]) => void;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

interface CashMovement {
  id: string;
  type: 'expense' | 'income';
  concept: string;
  amount: number;
  time: string;
}

const SHIFT_OPTIONS = [
  { value: 'Matutino', label: 'Turno Matutino' },
  { value: 'Vespertino', label: 'Turno Vespertino' },
  { value: 'Nocturno', label: 'Turno Nocturno' },
  { value: 'Completo', label: 'Jornada Completa' },
];

const DENOMINATIONS = [2000, 1000, 500, 200, 100, 50, 25, 10, 5, 1];

const CashRegister: React.FC<CashRegisterProps> = ({ salesHistory = [], showToast }) => {
  const { currentUser, userData, companyId } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const currency = userData?.currency || '$';

  // Formulario del turno
  const [terminalName, setTerminalName] = useState('Caja #1');
  const [shiftName, setShiftName] = useState('Matutino');
  const [cashierName, setCashierName] = useState(() => currentUser?.name || userData?.name || 'Administrador');
  const [supervisorName, setSupervisorName] = useState('');
  const [baseCash, setBaseCash] = useState<string>('0');
  const [countedCash, setCountedCash] = useState<string>('');
  const [notes, setNotes] = useState<string>('');

  // Movimientos de efectivo en turno (gastos/retiros y entradas)
  const [movements, setMovements] = useState<CashMovement[]>([]);
  const [movType, setMovType] = useState<'expense' | 'income'>('expense');
  const [movConcept, setMovConcept] = useState('');
  const [movAmount, setMovAmount] = useState('');

  // Arqueo por denominaciones
  const [showDenoms, setShowDenoms] = useState(false);
  const [denomCounts, setDenomCounts] = useState<Record<number, number>>({});

  // Pestaña inferior (Ventas del turno vs Historial de Cortes Z)
  const [bottomTab, setBottomTab] = useState<'sales' | 'history'>('sales');
  const [pastCuts, setPastCuts] = useState<any[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [closedRegisterData, setClosedRegisterData] = useState<any>(null);

  useEffect(() => {
    if (!effectiveCompanyId) return;
    return subscribeToCashRegisters(effectiveCompanyId, (cuts) => {
      const sorted = [...cuts].sort((a, b) =>
        String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      );
      setPastCuts(sorted);
    });
  }, [effectiveCompanyId]);

  const { closedSaleIds, closedCreditPaymentIds } = useMemo(() => {
    const sIds = new Set<string>();
    const pIds = new Set<string>();
    pastCuts.forEach((cut) => {
      (cut.salesDetails || []).forEach((s: any) => {
        if (s?.id) sIds.add(String(s.id));
      });
      (cut.closedCreditPaymentIds || []).forEach((id: string) => {
        if (id) pIds.add(String(id));
      });
    });
    return { closedSaleIds: sIds, closedCreditPaymentIds: pIds };
  }, [pastCuts]);

  const shiftMetrics = useMemo(() => {
    const today = toDayKey(new Date());
    const todaySalesFiltered = salesHistory.filter(
      (sale) => getSaleDayKey(sale) === today && sale.status !== 'returned' && !closedSaleIds.has(String(sale.id))
    );

    let profit = 0;
    let pendingCredit = 0;
    const methods = { Efectivo: 0, Tarjeta: 0, Transferencia: 0, Crédito: 0 };
    const summary = { grossTotal: 0, discounts: 0, taxes: 0, netTotal: 0 };

    todaySalesFiltered.forEach((sale) => {
      const saleTotal = roundMoney(Number(sale.total) || 0);
      if (isCreditSale(sale)) {
        methods.Crédito = addMoney(methods.Crédito, saleTotal);
        pendingCredit = addMoney(pendingCredit, getSaleBalanceDue(sale));
      } else {
        const saleMethod = String(sale.paymentMethod || 'Efectivo').trim().toLowerCase();
        const methodKey =
          (['Efectivo', 'Tarjeta', 'Transferencia'] as const).find((k) => k.toLowerCase() === saleMethod) || 'Efectivo';
        methods[methodKey] = addMoney(methods[methodKey], saleTotal);
      }

      let saleGross = 0;
      let saleDiscountAmount = 0;
      (sale.items || []).forEach((item: any) => {
        const qty = Number(item.quantity) || 0;
        const price = Number(item.price) || 0;
        const rawLine = mulMoney(price, qty);
        const netLine = calcLineTotal(price, qty, item.discount || 0);
        const discAmt = Math.max(0, subMoney(rawLine, netLine));
        saleGross = addMoney(saleGross, rawLine);
        saleDiscountAmount = addMoney(saleDiscountAmount, discAmt);

        const itemCost = Number(item.costPrice) > 0 ? Number(item.costPrice) : mulMoney(price, 0.6);
        profit = addMoney(profit, subMoney(netLine, mulMoney(itemCost, qty)));
      });

      const saleSubtotal = Math.max(0, subMoney(saleGross, saleDiscountAmount));
      const saleTax = Math.max(0, subMoney(saleTotal, saleSubtotal));
      summary.grossTotal = addMoney(summary.grossTotal, saleGross);
      summary.discounts = addMoney(summary.discounts, saleDiscountAmount);
      summary.taxes = addMoney(summary.taxes, saleTax);
      summary.netTotal = addMoney(summary.netTotal, saleTotal);
    });

    const collections = { Efectivo: 0, Tarjeta: 0, Transferencia: 0, total: 0, count: 0, paymentIds: [] as string[] };
    salesHistory.forEach((sale) => {
      if (sale.status === 'returned' || !isCreditSale(sale)) return;
      getCreditPayments(sale).forEach((p) => {
        if (p.date !== today) return;
        if (closedCreditPaymentIds.has(p.id)) return;
        collections[p.method] = addMoney(collections[p.method], p.amount);
        collections.total = addMoney(collections.total, p.amount);
        collections.count += 1;
        collections.paymentIds.push(p.id);
      });
    });

    return {
      todaysSales: todaySalesFiltered,
      salesCount: todaySalesFiltered.length,
      methods,
      collections,
      pendingCredit,
      summary,
      estimatedProfit: roundMoney(profit),
    };
  }, [salesHistory, closedSaleIds, closedCreditPaymentIds]);

  const totalCashIn = useMemo(
    () => addMoney(...movements.filter((m) => m.type === 'income').map((m) => m.amount)),
    [movements]
  );
  const totalCashOut = useMemo(
    () => addMoney(...movements.filter((m) => m.type === 'expense').map((m) => m.amount)),
    [movements]
  );

  const parsedBase = roundMoney(parseFloat(baseCash || '0') || 0);
  const expectedCashInDrawer = Math.max(
    0,
    subMoney(
      addMoney(parsedBase, shiftMetrics.methods.Efectivo, shiftMetrics.collections.Efectivo, totalCashIn),
      totalCashOut
    )
  );
  const parsedCounted = countedCash.trim() === '' ? null : roundMoney(parseFloat(countedCash));
  const difference = parsedCounted !== null ? subMoney(parsedCounted, expectedCashInDrawer) : 0;

  const denomTotal = useMemo(
    () => addMoney(...DENOMINATIONS.map((d) => mulMoney(d, denomCounts[d] || 0))),
    [denomCounts]
  );

  const handleAddMovement = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = roundMoney(parseFloat(movAmount));
    if (!movConcept.trim() || !Number.isFinite(amt) || amt <= 0) {
      showToast?.('Ingresa un concepto y un monto válido mayor a 0.', 'error');
      return;
    }
    setMovements((prev) => [
      {
        id: `MOV-${Date.now()}`,
        type: movType,
        concept: movConcept.trim(),
        amount: amt,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
      ...prev,
    ]);
    setMovConcept('');
    setMovAmount('');
  };

  const handleCloseRegister = async () => {
    if (parsedCounted === null || !Number.isFinite(parsedCounted) || parsedCounted < 0) {
      showToast?.('Ingresa el monto de efectivo físico contado en gaveta.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const existing = await loadCashRegisters(effectiveCompanyId);
      const lastNum = Math.max(
        0,
        ...existing.map((c) => parseInt(String(c.displayId || '').replace('Z-', ''), 10) || 0)
      );
      const displayId = `Z-${String(lastNum + 1).padStart(4, '0')}`;

      const dataToSave = {
        displayId,
        terminalName: terminalName.trim() || 'Caja #1',
        shiftName,
        cashierId: currentUser?.uid || currentUser?.id || 'local',
        cashierName: cashierName.trim() || userData?.name || 'Administrador',
        supervisorName: supervisorName.trim(),
        baseCash: parsedBase,
        cashIn: totalCashIn,
        cashOut: totalCashOut,
        movements,
        expectedAmount: expectedCashInDrawer,
        reportedAmount: parsedCounted,
        difference,
        salesCount: shiftMetrics.salesCount,
        estimatedProfit: shiftMetrics.estimatedProfit,
        methods: shiftMetrics.methods,
        creditCollections: {
          Efectivo: shiftMetrics.collections.Efectivo,
          Tarjeta: shiftMetrics.collections.Tarjeta,
          Transferencia: shiftMetrics.collections.Transferencia,
          total: shiftMetrics.collections.total,
          count: shiftMetrics.collections.count,
        },
        creditPendingToday: shiftMetrics.pendingCredit,
        closedCreditPaymentIds: shiftMetrics.collections.paymentIds,
        totalsSummary: shiftMetrics.summary,
        notes: notes.trim(),
        date: toDayKey(new Date()),
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        salesDetails: shiftMetrics.todaysSales.map((sale) => ({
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
            discount: item.discount || 0,
          })),
        })),
      };

      const saved = await addCashRegisterCut(effectiveCompanyId, dataToSave);
      if (currentUser && effectiveCompanyId) {
        logAuditEvent(
          effectiveCompanyId,
          currentUser.uid || currentUser.id,
          dataToSave.cashierName,
          'Cierre de Caja Z',
          `Corte ${displayId} (${dataToSave.terminalName}, ${shiftName}): Esperado ${currency}${expectedCashInDrawer.toFixed(2)}, Contado ${currency}${parsedCounted.toFixed(2)}, Dif: ${currency}${difference.toFixed(2)}.`,
          Math.abs(difference) > 0.01 ? 'warning' : 'info'
        );
      }

      setClosedRegisterData(saved);
      setCountedCash('');
      setNotes('');
      setMovements([]);
      setDenomCounts({});
      showToast?.(`Cierre de caja ${displayId} guardado en SQLite correctamente.`, 'success');
    } catch (error: any) {
      console.error('Error cerrando caja:', error);
      showToast?.(error?.message || 'Error al procesar el cierre de caja.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintTicket = (cut: any) => {
    if (!cut) return;
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);
    const printDoc = iframe.contentWindow?.document;
    if (!printDoc) {
      document.body.removeChild(iframe);
      return;
    }

    const settings = getLocalStoreSettings();
    const ticketLogo = settings.logoUrl || userData?.logoUrl || '';
    const methods = cut.methods || { Efectivo: 0, Tarjeta: 0, Transferencia: 0, Crédito: 0 };
    const credCol = cut.creditCollections || { Efectivo: 0, Tarjeta: 0, Transferencia: 0, total: 0 };

    printDoc.write(`
      <html>
        <head>
          <title>Corte de Caja ${cut.displayId || ''}</title>
          <style>
            @page { margin: 0; }
            body { font-family: 'Courier New', Courier, monospace; font-size: 12px; margin: 0; padding: 10px; width: 80mm; color: #000; }
            .center { text-align: center; }
            .bold { font-weight: bold; }
            .line { border-bottom: 1px dashed #000; margin: 8px 0; }
            .row { display: flex; justify-content: space-between; margin-bottom: 4px; }
            .logo { max-width: 48mm; max-height: 20mm; width: auto; height: auto; object-fit: contain; margin: 0 auto 6px; display: block; filter: grayscale(100%) contrast(1.15); }
          </style>
        </head>
        <body>
          ${ticketLogo ? `<img src="${ticketLogo}" class="logo" alt="Logo" />` : ''}
          <div class="center bold" style="font-size:15px;">${settings.companyName || userData?.companyName || 'SCHOPY POS'}</div>
          <div class="center">CORTE DE CAJA (Z)</div>
          <div class="line"></div>
          <div class="row"><span>Corte:</span><span class="bold">${cut.displayId || cut.id}</span></div>
          <div class="row"><span>Fecha:</span><span>${cut.date || toDayKey(new Date())} ${cut.time || ''}</span></div>
          <div class="row"><span>Terminal:</span><span>${cut.terminalName || 'Caja #1'} (${cut.shiftName || 'Turno'})</span></div>
          <div class="row"><span>Cajero:</span><span>${cut.cashierName || 'Admin'}</span></div>
          ${cut.supervisorName ? `<div class="row"><span>Recibe:</span><span>${cut.supervisorName}</span></div>` : ''}
          <div class="line"></div>
          <div class="row"><span>Tickets:</span><span>${cut.salesCount || 0}</span></div>
          <div class="row"><span>Ventas Efectivo:</span><span>${currency}${(Number(methods.Efectivo) || 0).toFixed(2)}</span></div>
          <div class="row"><span>Tarjeta / Transf.:</span><span>${currency}${addMoney(methods.Tarjeta, methods.Transferencia).toFixed(2)}</span></div>
          <div class="row"><span>Ventas a Crédito:</span><span>${currency}${(Number(methods.Crédito) || 0).toFixed(2)}</span></div>
          ${(Number(credCol.total) || 0) > 0 ? `<div class="row"><span>Abonos Créd. Efec.:</span><span>+${currency}${(Number(credCol.Efectivo) || 0).toFixed(2)}</span></div>` : ''}
          ${(Number(cut.cashIn) || 0) > 0 ? `<div class="row"><span>Entradas Caja:</span><span>+${currency}${(Number(cut.cashIn) || 0).toFixed(2)}</span></div>` : ''}
          ${(Number(cut.cashOut) || 0) > 0 ? `<div class="row"><span>Salidas / Gastos:</span><span>-${currency}${(Number(cut.cashOut) || 0).toFixed(2)}</span></div>` : ''}
          <div class="line"></div>
          <div class="row"><span>Base Inicial:</span><span>${currency}${(Number(cut.baseCash) || 0).toFixed(2)}</span></div>
          <div class="row"><span>Esperado Gaveta:</span><span>${currency}${(Number(cut.expectedAmount) || 0).toFixed(2)}</span></div>
          <div class="row"><span>Contado Físico:</span><span>${currency}${(Number(cut.reportedAmount) || 0).toFixed(2)}</span></div>
          <div class="line"></div>
          <div class="row bold" style="font-size:14px;">
            <span>DIFERENCIA:</span>
            <span>${currency}${(Number(cut.difference) || 0).toFixed(2)}</span>
          </div>
          <div class="center" style="margin-top:34px;">
            <p>_______________________</p>
            <p>Firma del Cajero</p>
          </div>
        </body>
      </html>
    `);
    printDoc.close();
    const win = iframe.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }
    setTimeout(() => {
      if (document.body.contains(iframe)) document.body.removeChild(iframe);
    }, 5000);
  };

  const handleDownloadDetailedReport = async (cut: any) => {
    if (!cut) return;
    try {
      const doc = new jsPDF();
      const settings = getLocalStoreSettings();

      doc.setFillColor(15, 76, 129);
      doc.rect(0, 0, doc.internal.pageSize.width, 26, 'F');
      await addPdfHeaderLogo(doc, settings.logoUrl || userData?.logoUrl, 14, 4, 18, 18);

      doc.setTextColor(255, 255, 255);
      doc.setFontSize(15);
      doc.setFont('helvetica', 'bold');
      doc.text(settings.companyName || userData?.companyName || 'SCHOPY POS', 36, 16);

      doc.setTextColor(20, 25, 35);
      doc.setFontSize(13);
      doc.text(`Reporte de Cierre de Caja ${cut.displayId || ''}`, 14, 38);

      doc.setFontSize(9.5);
      doc.setFont('helvetica', 'normal');
      doc.text(`Fecha: ${cut.date || toDayKey(new Date())} ${cut.time || ''}`, 14, 46);
      doc.text(`Terminal / Turno: ${cut.terminalName || 'Caja #1'} (${cut.shiftName || 'Turno'})`, 14, 52);
      doc.text(`Cajero: ${cut.cashierName || 'Admin'}${cut.supervisorName ? ` | Supervisor: ${cut.supervisorName}` : ''}`, 14, 58);

      const methods = cut.methods || { Efectivo: 0, Tarjeta: 0, Transferencia: 0, Crédito: 0 };
      const credCol = cut.creditCollections || { Efectivo: 0, Tarjeta: 0, Transferencia: 0, total: 0 };
      const totals = cut.totalsSummary || { grossTotal: 0, discounts: 0, taxes: 0, netTotal: 0 };

      autoTable(doc, {
        startY: 64,
        head: [['Resumen Financiero del Turno', 'Monto']],
        body: [
          ['Transacciones (Tickets)', String(cut.salesCount || 0)],
          ['Ingresos Brutos', `${currency}${Number(totals.grossTotal || 0).toFixed(2)}`],
          ['Descuentos', `-${currency}${Number(totals.discounts || 0).toFixed(2)}`],
          ['ITBIS / Impuestos', `${currency}${Number(totals.taxes || 0).toFixed(2)}`],
          ['Total Facturado Neto', `${currency}${Number(totals.netTotal || 0).toFixed(2)}`],
          ['Ventas Efectivo', `${currency}${Number(methods.Efectivo || 0).toFixed(2)}`],
          ['Tarjeta / Transferencia', `${currency}${addMoney(methods.Tarjeta, methods.Transferencia).toFixed(2)}`],
          ['Ventas a Crédito', `${currency}${Number(methods.Crédito || 0).toFixed(2)}`],
          ['Abonos Crédito (Efectivo)', `${currency}${Number(credCol.Efectivo || 0).toFixed(2)}`],
        ],
        theme: 'grid',
        headStyles: { fillColor: [15, 76, 129] },
      });

      autoTable(doc, {
        startY: (doc as any).lastAutoTable.finalY + 8,
        head: [['Arqueo de Gaveta', 'Valor']],
        body: [
          ['Fondo de Caja (Base Inicial)', `${currency}${Number(cut.baseCash || 0).toFixed(2)}`],
          ['Entradas de Efectivo', `+${currency}${Number(cut.cashIn || 0).toFixed(2)}`],
          ['Salidas / Gastos de Caja', `-${currency}${Number(cut.cashOut || 0).toFixed(2)}`],
          ['Esperado en Gaveta', `${currency}${Number(cut.expectedAmount || 0).toFixed(2)}`],
          ['Contado Físico', `${currency}${Number(cut.reportedAmount || 0).toFixed(2)}`],
          ['Diferencia', `${currency}${Number(cut.difference || 0).toFixed(2)}`],
          ['Ganancia Estimada', `${currency}${Number(cut.estimatedProfit || 0).toFixed(2)}`],
        ],
        theme: 'grid',
        headStyles: { fillColor: [20, 25, 35] },
      });

      const pdfName = `Corte_Z_${cut.displayId || cut.id}.pdf`;
      await saveExportedFileToDisk('Reportes_PDF', pdfName, doc.output('arraybuffer'), 'application/pdf');
      showToast?.(`Reporte PDF guardado: ${pdfName}`, 'success');
    } catch (error) {
      console.error('Error generando PDF:', error);
      showToast?.('Error al generar el PDF del cierre.', 'error');
    }
  };

  if (closedRegisterData) {
    return (
      <div className="module-flush" style={{ alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
        <div style={{ width: '100%', maxWidth: '520px', border: '1px solid var(--border-medium)', borderRadius: '10px', background: 'var(--pos-surface)', overflow: 'hidden' }}>
          <div style={{ padding: '24px 24px 18px', borderBottom: '1px solid var(--border-medium)', textAlign: 'center', background: 'var(--pos-strip-bg)' }}>
            <CheckCircle2 size={44} color="var(--accent-success)" style={{ marginBottom: '10px' }} />
            <h2 style={{ margin: '0 0 4px', fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              Cierre {closedRegisterData.displayId} Registrado
            </h2>
            <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              {closedRegisterData.terminalName} ({closedRegisterData.shiftName}) — Cajero: {closedRegisterData.cashierName}
            </p>
          </div>

          <div style={{ padding: '16px 24px', borderBottom: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.85rem' }}>
            <div className="flex-between">
              <span style={{ color: 'var(--text-secondary)' }}>Esperado en gaveta</span>
              <strong className="pos-num">{currency}{Number(closedRegisterData.expectedAmount || 0).toFixed(2)}</strong>
            </div>
            <div className="flex-between">
              <span style={{ color: 'var(--text-secondary)' }}>Contado físico</span>
              <strong className="pos-num">{currency}{Number(closedRegisterData.reportedAmount || 0).toFixed(2)}</strong>
            </div>
            <div className="flex-between" style={{ paddingTop: '6px', borderTop: '1px solid var(--border-light)' }}>
              <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Diferencia</span>
              <strong className="pos-num" style={{ color: Math.abs(closedRegisterData.difference) <= 0.01 ? 'var(--accent-success)' : closedRegisterData.difference > 0 ? 'var(--pos-accent-text)' : 'var(--accent-danger)' }}>
                {closedRegisterData.difference > 0 ? '+' : ''}{currency}{Number(closedRegisterData.difference || 0).toFixed(2)}
              </strong>
            </div>
          </div>

          <div style={{ padding: '16px 24px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <button type="button" onClick={() => handlePrintTicket(closedRegisterData)} className="btn btn-outline" style={{ height: '42px' }}>
              <Printer size={16} /> Ticket Térmico Z
            </button>
            <button type="button" onClick={() => handleDownloadDetailedReport(closedRegisterData)} className="btn btn-outline" style={{ height: '42px', borderColor: 'var(--accent-primary)', color: 'var(--pos-accent-text)' }}>
              <Download size={16} /> Reporte PDF A4
            </button>
            <button type="button" onClick={() => setClosedRegisterData(null)} className="btn btn-primary" style={{ gridColumn: '1 / -1', height: '42px' }}>
              <ArrowLeft size={16} /> Volver a Caja y Cortes
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="module-flush">
      {/* Franja KPI superior */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-strip-bg)',
          flexShrink: 0,
        }}
      >
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Esperado en gaveta</div>
          <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--pos-accent-text)', marginTop: '2px' }}>
            {currency}{expectedCashInDrawer.toFixed(2)}
          </div>
        </div>
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Ventas netas del turno</div>
          <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '2px' }}>
            {currency}{shiftMetrics.summary.netTotal.toFixed(2)}
            <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-muted)', marginLeft: '8px' }}>
              ({shiftMetrics.salesCount} tickets)
            </span>
          </div>
        </div>
        <div style={{ padding: '10px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Tarjeta / Transf. / Crédito</div>
          <div className="pos-num" style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '5px' }}>
            {currency}{addMoney(shiftMetrics.methods.Tarjeta, shiftMetrics.methods.Transferencia).toFixed(2)}
            <span style={{ color: 'var(--pos-credit-text)', marginLeft: '8px' }}>
              / Créd: {currency}{shiftMetrics.methods.Crédito.toFixed(2)}
            </span>
          </div>
        </div>
        <div style={{ padding: '10px 18px' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Ganancia estimada</div>
          <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--accent-success)', marginTop: '2px' }}>
            {currency}{shiftMetrics.estimatedProfit.toFixed(2)}
          </div>
        </div>
      </div>

      {/* 2 columnas pegadas */}
      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 356px' }}>
        {/* COLUMNA IZQUIERDA: Formulario del turno + Movimientos + Arqueo + Tabla */}
        <div style={{ borderRight: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', minHeight: 0, overflowY: 'auto', background: 'var(--pos-surface)' }}>
          {/* Formulario completo de apertura/datos de cierre */}
          <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>Datos del turno y caja</span>
              <button
                type="button"
                onClick={() => setShowDenoms((v) => !v)}
                className="btn btn-outline"
                style={{ height: '27px', padding: '0 10px', fontSize: '0.74rem', borderColor: showDenoms ? 'var(--accent-primary)' : undefined, color: showDenoms ? 'var(--pos-accent-text)' : undefined }}
              >
                <Coins size={13} /> {showDenoms ? 'Ocultar Desglose Billetes' : 'Contar Billetes / Monedas'}
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(115px, 0.85fr) minmax(145px, 1fr) minmax(145px, 1fr) minmax(120px, 0.85fr) minmax(135px, 0.95fr)', gap: '8px', alignItems: 'end' }}>
              <div>
                <label className="pos-form-label">Caja / Terminal</label>
                <input type="text" value={terminalName} onChange={(e) => setTerminalName(e.target.value)} className="pos-input" />
              </div>
              <div>
                <label className="pos-form-label">Turno</label>
                <RadixSelect value={shiftName} onValueChange={setShiftName} options={SHIFT_OPTIONS} ariaLabel="Turno" />
              </div>
              <div>
                <label className="pos-form-label">Cajero responsable</label>
                <input type="text" value={cashierName} onChange={(e) => setCashierName(e.target.value)} className="pos-input" />
              </div>
              <div>
                <label className="pos-form-label">Base inicial ({currency})</label>
                <input
                  type="text"
                  value={baseCash}
                  onChange={(e) => setBaseCash(e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.'))}
                  className="pos-input pos-num"
                  style={{ fontWeight: 700 }}
                />
              </div>
              <div>
                <label className="pos-form-label">Supervisor / Recibe</label>
                <input type="text" placeholder="Opcional" value={supervisorName} onChange={(e) => setSupervisorName(e.target.value)} className="pos-input" />
              </div>
            </div>
          </div>

          {/* Arqueo por denominaciones desplegable */}
          {showDenoms && (
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-medium)', background: 'var(--pos-strip-bg)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Arqueo rápido por denominaciones
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span className="pos-num" style={{ fontSize: '0.84rem', fontWeight: 800, color: 'var(--pos-accent-text)' }}>
                    Subtotal contado: {currency}{denomTotal.toFixed(2)}
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setCountedCash(denomTotal.toFixed(2))}
                    style={{ height: '27px', padding: '0 10px', fontSize: '0.74rem' }}
                  >
                    Aplicar al Cierre
                  </button>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: '6px' }}>
                {DENOMINATIONS.map((den) => (
                  <div key={den} style={{ display: 'flex', alignItems: 'center', border: '1px solid var(--border-medium)', borderRadius: '6px', background: 'var(--pos-input-bg)', overflow: 'hidden' }}>
                    <span className="pos-num" style={{ padding: '0 8px', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', borderRight: '1px solid var(--border-light)', minWidth: '52px', textAlign: 'right' }}>
                      {currency}{den}
                    </span>
                    <input
                      type="number"
                      min="0"
                      placeholder="0"
                      onWheel={(e) => e.currentTarget.blur()}
                      value={denomCounts[den] || ''}
                      onChange={(e) => setDenomCounts((prev) => ({ ...prev, [den]: Math.max(0, parseInt(e.target.value, 10) || 0) }))}
                      className="pos-num"
                      style={{ width: '100%', height: '30px', border: 'none', background: 'transparent', color: 'var(--text-primary)', textAlign: 'center', fontWeight: 700, fontSize: '0.82rem', outline: 'none' }}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Formulario de Salidas / Gastos / Entradas de Caja */}
          <form onSubmit={handleAddMovement} style={{ padding: '10px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '175px minmax(160px, 1fr) 120px auto', gap: '8px', alignItems: 'end' }}>
              <div>
                <label className="pos-form-label">Movimiento en efectivo</label>
                <div className="pos-segment" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <button type="button" onClick={() => setMovType('expense')} className={`pos-segment-btn${movType === 'expense' ? ' is-active-credit' : ''}`}>
                    Salida
                  </button>
                  <button type="button" onClick={() => setMovType('income')} className={`pos-segment-btn${movType === 'income' ? ' is-active' : ''}`}>
                    Entrada
                  </button>
                </div>
              </div>
              <div>
                <label className="pos-form-label">Concepto</label>
                <input type="text" placeholder="Ej. Pago delivery, fundas, retiro parcial..." value={movConcept} onChange={(e) => setMovConcept(e.target.value)} className="pos-input" />
              </div>
              <div>
                <label className="pos-form-label">Monto ({currency})</label>
                <input type="text" placeholder="0.00" value={movAmount} onChange={(e) => setMovAmount(e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.'))} className="pos-input pos-num" />
              </div>
              <button type="submit" className="btn btn-outline" style={{ height: '33px', padding: '0 12px', fontSize: '0.78rem' }}>
                <Plus size={14} /> Agregar
              </button>
            </div>

            {movements.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', paddingTop: '4px' }}>
                {movements.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '4px 8px',
                      borderRadius: '5px',
                      border: `1px solid ${m.type === 'expense' ? 'var(--accent-danger)' : 'var(--accent-success)'}`,
                      background: m.type === 'expense' ? 'var(--accent-danger-light)' : 'var(--accent-success-light)',
                      fontSize: '0.74rem',
                      fontWeight: 600,
                      color: m.type === 'expense' ? 'var(--accent-danger)' : 'var(--accent-success)',
                    }}
                  >
                    {m.type === 'expense' ? <ArrowDownCircle size={12} /> : <ArrowUpCircle size={12} />}
                    <span>{m.concept}:</span>
                    <strong className="pos-num">{m.type === 'expense' ? '-' : '+'}{currency}{m.amount.toFixed(2)}</strong>
                    <button
                      type="button"
                      onClick={() => setMovements((prev) => prev.filter((x) => x.id !== m.id))}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'inherit', display: 'inline-flex', padding: 0 }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </form>

          {/* Selector inferior: Ventas del turno vs Historial de cortes Z */}
          <div style={{ padding: '8px 18px', borderBottom: '1px solid var(--border-light)', background: 'var(--pos-strip-bg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="pos-segment" style={{ gridTemplateColumns: '1fr 1fr', width: '320px', height: '30px' }}>
              <button type="button" onClick={() => setBottomTab('sales')} className={`pos-segment-btn${bottomTab === 'sales' ? ' is-active' : ''}`}>
                Ventas del turno ({shiftMetrics.salesCount})
              </button>
              <button type="button" onClick={() => setBottomTab('history')} className={`pos-segment-btn${bottomTab === 'history' ? ' is-active' : ''}`}>
                Cortes Z guardados ({pastCuts.length})
              </button>
            </div>
          </div>

          <div style={{ flex: 1 }}>
            {bottomTab === 'sales' ? (
              shiftMetrics.todaysSales.length === 0 ? (
                <div className="pos-cart-empty">
                  <Calculator size={28} style={{ opacity: 0.28, marginBottom: '8px' }} />
                  <p style={{ margin: 0, fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    No hay ventas pendientes por cerrar en este turno
                  </p>
                </div>
              ) : (
                <table className="pos-table">
                  <thead>
                    <tr>
                      <th style={{ paddingLeft: '18px' }}>Factura</th>
                      <th>Hora</th>
                      <th>Cliente</th>
                      <th>Pago</th>
                      <th style={{ textAlign: 'right', paddingRight: '18px' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shiftMetrics.todaysSales.map((s) => (
                      <tr key={s.id}>
                        <td className="pos-num" style={{ padding: '8px 12px 8px 18px', fontWeight: 700, fontSize: '0.82rem', color: 'var(--text-primary)' }}>#{s.id}</td>
                        <td className="pos-num" style={{ padding: '8px 12px', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{s.time || ''}</td>
                        <td style={{ padding: '8px 12px', fontSize: '0.82rem', color: 'var(--text-primary)' }}>{s.client || 'Público General'}</td>
                        <td style={{ padding: '8px 12px', fontSize: '0.78rem', fontWeight: 600, color: isCreditSale(s) ? 'var(--pos-credit-text)' : 'var(--text-secondary)' }}>{s.paymentMethod || 'Efectivo'}</td>
                        <td className="pos-num" style={{ padding: '8px 18px 8px 12px', textAlign: 'right', fontWeight: 700, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{currency}{(Number(s.total) || 0).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : pastCuts.length === 0 ? (
              <div className="pos-cart-empty">
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-muted)' }}>Todavía no se han guardado cortes de caja.</p>
              </div>
            ) : (
              <table className="pos-table">
                <thead>
                  <tr>
                    <th style={{ paddingLeft: '18px' }}>Corte</th>
                    <th>Fecha / Turno</th>
                    <th>Cajero</th>
                    <th style={{ textAlign: 'right' }}>Contado</th>
                    <th style={{ textAlign: 'right' }}>Diferencia</th>
                    <th style={{ textAlign: 'right', paddingRight: '18px' }}>Reportes</th>
                  </tr>
                </thead>
                <tbody>
                  {pastCuts.map((cut) => (
                    <tr key={cut.id}>
                      <td className="pos-num" style={{ padding: '8px 12px 8px 18px', fontWeight: 800, color: 'var(--pos-accent-text)', fontSize: '0.82rem' }}>{cut.displayId || cut.id.slice(-6)}</td>
                      <td className="pos-num" style={{ padding: '8px 12px', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{cut.date || ''} {cut.time || ''} ({cut.shiftName || 'Turno'})</td>
                      <td style={{ padding: '8px 12px', fontSize: '0.82rem', color: 'var(--text-primary)' }}>{cut.cashierName || 'Admin'}</td>
                      <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, fontSize: '0.82rem' }}>{currency}{Number(cut.reportedAmount || 0).toFixed(2)}</td>
                      <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, fontSize: '0.82rem', color: Math.abs(Number(cut.difference || 0)) <= 0.01 ? 'var(--accent-success)' : Number(cut.difference || 0) > 0 ? 'var(--pos-accent-text)' : 'var(--accent-danger)' }}>
                        {currency}{Number(cut.difference || 0).toFixed(2)}
                      </td>
                      <td style={{ padding: '8px 18px 8px 8px', textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: '4px' }}>
                          <button type="button" onClick={() => handlePrintTicket(cut)} title="Reimprimir Ticket Z" style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--text-primary)' }}><Printer size={13} /></button>
                          <button type="button" onClick={() => handleDownloadDetailedReport(cut)} title="Descargar PDF A4" style={{ background: 'transparent', border: '1px solid var(--border-medium)', borderRadius: '5px', padding: '4px 6px', cursor: 'pointer', color: 'var(--pos-accent-text)' }}><Download size={13} /></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* COLUMNA DERECHA: Cuadre de Efectivo y Botón de Cierre Z */}
        <aside style={{ background: 'var(--pos-panel-bg)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 800, color: 'var(--text-primary)' }}>Cuadre y Cierre Z</h2>
            <span className="pos-num" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>{toDayKey(new Date())}</span>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.82rem' }}>
              <div className="flex-between">
                <span style={{ color: 'var(--text-secondary)' }}>Base inicial</span>
                <span className="pos-num" style={{ fontWeight: 600 }}>{currency}{parsedBase.toFixed(2)}</span>
              </div>
              <div className="flex-between">
                <span style={{ color: 'var(--text-secondary)' }}>Ventas en efectivo</span>
                <span className="pos-num" style={{ fontWeight: 600 }}>+{currency}{shiftMetrics.methods.Efectivo.toFixed(2)}</span>
              </div>
              {shiftMetrics.collections.Efectivo > 0 && (
                <div className="flex-between">
                  <span style={{ color: 'var(--accent-success)' }}>Abonos crédito (efec.)</span>
                  <span className="pos-num" style={{ fontWeight: 700, color: 'var(--accent-success)' }}>+{currency}{shiftMetrics.collections.Efectivo.toFixed(2)}</span>
                </div>
              )}
              {totalCashIn > 0 && (
                <div className="flex-between">
                  <span style={{ color: 'var(--accent-success)' }}>Entradas caja</span>
                  <span className="pos-num" style={{ fontWeight: 700, color: 'var(--accent-success)' }}>+{currency}{totalCashIn.toFixed(2)}</span>
                </div>
              )}
              {totalCashOut > 0 && (
                <div className="flex-between">
                  <span style={{ color: 'var(--accent-danger)' }}>Salidas / Gastos</span>
                  <span className="pos-num" style={{ fontWeight: 700, color: 'var(--accent-danger)' }}>-{currency}{totalCashOut.toFixed(2)}</span>
                </div>
              )}
              <div className="flex-between" style={{ paddingTop: '8px', borderTop: '1px solid var(--border-medium)', alignItems: 'baseline' }}>
                <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Esperado en gaveta</span>
                <strong className="pos-num" style={{ fontSize: '1.25rem', color: 'var(--pos-accent-text)' }}>{currency}{expectedCashInDrawer.toFixed(2)}</strong>
              </div>
            </div>

            <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div>
                <label className="pos-form-label">Efectivo físico contado ({currency}) *</label>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input
                    type="text"
                    placeholder="0.00"
                    value={countedCash}
                    onChange={(e) => setCountedCash(e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.'))}
                    className="pos-input pos-num"
                    style={{ height: '42px', fontSize: '1.2rem', fontWeight: 800 }}
                  />
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => setCountedCash(expectedCashInDrawer.toFixed(2))}
                    style={{ height: '42px', padding: '0 12px', fontSize: '0.78rem', fontWeight: 700 }}
                  >
                    Exacto
                  </button>
                </div>
              </div>

              {parsedCounted !== null && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '6px',
                    border: `1px solid ${Math.abs(difference) <= 0.01 ? 'var(--accent-success)' : difference > 0 ? 'var(--accent-primary)' : 'var(--accent-danger)'}`,
                    background: Math.abs(difference) <= 0.01 ? 'var(--accent-success-light)' : difference > 0 ? 'var(--accent-primary-light)' : 'var(--accent-danger-light)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                    {Math.abs(difference) <= 0.01 ? 'Cuadre exacto' : difference > 0 ? 'Sobrante en caja' : 'Faltante en caja'}
                  </span>
                  <strong className="pos-num" style={{ fontSize: '1.05rem', color: Math.abs(difference) <= 0.01 ? 'var(--accent-success)' : difference > 0 ? 'var(--pos-accent-text)' : 'var(--accent-danger)' }}>
                    {difference > 0 ? '+' : ''}{currency}{difference.toFixed(2)}
                  </strong>
                </div>
              )}

              <div>
                <label className="pos-form-label">Observaciones del cierre</label>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Novedades del turno, billetes dañados, depósitos..."
                  style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--pos-input-bg)', color: 'var(--text-primary)', fontSize: '0.82rem', resize: 'vertical' }}
                />
              </div>
            </div>
          </div>

          <div style={{ padding: '14px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--pos-surface)' }}>
            <button
              type="button"
              onClick={handleCloseRegister}
              disabled={submitting || countedCash.trim() === ''}
              className="btn btn-primary"
              style={{ width: '100%', height: '44px', fontSize: '0.94rem', fontWeight: 800 }}
            >
              <Save size={16} /> {submitting ? 'Guardando Cierre...' : 'Cerrar Caja y Guardar Corte Z'}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};

export default CashRegister;
