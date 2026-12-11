import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  CreditCard,
  Calendar,
  Clock,
  CheckCircle2,
  Phone,
  FileText,
  Printer,
  RotateCcw,
  Save,
  Package,
  MapPin,
  Receipt,
  PlusCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  addDaysToIsoDate,
  applyCreditPlan,
  buildPaymentHistory,
  computePortfolioStats,
  createCreditPlanContext,
  filterAndSortDebtorAccounts,
  getCreditStatus,
  getDaysBetweenIso,
  getSaleBalanceDue,
  groupDebtorAccounts,
  planDueDateUpdate,
  planFifoAccountPayment,
  planSingleInvoicePayment,
  type CreditReceiptData,
  type DateFieldMode,
  type DebtAgeFilter,
  type DebtorAccount,
  type DebtorSortMode,
  type PaymentChannel,
  type PaymentScope,
} from '../domain/credits';
import {
  printCreditPaymentReceipt,
  printCustomerAccountStatement,
} from '../utils/creditPrinter';
import { addMoney, calcLineTotal } from '../utils/money';
import { toDayKey } from '../utils/dateRanges';
import RadixSelect from '../components/ui/RadixSelect';

interface CreditAccountsProps {
  customers: any[];
  salesHistory: any[];
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type HistoryFilter = 'all' | 'selected';

const STATUS_OPTIONS = [
  { value: 'pending', label: 'Con saldo pendiente' },
  { value: 'gt7', label: 'Más de 7 días de deuda' },
  { value: 'gt15', label: 'Más de 15 días de deuda' },
  { value: 'gt30', label: 'Más de 30 días de deuda' },
  { value: 'today', label: 'Créditos de hoy' },
  { value: 'all', label: 'Todas las cuentas (incl. saldadas)' },
];

const DATE_MODE_OPTIONS = [
  { value: 'any', label: 'Compra o abono' },
  { value: 'sale', label: 'Solo fecha de compra' },
  { value: 'payment', label: 'Solo fecha de abono' },
];

const SORT_OPTIONS = [
  { value: 'balance_desc', label: 'Mayor saldo pendiente' },
  { value: 'days_desc', label: 'Más días de deuda' },
  { value: 'name_asc', label: 'Nombre A - Z' },
];

const CreditAccounts: React.FC<CreditAccountsProps> = ({ customers, salesHistory, showToast }) => {
  const { userData, companyId, currentUser } = useAuth();
  const currency = userData?.currency || '$';
  const todayIso = toDayKey(new Date());
  const searchRef = useRef<HTMLInputElement>(null);

  // Filtros superiores
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [statusFilter, setStatusFilter] = useState<DebtAgeFilter>('pending');
  const [exactDate, setExactDate] = useState('');
  const [dateMode, setDateMode] = useState<DateFieldMode>('any');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [minDays, setMinDays] = useState('');
  const [sortBy, setSortBy] = useState<DebtorSortMode>('balance_desc');

  // Selección maestro-detalle
  const [selectedAccountKey, setSelectedAccountKey] = useState<string | null>(null);
  const [paymentScope, setPaymentScope] = useState<PaymentScope>('invoice');
  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [abonoAmount, setAbonoAmount] = useState('');
  const [abonoMethod, setAbonoMethod] = useState<PaymentChannel>('Efectivo');
  const [abonoNote, setAbonoNote] = useState('');
  const [editedPayDate, setEditedPayDate] = useState('');
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all');
  const [isSaving, setIsSaving] = useState(false);
  const [isUpdatingDate, setIsUpdatingDate] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<CreditReceiptData | null>(null);

  const searchTermRef = useRef(searchTerm);
  searchTermRef.current = searchTerm;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && searchTermRef.current.trim()) {
        e.preventDefault();
        setSearchTerm('');
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Agrupar todas las cuentas de crédito mediante el libro mayor canónico
  const allAccounts = useMemo<DebtorAccount[]>(
    () => groupDebtorAccounts(salesHistory, customers, todayIso),
    [salesHistory, customers, todayIso]
  );

  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
      statusFilter !== 'pending' ||
      exactDate ||
      dateMode !== 'any' ||
      dateFrom ||
      dateTo ||
      minDays.trim() ||
      sortBy !== 'balance_desc'
  );

  const resetFilters = () => {
    setSearchTerm('');
    setStatusFilter('pending');
    setExactDate('');
    setDateMode('any');
    setDateFrom('');
    setDateTo('');
    setMinDays('');
    setSortBy('balance_desc');
    searchRef.current?.focus();
  };

  const filteredAccounts = useMemo(
    () =>
      filterAndSortDebtorAccounts(
        allAccounts,
        { searchTerm: deferredSearchTerm, statusFilter, exactDate, dateMode, dateFrom, dateTo, minDays, sortBy },
        todayIso
      ),
    [allAccounts, deferredSearchTerm, statusFilter, exactDate, dateMode, dateFrom, dateTo, minDays, sortBy, todayIso]
  );

  const activeAccount = useMemo(
    () => filteredAccounts.find((a) => a.key === selectedAccountKey) || filteredAccounts[0] || null,
    [filteredAccounts, selectedAccountKey]
  );

  // Sincronizar factura y monto al cambiar de deudor o alcance
  const selectedSale = useMemo(() => {
    if (!activeAccount) return null;
    return (
      activeAccount.sales.find((s) => s.id === selectedSaleId) ||
      activeAccount.pendingSales[0] ||
      activeAccount.sales[0] ||
      null
    );
  }, [activeAccount, selectedSaleId]);

  useEffect(() => {
    if (!activeAccount) return;
    setLastReceipt(null);
    setAbonoNote('');
    setPaymentScope('invoice');
    const first = activeAccount.pendingSales[0] || activeAccount.sales[0] || null;
    setSelectedSaleId(first?.id || null);
    const bal = first ? getSaleBalanceDue(first) : 0;
    setAbonoAmount(bal > 0 ? bal.toFixed(2) : '');
    setEditedPayDate(first?.dueDate || addDaysToIsoDate(todayIso, 15));
  }, [activeAccount?.key]);

  useEffect(() => {
    if (!activeAccount) return;
    if (paymentScope === 'all') {
      setAbonoAmount(activeAccount.totalBalance > 0 ? activeAccount.totalBalance.toFixed(2) : '');
      const nextDate = activeAccount.pendingSales
        .map((s) => String(s.dueDate || '').trim().slice(0, 10))
        .filter(Boolean)
        .sort()[0];
      setEditedPayDate(nextDate || addDaysToIsoDate(todayIso, 15));
    } else if (selectedSale) {
      const bal = getSaleBalanceDue(selectedSale);
      setAbonoAmount(bal > 0 ? bal.toFixed(2) : '');
      setEditedPayDate(selectedSale.dueDate || addDaysToIsoDate(todayIso, 15));
    }
  }, [paymentScope, selectedSale?.id, selectedSale?.dueDate, activeAccount?.totalBalance]);

  // KPIs globales de la cartera
  const portfolioStats = useMemo(() => computePortfolioStats(allAccounts), [allAccounts]);

  // Historial cronológico de abonos del deudor activo (saldo corrido exacto Decimal.js)
  const accountHistory = useMemo(
    () => (activeAccount ? buildPaymentHistory(activeAccount.sales) : []),
    [activeAccount]
  );

  const visibleHistory = useMemo(() => {
    if (historyFilter === 'selected' && selectedSale) {
      return accountHistory.filter((e) => e.sale.id === selectedSale.id);
    }
    return accountHistory;
  }, [accountHistory, historyFilter, selectedSale]);

  const selectedBalance = selectedSale ? getSaleBalanceDue(selectedSale) : 0;
  const activeMaxPayable = activeAccount
    ? paymentScope === 'all'
      ? activeAccount.totalBalance
      : selectedBalance
    : 0;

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

  const creditActor = {
    companyId: userData?.companyId || companyId || 'local',
    userId: currentUser?.uid || currentUser?.id || 'local',
    userName: currentUser?.name || userData?.name || 'Caja',
    currency,
  };

  const handleSavePayDate = async () => {
    if (!activeAccount || !editedPayDate || isUpdatingDate) return;
    const targets = paymentScope === 'all' ? activeAccount.pendingSales : selectedSale ? [selectedSale] : [];
    const planRes = planDueDateUpdate({
      targets,
      dueDate: editedPayDate,
      customerName: activeAccount.customer.name,
      scope: paymentScope,
      actor: creditActor,
    });
    if (!planRes.ok) {
      showToast?.(planRes.error.message, 'error');
      return;
    }

    setIsUpdatingDate(true);
    try {
      const res = await applyCreditPlan(planRes.value);
      if (!res.ok) {
        showToast?.(res.error.message, 'error');
        return;
      }
      showToast?.(res.value.toastMessage, 'success');
    } finally {
      setIsUpdatingDate(false);
    }
  };

  const handleRegisterPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount || isSaving) return;

    const ctx = createCreditPlanContext();
    const planRes =
      paymentScope === 'all'
        ? planFifoAccountPayment({
            account: activeAccount,
            rawAmount: abonoAmount,
            method: abonoMethod,
            note: abonoNote,
            actor: creditActor,
            ctx,
          })
        : planSingleInvoicePayment({
            sale: selectedSale,
            customerName: activeAccount.customer.name,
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
      setAbonoNote('');
      showToast?.(res.value.toastMessage, 'success');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="module-flush">
      {/* Franja KPI superior de 4 columnas separada solo por líneas finas */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-strip-bg)',
          flexShrink: 0,
        }}
      >
        <div style={{ padding: '11px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Saldo total por cobrar</div>
          <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--pos-credit-text)', marginTop: '2px' }}>
            {currency}{portfolioStats.totalPending.toFixed(2)}
          </div>
        </div>
        <div style={{ padding: '11px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Clientes con deuda</div>
          <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '2px' }}>
            {portfolioStats.debtorsCount}
          </div>
        </div>
        <div style={{ padding: '11px 18px', borderRight: '1px solid var(--border-light)' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Facturas abiertas</div>
          <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--pos-accent-text)', marginTop: '2px' }}>
            {portfolioStats.pendingInvoices}
          </div>
        </div>
        <div style={{ padding: '11px 18px' }}>
          <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Mayor antigüedad</div>
          <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: portfolioStats.maxDays >= 30 ? 'var(--accent-danger)' : 'var(--text-primary)', marginTop: '2px' }}>
            {portfolioStats.maxDays} {portfolioStats.maxDays === 1 ? 'día' : 'días'}
          </div>
        </div>
      </div>

      {/* Formulario superior de búsqueda avanzada y filtros por fecha */}
      <div
        style={{
          padding: '10px 18px',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-surface)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 1.8fr) minmax(175px, 1fr) minmax(150px, 0.85fr) minmax(155px, 0.9fr)', gap: '8px', alignItems: 'end' }}>
          <div>
            <label className="pos-form-label">Buscar deudor, RNC, teléfono, factura o artículo</label>
            <div style={{ position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                ref={searchRef}
                type="text"
                placeholder="Nombre, cédula/RNC, #TRX, producto..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pos-input"
                style={{ paddingLeft: '32px' }}
              />
            </div>
          </div>

          <div>
            <label className="pos-form-label">Estado / Antigüedad</label>
            <RadixSelect
              value={statusFilter}
              onValueChange={(v) => setStatusFilter(v as DebtAgeFilter)}
              options={STATUS_OPTIONS}
              ariaLabel="Estado de deuda"
            />
          </div>

          <div>
            <label className="pos-form-label"><Calendar size={11} /> Fecha exacta</label>
            <input
              type="date"
              value={exactDate}
              onChange={(e) => setExactDate(e.target.value)}
              className="pos-input pos-num"
            />
          </div>

          <div>
            <label className="pos-form-label">Aplicar fecha sobre</label>
            <RadixSelect
              value={dateMode}
              onValueChange={(v) => setDateMode(v as DateFieldMode)}
              options={DATE_MODE_OPTIONS}
              ariaLabel="Tipo de fecha"
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(135px, 0.9fr) minmax(135px, 0.9fr) minmax(105px, 0.7fr) minmax(170px, 1fr) auto', gap: '8px', alignItems: 'end' }}>
          <div>
            <label className="pos-form-label">Desde fecha</label>
            <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="pos-input pos-num" />
          </div>
          <div>
            <label className="pos-form-label">Hasta fecha</label>
            <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="pos-input pos-num" />
          </div>
          <div>
            <label className="pos-form-label"><Clock size={11} /> Días mín.</label>
            <input
              type="number"
              min="0"
              placeholder="Ej. 15"
              value={minDays}
              onChange={(e) => setMinDays(e.target.value)}
              className="pos-input pos-num"
            />
          </div>
          <div>
            <label className="pos-form-label">Ordenar por</label>
            <RadixSelect
              value={sortBy}
              onValueChange={(v) => setSortBy(v as DebtorSortMode)}
              options={SORT_OPTIONS}
              ariaLabel="Ordenar cuentas"
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="btn btn-outline"
                style={{ height: '33px', padding: '0 12px', fontSize: '0.78rem', whiteSpace: 'nowrap' }}
              >
                <RotateCcw size={13} /> Limpiar
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Área Maestro-Detalle pegada con una sola línea vertical de 1px */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: 'minmax(310px, 38%) minmax(0, 1fr)',
        }}
      >
        {/* COLUMNA IZQUIERDA: Listado de clientes con deuda */}
        <div
          style={{
            borderRight: '1px solid var(--border-medium)',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            background: 'var(--pos-surface)',
          }}
        >
          <div
            style={{
              padding: '8px 16px',
              borderBottom: '1px solid var(--border-light)',
              background: 'var(--pos-strip-bg)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: '0.76rem',
              fontWeight: 700,
              color: 'var(--text-secondary)',
            }}
          >
            <span>Cuentas ({filteredAccounts.length})</span>
            <span className="pos-num" style={{ color: 'var(--pos-credit-text)' }}>
              {currency}{addMoney(...filteredAccounts.map((a) => a.totalBalance)).toFixed(2)}
            </span>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            {filteredAccounts.length === 0 ? (
              <div style={{ padding: '44px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                <CreditCard size={28} style={{ opacity: 0.3, marginBottom: '8px' }} />
                <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  No se encontraron cuentas con estos criterios
                </div>
                <div style={{ fontSize: '0.78rem', marginTop: '4px' }}>
                  Ajusta los filtros o registra una venta a crédito desde Punto de Venta.
                </div>
              </div>
            ) : (
              filteredAccounts.map((acc) => {
                const isSelected = activeAccount?.key === acc.key;
                const isHighAge = acc.debtDays >= 30;
                const isMedAge = acc.debtDays >= 15 && acc.debtDays < 30;
                return (
                  <button
                    key={acc.key}
                    type="button"
                    onClick={() => setSelectedAccountKey(acc.key)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '12px 16px',
                      border: 'none',
                      borderBottom: '1px solid var(--border-light)',
                      background: isSelected ? 'var(--accent-primary-light)' : 'transparent',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px',
                      transition: 'background-color 120ms ease',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {acc.customer.name}
                        </div>
                        <div className="pos-num" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                          {[acc.customer.documentId, acc.customer.phone].filter(Boolean).join(' / ') || 'Cliente directo de caja'}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <div className="pos-num" style={{ fontSize: '0.96rem', fontWeight: 800, color: acc.totalBalance > 0 ? 'var(--pos-credit-text)' : 'var(--accent-success)' }}>
                          {currency}{acc.totalBalance.toFixed(2)}
                        </div>
                        <div className="pos-num" style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                          {acc.pendingCount} {acc.pendingCount === 1 ? 'factura' : 'facturas'}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                      <span className="pos-num" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                        {acc.oldestPendingDate ? `Debe desde ${acc.oldestPendingDate}` : 'Sin deuda activa'}
                      </span>
                      {acc.totalBalance > 0 ? (
                        <span
                          className="pos-num"
                          style={{
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: '4px',
                            background: isHighAge
                              ? 'var(--accent-danger-light)'
                              : isMedAge
                              ? 'var(--accent-warning-light)'
                              : 'var(--bg-elevated)',
                            color: isHighAge
                              ? 'var(--accent-danger)'
                              : isMedAge
                              ? 'var(--accent-warning)'
                              : 'var(--text-secondary)',
                          }}
                        >
                          {acc.debtDays === 0 ? 'Hoy (0 días)' : `${acc.debtDays} ${acc.debtDays === 1 ? 'día' : 'días'} de deuda`}
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--accent-success)' }}>Saldada</span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* COLUMNA DERECHA: Detalle completo, abonos, fecha de pago e historial */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            overflowY: 'auto',
            background: 'var(--pos-panel-bg)',
          }}
        >
          {!activeAccount ? (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '32px', color: 'var(--text-muted)' }}>
              <CreditCard size={34} style={{ opacity: 0.28, marginBottom: '10px' }} />
              <div style={{ fontSize: '0.94rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                Selecciona una cuenta para gestionar abonos e historial
              </div>
            </div>
          ) : (
            <>
              {/* Cabecera del deudor */}
              <div
                style={{
                  padding: '12px 20px',
                  borderBottom: '1px solid var(--border-medium)',
                  background: 'var(--pos-surface)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                    {activeAccount.customer.name}
                  </h2>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '3px', fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                    {activeAccount.customer.documentId && (
                      <span className="pos-num" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <FileText size={12} /> {activeAccount.customer.documentId}
                      </span>
                    )}
                    {activeAccount.customer.phone && (
                      <span className="pos-num" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <Phone size={12} /> {activeAccount.customer.phone}
                      </span>
                    )}
                    {activeAccount.customer.address && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <MapPin size={12} /> {activeAccount.customer.address}
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => printCustomerAccountStatement(activeAccount.customer, activeAccount.sales, storeInfo)}
                  style={{ height: '32px', padding: '0 12px', fontSize: '0.78rem' }}
                >
                  <Printer size={14} /> Imprimir Estado
                </button>
              </div>

              {/* Resumen del cliente en 4 celdas */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                  borderBottom: '1px solid var(--border-medium)',
                  background: 'var(--pos-strip-bg)',
                }}
              >
                <div style={{ padding: '10px 16px', borderRight: '1px solid var(--border-light)' }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Saldo pendiente</div>
                  <div className="pos-num" style={{ fontSize: '1.15rem', fontWeight: 800, color: activeAccount.totalBalance > 0 ? 'var(--pos-credit-text)' : 'var(--accent-success)' }}>
                    {currency}{activeAccount.totalBalance.toFixed(2)}
                  </div>
                </div>
                <div style={{ padding: '10px 16px', borderRight: '1px solid var(--border-light)' }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Facturado / Abonado</div>
                  <div className="pos-num" style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '3px' }}>
                    {currency}{activeAccount.totalBilled.toFixed(2)} / <span style={{ color: 'var(--accent-success)' }}>{currency}{activeAccount.totalPaid.toFixed(2)}</span>
                  </div>
                </div>
                <div style={{ padding: '10px 16px', borderRight: '1px solid var(--border-light)' }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Debe desde</div>
                  <div className="pos-num" style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '2px' }}>
                    {activeAccount.oldestPendingDate || 'Al día'}
                  </div>
                </div>
                <div style={{ padding: '10px 16px' }}>
                  <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Días de deuda</div>
                  <div className="pos-num" style={{ fontSize: '1.05rem', fontWeight: 800, color: activeAccount.debtDays >= 30 ? 'var(--accent-danger)' : 'var(--text-primary)', marginTop: '2px' }}>
                    {activeAccount.totalBalance > 0 ? `${activeAccount.debtDays} días` : '0 días'}
                  </div>
                </div>
              </div>

              {/* Selector de alcance de pago + facturas de este cliente */}
              <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-medium)', background: 'var(--pos-surface)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                    Modo de cobro y facturas ({activeAccount.sales.length})
                  </div>
                  {activeAccount.pendingCount > 1 && (
                    <div className="pos-segment" style={{ gridTemplateColumns: '1fr 1fr', width: '280px' }}>
                      <button
                        type="button"
                        onClick={() => setPaymentScope('invoice')}
                        className={`pos-segment-btn${paymentScope === 'invoice' ? ' is-active' : ''}`}
                      >
                        Por Factura
                      </button>
                      <button
                        type="button"
                        onClick={() => setPaymentScope('all')}
                        className={`pos-segment-btn${paymentScope === 'all' ? ' is-active' : ''}`}
                      >
                        Todo Completo
                      </button>
                    </div>
                  )}
                </div>

                {/* Lista horizontal de facturas */}
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {activeAccount.sales.map((sale) => {
                    const bal = getSaleBalanceDue(sale);
                    const status = getCreditStatus(sale);
                    const isActiveInv = paymentScope === 'invoice' && selectedSale?.id === sale.id;
                    const saleDays = bal > 0 && sale.date ? Math.max(0, getDaysBetweenIso(sale.date, todayIso) || 0) : 0;
                    return (
                      <button
                        key={sale.id}
                        type="button"
                        onClick={() => {
                          setPaymentScope('invoice');
                          setSelectedSaleId(sale.id);
                          setLastReceipt(null);
                        }}
                        style={{
                          padding: '7px 11px',
                          borderRadius: '6px',
                          border: `1px solid ${isActiveInv ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                          background: isActiveInv ? 'var(--accent-primary-light)' : 'var(--pos-input-bg)',
                          cursor: 'pointer',
                          textAlign: 'left',
                          minWidth: '150px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <span className="pos-num" style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)' }}>#{sale.id}</span>
                          <span className="pos-num" style={{ fontSize: '0.78rem', fontWeight: 800, color: status === 'paid' ? 'var(--accent-success)' : 'var(--pos-credit-text)' }}>
                            {status === 'paid' ? 'Saldada' : `${currency}${bal.toFixed(2)}`}
                          </span>
                        </div>
                        <div className="pos-num" style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                          {sale.date} {bal > 0 ? `(${saleDays}d)` : ''}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Fecha programada de pago editable */}
                {activeMaxPayable > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      flexWrap: 'wrap',
                      paddingTop: '10px',
                      borderTop: '1px solid var(--border-light)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Calendar size={14} color="var(--pos-accent-text)" />
                      <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                        {paymentScope === 'all' ? 'Fecha compromiso de pago (todas las pendientes):' : `Fecha compromiso de pago (#${selectedSale?.id}):`}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <input
                        type="date"
                        value={editedPayDate}
                        onChange={(e) => setEditedPayDate(e.target.value)}
                        className="pos-input pos-num"
                        style={{ width: '155px' }}
                      />
                      <button
                        type="button"
                        onClick={handleSavePayDate}
                        disabled={isUpdatingDate || !editedPayDate}
                        className="btn btn-outline"
                        style={{ height: '33px', padding: '0 12px', fontSize: '0.78rem' }}
                      >
                        <Save size={13} /> {isUpdatingDate ? 'Guardando...' : 'Guardar fecha'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Artículos adeudados */}
              {selectedSale && paymentScope === 'invoice' && Array.isArray(selectedSale.items) && selectedSale.items.length > 0 && (
                <div style={{ borderBottom: '1px solid var(--border-medium)', background: 'var(--pos-surface)' }}>
                  <div style={{ padding: '8px 20px', borderBottom: '1px solid var(--border-light)', background: 'var(--pos-strip-bg)', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Package size={13} /> Artículos de factura #{selectedSale.id} ({selectedSale.date})
                  </div>
                  <table className="pos-table">
                    <thead>
                      <tr>
                        <th style={{ paddingLeft: '20px' }}>Producto</th>
                        <th style={{ textAlign: 'center', width: '90px' }}>Cant.</th>
                        <th style={{ textAlign: 'right', width: '110px' }}>Precio</th>
                        <th style={{ textAlign: 'right', width: '115px', paddingRight: '20px' }}>Importe</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedSale.items.map((it: any, idx: number) => {
                        const qty = Number(it.quantity) || 1;
                        const price = Number(it.price) || 0;
                        const disc = Number(it.discount) || 0;
                        const line = calcLineTotal(price, qty, disc);
                        return (
                          <tr key={`${it.id || idx}-${idx}`}>
                            <td style={{ padding: '7px 12px 7px 20px', fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                              {it.name || 'Artículo'}
                            </td>
                            <td className="pos-num" style={{ padding: '7px 12px', textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                              {qty}
                            </td>
                            <td className="pos-num" style={{ padding: '7px 12px', textAlign: 'right', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                              {currency}{price.toFixed(2)}
                            </td>
                            <td className="pos-num" style={{ padding: '7px 20px 7px 12px', textAlign: 'right', fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                              {currency}{line.toFixed(2)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Formulario de Registro de Abono */}
              {activeMaxPayable > 0 ? (
                <form
                  onSubmit={handleRegisterPayment}
                  style={{
                    padding: '14px 20px',
                    borderBottom: '1px solid var(--border-medium)',
                    background: 'var(--pos-surface)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <PlusCircle size={14} color="var(--accent-primary)" />
                      {paymentScope === 'all' ? 'Registrar abono a toda la cuenta (FIFO)' : `Registrar abono a factura #${selectedSale?.id}`}
                    </span>
                    <span className="pos-num" style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--pos-credit-text)' }}>
                      Pendiente: {currency}{activeMaxPayable.toFixed(2)}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 0.9fr) minmax(240px, 1.3fr)', gap: '8px', alignItems: 'end' }}>
                    <div>
                      <label className="pos-form-label">Monto ({currency})</label>
                      <div style={{ display: 'flex', gap: '4px' }}>
                        <input
                          type="text"
                          value={abonoAmount}
                          onChange={(e) => setAbonoAmount(e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.'))}
                          placeholder="0.00"
                          className="pos-input pos-num"
                          style={{ fontWeight: 700 }}
                        />
                        <button
                          type="button"
                          onClick={() => setAbonoAmount(activeMaxPayable.toFixed(2))}
                          className="btn btn-outline"
                          style={{ height: '33px', padding: '0 8px', fontSize: '0.73rem' }}
                        >
                          Total
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="pos-form-label">Método de pago</label>
                      <div className="pos-segment" style={{ gridTemplateColumns: '0.92fr 0.82fr 1.26fr' }}>
                        {(['Efectivo', 'Tarjeta', 'Transferencia'] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setAbonoMethod(m)}
                            className={`pos-segment-btn${abonoMethod === m ? ' is-active' : ''}`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px', alignItems: 'end' }}>
                    <div>
                      <label className="pos-form-label">Nota / Referencia</label>
                      <input
                        type="text"
                        value={abonoNote}
                        onChange={(e) => setAbonoNote(e.target.value)}
                        placeholder="Ej. Transferencia BHD, comprobante #..."
                        className="pos-input"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSaving}
                      className="btn btn-primary"
                      style={{ height: '33px', padding: '0 18px', whiteSpace: 'nowrap' }}
                    >
                      {isSaving ? 'Guardando...' : 'Registrar Pago'}
                    </button>
                  </div>

                  {lastReceipt && (
                    <div
                      style={{
                        padding: '9px 12px',
                        borderRadius: '6px',
                        background: 'var(--accent-success-light)',
                        border: '1px solid var(--accent-success)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '10px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--accent-success)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <CheckCircle2 size={15} />
                        Abono de {currency}{lastReceipt.payment.amount.toFixed(2)} registrado. Nuevo saldo: {currency}{lastReceipt.newBalance.toFixed(2)}
                      </span>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => printCreditPaymentReceipt(lastReceipt.sale, lastReceipt.payment, lastReceipt.newBalance, storeInfo)}
                        style={{ height: '28px', padding: '0 10px', fontSize: '0.75rem' }}
                      >
                        <Printer size={13} /> Imprimir Recibo
                      </button>
                    </div>
                  )}
                </form>
              ) : (
                <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-medium)', background: 'var(--accent-success-light)', color: 'var(--accent-success)', fontWeight: 700, fontSize: '0.84rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <CheckCircle2 size={16} /> Esta cuenta se encuentra totalmente saldada.
                </div>
              )}

              {/* Historial cronológico de abonos en la parte inferior */}
              <div style={{ background: 'var(--pos-surface)', flex: 1 }}>
                <div
                  style={{
                    padding: '9px 20px',
                    borderBottom: '1px solid var(--border-light)',
                    background: 'var(--pos-strip-bg)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px',
                  }}
                >
                  <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <Receipt size={13} /> Historial de Abonos ({visibleHistory.length})
                  </span>
                  {selectedSale && (
                    <div className="pos-segment" style={{ gridTemplateColumns: '1fr 1.15fr', minWidth: '285px', height: '28px' }}>
                      <button
                        type="button"
                        onClick={() => setHistoryFilter('all')}
                        className={`pos-segment-btn${historyFilter === 'all' ? ' is-active' : ''}`}
                      >
                        Todo el cliente
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryFilter('selected')}
                        className={`pos-segment-btn${historyFilter === 'selected' ? ' is-active' : ''}`}
                      >
                        Solo #{selectedSale.id}
                      </button>
                    </div>
                  )}
                </div>

                {visibleHistory.length === 0 ? (
                  <div style={{ padding: '24px 20px', textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                    Todavía no se han registrado abonos para esta selección.
                  </div>
                ) : (
                  <table className="pos-table">
                    <thead>
                      <tr>
                        <th style={{ paddingLeft: '20px' }}>Fecha</th>
                        <th>Factura</th>
                        <th>Método</th>
                        <th>Nota / Cajero</th>
                        <th style={{ textAlign: 'right' }}>Abono</th>
                        <th style={{ textAlign: 'right' }}>Saldo desp.</th>
                        <th style={{ width: '44px', paddingRight: '16px' }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleHistory.map(({ sale, payment, remainingAfter }) => (
                        <tr key={`${sale.id}-${payment.id}`}>
                          <td className="pos-num" style={{ padding: '8px 12px 8px 20px', fontSize: '0.78rem', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                            {payment.date} <span style={{ color: 'var(--text-muted)' }}>{payment.time}</span>
                          </td>
                          <td className="pos-num" style={{ padding: '8px 12px', fontSize: '0.78rem', fontWeight: 700, color: 'var(--pos-accent-text)' }}>
                            #{sale.id}
                          </td>
                          <td style={{ padding: '8px 12px', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            {payment.method}
                          </td>
                          <td style={{ padding: '8px 12px', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            {payment.note || (payment.isDownPayment ? 'Abono inicial' : 'Abono')}
                            {payment.receivedBy ? ` (${payment.receivedBy})` : ''}
                          </td>
                          <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontSize: '0.82rem', fontWeight: 700, color: 'var(--accent-success)' }}>
                            {currency}{payment.amount.toFixed(2)}
                          </td>
                          <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                            {currency}{remainingAfter.toFixed(2)}
                          </td>
                          <td style={{ padding: '8px 16px 8px 6px', textAlign: 'center' }}>
                            <button
                              type="button"
                              title="Reimprimir recibo"
                              onClick={() => printCreditPaymentReceipt(sale, payment, remainingAfter, storeInfo)}
                              style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', padding: '4px' }}
                            >
                              <Printer size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default CreditAccounts;
