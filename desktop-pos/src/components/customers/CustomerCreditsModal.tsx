import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  CreditCard,
  CheckCircle2,
  AlertTriangle,
  Printer,
  Calendar,
  PlusCircle,
  Clock,
  Receipt,
  Save,
  Package,
  Phone,
  MapPin,
  FileText,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  addDaysToIsoDate,
  applyCreditPlan,
  buildCustomerCreditAccount,
  buildPaymentHistory,
  createCreditPlanContext,
  getCreditStatus,
  getDaysBetweenIso,
  getSaleBalanceDue,
  getSalePaidAmount,
  isCreditOverdue,
  planDueDateUpdate,
  planFifoAccountPayment,
  planSingleInvoicePayment,
  type CreditPayment,
  type CreditReceiptData,
  type PaymentChannel,
  type PaymentScope,
} from '../../domain/credits';
import {
  printCreditPaymentReceipt,
  printCustomerAccountStatement,
} from '../../utils/creditPrinter';
import { calcLineTotal } from '../../utils/money';
import { toDayKey } from '../../utils/dateRanges';

interface CustomerCreditsModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer?: any | null;
  singleSale?: any | null;
  salesHistory: any[];
  currency: string;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type HistoryFilter = 'all' | 'selected';

const CustomerCreditsModal: React.FC<CustomerCreditsModalProps> = ({
  isOpen,
  onClose,
  customer,
  singleSale,
  salesHistory,
  currency,
  showToast,
}) => {
  const { userData, companyId, currentUser } = useAuth();

  const [paymentScope, setPaymentScope] = useState<PaymentScope>('invoice');
  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [abonoAmount, setAbonoAmount] = useState<string>('');
  const [abonoMethod, setAbonoMethod] = useState<PaymentChannel>('Efectivo');
  const [abonoNote, setAbonoNote] = useState<string>('');
  const [editedDueDate, setEditedDueDate] = useState<string>('');
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [isSaving, setIsSaving] = useState(false);
  const [isUpdatingDueDate, setIsUpdatingDueDate] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<CreditReceiptData | null>(null);

  const todayIso = toDayKey(new Date());

  // Cuenta canónica desde el libro mayor de créditos (Decimal.js exacto)
  const account = useMemo(
    () => buildCustomerCreditAccount({ customer, singleSale, salesHistory, todayIso }),
    [customer, singleSale, salesHistory, todayIso]
  );

  const creditSales = account?.sales ?? [];
  const pendingSales = account?.pendingSales ?? [];
  const totalPending = account?.totalBalance ?? 0;
  const totalBilled = account?.totalBilled ?? 0;
  const totalPaidAll = account?.totalPaid ?? 0;
  const overdueCount = account?.overdueCount ?? 0;
  const oldestPendingDate = account?.oldestPendingDate ?? '';
  const oldestPendingDays = oldestPendingDate ? account?.debtDays ?? null : null;
  const nextDueDate = account?.nextDueDate ?? '';

  const selectedSale = useMemo(
    () =>
      creditSales.find((s) => s.id === selectedSaleId) ||
      pendingSales[0] ||
      creditSales[0] ||
      null,
    [creditSales, pendingSales, selectedSaleId]
  );

  // Historial consolidado de todos los abonos de la cuenta (saldo corrido exacto Decimal.js)
  const allHistoryEntries = useMemo(() => buildPaymentHistory(creditSales), [creditSales]);

  const visibleHistory = useMemo(() => {
    if (historyFilter === 'selected' && selectedSale) {
      return allHistoryEntries.filter((e) => e.sale.id === selectedSale.id);
    }
    return allHistoryEntries;
  }, [allHistoryEntries, historyFilter, selectedSale]);

  // Inicializar al abrir el modal o cambiar cliente/factura
  useEffect(() => {
    if (!isOpen) return;
    setLastReceipt(null);
    setAbonoNote('');
    setAbonoMethod('Efectivo');
    setPaymentScope('invoice');
    setHistoryFilter(singleSale ? 'selected' : 'all');
    const firstPending = creditSales.find((s) => getSaleBalanceDue(s) > 0) || creditSales[0];
    setSelectedSaleId(firstPending?.id || null);
    const bal = firstPending ? getSaleBalanceDue(firstPending) : 0;
    setAbonoAmount(bal > 0 ? bal.toFixed(2) : '');
    setEditedDueDate(firstPending?.dueDate || addDaysToIsoDate(todayIso, 15));
  }, [isOpen, customer?.id, singleSale?.id]);

  // Mantener sincronizada la fecha editable al cambiar de factura o modo
  useEffect(() => {
    if (!isOpen) return;
    if (paymentScope === 'all') {
      setEditedDueDate(nextDueDate || addDaysToIsoDate(todayIso, 15));
      setAbonoAmount(totalPending > 0 ? totalPending.toFixed(2) : '');
    } else if (selectedSale) {
      setEditedDueDate(selectedSale.dueDate || addDaysToIsoDate(todayIso, 15));
      const bal = getSaleBalanceDue(selectedSale);
      setAbonoAmount(bal > 0 ? bal.toFixed(2) : '');
    }
  }, [paymentScope, selectedSale?.id, selectedSale?.dueDate]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving && !isUpdatingDueDate) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isSaving, isUpdatingDueDate, onClose]);

  if (!isOpen) return null;

  const selectedBalance = selectedSale ? getSaleBalanceDue(selectedSale) : 0;
  const selectedPaid = selectedSale ? getSalePaidAmount(selectedSale) : 0;
  const selectedItems = Array.isArray(selectedSale?.items) ? selectedSale.items : [];
  const activeMaxPayable = paymentScope === 'all' ? totalPending : selectedBalance;

  const storeInfo = {
    companyName: userData?.companyName,
    address: userData?.address,
    phone: userData?.phone,
    taxId: userData?.taxId,
    ticketFooter: userData?.ticketFooter,
    cashierName: currentUser?.name || userData?.name || 'Caja',
    currency,
    logoUrl: userData?.logoUrl,
  };

  const handleSelectSale = (sale: any) => {
    setPaymentScope('invoice');
    setSelectedSaleId(sale.id);
    const bal = getSaleBalanceDue(sale);
    setAbonoAmount(bal > 0 ? bal.toFixed(2) : '');
    setEditedDueDate(sale.dueDate || addDaysToIsoDate(todayIso, 15));
    setLastReceipt(null);
  };

  const headerName = customer?.name || singleSale?.client || 'Cliente';
  const headerDoc = customer?.documentId || singleSale?.clientRnc || '';
  const headerPhone = customer?.phone || singleSale?.clientPhone || '';
  const headerAddress = customer?.address || singleSale?.address || '';

  const creditActor = {
    companyId: userData?.companyId || companyId || 'local',
    userId: currentUser?.uid || currentUser?.id || 'local',
    userName: currentUser?.name || userData?.name || 'Caja',
    currency,
  };

  const handleSaveDueDate = async () => {
    if (!editedDueDate || isUpdatingDueDate) return;
    const targets = paymentScope === 'all' ? pendingSales : selectedSale ? [selectedSale] : [];
    const planRes = planDueDateUpdate({
      targets,
      dueDate: editedDueDate,
      customerName: headerName,
      scope: paymentScope,
      actor: creditActor,
    });
    if (!planRes.ok) {
      showToast?.(planRes.error.message, 'error');
      return;
    }

    setIsUpdatingDueDate(true);
    try {
      const res = await applyCreditPlan(planRes.value);
      if (!res.ok) {
        showToast?.(res.error.message, 'error');
        return;
      }
      showToast?.(res.value.toastMessage, 'success');
    } finally {
      setIsUpdatingDueDate(false);
    }
  };

  const handleRegisterAbono = async () => {
    if (isSaving || !account) return;
    const ctx = createCreditPlanContext();
    const planRes =
      paymentScope === 'all'
        ? planFifoAccountPayment({
            account,
            rawAmount: abonoAmount,
            method: abonoMethod,
            note: abonoNote,
            actor: creditActor,
            ctx,
          })
        : planSingleInvoicePayment({
            sale: selectedSale,
            customerName: headerName,
            rawAmount: abonoAmount,
            method: abonoMethod,
            note: abonoNote,
            actor: creditActor,
            ctx,
          });

    if (!planRes.ok) {
      showToast?.(planRes.error.message, 'error');
      return;
    }

    setIsSaving(true);
    try {
      const res = await applyCreditPlan(planRes.value);
      if (!res.ok) {
        showToast?.(res.error.message, 'error');
        return;
      }
      setLastReceipt(res.value.receipt);
      setAbonoAmount(res.value.remainingBalance > 0 ? res.value.remainingBalance.toFixed(2) : '');
      setAbonoNote('');
      showToast?.(res.value.toastMessage, 'success');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePrintPayment = (sale: any, payment: CreditPayment, remainingBal: number) => {
    printCreditPaymentReceipt(sale, payment, remainingBal, storeInfo);
  };

  const handlePrintStatement = () => {
    printCustomerAccountStatement(
      {
        name: headerName,
        documentId: headerDoc,
        phone: headerPhone,
        address: headerAddress,
      },
      creditSales,
      storeInfo
    );
  };

  const showTwoColumns = !singleSale && creditSales.length > 0 && paymentScope === 'invoice';
  const numStyle: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };

  return createPortal(
    <div
      className="checkout-modal-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 19, 26, 0.65)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 99999,
        padding: '16px',
      }}
      onClick={() => !isSaving && !isUpdatingDueDate && onClose()}
    >
      <div
        style={{
          width: '100%',
          maxWidth: singleSale ? '740px' : '1040px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
          background: 'var(--bg-card)',
          border: '1px solid var(--border-medium)',
          borderRadius: '10px',
          boxShadow: 'var(--shadow-lg)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabecera principal */}
        <div
          style={{
            padding: '14px 20px',
            borderBottom: '1px solid var(--border-medium)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
            background: 'var(--bg-card)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
            <div
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '8px',
                background: 'var(--accent-primary-light)',
                color: 'var(--accent-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <CreditCard size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                {singleSale ? `Cuenta de Crédito — Factura #${singleSale.id}` : `Cuenta de Crédito — ${headerName}`}
              </h2>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                  marginTop: '3px',
                  fontSize: '0.78rem',
                  color: 'var(--text-secondary)',
                }}
              >
                {headerDoc && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <FileText size={12} /> {headerDoc}
                  </span>
                )}
                {headerPhone && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Phone size={12} /> {headerPhone}
                  </span>
                )}
                {headerAddress && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <MapPin size={12} /> {headerAddress}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {creditSales.length > 0 && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={handlePrintStatement}
                style={{ padding: '7px 12px', fontSize: '0.8rem', fontWeight: 700 }}
              >
                <Printer size={15} /> Imprimir Estado
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline"
              onClick={onClose}
              disabled={isSaving || isUpdatingDueDate}
              style={{ padding: '7px' }}
              title="Cerrar (ESC)"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Franja de resumen financiero (4 indicadores unidos separados por líneas verticales) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
            borderBottom: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
          }}
        >
          <div style={{ padding: '11px 16px', borderRight: '1px solid var(--border-light)' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Saldo pendiente total</div>
            <div
              style={{
                ...numStyle,
                fontSize: '1.22rem',
                fontWeight: 800,
                color: totalPending > 0 ? 'var(--accent-danger)' : 'var(--accent-success)',
                marginTop: '2px',
              }}
            >
              {currency}{totalPending.toFixed(2)}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '1px' }}>
              {pendingSales.length} {pendingSales.length === 1 ? 'factura pendiente' : 'facturas pendientes'}
            </div>
          </div>

          <div style={{ padding: '11px 16px', borderRight: '1px solid var(--border-light)' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Facturado / Abonado</div>
            <div style={{ ...numStyle, fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '3px' }}>
              {currency}{totalBilled.toFixed(2)}
            </div>
            <div style={{ ...numStyle, fontSize: '0.74rem', fontWeight: 700, color: 'var(--accent-success)', marginTop: '1px' }}>
              Abonado: {currency}{totalPaidAll.toFixed(2)}
            </div>
          </div>

          <div style={{ padding: '11px 16px', borderRight: '1px solid var(--border-light)' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Debe desde</div>
            <div style={{ ...numStyle, fontSize: '1.02rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '3px' }}>
              {oldestPendingDate || 'Al día'}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '1px' }}>
              {oldestPendingDate && oldestPendingDays !== null
                ? oldestPendingDays === 0
                  ? 'Registrada hoy'
                  : `Hace ${oldestPendingDays} ${oldestPendingDays === 1 ? 'día' : 'días'}`
                : 'Sin deuda activa'}
            </div>
          </div>

          <div style={{ padding: '11px 16px' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Días de deuda</div>
            <div
              style={{
                ...numStyle,
                fontSize: '1.08rem',
                fontWeight: 800,
                color:
                  totalPending <= 0
                    ? 'var(--accent-success)'
                    : (oldestPendingDays || 0) >= 30
                    ? 'var(--accent-danger)'
                    : (oldestPendingDays || 0) >= 15
                    ? 'var(--accent-warning)'
                    : 'var(--text-primary)',
                marginTop: '3px',
              }}
            >
              {totalPending <= 0
                ? 'Saldada'
                : oldestPendingDays === null || oldestPendingDays <= 0
                ? 'Hoy (0 días)'
                : `${oldestPendingDays} ${oldestPendingDays === 1 ? 'día' : 'días'}`}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '1px' }}>
              {nextDueDate ? `Pago programado: ${nextDueDate}` : 'Sin fecha programada'}
            </div>
          </div>
        </div>

        {/* Selector de modo: Por Factura vs Cuenta Completa */}
        {!singleSale && creditSales.length > 0 && (
          <div
            style={{
              padding: '8px 20px',
              borderBottom: '1px solid var(--border-medium)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '12px',
              flexWrap: 'wrap',
              background: 'var(--bg-card)',
            }}
          >
            <div style={{ display: 'inline-flex', border: '1px solid var(--border-medium)', borderRadius: '7px', overflow: 'hidden', background: 'var(--bg-app)' }}>
              <button
                type="button"
                onClick={() => {
                  setPaymentScope('invoice');
                  setLastReceipt(null);
                }}
                style={{
                  padding: '6px 14px',
                  border: 'none',
                  background: paymentScope === 'invoice' ? 'var(--accent-primary)' : 'transparent',
                  color: paymentScope === 'invoice' ? '#FFFFFF' : 'var(--text-secondary)',
                  fontWeight: 700,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                Por Factura ({creditSales.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setPaymentScope('all');
                  setLastReceipt(null);
                }}
                style={{
                  padding: '6px 14px',
                  border: 'none',
                  borderLeft: '1px solid var(--border-medium)',
                  background: paymentScope === 'all' ? 'var(--accent-primary)' : 'transparent',
                  color: paymentScope === 'all' ? '#FFFFFF' : 'var(--text-secondary)',
                  fontWeight: 700,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                Todo Completo ({currency}{totalPending.toFixed(2)})
              </button>
            </div>

            <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              {paymentScope === 'all'
                ? 'El pago se aplica automáticamente desde la factura más antigua hasta saldar.'
                : 'Selecciona una factura para ver sus productos, cambiar la fecha de pago o registrar un abono.'}
            </span>
          </div>
        )}

        {/* Contenido principal con scroll interno */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
          {creditSales.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '44px 20px', color: 'var(--text-muted)' }}>
              <CheckCircle2 size={44} color="var(--accent-success)" style={{ margin: '0 auto 12px', opacity: 0.8 }} />
              <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '1.05rem' }}>Sin deudas a crédito</h3>
              <p style={{ fontSize: '0.86rem', marginTop: '6px', color: 'var(--text-secondary)' }}>
                Este cliente no tiene facturas a crédito registradas. Cuando marques "Crédito" en el Punto de Venta aparecerán aquí con su detalle completo.
              </p>
            </div>
          ) : (
            <>
              {/* Área operativa superior */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: showTwoColumns ? '310px minmax(0, 1fr)' : 'minmax(0, 1fr)',
                  borderBottom: '1px solid var(--border-medium)',
                }}
              >
                {/* Columna Izquierda: Lista de facturas (modo Por Factura) */}
                {showTwoColumns && (
                  <div style={{ borderRight: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', maxHeight: '420px', overflowY: 'auto' }}>
                    <div
                      style={{
                        padding: '9px 14px',
                        borderBottom: '1px solid var(--border-light)',
                        fontSize: '0.75rem',
                        fontWeight: 700,
                        color: 'var(--text-secondary)',
                        background: 'var(--bg-app)',
                        position: 'sticky',
                        top: 0,
                        zIndex: 5,
                      }}
                    >
                      Facturas de la cuenta ({creditSales.length})
                    </div>
                    {creditSales.map((sale) => {
                      const bal = getSaleBalanceDue(sale);
                      const status = getCreditStatus(sale);
                      const overdue = isCreditOverdue(sale, todayIso);
                      const isSelected = selectedSale?.id === sale.id;
                      const itemCount = Array.isArray(sale.items)
                        ? sale.items.reduce((acc: number, it: any) => acc + (Number(it.quantity) || 1), 0)
                        : 0;
                      const daysElapsed = getDaysBetweenIso(sale.date, todayIso);

                      return (
                        <div
                          key={sale.id}
                          onClick={() => handleSelectSale(sale)}
                          style={{
                            padding: '10px 14px',
                            borderBottom: '1px solid var(--border-light)',
                            background: isSelected ? 'var(--accent-primary-light)' : 'transparent',
                            cursor: 'pointer',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '4px',
                          }}
                        >
                          <div className="flex-between">
                            <span style={{ fontWeight: 800, fontSize: '0.88rem', color: isSelected ? 'var(--accent-primary)' : 'var(--text-primary)' }}>
                              #{sale.id}
                            </span>
                            <span
                              style={{
                                fontSize: '0.68rem',
                                fontWeight: 800,
                                padding: '2px 7px',
                                borderRadius: '4px',
                                background:
                                  status === 'paid'
                                    ? 'var(--accent-success-light)'
                                    : (daysElapsed || 0) >= 30
                                      ? 'var(--accent-danger-light)'
                                      : 'rgba(194, 109, 31, 0.14)',
                                color:
                                  status === 'paid'
                                    ? 'var(--accent-success)'
                                    : (daysElapsed || 0) >= 30
                                      ? 'var(--accent-danger)'
                                      : 'var(--accent-warning)',
                              }}
                            >
                              {status === 'paid' ? 'SALDADA' : status === 'partial' ? 'PARCIAL' : 'PENDIENTE'}
                            </span>
                          </div>
                          <div className="flex-between" style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                            <span>Desde {sale.date || '—'}</span>
                            <span style={numStyle}>{itemCount} art.</span>
                          </div>
                          <div className="flex-between" style={{ fontSize: '0.8rem' }}>
                            <span style={{ color: bal > 0 && (daysElapsed || 0) >= 30 ? 'var(--accent-danger)' : 'var(--text-muted)', fontSize: '0.74rem', fontWeight: bal > 0 ? 700 : 500 }}>
                              {bal > 0
                                ? daysElapsed !== null && daysElapsed > 0
                                  ? `${daysElapsed} ${daysElapsed === 1 ? 'día' : 'días'} de deuda`
                                  : 'De hoy'
                                : 'Cuenta saldada'}
                            </span>
                            <span style={{ ...numStyle, fontWeight: 800, color: bal > 0 ? 'var(--accent-danger)' : 'var(--accent-success)' }}>
                              {currency}{bal.toFixed(2)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Columna Principal: Qué debe + Cambiar fecha de pago + Formulario de abono */}
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {/* 1. Detalle de qué debe */}
                  {paymentScope === 'invoice' && selectedSale ? (
                    <div style={{ borderBottom: '1px solid var(--border-light)' }}>
                      <div
                        style={{
                          padding: '10px 18px',
                          background: 'var(--bg-app)',
                          borderBottom: '1px solid var(--border-light)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '10px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          <Package size={15} color="var(--accent-primary)" />
                          Qué debe en factura #{selectedSale.id}
                          <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>
                            (compra del {selectedSale.date || '—'})
                          </span>
                        </div>
                        <div style={{ ...numStyle, fontSize: '0.82rem', display: 'flex', gap: '12px' }}>
                          <span style={{ color: 'var(--text-secondary)' }}>
                            Total: <strong style={{ color: 'var(--text-primary)' }}>{currency}{(Number(selectedSale.total) || 0).toFixed(2)}</strong>
                          </span>
                          <span style={{ color: 'var(--accent-success)' }}>
                            Abonado: <strong>{currency}{selectedPaid.toFixed(2)}</strong>
                          </span>
                          <span style={{ color: selectedBalance > 0 ? 'var(--accent-danger)' : 'var(--accent-success)' }}>
                            Resta: <strong>{currency}{selectedBalance.toFixed(2)}</strong>
                          </span>
                        </div>
                      </div>

                      <div style={{ maxHeight: '160px', overflowY: 'auto' }}>
                        {selectedItems.length === 0 ? (
                          <div style={{ padding: '12px 18px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                            Sin desglose de artículos registrado en esta factura.
                          </div>
                        ) : (
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                            <thead>
                              <tr style={{ borderBottom: '1px solid var(--border-light)', color: 'var(--text-secondary)', fontSize: '0.73rem' }}>
                                <th style={{ textAlign: 'left', padding: '7px 18px' }}>Artículo</th>
                                <th style={{ textAlign: 'center', padding: '7px 10px', width: '70px' }}>Cant.</th>
                                <th style={{ textAlign: 'right', padding: '7px 10px', width: '95px' }}>Precio</th>
                                <th style={{ textAlign: 'right', padding: '7px 18px', width: '105px' }}>Importe</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selectedItems.map((it: any, idx: number) => {
                                const qty = Number(it.quantity) || 1;
                                const price = Number(it.price) || 0;
                                const disc = Number(it.discount) || 0;
                                const lineTotal = calcLineTotal(price, qty, disc);
                                return (
                                  <tr key={`${it.id || idx}-${idx}`} style={{ borderBottom: '1px solid var(--border-light)' }}>
                                    <td style={{ padding: '7px 18px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                      {it.name || 'Artículo'}
                                      {disc > 0 && <span style={{ marginLeft: '6px', fontSize: '0.72rem', color: 'var(--accent-warning)' }}>(-{disc}%)</span>}
                                    </td>
                                    <td style={{ ...numStyle, padding: '7px 10px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                                      {qty}{it.unitOfMeasure && it.unitOfMeasure !== 'Unidad' ? ` ${it.unitOfMeasure}` : ''}
                                    </td>
                                    <td style={{ ...numStyle, padding: '7px 10px', textAlign: 'right', color: 'var(--text-secondary)' }}>
                                      {currency}{price.toFixed(2)}
                                    </td>
                                    <td style={{ ...numStyle, padding: '7px 18px', textAlign: 'right', fontWeight: 700, color: 'var(--text-primary)' }}>
                                      {currency}{lineTotal.toFixed(2)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                      </div>

                      {(selectedSale.note || selectedSale.creditReference) && (
                        <div style={{ padding: '7px 18px', borderTop: '1px solid var(--border-light)', fontSize: '0.76rem', color: 'var(--text-secondary)', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                          {selectedSale.creditReference && <span>Referencia: <strong>{selectedSale.creditReference}</strong></span>}
                          {selectedSale.note && <span>Nota: <strong>{selectedSale.note}</strong></span>}
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Modo Todo Completo: resumen consolidado de todas las facturas pendientes */
                    <div style={{ borderBottom: '1px solid var(--border-light)' }}>
                      <div
                        style={{
                          padding: '10px 18px',
                          background: 'var(--bg-app)',
                          borderBottom: '1px solid var(--border-light)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          fontSize: '0.82rem',
                          fontWeight: 700,
                        }}
                      >
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px' }}>
                          <Package size={15} color="var(--accent-primary)" />
                          Resumen consolidado de deuda ({pendingSales.length} {pendingSales.length === 1 ? 'factura pendiente' : 'facturas pendientes'})
                        </span>
                        <span style={{ ...numStyle, color: 'var(--accent-danger)' }}>
                          Total pendiente: {currency}{totalPending.toFixed(2)}
                        </span>
                      </div>
                      <div style={{ maxHeight: '165px', overflowY: 'auto' }}>
                        {pendingSales.length === 0 ? (
                          <div style={{ padding: '14px 18px', fontSize: '0.84rem', color: 'var(--accent-success)', fontWeight: 700 }}>
                            Todas las facturas de este cliente están saldadas.
                          </div>
                        ) : (
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                            <thead>
                              <tr style={{ borderBottom: '1px solid var(--border-light)', color: 'var(--text-secondary)', fontSize: '0.73rem' }}>
                                <th style={{ textAlign: 'left', padding: '7px 18px' }}>Factura</th>
                                <th style={{ textAlign: 'left', padding: '7px 10px' }}>Debe desde</th>
                                <th style={{ textAlign: 'left', padding: '7px 10px' }}>Fecha pago</th>
                                <th style={{ textAlign: 'left', padding: '7px 10px' }}>Artículos</th>
                                <th style={{ textAlign: 'right', padding: '7px 18px' }}>Saldo</th>
                              </tr>
                            </thead>
                            <tbody>
                              {pendingSales.map((sale) => {
                                const bal = getSaleBalanceDue(sale);
                                const overdue = isCreditOverdue(sale, todayIso);
                                const itemsSummary = Array.isArray(sale.items)
                                  ? sale.items.map((it: any) => `${it.quantity || 1}x ${it.name}`).join(', ')
                                  : '—';
                                return (
                                  <tr key={sale.id} style={{ borderBottom: '1px solid var(--border-light)' }}>
                                    <td style={{ padding: '7px 18px', fontWeight: 700 }}>#{sale.id}</td>
                                    <td style={{ ...numStyle, padding: '7px 10px', color: 'var(--text-secondary)' }}>{sale.date || '—'}</td>
                                    <td style={{ ...numStyle, padding: '7px 10px', color: overdue ? 'var(--accent-danger)' : 'var(--text-secondary)', fontWeight: overdue ? 700 : 500 }}>
                                      {sale.dueDate || 'Sin fecha'}
                                    </td>
                                    <td style={{ padding: '7px 10px', color: 'var(--text-secondary)', maxWidth: '280px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={itemsSummary}>
                                      {itemsSummary}
                                    </td>
                                    <td style={{ ...numStyle, padding: '7px 18px', textAlign: 'right', fontWeight: 800, color: 'var(--accent-danger)' }}>
                                      {currency}{bal.toFixed(2)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 2. Cambiar fecha límite de pago */}
                  {activeMaxPayable > 0 && (
                    <div
                      style={{
                        padding: '10px 18px',
                        borderBottom: '1px solid var(--border-light)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                        <Calendar size={15} color="var(--accent-primary)" />
                        {paymentScope === 'all' ? 'Cambiar fecha de pago (todas las pendientes):' : 'Fecha acordada de pago:'}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        {[7, 15, 30].map((days) => (
                          <button
                            key={days}
                            type="button"
                            onClick={() => setEditedDueDate(addDaysToIsoDate(todayIso, days))}
                            className="btn btn-outline"
                            style={{ padding: '4px 8px', fontSize: '0.74rem', fontWeight: 700 }}
                          >
                            +{days}d
                          </button>
                        ))}
                        <input
                          type="date"
                          value={editedDueDate}
                          onChange={(e) => setEditedDueDate(e.target.value)}
                          style={{
                            padding: '5px 9px',
                            borderRadius: '6px',
                            border: '1px solid var(--border-medium)',
                            background: 'var(--bg-app)',
                            color: 'var(--text-primary)',
                            fontSize: '0.8rem',
                            fontWeight: 600,
                            outline: 'none',
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-outline"
                          disabled={isUpdatingDueDate || !editedDueDate}
                          onClick={() => void handleSaveDueDate()}
                          style={{
                            padding: '5px 10px',
                            fontSize: '0.76rem',
                            fontWeight: 700,
                            borderColor: 'var(--accent-primary)',
                            color: 'var(--accent-primary)',
                          }}
                        >
                          <Save size={13} /> {isUpdatingDueDate ? 'Guardando...' : 'Guardar fecha'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Aviso de último cobro con impresión directa */}
                  {lastReceipt && (
                    <div
                      style={{
                        padding: '10px 18px',
                        borderBottom: '1px solid var(--border-light)',
                        background: 'var(--accent-success-light)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '10px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--accent-success)', display: 'flex', alignItems: 'center', gap: '7px' }}>
                        <CheckCircle2 size={16} />
                        {lastReceipt.label || `Abono de ${currency}${lastReceipt.payment.amount.toFixed(2)} registrado.`}
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => handlePrintPayment(lastReceipt.sale, lastReceipt.payment, lastReceipt.newBalance)}
                        style={{ padding: '5px 10px', fontSize: '0.76rem', fontWeight: 700, borderColor: 'var(--accent-success)', color: 'var(--accent-success)' }}
                      >
                        <Printer size={14} /> Imprimir Recibo
                      </button>
                    </div>
                  )}

                  {/* 3. Formulario de registro de abono (por factura o todo completo) */}
                  {activeMaxPayable > 0 ? (
                    <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <div style={{ fontWeight: 800, fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: '7px', color: 'var(--text-primary)' }}>
                        <PlusCircle size={16} color="var(--accent-primary)" />
                        {paymentScope === 'all'
                          ? 'Registrar Pago a Cuenta Completa'
                          : `Registrar Abono a Factura #${selectedSale?.id}`}
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(150px, 1fr) auto minmax(210px, 1.2fr)', gap: '10px', alignItems: 'end' }}>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                            Monto ({currency})
                          </label>
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            max={activeMaxPayable}
                            value={abonoAmount}
                            onChange={(e) => setAbonoAmount(e.target.value)}
                            onWheel={(e) => e.currentTarget.blur()}
                            style={{
                              ...numStyle,
                              width: '100%',
                              padding: '8px 10px',
                              borderRadius: '6px',
                              border: '1px solid var(--border-medium)',
                              background: 'var(--bg-app)',
                              color: 'var(--text-primary)',
                              fontSize: '1rem',
                              fontWeight: 800,
                              outline: 'none',
                            }}
                          />
                        </div>

                        <button
                          type="button"
                          className="btn btn-outline"
                          onClick={() => setAbonoAmount(activeMaxPayable.toFixed(2))}
                          style={{ height: '38px', padding: '0 12px', fontWeight: 700, fontSize: '0.78rem', whiteSpace: 'nowrap' }}
                        >
                          {paymentScope === 'all' ? 'Saldar Todo' : 'Saldar Factura'}
                        </button>

                        <div>
                          <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                            Método de cobro
                          </label>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', border: '1px solid var(--border-medium)', borderRadius: '6px', overflow: 'hidden', background: 'var(--bg-app)' }}>
                            {(['Efectivo', 'Tarjeta', 'Transferencia'] as const).map((m, idx) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setAbonoMethod(m)}
                                style={{
                                  padding: '8px 4px',
                                  border: 'none',
                                  borderLeft: idx > 0 ? '1px solid var(--border-medium)' : 'none',
                                  background: abonoMethod === m ? 'var(--accent-primary)' : 'transparent',
                                  color: abonoMethod === m ? '#FFFFFF' : 'var(--text-secondary)',
                                  fontSize: '0.76rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                {m}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '10px', alignItems: 'end' }}>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                            Nota o referencia (opcional)
                          </label>
                          <input
                            type="text"
                            placeholder="Ej. Transferencia #1234, pago parcial..."
                            value={abonoNote}
                            onChange={(e) => setAbonoNote(e.target.value)}
                            style={{
                              width: '100%',
                              padding: '8px 10px',
                              borderRadius: '6px',
                              border: '1px solid var(--border-medium)',
                              background: 'var(--bg-app)',
                              color: 'var(--text-primary)',
                              fontSize: '0.84rem',
                              outline: 'none',
                            }}
                          />
                        </div>

                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={isSaving}
                          onClick={() => void handleRegisterAbono()}
                          style={{ height: '38px', padding: '0 18px', fontWeight: 800, whiteSpace: 'nowrap' }}
                        >
                          {isSaving
                            ? 'Guardando...'
                            : `Guardar Abono (${currency}${(parseFloat(abonoAmount) || 0).toFixed(2)})`}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      style={{
                        padding: '14px 18px',
                        color: 'var(--accent-success)',
                        fontWeight: 700,
                        fontSize: '0.86rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      <CheckCircle2 size={18} />
                      {paymentScope === 'all'
                        ? 'Esta cuenta de crédito se encuentra saldada por completo.'
                        : 'Esta factura a crédito se encuentra saldada por completo.'}
                    </div>
                  )}
                </div>
              </div>

              {/* Sección Inferior: Historial completo de pagos y abonos */}
              <div style={{ background: 'var(--bg-card)' }}>
                <div
                  style={{
                    padding: '10px 20px',
                    borderBottom: '1px solid var(--border-light)',
                    background: 'var(--bg-app)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '7px' }}>
                    <Clock size={15} color="var(--accent-primary)" />
                    Historial de Abonos ({visibleHistory.length})
                  </div>

                  {!singleSale && selectedSale && (
                    <div style={{ display: 'inline-flex', border: '1px solid var(--border-medium)', borderRadius: '6px', overflow: 'hidden', background: 'var(--bg-card)' }}>
                      <button
                        type="button"
                        onClick={() => setHistoryFilter('all')}
                        style={{
                          padding: '4px 10px',
                          border: 'none',
                          background: historyFilter === 'all' ? 'var(--accent-primary)' : 'transparent',
                          color: historyFilter === 'all' ? '#FFFFFF' : 'var(--text-secondary)',
                          fontSize: '0.73rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Toda la cuenta ({allHistoryEntries.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryFilter('selected')}
                        style={{
                          padding: '4px 10px',
                          border: 'none',
                          borderLeft: '1px solid var(--border-medium)',
                          background: historyFilter === 'selected' ? 'var(--accent-primary)' : 'transparent',
                          color: historyFilter === 'selected' ? '#FFFFFF' : 'var(--text-secondary)',
                          fontSize: '0.73rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        Solo #{selectedSale.id}
                      </button>
                    </div>
                  )}
                </div>

                {visibleHistory.length === 0 ? (
                  <div style={{ padding: '16px 20px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    Todavía no se han registrado abonos en este historial.
                  </div>
                ) : (
                  <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.81rem' }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border-light)', color: 'var(--text-secondary)', fontSize: '0.72rem' }}>
                          <th style={{ textAlign: 'left', padding: '7px 20px' }}>Fecha y Hora</th>
                          <th style={{ textAlign: 'left', padding: '7px 10px' }}>Factura</th>
                          <th style={{ textAlign: 'left', padding: '7px 10px' }}>Método</th>
                          <th style={{ textAlign: 'left', padding: '7px 10px' }}>Recibido / Nota</th>
                          <th style={{ textAlign: 'right', padding: '7px 10px' }}>Abono</th>
                          <th style={{ textAlign: 'right', padding: '7px 10px' }}>Restante</th>
                          <th style={{ textAlign: 'center', padding: '7px 16px', width: '56px' }}>Recibo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleHistory.map(({ sale, payment, remainingAfter }) => (
                          <tr key={`${sale.id}-${payment.id}`} style={{ borderBottom: '1px solid var(--border-light)' }}>
                            <td style={{ ...numStyle, padding: '8px 20px', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                              {payment.date} <span style={{ color: 'var(--text-muted)' }}>{payment.time}</span>
                            </td>
                            <td style={{ padding: '8px 10px', fontWeight: 700 }}>#{sale.id}</td>
                            <td style={{ padding: '8px 10px', color: 'var(--text-secondary)' }}>
                              {payment.method}
                              {payment.isDownPayment && (
                                <span style={{ marginLeft: '6px', fontSize: '0.7rem', color: 'var(--accent-primary)', fontWeight: 700 }}>
                                  (Inicial)
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '8px 10px', color: 'var(--text-secondary)' }}>
                              {[payment.receivedBy, payment.note].filter(Boolean).join(' — ') || '—'}
                            </td>
                            <td style={{ ...numStyle, padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: 'var(--accent-success)' }}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                <Receipt size={12} /> {currency}{payment.amount.toFixed(2)}
                              </span>
                            </td>
                            <td style={{ ...numStyle, padding: '8px 10px', textAlign: 'right', fontWeight: 700, color: remainingAfter > 0 ? 'var(--text-primary)' : 'var(--accent-success)' }}>
                              {currency}{remainingAfter.toFixed(2)}
                            </td>
                            <td style={{ padding: '8px 16px', textAlign: 'center' }}>
                              <button
                                type="button"
                                className="btn btn-outline"
                                onClick={() => handlePrintPayment(sale, payment, remainingAfter)}
                                title="Imprimir recibo de este abono"
                                style={{ padding: '4px 7px' }}
                              >
                                <Printer size={13} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default CustomerCreditsModal;
