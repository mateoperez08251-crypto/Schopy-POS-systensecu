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
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { updateSale } from '../../firebase/localSalesService';
import { logAuditEvent } from '../../firebase/auditService';
import {
  getCreditPayments,
  getCreditStatus,
  getSaleBalanceDue,
  getSalePaidAmount,
  isCreditOverdue,
  isCreditSale,
  printCreditPaymentReceipt,
  roundMoney,
  saleBelongsToCustomer,
  type CreditPayment,
  type PaymentChannel,
} from '../../utils/creditHelpers';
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

  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [abonoAmount, setAbonoAmount] = useState<string>('');
  const [abonoMethod, setAbonoMethod] = useState<PaymentChannel>('Efectivo');
  const [abonoNote, setAbonoNote] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<{
    sale: any;
    payment: CreditPayment;
    newBalance: number;
  } | null>(null);

  const todayIso = toDayKey(new Date());

  // Lista viva de facturas a crédito desde salesHistory para reflejar cambios al instante
  const creditSales = useMemo(() => {
    if (singleSale) {
      const live = salesHistory.find(
        (s) => s.id === singleSale.id || (s.docId && s.docId === singleSale.docId)
      );
      return [live || singleSale];
    }
    if (!customer) return [];
    return salesHistory
      .filter((s) => s.status !== 'returned' && isCreditSale(s) && saleBelongsToCustomer(s, customer))
      .sort((a, b) => {
        const balA = getSaleBalanceDue(a);
        const balB = getSaleBalanceDue(b);
        if (balA > 0 && balB <= 0) return -1;
        if (balA <= 0 && balB > 0) return 1;
        return String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || ''));
      });
  }, [salesHistory, customer, singleSale]);

  const totalPending = useMemo(
    () => roundMoney(creditSales.reduce((acc, s) => acc + getSaleBalanceDue(s), 0)),
    [creditSales]
  );

  const selectedSale = useMemo(
    () => creditSales.find((s) => s.id === selectedSaleId) || creditSales.find((s) => getSaleBalanceDue(s) > 0) || creditSales[0] || null,
    [creditSales, selectedSaleId]
  );

  useEffect(() => {
    if (!isOpen) return;
    setLastReceipt(null);
    setAbonoNote('');
    setAbonoMethod('Efectivo');
    const firstPending = creditSales.find((s) => getSaleBalanceDue(s) > 0) || creditSales[0];
    setSelectedSaleId(firstPending?.id || null);
    setAbonoAmount(firstPending ? getSaleBalanceDue(firstPending).toFixed(2) : '');
  }, [isOpen, customer?.id, singleSale?.id]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isSaving, onClose]);

  if (!isOpen) return null;

  const selectedBalance = selectedSale ? getSaleBalanceDue(selectedSale) : 0;
  const selectedPaid = selectedSale ? getSalePaidAmount(selectedSale) : 0;
  const selectedPayments = selectedSale ? getCreditPayments(selectedSale) : [];

  const handleSelectSale = (sale: any) => {
    setSelectedSaleId(sale.id);
    const bal = getSaleBalanceDue(sale);
    setAbonoAmount(bal > 0 ? bal.toFixed(2) : '');
    setLastReceipt(null);
  };

  const handleRegisterAbono = async () => {
    if (!selectedSale || isSaving) return;
    const amount = roundMoney(parseFloat(abonoAmount));
    if (!Number.isFinite(amount) || amount <= 0) {
      if (showToast) showToast('Ingresa un monto de abono válido mayor a 0.', 'error');
      return;
    }
    if (amount > selectedBalance + 0.01) {
      if (showToast) {
        showToast(
          `El abono (${currency}${amount.toFixed(2)}) supera el saldo pendiente (${currency}${selectedBalance.toFixed(2)}).`,
          'error'
        );
      }
      return;
    }

    const appliedAmount = Math.min(amount, selectedBalance);
    const now = new Date();
    const newPayment: CreditPayment = {
      id: `ABP-${Date.now()}`,
      date: toDayKey(now),
      time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      amount: roundMoney(appliedAmount),
      method: abonoMethod,
      note: abonoNote.trim(),
      receivedBy: currentUser?.name || userData?.name || 'Caja',
    };

    const existingPayments = getCreditPayments(selectedSale);
    const nextPayments = [...existingPayments, newPayment];
    const nextPaid = roundMoney(selectedPaid + appliedAmount);
    const totalSale = roundMoney(Number(selectedSale.total) || 0);
    const nextBalance = roundMoney(Math.max(0, totalSale - nextPaid));
    const nextStatus = nextBalance <= 0.01 ? 'paid' : 'partial';

    setIsSaving(true);
    try {
      await updateSale(selectedSale.docId || selectedSale.id, {
        isCredit: true,
        amountPaid: nextPaid,
        balanceDue: nextBalance <= 0.01 ? 0 : nextBalance,
        creditStatus: nextStatus,
        creditPayments: nextPayments,
      });

      logAuditEvent(
        userData?.companyId || companyId || 'local',
        currentUser?.uid || currentUser?.id || 'local',
        userData?.name || currentUser?.name || 'Caja',
        'Abono de Crédito Registrado',
        `Abono de ${currency}${appliedAmount.toFixed(2)} (${abonoMethod}) a factura #${selectedSale.id} de ${selectedSale.client || customer?.name || 'Cliente'}. Saldo restante: ${currency}${(nextBalance <= 0.01 ? 0 : nextBalance).toFixed(2)}.`,
        'info'
      );

      setLastReceipt({
        sale: { ...selectedSale, amountPaid: nextPaid, balanceDue: nextBalance },
        payment: newPayment,
        newBalance: nextBalance <= 0.01 ? 0 : nextBalance,
      });
      setAbonoAmount(nextBalance > 0.01 ? nextBalance.toFixed(2) : '');
      setAbonoNote('');
      if (showToast) {
        showToast(
          nextBalance <= 0.01
            ? `¡Factura #${selectedSale.id} saldada por completo!`
            : `Abono de ${currency}${appliedAmount.toFixed(2)} registrado correctamente.`,
          'success'
        );
      }
    } catch (err) {
      console.error('Error registrando abono:', err);
      if (showToast) showToast('No se pudo registrar el abono.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePrintPayment = (sale: any, payment: CreditPayment, remainingBal: number) => {
    printCreditPaymentReceipt(sale, payment, remainingBal, {
      companyName: userData?.companyName,
      address: userData?.address,
      phone: userData?.phone,
      taxId: userData?.taxId,
      ticketFooter: userData?.ticketFooter,
      cashierName: currentUser?.name || userData?.name || 'Caja',
      currency,
      logoUrl: userData?.logoUrl,
    });
  };

  const headerName = customer?.name || singleSale?.client || 'Cliente';
  const headerDoc = customer?.documentId || singleSale?.clientRnc || '';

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
      onClick={() => !isSaving && onClose()}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: singleSale ? '620px' : '920px',
          maxHeight: '90vh',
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
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ width: '42px', height: '42px', borderRadius: '10px', background: 'rgba(245, 158, 11, 0.14)', color: '#D97706', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <CreditCard size={22} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.18rem', fontWeight: 800 }}>
                {singleSale ? `Crédito · Factura #${singleSale.id}` : `Cuentas por Cobrar · ${headerName}`}
              </h2>
              <p style={{ margin: '2px 0 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {headerDoc ? `RNC / Cédula: ${headerDoc} · ` : ''}
                Saldo pendiente total:{' '}
                <strong style={{ color: totalPending > 0 ? 'var(--accent-danger)' : 'var(--accent-success)' }}>
                  {currency}{totalPending.toFixed(2)}
                </strong>
              </p>
            </div>
          </div>
          <button type="button" className="btn btn-outline" onClick={onClose} disabled={isSaving} style={{ padding: '6px' }}>
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '20px 24px',
            display: 'grid',
            gridTemplateColumns: !singleSale && creditSales.length > 0 ? '1fr 1.15fr' : '1fr',
            gap: '20px',
          }}
        >
          {creditSales.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-muted)' }}>
              <CheckCircle2 size={48} color="var(--accent-success)" style={{ margin: '0 auto 12px', opacity: 0.7 }} />
              <h3 style={{ margin: 0, color: 'var(--text-primary)' }}>Sin facturas a crédito</h3>
              <p style={{ fontSize: '0.86rem', marginTop: '6px' }}>
                Este cliente no tiene ventas a crédito registradas todavía.
              </p>
            </div>
          ) : (
            <>
              {/* Columna Izquierda: Lista de facturas a crédito (cuando se abre desde Clientes) */}
              {!singleSale && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                    Facturas a Crédito ({creditSales.length})
                  </div>
                  {creditSales.map((sale) => {
                    const bal = getSaleBalanceDue(sale);
                    const status = getCreditStatus(sale);
                    const overdue = isCreditOverdue(sale, todayIso);
                    const isSelected = selectedSale?.id === sale.id;
                    return (
                      <div
                        key={sale.id}
                        onClick={() => handleSelectSale(sale)}
                        style={{
                          padding: '12px 14px',
                          borderRadius: '10px',
                          border: `2px solid ${isSelected ? 'var(--accent-primary)' : 'var(--border-light)'}`,
                          background: isSelected ? 'var(--accent-primary-light)' : 'var(--bg-app)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                        }}
                      >
                        <div className="flex-between">
                          <span style={{ fontWeight: 800, fontSize: '0.9rem' }}>#{sale.id}</span>
                          <span
                            style={{
                              fontSize: '0.7rem',
                              fontWeight: 800,
                              padding: '2px 8px',
                              borderRadius: '999px',
                              background:
                                status === 'paid'
                                  ? 'rgba(16,185,129,0.14)'
                                  : overdue
                                  ? 'rgba(239,68,68,0.14)'
                                  : 'rgba(245,158,11,0.16)',
                              color:
                                status === 'paid'
                                  ? 'var(--accent-success)'
                                  : overdue
                                  ? 'var(--accent-danger)'
                                  : '#D97706',
                            }}
                          >
                            {status === 'paid' ? 'SALDADA' : overdue ? 'VENCIDA' : status === 'partial' ? 'PARCIAL' : 'PENDIENTE'}
                          </span>
                        </div>
                        <div className="flex-between" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                          <span>Fecha: {sale.date || '—'}</span>
                          <span>Total: {currency}{(Number(sale.total) || 0).toFixed(2)}</span>
                        </div>
                        <div className="flex-between" style={{ fontSize: '0.82rem' }}>
                          <span style={{ color: 'var(--text-muted)' }}>
                            {sale.dueDate ? `Vence: ${sale.dueDate}` : 'Sin fecha límite'}
                          </span>
                          <span style={{ fontWeight: 800, color: bal > 0 ? 'var(--accent-danger)' : 'var(--accent-success)' }}>
                            Saldo: {currency}{bal.toFixed(2)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Columna Derecha: Detalle de factura + Formulario de Abono + Historial de pagos */}
              {selectedSale && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {/* Resumen de la factura */}
                  <div style={{ padding: '14px 16px', borderRadius: '12px', background: 'var(--bg-app)', border: '1px solid var(--border-medium)', display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Total Factura</div>
                      <div style={{ fontSize: '1.05rem', fontWeight: 800 }}>{currency}{(Number(selectedSale.total) || 0).toFixed(2)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Total Abonado</div>
                      <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--accent-success)' }}>{currency}{selectedPaid.toFixed(2)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Saldo Pendiente</div>
                      <div style={{ fontSize: '1.1rem', fontWeight: 800, color: selectedBalance > 0 ? 'var(--accent-danger)' : 'var(--accent-success)' }}>
                        {currency}{selectedBalance.toFixed(2)}
                      </div>
                    </div>
                    {selectedSale.dueDate && (
                      <div style={{ gridColumn: '1 / -1', fontSize: '0.78rem', color: isCreditOverdue(selectedSale, todayIso) ? 'var(--accent-danger)' : 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px', paddingTop: '6px', borderTop: '1px dashed var(--border-medium)' }}>
                        {isCreditOverdue(selectedSale, todayIso) ? <AlertTriangle size={14} /> : <Calendar size={14} />}
                        Fecha límite de pago: <strong>{selectedSale.dueDate}</strong>
                        {isCreditOverdue(selectedSale, todayIso) && ' (Vencida)'}
                      </div>
                    )}
                  </div>

                  {/* Aviso de último abono con botón imprimir recibo */}
                  {lastReceipt && (
                    <div style={{ padding: '12px 14px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.1)', border: '1px solid var(--accent-success)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                      <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--accent-success)', display: 'flex', alignItems: 'center', gap: '7px' }}>
                        <CheckCircle2 size={17} /> Abono de {currency}{lastReceipt.payment.amount.toFixed(2)} guardado.
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => handlePrintPayment(lastReceipt.sale, lastReceipt.payment, lastReceipt.newBalance)}
                        style={{ padding: '6px 10px', fontSize: '0.78rem', fontWeight: 700, borderColor: 'var(--accent-success)', color: 'var(--accent-success)' }}
                      >
                        <Printer size={14} /> Imprimir Recibo
                      </button>
                    </div>
                  )}

                  {/* Formulario para registrar nuevo abono */}
                  {selectedBalance > 0 ? (
                    <div style={{ padding: '16px', borderRadius: '12px', border: '1px solid var(--accent-primary)', background: 'var(--bg-card)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ fontWeight: 800, fontSize: '0.92rem', display: 'flex', alignItems: 'center', gap: '7px' }}>
                        <PlusCircle size={17} color="var(--accent-primary)" /> Registrar Nuevo Abono
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px' }}>
                        <div>
                          <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                            Monto a abonar ({currency})
                          </label>
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            max={selectedBalance}
                            value={abonoAmount}
                            onChange={(e) => setAbonoAmount(e.target.value)}
                            onWheel={(e) => e.currentTarget.blur()}
                            style={{
                              width: '100%',
                              padding: '10px 12px',
                              borderRadius: '8px',
                              border: '1px solid var(--border-medium)',
                              background: 'var(--bg-app)',
                              color: 'var(--text-primary)',
                              fontSize: '1.05rem',
                              fontWeight: 800,
                              outline: 'none',
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn btn-outline"
                          onClick={() => setAbonoAmount(selectedBalance.toFixed(2))}
                          style={{ alignSelf: 'end', height: '42px', fontWeight: 700, fontSize: '0.8rem' }}
                        >
                          Saldar Total
                        </button>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                          Método de cobro (entra al Corte de Caja de hoy)
                        </label>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                          {(['Efectivo', 'Tarjeta', 'Transferencia'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setAbonoMethod(m)}
                              className={`btn ${abonoMethod === m ? 'btn-primary' : 'btn-outline'}`}
                              style={{ padding: '8px 6px', fontSize: '0.82rem', fontWeight: 700 }}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                          Nota / Referencia (Opcional)
                        </label>
                        <input
                          type="text"
                          placeholder="Ej. Transferencia Banreservas #1234..."
                          value={abonoNote}
                          onChange={(e) => setAbonoNote(e.target.value)}
                          style={{
                            width: '100%',
                            padding: '8px 12px',
                            borderRadius: '8px',
                            border: '1px solid var(--border-medium)',
                            background: 'var(--bg-app)',
                            color: 'var(--text-primary)',
                            fontSize: '0.85rem',
                            outline: 'none',
                          }}
                        />
                      </div>

                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={isSaving}
                        onClick={() => void handleRegisterAbono()}
                        style={{ padding: '11px', fontWeight: 800 }}
                      >
                        {isSaving ? 'Registrando abono...' : `Guardar Abono de ${currency}${(parseFloat(abonoAmount) || 0).toFixed(2)}`}
                      </button>
                    </div>
                  ) : (
                    <div style={{ padding: '14px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.1)', color: 'var(--accent-success)', fontWeight: 700, fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <CheckCircle2 size={18} /> Esta factura a crédito se encuentra saldada por completo.
                    </div>
                  )}

                  {/* Historial de abonos */}
                  <div>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Clock size={14} /> Historial de Abonos ({selectedPayments.length})
                    </div>
                    {selectedPayments.length === 0 ? (
                      <div style={{ padding: '14px', borderRadius: '10px', background: 'var(--bg-app)', fontSize: '0.82rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                        Aún no se han registrado abonos en esta factura.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {selectedPayments.map((pay, idx) => {
                          const paidUpToHere = selectedPayments
                            .slice(0, idx + 1)
                            .reduce((s, p) => s + p.amount, 0);
                          const remAfter = Math.max(0, roundMoney((Number(selectedSale.total) || 0) - paidUpToHere));
                          return (
                            <div
                              key={pay.id}
                              style={{
                                padding: '10px 12px',
                                borderRadius: '8px',
                                background: 'var(--bg-app)',
                                border: '1px solid var(--border-light)',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '10px',
                              }}
                            >
                              <div>
                                <div style={{ fontWeight: 700, fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <Receipt size={13} color="var(--accent-success)" />
                                  {currency}{pay.amount.toFixed(2)} · {pay.method}
                                  {pay.isDownPayment && (
                                    <span style={{ fontSize: '0.68rem', padding: '1px 6px', borderRadius: '999px', background: 'var(--bg-card)', color: 'var(--text-secondary)' }}>
                                      Inicial
                                    </span>
                                  )}
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                                  {pay.date} {pay.time}{pay.receivedBy ? ` · ${pay.receivedBy}` : ''}
                                  {pay.note ? ` · ${pay.note}` : ''}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="btn btn-outline"
                                onClick={() => handlePrintPayment(selectedSale, pay, remAfter)}
                                title="Imprimir recibo de este abono"
                                style={{ padding: '5px 8px' }}
                              >
                                <Printer size={14} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default CustomerCreditsModal;

