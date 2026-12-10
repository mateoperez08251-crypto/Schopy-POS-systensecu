import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../context/AuthContext';
import {
  subscribeToMechanics,
  addMechanic,
  updateMechanic,
  deleteMechanic,
} from '../firebase/localMechanicsService';
import { subscribeToSales } from '../firebase/localSalesService';
import { logAuditEvent } from '../firebase/auditService';
import {
  Wrench,
  Plus,
  Edit,
  Trash2,
  Printer,
  Search,
  Wallet,
  X,
  Phone,
  CheckCircle2,
  Users,
  Clock,
} from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
} from 'recharts';
import PeriodCalendar from '../components/mechanics/PeriodCalendar';
import {
  DateRange,
  PeriodView,
  fromDayKey,
  getPeriodRange,
  getSaleDayKey,
  listDays,
  normalizeRange,
  toDayKey,
} from '../utils/dateRanges';
import { isCreditSale, roundMoney } from '../utils/creditHelpers';
import Toast from '../components/Toast';
import RadixSelect from '../components/ui/RadixSelect';

const VIEWS: { id: PeriodView; label: string }[] = [
  { id: 'day', label: 'Día' },
  { id: 'week', label: 'Semana' },
  { id: 'month', label: 'Mes' },
  { id: 'custom', label: 'Rango' },
];

const MAX_DAILY_BARS = 62;
const ALL_MECHANICS_ID = '__all__';

interface CommissionPayout {
  id: string;
  date: string;
  time: string;
  amount: number;
  method: 'Efectivo' | 'Transferencia' | 'Tarjeta';
  periodLabel: string;
  note?: string;
  paidBy?: string;
}

const formatDay = (day: string, options: Intl.DateTimeFormatOptions) =>
  fromDayKey(day).toLocaleDateString('es-DO', options);

const getPeriodLabel = (view: PeriodView, range: DateRange) => {
  if (view === 'day') return formatDay(range.from, { dateStyle: 'full' });
  if (view === 'month') return formatDay(range.from, { month: 'long', year: 'numeric' });
  const short: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };
  return `${formatDay(range.from, short)} — ${formatDay(range.to, short)}`;
};

const MechanicDashboard = () => {
  const { userData, companyId, currentUser } = useAuth();
  const currency = (userData as any)?.currency || '$';
  const effectiveCompanyId = userData?.companyId || companyId || 'local';

  const [mechanics, setMechanics] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [selectedMechanicId, setSelectedMechanicId] = useState<string>(ALL_MECHANICS_ID);
  const [alert, setAlert] = useState<{ message: string; type: 'success' | 'error' | 'warning' } | null>(null);

  const [view, setView] = useState<PeriodView>('week');
  const [anchorDay, setAnchorDay] = useState(() => toDayKey(new Date()));
  const [customRange, setCustomRange] = useState<DateRange>(() => getPeriodRange('week', toDayKey(new Date())));
  const [isPickingRangeEnd, setIsPickingRangeEnd] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });

  // Filtros de la tabla de servicios
  const [serviceSearch, setServiceSearch] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<'all' | 'cash' | 'credit'>('all');

  // Modal Crear / Editar mecánico
  const [isMechModalOpen, setIsMechModalOpen] = useState(false);
  const [editingMechanic, setEditingMechanic] = useState<any | null>(null);
  const [mechName, setMechName] = useState('');
  const [mechCommission, setMechCommission] = useState('10');
  const [mechPhone, setMechPhone] = useState('');
  const [mechSpecialty, setMechSpecialty] = useState('');
  const [mechStatus, setMechStatus] = useState<'Activo' | 'Inactivo'>('Activo');
  const [isSavingMech, setIsSavingMech] = useState(false);

  // Modal Liquidar comisión
  const [isPayoutModalOpen, setIsPayoutModalOpen] = useState(false);
  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutMethod, setPayoutMethod] = useState<'Efectivo' | 'Transferencia' | 'Tarjeta'>('Efectivo');
  const [payoutNote, setPayoutNote] = useState('');
  const [isSavingPayout, setIsSavingPayout] = useState(false);

  useEffect(() => {
    if (!effectiveCompanyId) return;
    const unsubMechanics = subscribeToMechanics(effectiveCompanyId, (data) => {
      const sorted = [...data].sort((a, b) =>
        String(a?.name || '').localeCompare(String(b?.name || ''), 'es', { sensitivity: 'base' })
      );
      setMechanics(sorted);
      setSelectedMechanicId((current) => {
        if (current === ALL_MECHANICS_ID) return ALL_MECHANICS_ID;
        if (sorted.some((m) => m.id === current)) return current;
        return sorted.length > 0 ? ALL_MECHANICS_ID : '';
      });
    });

    const unsubSales = subscribeToSales(effectiveCompanyId, (data) => {
      setSales(data);
    });

    return () => {
      unsubMechanics();
      unsubSales();
    };
  }, [effectiveCompanyId]);

  const mechanicsById = useMemo(() => {
    const map = new Map<string, any>();
    mechanics.forEach((m) => map.set(m.id, m));
    return map;
  }, [mechanics]);

  const isAllMode = selectedMechanicId === ALL_MECHANICS_ID;
  const selectedMechanic = isAllMode ? null : mechanicsById.get(selectedMechanicId) || null;
  const range = view === 'custom' ? customRange : getPeriodRange(view, anchorDay);
  const periodLabel = getPeriodLabel(view, range);

  const getSaleCommission = (sale: any): number => {
    const mech = mechanicsById.get(sale.mechanicId);
    const rate = (Number(mech?.commissionRate) || 0) / 100;
    return roundMoney((Number(sale.total) || 0) * rate);
  };

  // Ventas válidas con mecánico asignado
  const relevantSales = useMemo(() => {
    return sales.filter((s) => {
      if (s.status === 'returned' || !s.mechanicId) return false;
      if (isAllMode) return mechanicsById.has(s.mechanicId);
      return s.mechanicId === selectedMechanicId;
    });
  }, [sales, isAllMode, selectedMechanicId, mechanicsById]);

  const servicesPerDay = useMemo(() => {
    const counts: Record<string, number> = {};
    relevantSales.forEach((sale) => {
      const day = getSaleDayKey(sale);
      if (day) counts[day] = (counts[day] || 0) + 1;
    });
    return counts;
  }, [relevantSales]);

  const periodSales = useMemo(() => {
    return relevantSales
      .filter((sale) => {
        const day = getSaleDayKey(sale);
        return day >= range.from && day <= range.to;
      })
      .sort((a, b) => (b.createdAt || b.date || '').localeCompare(a.createdAt || a.date || ''));
  }, [relevantSales, range.from, range.to]);

  // Ranking por mecánico en el periodo actual
  const mechanicRanking = useMemo(() => {
    return mechanics.map((m) => {
      const mSales = sales.filter((s) => {
        if (s.status === 'returned' || s.mechanicId !== m.id) return false;
        const day = getSaleDayKey(s);
        return day >= range.from && day <= range.to;
      });
      const billed = roundMoney(mSales.reduce((acc, s) => acc + (Number(s.total) || 0), 0));
      const rate = (Number(m.commissionRate) || 0) / 100;
      const commission = roundMoney(billed * rate);
      const payouts: CommissionPayout[] = Array.isArray(m.commissionPayouts) ? m.commissionPayouts : [];
      const paidInPeriod = roundMoney(
        payouts
          .filter((p) => p.date >= range.from && p.date <= range.to)
          .reduce((acc, p) => acc + (Number(p.amount) || 0), 0)
      );
      return {
        mechanic: m,
        services: mSales.length,
        billed,
        commission,
        paidInPeriod,
        pendingCommission: Math.max(0, roundMoney(commission - paidInPeriod)),
      };
    }).sort((a, b) => b.billed - a.billed || b.services - a.services);
  }, [mechanics, sales, range.from, range.to]);

  const totalVentas = useMemo(
    () => roundMoney(periodSales.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0)),
    [periodSales]
  );

  const totalComisiones = useMemo(
    () => roundMoney(periodSales.reduce((sum, sale) => sum + getSaleCommission(sale), 0)),
    [periodSales, mechanicsById]
  );

  const totalServicios = periodSales.length;
  const averageTicket = totalServicios > 0 ? roundMoney(totalVentas / totalServicios) : 0;

  const selectedPayouts: CommissionPayout[] = useMemo(() => {
    if (!selectedMechanic || !Array.isArray(selectedMechanic.commissionPayouts)) return [];
    return [...selectedMechanic.commissionPayouts].sort((a, b) =>
      `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`)
    );
  }, [selectedMechanic]);

  const paidInCurrentPeriod = useMemo(() => {
    if (isAllMode) {
      return roundMoney(mechanicRanking.reduce((acc, r) => acc + r.paidInPeriod, 0));
    }
    return roundMoney(
      selectedPayouts
        .filter((p) => p.date >= range.from && p.date <= range.to)
        .reduce((acc, p) => acc + (Number(p.amount) || 0), 0)
    );
  }, [isAllMode, mechanicRanking, selectedPayouts, range.from, range.to]);

  const pendingCommissionToPay = Math.max(0, roundMoney(totalComisiones - paidInCurrentPeriod));

  // Ventas filtradas en la tabla inferior
  const filteredPeriodSales = useMemo(() => {
    const q = serviceSearch.trim().toLowerCase();
    return periodSales.filter((sale) => {
      if (paymentFilter === 'credit' && !isCreditSale(sale)) return false;
      if (paymentFilter === 'cash' && isCreditSale(sale)) return false;
      if (!q) return true;
      const mechNameVal = mechanicsById.get(sale.mechanicId)?.name || '';
      return [sale.id, sale.client, sale.vehiclePlate, sale.note, mechNameVal].some((field) =>
        String(field || '').toLowerCase().includes(q)
      );
    });
  }, [periodSales, serviceSearch, paymentFilter, mechanicsById]);

  // Datos para el gráfico
  const chartData = useMemo(() => {
    const buckets = new Map<string, { name: string; ventas: number; comisiones: number }>();
    const days = listDays(range);
    const addBucket = (key: string, name: string) => buckets.set(key, { name, ventas: 0, comisiones: 0 });
    let getKey: (sale: any) => string;

    if (view === 'day') {
      const getHour = (sale: any) => (sale.createdAt ? new Date(sale.createdAt).getHours() : NaN);
      const hours = periodSales.map(getHour).filter((h) => !isNaN(h));
      const firstHour = Math.min(8, ...hours);
      const lastHour = Math.max(18, ...hours);
      for (let hour = firstHour; hour <= lastHour; hour++) addBucket(String(hour), `${hour}:00`);
      getKey = (sale) => String(getHour(sale));
    } else if (days.length > MAX_DAILY_BARS) {
      days.forEach((day) => {
        const key = day.slice(0, 7);
        if (!buckets.has(key)) addBucket(key, formatDay(day, { month: 'short', year: '2-digit' }));
      });
      getKey = (sale) => getSaleDayKey(sale).slice(0, 7);
    } else {
      days.forEach((day) =>
        addBucket(
          day,
          formatDay(day, view === 'week' ? { weekday: 'short', day: 'numeric' } : { day: 'numeric', month: 'short' })
        )
      );
      getKey = (sale) => getSaleDayKey(sale);
    }

    periodSales.forEach((sale) => {
      const bucket = buckets.get(getKey(sale));
      if (bucket) {
        bucket.ventas += Number(sale.total) || 0;
        bucket.comisiones += getSaleCommission(sale);
      }
    });

    return Array.from(buckets.values()).map((bucket) => ({
      ...bucket,
      ventas: roundMoney(bucket.ventas),
      comisiones: roundMoney(bucket.comisiones),
    }));
  }, [periodSales, view, range.from, range.to, mechanicsById]);

  const showMonthOf = (day: string) => {
    const date = fromDayKey(day);
    setCalendarMonth({ year: date.getFullYear(), month: date.getMonth() });
  };

  const handleViewChange = (nextView: PeriodView) => {
    if (nextView === 'custom') setCustomRange(range);
    setIsPickingRangeEnd(false);
    setView(nextView);
  };

  const handleDayClick = (day: string) => {
    if (view !== 'custom') {
      setAnchorDay(day);
      showMonthOf(day);
      return;
    }
    setCustomRange(isPickingRangeEnd ? normalizeRange(customRange.from, day) : { from: day, to: day });
    setIsPickingRangeEnd(!isPickingRangeEnd);
  };

  const handleMonthChange = (delta: number) => {
    const first = new Date(calendarMonth.year, calendarMonth.month + delta, 1);
    setCalendarMonth({ year: first.getFullYear(), month: first.getMonth() });
    if (view === 'month') setAnchorDay(toDayKey(first));
  };

  const handleToday = () => {
    const today = toDayKey(new Date());
    showMonthOf(today);
    if (view === 'custom') {
      setCustomRange({ from: today, to: today });
      setIsPickingRangeEnd(false);
    } else {
      setAnchorDay(today);
    }
  };

  const handleRangeInput = (field: keyof DateRange, value: string) => {
    if (!value) return;
    const next = { ...customRange, [field]: value };
    setCustomRange(normalizeRange(next.from, next.to));
    setIsPickingRangeEnd(false);
    showMonthOf(value);
  };

  const openMechanicModal = (mech: any | null = null) => {
    setEditingMechanic(mech);
    setMechName(mech?.name || '');
    setMechCommission(mech?.commissionRate !== undefined ? String(mech.commissionRate) : '10');
    setMechPhone(mech?.phone || '');
    setMechSpecialty(mech?.specialty || '');
    setMechStatus(mech?.status === 'Inactivo' ? 'Inactivo' : 'Activo');
    setIsMechModalOpen(true);
  };

  const handleSaveMechanic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mechName.trim() || isSavingMech) return;
    const rate = Math.max(0, Math.min(100, parseFloat(mechCommission) || 0));
    setIsSavingMech(true);
    try {
      const payload = {
        name: mechName.trim(),
        commissionRate: rate,
        phone: mechPhone.trim(),
        specialty: mechSpecialty.trim(),
        status: mechStatus,
      };
      if (editingMechanic?.id) {
        await updateMechanic(editingMechanic.id, payload);
        setAlert({ message: `Mecánico "${payload.name}" actualizado.`, type: 'success' });
      } else {
        const newId = await addMechanic(effectiveCompanyId, payload);
        setSelectedMechanicId(newId);
        setAlert({ message: `Mecánico "${payload.name}" registrado.`, type: 'success' });
      }
      setIsMechModalOpen(false);
      setEditingMechanic(null);
    } catch (err: any) {
      setAlert({ message: err?.message || 'No se pudo guardar el mecánico.', type: 'error' });
    } finally {
      setIsSavingMech(false);
    }
  };

  const handleDeleteMechanic = async (mech: any) => {
    if (!mech?.id) return;
    if (!window.confirm(`¿Eliminar al mecánico "${mech.name}"? Sus ventas históricas se conservarán.`)) return;
    try {
      await deleteMechanic(mech.id);
      if (selectedMechanicId === mech.id) setSelectedMechanicId(ALL_MECHANICS_ID);
      setAlert({ message: `Mecánico "${mech.name}" eliminado.`, type: 'success' });
    } catch (err: any) {
      setAlert({ message: err?.message || 'No se pudo eliminar el mecánico.', type: 'error' });
    }
  };

  const openPayoutModal = () => {
    if (!selectedMechanic) return;
    setPayoutAmount((pendingCommissionToPay > 0 ? pendingCommissionToPay : totalComisiones).toFixed(2));
    setPayoutMethod('Efectivo');
    setPayoutNote('');
    setIsPayoutModalOpen(true);
  };

  const handleSavePayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMechanic || isSavingPayout) return;
    const amt = roundMoney(parseFloat(payoutAmount));
    if (!Number.isFinite(amt) || amt <= 0) {
      setAlert({ message: 'Ingresa un monto de liquidación mayor a 0.', type: 'error' });
      return;
    }

    const now = new Date();
    const newPayout: CommissionPayout = {
      id: `LIQ-${Date.now()}`,
      date: toDayKey(now),
      time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      amount: amt,
      method: payoutMethod,
      periodLabel,
      note: payoutNote.trim(),
      paidBy: currentUser?.name || userData?.name || 'Administración',
    };

    const nextPayouts = [newPayout, ...selectedPayouts];
    setIsSavingPayout(true);
    try {
      await updateMechanic(selectedMechanic.id, { commissionPayouts: nextPayouts });
      logAuditEvent(
        effectiveCompanyId,
        currentUser?.uid || currentUser?.id || 'local',
        currentUser?.name || userData?.name || 'Admin',
        'Liquidación de Comisión',
        `Pago de ${currency}${amt.toFixed(2)} (${payoutMethod}) al mecánico ${selectedMechanic.name} (${periodLabel}).`,
        'info'
      );
      setIsPayoutModalOpen(false);
      setAlert({ message: `Liquidación de ${currency}${amt.toFixed(2)} registrada para ${selectedMechanic.name}.`, type: 'success' });
      printPayoutReceipt(selectedMechanic, newPayout);
    } catch (err: any) {
      setAlert({ message: err?.message || 'No se pudo registrar la liquidación.', type: 'error' });
    } finally {
      setIsSavingPayout(false);
    }
  };

  const printPayoutReceipt = (mech: any, payout: CommissionPayout) => {
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);
    const docPrint = iframe.contentWindow?.document;
    if (!docPrint) {
      document.body.removeChild(iframe);
      return;
    }
    const companyName = userData?.companyName || 'Mi Negocio';
    docPrint.write(`
      <!DOCTYPE html><html><head><title>Liquidación ${payout.id}</title>
      <style>@page{margin:0;size:80mm auto;}body{font-family:'Courier New',monospace;width:72mm;margin:0 auto;padding:10px 4mm;font-size:12px;color:#000;line-height:1.3}.c{text-align:center}.b{font-weight:bold}.r{display:flex;justify-content:space-between;margin-bottom:4px}.l{border-top:1px dashed #000;margin:8px 0}.box{border:1px solid #000;padding:4px;text-align:center;font-weight:bold;margin:8px 0}</style>
      </head><body>
        <div class="c b" style="font-size:15px">${companyName}</div>
        <div class="box">COMPROBANTE DE COMISIÓN</div>
        <div class="r"><span>Ref:</span><span>${payout.id}</span></div>
        <div class="r"><span>Fecha:</span><span>${payout.date} ${payout.time}</span></div>
        <div class="r"><span>Mecánico:</span><span class="b">${mech.name}</span></div>
        <div class="r"><span>Periodo:</span><span>${payout.periodLabel}</span></div>
        <div class="l"></div>
        <div class="r b" style="font-size:14px"><span>MONTO PAGADO:</span><span>${currency}${payout.amount.toFixed(2)}</span></div>
        <div class="r"><span>Método:</span><span>${payout.method}</span></div>
        ${payout.note ? `<div style="margin-top:6px;font-size:11px">Nota: ${payout.note}</div>` : ''}
        <div class="l"></div>
        <div class="c" style="margin-top:22px;font-size:11px"><div>__________________________</div><div>Firma del Mecánico</div></div>
      </body></html>
    `);
    docPrint.close();
    const win = iframe.contentWindow;
    if (win) setTimeout(() => { win.focus(); win.print(); }, 80);
    setTimeout(() => { if (document.body.contains(iframe)) document.body.removeChild(iframe); }, 5000);
  };

  const handlePrintReport = () => {
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);
    const docPrint = iframe.contentWindow?.document;
    if (!docPrint) {
      document.body.removeChild(iframe);
      return;
    }
    const companyName = userData?.companyName || 'Mi Negocio';
    const titleName = isAllMode ? 'Todos los Mecánicos' : `${selectedMechanic?.name || ''} (${selectedMechanic?.commissionRate || 0}%)`;
    const rowsHtml = filteredPeriodSales
      .map(
        (sale) => `
          <tr>
            <td style="padding:4px 0;font-size:11px">${getSaleDayKey(sale)}</td>
            <td style="padding:4px 4px;font-size:11px">#${sale.id}</td>
            <td style="padding:4px 4px;font-size:11px">${sale.client || 'Público General'}</td>
            <td style="padding:4px 0;text-align:right;font-size:11px">${currency}${(Number(sale.total) || 0).toFixed(2)}</td>
            <td style="padding:4px 0;text-align:right;font-size:11px;font-weight:bold">${currency}${getSaleCommission(sale).toFixed(2)}</td>
          </tr>`
      )
      .join('');

    docPrint.write(`
      <!DOCTYPE html><html><head><title>Reporte Mecánicos</title>
      <style>body{font-family:Arial,sans-serif;padding:24px;color:#111;font-size:12px}h2{margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:14px}th{text-align:left;border-bottom:2px solid #111;padding:6px 4px;font-size:11px}td{border-bottom:1px solid #ddd;padding:6px 4px}.summary{display:flex;gap:24px;margin:14px 0;padding:10px 0;border-top:1px solid #ccc;border-bottom:1px solid #ccc}</style>
      </head><body>
        <h2>${companyName} — Reporte de Mecánicos</h2>
        <div><strong>Mecánico:</strong> ${titleName} | <strong>Periodo:</strong> ${periodLabel}</div>
        <div class="summary">
          <div><strong>Servicios:</strong> ${totalServicios}</div>
          <div><strong>Total Facturado:</strong> ${currency}${totalVentas.toFixed(2)}</div>
          <div><strong>Comisión Generada:</strong> ${currency}${totalComisiones.toFixed(2)}</div>
          <div><strong>Pendiente de Pago:</strong> ${currency}${pendingCommissionToPay.toFixed(2)}</div>
        </div>
        <table>
          <thead><tr><th>Fecha</th><th>Ticket</th><th>Cliente</th><th style="text-align:right">Total</th><th style="text-align:right">Comisión</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="5">Sin servicios en este periodo.</td></tr>'}</tbody>
        </table>
      </body></html>
    `);
    docPrint.close();
    const win = iframe.contentWindow;
    if (win) setTimeout(() => { win.focus(); win.print(); }, 80);
    setTimeout(() => { if (document.body.contains(iframe)) document.body.removeChild(iframe); }, 5000);
  };

  const numStyle: React.CSSProperties = { fontVariantNumeric: 'tabular-nums' };
  const inputStyle: React.CSSProperties = {
    width: '100%',
    height: '33px',
    padding: '0 10px',
    borderRadius: '6px',
    border: '1px solid var(--border-medium)',
    background: 'var(--bg-app)',
    color: 'var(--text-primary)',
    fontSize: '0.83rem',
    outline: 'none',
  };

  return (
    <div className="mech-root" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg-card)', position: 'relative' }}>
      {alert && (
        <div style={{ position: 'absolute', top: '14px', left: '50%', transform: 'translateX(-50%)', zIndex: 10000 }}>
          <Toast message={alert.message} type={alert.type} onClose={() => setAlert(null)} />
        </div>
      )}

      {/* Barra operativa superior al ras (sin tarjetas flotantes) */}
      <div
        style={{
          padding: '8px 18px',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--bg-app)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <div style={{ width: '235px' }}>
            <RadixSelect
              value={selectedMechanicId || ALL_MECHANICS_ID}
              onValueChange={(v) => setSelectedMechanicId(v)}
              ariaLabel="Seleccionar mecánico"
              style={{ fontWeight: 700, background: 'var(--bg-card)' }}
              options={[
                { value: ALL_MECHANICS_ID, label: `Todos los mecánicos (${mechanics.length})` },
                ...mechanics.map((m) => ({
                  value: String(m.id),
                  label: `${m.name} (${m.commissionRate || 0}%)`,
                })),
              ]}
            />
          </div>

          <div
            role="group"
            aria-label="Periodo"
            style={{
              display: 'inline-grid',
              gridTemplateColumns: 'repeat(4, auto)',
              border: '1px solid var(--border-medium)',
              borderRadius: '6px',
              overflow: 'hidden',
              background: 'var(--bg-card)',
            }}
          >
            {VIEWS.map((option, idx) => (
              <button
                key={option.id}
                type="button"
                onClick={() => handleViewChange(option.id)}
                aria-pressed={view === option.id}
                style={{
                  padding: '6px 12px',
                  border: 'none',
                  borderLeft: idx > 0 ? '1px solid var(--border-medium)' : 'none',
                  cursor: 'pointer',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  background: view === option.id ? 'var(--accent-primary)' : 'transparent',
                  color: view === option.id ? '#FFFFFF' : 'var(--text-primary)',
                }}
              >
                {option.label}
              </button>
            ))}
          </div>

          <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'capitalize' }}>
            {periodLabel}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' }}>
          {selectedMechanic && (
            <>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => openMechanicModal(selectedMechanic)}
                style={{ height: '32px', padding: '0 11px', fontSize: '0.78rem', fontWeight: 700 }}
              >
                <Edit size={13} /> Editar
              </button>
              <button
                type="button"
                className="btn btn-outline"
                onClick={openPayoutModal}
                style={{
                  height: '32px',
                  padding: '0 11px',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  borderColor: 'var(--accent-success)',
                  color: 'var(--accent-success)',
                }}
              >
                <Wallet size={13} /> Liquidar Comisión
              </button>
            </>
          )}
          <button
            type="button"
            className="btn btn-outline"
            onClick={handlePrintReport}
            style={{ height: '32px', padding: '0 11px', fontSize: '0.78rem', fontWeight: 700 }}
          >
            <Printer size={13} /> Imprimir
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openMechanicModal(null)}
            style={{ height: '32px', padding: '0 12px', fontSize: '0.78rem', fontWeight: 700 }}
          >
            <Plus size={14} /> Nuevo Mecánico
          </button>
        </div>
      </div>

      {/* Área principal continua de 2 columnas separadas por una sola línea vertical de 1px */}
      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: '300px minmax(0, 1fr)' }}>
        {/* Columna izquierda: Calendario + Rango + Ranking del equipo */}
        <aside
          style={{
            borderRight: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            overflowY: 'auto',
          }}
        >
          <div style={{ borderBottom: '1px solid var(--border-medium)', background: 'var(--bg-card)' }}>
            <PeriodCalendar
              year={calendarMonth.year}
              month={calendarMonth.month}
              range={range}
              daysWithSales={servicesPerDay}
              onDayClick={handleDayClick}
              onMonthChange={handleMonthChange}
              onToday={handleToday}
            />
          </div>

          {view === 'custom' && (
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-medium)', background: 'var(--bg-card)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Desde</label>
                <input type="date" value={customRange.from} onChange={(e) => handleRangeInput('from', e.target.value)} style={{ ...inputStyle, ...numStyle }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Hasta</label>
                <input type="date" value={customRange.to} onChange={(e) => handleRangeInput('to', e.target.value)} style={{ ...inputStyle, ...numStyle }} />
              </div>
              <p style={{ gridColumn: '1 / -1', margin: 0, fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                {isPickingRangeEnd ? 'Marca la fecha final en el calendario.' : 'Selecciona el inicio y fin del periodo.'}
              </p>
            </div>
          )}

          {/* Equipo / Ranking del periodo */}
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
            <div style={{ padding: '9px 16px', borderBottom: '1px solid var(--border-light)', fontSize: '0.74rem', fontWeight: 800, color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Users size={13} /> Equipo ({mechanics.length})
              </span>
              {!isAllMode && mechanics.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedMechanicId(ALL_MECHANICS_ID)}
                  style={{ border: 'none', background: 'transparent', color: 'var(--accent-primary)', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                >
                  Ver todos
                </button>
              )}
            </div>

            {mechanics.length === 0 ? (
              <div style={{ padding: '20px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                <p style={{ margin: '0 0 10px 0' }}>Aún no hay mecánicos registrados.</p>
                <button type="button" className="btn btn-primary" onClick={() => openMechanicModal(null)} style={{ fontSize: '0.78rem', padding: '7px 12px' }}>
                  <Plus size={14} /> Registrar mecánico
                </button>
              </div>
            ) : (
              mechanicRanking.map((row) => {
                const isSelected = selectedMechanicId === row.mechanic.id;
                return (
                  <div
                    key={row.mechanic.id}
                    onClick={() => setSelectedMechanicId(row.mechanic.id)}
                    style={{
                      padding: '10px 16px',
                      borderBottom: '1px solid var(--border-light)',
                      background: isSelected ? 'var(--accent-primary-light)' : 'transparent',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '3px',
                    }}
                  >
                    <div className="flex-between">
                      <span style={{ fontWeight: 700, fontSize: '0.84rem', color: isSelected ? 'var(--accent-primary)' : 'var(--text-primary)' }}>
                        {row.mechanic.name}
                      </span>
                      <span style={{ ...numStyle, fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                        {row.mechanic.commissionRate || 0}%
                      </span>
                    </div>
                    <div className="flex-between" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                      <span>{row.services} {row.services === 1 ? 'servicio' : 'servicios'}</span>
                      <span style={{ ...numStyle, fontWeight: 700, color: 'var(--accent-success)' }}>
                        Com: {currency}{row.commission.toFixed(2)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* Columna derecha: KPIs al ras + Gráfico + Tabla de servicios + Liquidaciones */}
        <main style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflowY: 'auto', background: 'var(--bg-card)' }}>
          {/* 4 KPIs unidos separados solo por líneas finas */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', borderBottom: '1px solid var(--border-medium)', background: 'var(--bg-card)', flexShrink: 0 }}>
            <div style={{ padding: '14px 18px', borderRight: '1px solid var(--border-light)' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Total facturado</div>
              <div style={{ ...numStyle, fontSize: '1.35rem', fontWeight: 800, color: 'var(--accent-primary)', marginTop: '3px' }}>
                {currency}{totalVentas.toFixed(2)}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                {isAllMode ? 'Taller completo' : selectedMechanic?.name || 'Sin seleccionar'}
              </div>
            </div>

            <div style={{ padding: '14px 18px', borderRight: '1px solid var(--border-light)' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                Comisión {selectedMechanic ? `(${selectedMechanic.commissionRate || 0}%)` : 'total'}
              </div>
              <div style={{ ...numStyle, fontSize: '1.35rem', fontWeight: 800, color: 'var(--accent-success)', marginTop: '3px' }}>
                {currency}{totalComisiones.toFixed(2)}
              </div>
              <div style={{ ...numStyle, fontSize: '0.72rem', color: pendingCommissionToPay > 0 ? 'var(--accent-warning)' : 'var(--text-muted)', fontWeight: pendingCommissionToPay > 0 ? 700 : 500, marginTop: '2px' }}>
                Pendiente: {currency}{pendingCommissionToPay.toFixed(2)}
              </div>
            </div>

            <div style={{ padding: '14px 18px', borderRight: '1px solid var(--border-light)' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Servicios realizados</div>
              <div style={{ ...numStyle, fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '3px' }}>
                {totalServicios}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                En el periodo elegido
              </div>
            </div>

            <div style={{ padding: '14px 18px' }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Ticket promedio</div>
              <div style={{ ...numStyle, fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '3px' }}>
                {currency}{averageTicket.toFixed(2)}
              </div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                {selectedMechanic?.specialty || 'Por servicio'}
              </div>
            </div>
          </div>

          {/* Gráfico de rendimiento Pantone (Classic Blue + Emerald Pine) */}
          <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--border-medium)' }}>
            <div className="flex-between" style={{ marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
              <h3 style={{ fontSize: '0.92rem', fontWeight: 800, margin: 0, color: 'var(--text-primary)' }}>
                Rendimiento — {isAllMode ? 'Todos los mecánicos' : selectedMechanic?.name || 'Sin mecánico'}
              </h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: 'var(--accent-primary)' }} /> Ventas
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: 'var(--accent-success)' }} /> Comisiones
                </span>
              </div>
            </div>
            <div style={{ height: '215px', width: '100%' }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-light)" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <RechartsTooltip
                    cursor={{ fill: 'var(--bg-app)' }}
                    contentStyle={{ background: 'var(--bg-card)', border: '1px solid var(--border-medium)', borderRadius: '6px', color: 'var(--text-primary)', fontSize: '0.82rem' }}
                    formatter={(value: any) => `${currency}${Number(value).toFixed(2)}`}
                  />
                  <Bar dataKey="ventas" name="Ventas" fill="var(--accent-primary)" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="comisiones" name="Comisiones" fill="var(--accent-success)" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Servicios del Periodo con búsqueda y filtro */}
          <div style={{ borderBottom: selectedMechanic ? '1px solid var(--border-medium)' : 'none', flex: 1 }}>
            <div
              style={{
                padding: '9px 20px',
                borderBottom: '1px solid var(--border-light)',
                background: 'var(--bg-app)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ fontSize: '0.82rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                Servicios del periodo ({filteredPeriodSales.length})
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', width: '230px' }}>
                  <Search size={13} style={{ position: 'absolute', left: '9px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    type="text"
                    placeholder="Buscar ticket, cliente o placa..."
                    value={serviceSearch}
                    onChange={(e) => setServiceSearch(e.target.value)}
                    style={{ ...inputStyle, height: '29px', paddingLeft: '28px', fontSize: '0.78rem', background: 'var(--bg-card)' }}
                  />
                </div>
                <select
                  value={paymentFilter}
                  onChange={(e) => setPaymentFilter(e.target.value as any)}
                  style={{ ...inputStyle, width: '126px', height: '29px', fontSize: '0.78rem', background: 'var(--bg-card)' }}
                >
                  <option value="all">Todos</option>
                  <option value="cash">Contado</option>
                  <option value="credit">Crédito</option>
                </select>
              </div>
            </div>

            {filteredPeriodSales.length === 0 ? (
              <div style={{ padding: '28px 20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                No hay servicios registrados con los filtros actuales en este periodo.
              </div>
            ) : (
              <div style={{ maxHeight: '280px', overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
                  <thead style={{ position: 'sticky', top: 0, background: 'var(--bg-card)', zIndex: 5 }}>
                    <tr style={{ borderBottom: '1px solid var(--border-medium)', fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
                      <th style={{ padding: '8px 20px' }}>Fecha</th>
                      <th style={{ padding: '8px 10px' }}>Ticket</th>
                      {isAllMode && <th style={{ padding: '8px 10px' }}>Mecánico</th>}
                      <th style={{ padding: '8px 10px' }}>Cliente / Vehículo</th>
                      <th style={{ padding: '8px 10px' }}>Condición</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Total</th>
                      <th style={{ padding: '8px 20px 8px 10px', textAlign: 'right' }}>Comisión</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPeriodSales.map((sale) => {
                      const credit = isCreditSale(sale);
                      const mechObj = mechanicsById.get(sale.mechanicId);
                      return (
                        <tr key={sale.docId || sale.id} style={{ borderBottom: '1px solid var(--border-light)' }}>
                          <td style={{ ...numStyle, padding: '8px 20px', whiteSpace: 'nowrap', color: 'var(--text-secondary)' }}>
                            {formatDay(getSaleDayKey(sale), { day: 'numeric', month: 'short', year: 'numeric' })} {sale.time}
                          </td>
                          <td style={{ ...numStyle, padding: '8px 10px', fontWeight: 700 }}>#{sale.id}</td>
                          {isAllMode && (
                            <td style={{ padding: '8px 10px', fontWeight: 600 }}>{mechObj?.name || '—'}</td>
                          )}
                          <td style={{ padding: '8px 10px' }}>
                            <div style={{ fontWeight: 600 }}>{sale.client || 'Público General'}</div>
                            {sale.vehiclePlate && (
                              <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{sale.vehiclePlate}</div>
                            )}
                          </td>
                          <td style={{ padding: '8px 10px' }}>
                            <span
                              style={{
                                fontSize: '0.7rem',
                                fontWeight: 700,
                                padding: '2px 7px',
                                borderRadius: '4px',
                                background: credit ? 'rgba(194, 109, 31, 0.14)' : 'var(--accent-primary-light)',
                                color: credit ? 'var(--accent-warning)' : 'var(--accent-primary)',
                              }}
                            >
                              {credit ? 'Crédito' : sale.paymentMethod || 'Contado'}
                            </span>
                          </td>
                          <td style={{ ...numStyle, padding: '8px 10px', textAlign: 'right', fontWeight: 600 }}>
                            {currency}{(Number(sale.total) || 0).toFixed(2)}
                          </td>
                          <td style={{ ...numStyle, padding: '8px 20px 8px 10px', textAlign: 'right', fontWeight: 800, color: 'var(--accent-success)' }}>
                            {currency}{getSaleCommission(sale).toFixed(2)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Historial de Liquidaciones del mecánico seleccionado */}
          {selectedMechanic && (
            <div>
              <div style={{ padding: '9px 20px', borderBottom: '1px solid var(--border-light)', background: 'var(--bg-app)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Clock size={14} color="var(--accent-primary)" /> Historial de Liquidaciones ({selectedPayouts.length})
                </span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  {selectedMechanic.phone && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <Phone size={12} /> {selectedMechanic.phone}
                    </span>
                  )}
                </span>
              </div>

              {selectedPayouts.length === 0 ? (
                <div style={{ padding: '14px 20px', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Aún no se han registrado pagos de comisión a este mecánico.
                </div>
              ) : (
                <div style={{ maxHeight: '170px', overflowY: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                    <tbody>
                      {selectedPayouts.map((pay) => (
                        <tr key={pay.id} style={{ borderBottom: '1px solid var(--border-light)' }}>
                          <td style={{ ...numStyle, padding: '8px 20px', whiteSpace: 'nowrap' }}>{pay.date} {pay.time}</td>
                          <td style={{ padding: '8px 10px', color: 'var(--text-secondary)' }}>{pay.periodLabel}</td>
                          <td style={{ padding: '8px 10px', color: 'var(--text-secondary)' }}>{pay.method}{pay.note ? ` — ${pay.note}` : ''}</td>
                          <td style={{ ...numStyle, padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: 'var(--accent-success)' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <CheckCircle2 size={12} /> {currency}{Number(pay.amount).toFixed(2)}
                            </span>
                          </td>
                          <td style={{ padding: '8px 20px 8px 10px', textAlign: 'right', width: '54px' }}>
                            <button
                              type="button"
                              className="btn btn-outline"
                              onClick={() => printPayoutReceipt(selectedMechanic, pay)}
                              style={{ padding: '4px 7px' }}
                              title="Reimprimir comprobante"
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
          )}
        </main>
      </div>

      {/* Modal Crear / Editar Mecánico */}
      {isMechModalOpen && createPortal(
        <div
          className="checkout-modal-overlay"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 19, 26, 0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99995, padding: '16px' }}
          onClick={() => !isSavingMech && setIsMechModalOpen(false)}
        >
          <div
            style={{ width: '100%', maxWidth: '460px', background: 'var(--bg-card)', border: '1px solid var(--border-medium)', borderRadius: '10px', overflow: 'hidden', boxShadow: 'var(--shadow-lg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-app)' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Wrench size={17} color="var(--accent-primary)" />
                {editingMechanic ? 'Editar Mecánico' : 'Nuevo Mecánico'}
              </h3>
              <button type="button" className="btn btn-outline" onClick={() => setIsMechModalOpen(false)} style={{ padding: '5px' }}>
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSaveMechanic}>
              <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Nombre completo</label>
                  <input type="text" required value={mechName} onChange={(e) => setMechName(e.target.value)} placeholder="Ej. Carlos Méndez" style={inputStyle} />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Comisión (%)</label>
                    <input type="number" min="0" max="100" step="0.5" required value={mechCommission} onChange={(e) => setMechCommission(e.target.value)} style={{ ...inputStyle, ...numStyle }} />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Teléfono</label>
                    <input type="text" value={mechPhone} onChange={(e) => setMechPhone(e.target.value)} placeholder="809-000-0000" style={{ ...inputStyle, ...numStyle }} />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 0.7fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Especialidad</label>
                    <input type="text" value={mechSpecialty} onChange={(e) => setMechSpecialty(e.target.value)} placeholder="Ej. Frenos, Motor, Tren delantero" style={inputStyle} />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Estado</label>
                    <select value={mechStatus} onChange={(e) => setMechStatus(e.target.value as any)} style={inputStyle}>
                      <option value="Activo">Activo</option>
                      <option value="Inactivo">Inactivo</option>
                    </select>
                  </div>
                </div>
              </div>

              <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--bg-app)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <div>
                  {editingMechanic && userData?.role === 'admin' && (
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => {
                        setIsMechModalOpen(false);
                        void handleDeleteMechanic(editingMechanic);
                      }}
                      style={{ color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)', padding: '7px 11px', fontSize: '0.78rem' }}
                    >
                      <Trash2 size={14} /> Eliminar
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button type="button" className="btn btn-outline" onClick={() => setIsMechModalOpen(false)}>Cancelar</button>
                  <button type="submit" className="btn btn-primary" disabled={isSavingMech}>
                    {isSavingMech ? 'Guardando...' : 'Guardar'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Modal Liquidar Comisión */}
      {isPayoutModalOpen && selectedMechanic && createPortal(
        <div
          className="checkout-modal-overlay"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15, 19, 26, 0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99995, padding: '16px' }}
          onClick={() => !isSavingPayout && setIsPayoutModalOpen(false)}
        >
          <div
            style={{ width: '100%', maxWidth: '430px', background: 'var(--bg-card)', border: '1px solid var(--border-medium)', borderRadius: '10px', overflow: 'hidden', boxShadow: 'var(--shadow-lg)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-app)' }}>
              <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800 }}>Liquidar Comisión — {selectedMechanic.name}</h3>
              <button type="button" className="btn btn-outline" onClick={() => setIsPayoutModalOpen(false)} style={{ padding: '5px' }}>
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSavePayout}>
              <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', paddingBottom: '10px', borderBottom: '1px solid var(--border-light)' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Comisión pendiente del periodo</span>
                  <strong style={{ ...numStyle, color: 'var(--accent-success)' }}>{currency}{pendingCommissionToPay.toFixed(2)}</strong>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Monto a pagar ({currency})</label>
                  <input type="number" min="0.01" step="0.01" required value={payoutAmount} onChange={(e) => setPayoutAmount(e.target.value)} style={{ ...inputStyle, ...numStyle, fontWeight: 800, fontSize: '0.98rem' }} />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Método de pago</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', border: '1px solid var(--border-medium)', borderRadius: '6px', overflow: 'hidden', background: 'var(--bg-app)' }}>
                    {(['Efectivo', 'Transferencia', 'Tarjeta'] as const).map((m, idx) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPayoutMethod(m)}
                        style={{
                          padding: '7px 4px',
                          border: 'none',
                          borderLeft: idx > 0 ? '1px solid var(--border-medium)' : 'none',
                          background: payoutMethod === m ? 'var(--accent-primary)' : 'transparent',
                          color: payoutMethod === m ? '#FFFFFF' : 'var(--text-secondary)',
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

                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>Nota (opcional)</label>
                  <input type="text" placeholder="Ej. Pago semana 49" value={payoutNote} onChange={(e) => setPayoutNote(e.target.value)} style={inputStyle} />
                </div>
              </div>

              <div style={{ padding: '12px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--bg-app)', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" className="btn btn-outline" onClick={() => setIsPayoutModalOpen(false)}>Cancelar</button>
                <button type="submit" className="btn btn-primary" disabled={isSavingPayout}>
                  {isSavingPayout ? 'Registrando...' : 'Registrar y Imprimir'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default MechanicDashboard;
