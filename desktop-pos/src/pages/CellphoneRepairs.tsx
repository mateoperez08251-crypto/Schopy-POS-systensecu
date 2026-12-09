import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus,
  Smartphone,
  ClipboardList,
  Wrench,
  PackageCheck,
  CalendarCheck,
  Timer,
  Eye,
  Pencil,
  Printer,
  ShoppingCart,
  Trash2,
  Download,
  ScanLine,
  AlertTriangle,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  REPAIR_STATUS_META,
  REPAIR_STATUS_ORDER,
  deleteRepair,
  findRepairByCode,
  getRepairBalance,
  isRepairBarcode,
  normalizeRepairBarcode,
  subscribeToRepairs,
  type RepairOrder,
  type RepairStatus,
} from '../firebase/repairsService';
import { getRepairTimeInfo, formatDuration, SLA_COLORS } from '../utils/repairTime';
import { createScanDetector } from '../utils/scanDetector';
import { formatOrderNumber } from '../utils/repairTicketPrinter';
import RegisterRepairModal from '../components/repairs/RegisterRepairModal';
import RepairDetailModal from '../components/repairs/RepairDetailModal';
import RepairTicketPreviewModal from '../components/repairs/RepairTicketPreviewModal';

interface CellphoneRepairsProps {
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}

type StatusFilter = 'activos' | 'todos' | RepairStatus;

const normalizeText = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const CellphoneRepairs: React.FC<CellphoneRepairsProps> = ({ showToast }) => {
  const { userData, companyId, currentUser } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const currency = userData?.currency || 'RD$';
  const navigate = useNavigate();

  const toast = useCallback(
    (m: string, t: 'success' | 'error' | 'info' = 'info') => {
      if (showToast) showToast(m, t);
      else if (t === 'error') console.warn(m);
    },
    [showToast]
  );

  const [repairs, setRepairs] = useState<RepairOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('activos');
  const [now, setNow] = useState(Date.now());
  const [registerOpen, setRegisterOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<RepairOrder | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailFallback, setDetailFallback] = useState<RepairOrder | null>(null);
  const [previewOrder, setPreviewOrder] = useState<RepairOrder | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RepairOrder | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const repairsRef = useRef<RepairOrder[]>([]);
  repairsRef.current = repairs;
  const modalOpenRef = useRef(false);
  modalOpenRef.current = registerOpen || Boolean(editingOrder) || Boolean(detailId) || Boolean(previewOrder) || Boolean(deleteTarget);

  const canDeleteOrder = useCallback(
    (r: RepairOrder) => !r.paid || currentUser?.role === 'admin' || !currentUser?.role,
    [currentUser?.role]
  );

  useEffect(() => {
    setLoading(true);
    const unsub = subscribeToRepairs(effectiveCompanyId, (data) => {
      setRepairs(data);
      setLoading(false);
    });
    return () => unsub();
  }, [effectiveCompanyId]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);

  const locateOrder = useCallback(
    (raw: string): RepairOrder | undefined => {
      const code = String(raw || '').trim();
      if (!code) return undefined;
      const upper = code.toUpperCase();
      const normalized = isRepairBarcode(code) ? normalizeRepairBarcode(code) : upper;
      const list = repairsRef.current;
      return (
        list.find((r) => String(r.barcode || '').toUpperCase() === normalized) ||
        list.find((r) => formatOrderNumber(r.orderNumber) === upper) ||
        findRepairByCode(effectiveCompanyId, code) ||
        (() => {
          const byImei = list.filter((r) => r.serialImei && String(r.serialImei).toUpperCase() === upper);
          return byImei.length === 1 ? byImei[0] : undefined;
        })()
      );
    },
    [effectiveCompanyId]
  );

  const openDetail = useCallback((order: RepairOrder) => {
    setDetailFallback(order);
    setDetailId(order.id);
  }, []);

  const handleScan = useCallback(
    (code: string, restoreSearch: string | null) => {
      if (restoreSearch !== null) setSearch(restoreSearch);
      const found = locateOrder(code);
      if (found) {
        openDetail(found);
        toast(`Orden ${formatOrderNumber(found.orderNumber)} · ${found.customerName}`, 'info');
      } else if (isRepairBarcode(code)) {
        toast(`No se encontró la orden ${normalizeRepairBarcode(code)}`, 'error');
      } else {
        // IMEI / serial u otro código: filtrar la lista
        setStatusFilter('todos');
        setSearch(code);
      }
    },
    [locateOrder, openDetail, toast]
  );
  const handleScanRef = useRef(handleScan);
  handleScanRef.current = handleScan;

  // Lector de códigos siempre activo en la página
  useEffect(() => {
    const detector = createScanDetector();
    let searchBefore = '';
    const onKey = (e: KeyboardEvent) => {
      if (modalOpenRef.current) return;
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const active = document.activeElement as HTMLElement | null;
      const inSearch = active === searchRef.current;
      const inOtherField =
        !!active &&
        !inSearch &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable);
      if (inOtherField) return;
      const { isFirstKey, code } = detector.push(e.key, e.timeStamp);
      if (isFirstKey) searchBefore = searchRef.current?.value ?? '';
      if (code) {
        e.preventDefault();
        e.stopPropagation();
        handleScanRef.current(code, inSearch ? searchBefore : null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const detailOrder = useMemo(
    () => (detailId ? repairs.find((r) => r.id === detailId) || (detailFallback?.id === detailId ? detailFallback : null) : null),
    [detailId, repairs, detailFallback]
  );
  const livePreviewOrder = useMemo(
    () => (previewOrder ? repairs.find((r) => r.id === previewOrder.id) || previewOrder : null),
    [previewOrder, repairs]
  );

  const kpis = useMemo(() => {
    const d = new Date(now);
    const month = d.getMonth();
    const year = d.getFullYear();
    let inShop = 0;
    let pending = 0;
    let repairing = 0;
    let ready = 0;
    let deliveredMonth = 0;
    let durSum = 0;
    let durCount = 0;
    for (const r of repairs) {
      const qty = Math.max(1, Number(r.quantity) || 1);
      if (r.status !== 'entregado') inShop += qty;
      if (r.status === 'recibido' || r.status === 'diagnostico') pending++;
      if (r.status === 'en_reparacion' || r.status === 'esperando_repuesto') repairing++;
      if (r.status === 'listo') ready++;
      if (r.status === 'entregado' && r.deliveredAt) {
        const dd = new Date(r.deliveredAt);
        if (dd.getMonth() === month && dd.getFullYear() === year) deliveredMonth++;
      }
      const end = r.completedAt || (r.status === 'entregado' ? r.deliveredAt : undefined);
      if (end && r.receivedAt) {
        const ms = new Date(end).getTime() - new Date(r.receivedAt).getTime();
        if (!isNaN(ms) && ms >= 0) {
          durSum += ms;
          durCount++;
        }
      }
    }
    return { inShop, pending, repairing, ready, deliveredMonth, avg: durCount ? formatDuration(durSum / durCount) : '—' };
  }, [repairs, now]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { todos: repairs.length, activos: 0 };
    for (const r of repairs) {
      counts[r.status] = (counts[r.status] || 0) + 1;
      if (r.status !== 'entregado') counts.activos++;
    }
    return counts;
  }, [repairs]);

  const filtered = useMemo(() => {
    const q = normalizeText(search.trim());
    const qDigits = search.replace(/\D/g, '');
    const normalizedCode = isRepairBarcode(search.trim()) ? normalizeRepairBarcode(search.trim()) : '';
    return repairs.filter((r) => {
      if (statusFilter === 'activos' && r.status === 'entregado') return false;
      if (statusFilter !== 'activos' && statusFilter !== 'todos' && r.status !== statusFilter) return false;
      if (!q) return true;
      if (normalizedCode && String(r.barcode).toUpperCase() === normalizedCode) return true;
      const haystack = normalizeText(
        [
          r.barcode,
          formatOrderNumber(r.orderNumber),
          r.orderNumber,
          r.customerName,
          r.customerPhone,
          r.brand,
          r.model,
          r.serialImei,
          r.reportedIssue,
          r.assignedTechnician,
          r.devicePhoneNumber,
          REPAIR_STATUS_META[r.status]?.label,
        ].join(' ')
      );
      if (q.split(/\s+/).every((token) => haystack.includes(token))) return true;
      if (qDigits.length >= 4) {
        const digits = [r.customerPhone, r.devicePhoneNumber, r.serialImei].join(' ').replace(/[^\d ]/g, '');
        if (digits.includes(qDigits)) return true;
      }
      return false;
    });
  }, [repairs, search, statusFilter]);

  const handleSearchEnter = () => {
    const trimmed = search.trim();
    if (!trimmed) {
      searchRef.current?.focus();
      toast('Escanea el código de barras (RP-XXXXXX), IMEI o escribe el # de orden', 'info');
      return;
    }
    const found = locateOrder(trimmed);
    if (found) {
      openDetail(found);
      if (isRepairBarcode(trimmed) || /^#?\d+$/.test(trimmed)) setSearch('');
      toast(`Orden ${formatOrderNumber(found.orderNumber)} · ${found.customerName}`, 'info');
    } else if (filtered.length === 1) {
      openDetail(filtered[0]);
    } else if (filtered.length === 0) {
      toast('No se encontró ningún equipo con ese código o búsqueda', 'error');
    }
  };

  const openEdit = useCallback((order: RepairOrder) => {
    setDetailId(null);
    setDetailFallback(null);
    setEditingOrder(order);
    setRegisterOpen(true);
  }, []);

  const confirmDelete = useCallback(async () => {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    const previous = repairsRef.current;
    setRepairs((prev) => prev.filter((x) => x.id !== target.id));
    setDeleteTarget(null);
    try {
      await deleteRepair(target.id);
      toast(`Orden ${formatOrderNumber(target.orderNumber)} eliminada`, 'success');
    } catch {
      setRepairs(previous);
      toast('No se pudo eliminar la orden', 'error');
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, deleting, toast]);

  useEffect(() => {
    if (!deleteTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDeleteTarget(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void confirmDelete();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteTarget, confirmDelete]);

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { exportRepairsToExcel } = await import('../utils/repairsExcel');
      await exportRepairsToExcel(filtered, { companyName: userData?.companyName, currency, logoUrl: userData?.logoUrl });
      toast('Excel generado', 'success');
    } catch (err) {
      console.error(err);
      toast('No se pudo generar el Excel', 'error');
    } finally {
      setExporting(false);
    }
  };

  const money = (n: number) => `${currency}${(Number(n) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const kpiCards = [
    { label: 'Equipos en taller', value: kpis.inShop, icon: <Smartphone size={20} />, color: '#6366F1' },
    { label: 'Pendientes / Diagnóstico', value: kpis.pending, icon: <ClipboardList size={20} />, color: '#8B5CF6' },
    { label: 'En reparación / Repuesto', value: kpis.repairing, icon: <Wrench size={20} />, color: '#06B6D4' },
    { label: 'Listos para entregar', value: kpis.ready, icon: <PackageCheck size={20} />, color: '#10B981' },
    { label: 'Entregados este mes', value: kpis.deliveredMonth, icon: <CalendarCheck size={20} />, color: '#64748B' },
    { label: 'Tiempo promedio de reparación', value: kpis.avg, icon: <Timer size={20} />, color: '#F59E0B' },
  ];

  const filterChips: { key: StatusFilter; label: string; color: string }[] = [
    { key: 'activos', label: 'En taller', color: 'var(--accent-primary)' },
    { key: 'todos', label: 'Todos', color: 'var(--text-secondary)' },
    ...REPAIR_STATUS_ORDER.map((s) => ({ key: s as StatusFilter, label: REPAIR_STATUS_META[s].label, color: REPAIR_STATUS_META[s].color })),
  ];

  const th: React.CSSProperties = { padding: '9px 10px', textAlign: 'left', fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid var(--border-medium)', whiteSpace: 'nowrap', position: 'sticky', top: 0, background: 'var(--bg-card)', zIndex: 1 };
  const td: React.CSSProperties = { padding: '9px 10px', fontSize: '0.84rem', borderBottom: '1px solid var(--border-light)', verticalAlign: 'middle' };
  const iconBtn: React.CSSProperties = { padding: 6, border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', borderRadius: 'var(--radius-md)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', padding: '24px', overflow: 'hidden' }}>
        {/* Cabecera */}
        <div className="flex-between" style={{ marginBottom: '20px', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h1 style={{ fontSize: '1.75rem', fontWeight: 800 }}>Servicio Técnico</h1>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
              Reparación de celulares: recepción, seguimiento y entrega
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.75rem', color: 'var(--accent-success)', fontWeight: 600 }}>
                <ScanLine size={13} /> Lector activo
              </span>
            </p>
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <button
              className="btn"
              onClick={() => void handleExport()}
              disabled={exporting || filtered.length === 0}
              style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg-app)', border: '1px solid var(--border-medium)', opacity: exporting || filtered.length === 0 ? 0.6 : 1 }}
            >
              <Download size={18} /> {exporting ? 'Generando...' : 'Exportar Excel'}
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                setEditingOrder(null);
                setRegisterOpen(true);
              }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}
            >
              <Plus size={18} /> Registrar Equipo
            </button>
          </div>
        </div>

        {/* KPIs */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 14, marginBottom: 18 }}>
          {kpiCards.map((k) => (
            <div key={k.label} className="card" style={{ padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ width: 40, height: 40, borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', background: `${k.color}1F`, color: k.color, flexShrink: 0 }}>
                {k.icon}
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, lineHeight: 1.1 }}>{k.value}</div>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{k.label}</div>
              </div>
            </div>
          ))}
        </div>

        {/* Escáner, búsqueda y filtros */}
        <div className="card" style={{ padding: '14px 16px', marginBottom: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'var(--bg-app)', padding: '6px 8px 6px 14px', borderRadius: 'var(--radius-md)', border: '2px solid var(--accent-primary)' }}>
            <ScanLine size={20} style={{ color: 'var(--accent-primary)', flexShrink: 0 }} />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSearchEnter();
                } else if (e.key === 'Escape') {
                  setSearch('');
                }
              }}
              placeholder="Escanea el código de barras (RP-XXXXXX), IMEI, # de orden, cliente o modelo y pulsa Enter..."
              style={{ flex: 1, minWidth: 0, background: 'transparent', border: 'none', outline: 'none', color: 'var(--text-primary)', fontSize: '0.92rem' }}
            />
            {search && (
              <button type="button" title="Limpiar búsqueda" onClick={() => setSearch('')} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex', padding: 4 }}>
                <X size={16} />
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSearchEnter}
              style={{ padding: '7px 14px', fontSize: '0.82rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}
            >
              <ScanLine size={15} /> Escanear / Abrir
            </button>
          </div>
          <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>
              <strong style={{ color: 'var(--text-primary)' }}>Lector USB activo</strong> (pulsa <kbd style={{ padding: '1px 5px', borderRadius: 4, border: '1px solid var(--border-medium)', background: 'var(--bg-app)', fontSize: '0.7rem' }}>F2</kbd> para enfocar): escanea aquí para abrir, editar o cambiar estado del equipo, o escanea en <strong style={{ color: 'var(--text-primary)' }}>Punto de Venta</strong> para cobrar y entregar.
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {filterChips.map((c) => {
              const active = statusFilter === c.key;
              return (
                <button
                  key={c.key}
                  type="button"
                  onClick={() => setStatusFilter(c.key)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 999,
                    border: `1px solid ${active ? c.color : 'var(--border-medium)'}`,
                    background: active ? c.color : 'var(--bg-app)',
                    color: active ? '#fff' : 'var(--text-primary)',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {c.label} <span style={{ opacity: 0.8 }}>({statusCounts[c.key] || 0})</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Tabla */}
        <div className="card" style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', padding: 0 }}>
          <div style={{ flex: 1, overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 780 }}>
              <thead>
                <tr>
                  <th style={th}>Orden / Código</th>
                  <th style={th}>Cliente</th>
                  <th style={th}>Equipo / IMEI</th>
                  <th style={{ ...th, textAlign: 'center' }}>Cant.</th>
                  <th style={th}>Fallo</th>
                  <th style={th}>Estado</th>
                  <th style={th}>Tiempo</th>
                  <th style={{ ...th, textAlign: 'right' }}>Saldo</th>
                  <th style={{ ...th, textAlign: 'right' }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => {
                  const meta = REPAIR_STATUS_META[r.status] || REPAIR_STATUS_META.recibido;
                  const time = getRepairTimeInfo(r, now);
                  const balance = getRepairBalance(r);
                  const allowDelete = canDeleteOrder(r);
                  return (
                    <tr key={r.id} onDoubleClick={() => openDetail(r)} style={{ cursor: 'pointer' }}>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 800 }}>{formatOrderNumber(r.orderNumber)}</div>
                        <div style={{ fontFamily: 'monospace', fontSize: '0.75rem', color: 'var(--text-muted)' }}>{r.barcode}</div>
                      </td>
                      <td style={td}>
                        <div style={{ fontWeight: 600 }}>{r.customerName}</div>
                        {r.customerPhone && <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{r.customerPhone}</div>}
                      </td>
                      <td style={td}>
                        <div style={{ fontWeight: 600 }}>
                          {r.brand} {r.model}
                        </div>
                        {r.serialImei && (
                          <div style={{ fontFamily: 'monospace', fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                            IMEI: {r.serialImei}
                          </div>
                        )}
                      </td>
                      <td style={{ ...td, textAlign: 'center' }}>{r.quantity || 1}</td>
                      <td style={{ ...td, maxWidth: 190 }}>
                        <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.reportedIssue}>
                          {r.reportedIssue}
                        </div>
                      </td>
                      <td style={td}>
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '3px 9px', borderRadius: 999, background: `${meta.color}22`, color: meta.color, border: `1px solid ${meta.color}55`, whiteSpace: 'nowrap' }}>
                          {meta.label}
                        </span>
                      </td>
                      <td style={td}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: time.frozen ? 'var(--text-muted)' : SLA_COLORS[time.sla], boxShadow: time.frozen ? 'none' : `0 0 0 3px ${SLA_COLORS[time.sla]}33` }} />
                          <span style={{ fontWeight: 600, fontSize: '0.8rem', color: time.frozen ? 'var(--text-secondary)' : 'var(--text-primary)' }}>{time.label}</span>
                        </span>
                      </td>
                      <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: balance > 0 ? 'var(--accent-danger)' : 'var(--accent-success)', whiteSpace: 'nowrap' }}>
                        {r.paid ? 'Pagado' : money(balance)}
                      </td>
                      <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 5 }}>
                          <button type="button" title="Ver detalle y cambiar estado" style={iconBtn} onClick={() => openDetail(r)}>
                            <Eye size={15} />
                          </button>
                          <button type="button" title="Editar datos de la orden" style={{ ...iconBtn, color: 'var(--accent-primary)' }} onClick={() => openEdit(r)}>
                            <Pencil size={15} />
                          </button>
                          <button type="button" title="Imprimir / reimprimir tickets" style={iconBtn} onClick={() => setPreviewOrder(r)}>
                            <Printer size={15} />
                          </button>
                          {!r.paid && r.status !== 'entregado' && (
                            <button type="button" title="Cobrar y entregar en POS" style={{ ...iconBtn, color: 'var(--accent-success)' }} onClick={() => navigate('/pos', { state: { repairCheckoutId: r.id } })}>
                              <ShoppingCart size={15} />
                            </button>
                          )}
                          {allowDelete && (
                            <button type="button" title="Eliminar orden" style={{ ...iconBtn, color: 'var(--accent-danger)' }} onClick={() => setDeleteTarget(r)}>
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {filtered.length === 0 && (
              <div style={{ padding: '48px 24px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                <Smartphone size={40} style={{ opacity: 0.4, marginBottom: 8 }} />
                <div style={{ fontWeight: 700 }}>{loading ? 'Cargando órdenes...' : search ? 'No hay órdenes que coincidan con la búsqueda' : 'No hay equipos en esta vista'}</div>
                {!loading && !search && (
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      setEditingOrder(null);
                      setRegisterOpen(true);
                    }}
                    style={{ marginTop: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  >
                    <Plus size={16} /> Registrar Equipo
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <RegisterRepairModal
        isOpen={registerOpen}
        editingOrder={editingOrder}
        onClose={() => {
          setRegisterOpen(false);
          setEditingOrder(null);
        }}
        onCreated={(created) =>
          setRepairs((prev) => (prev.some((x) => x.id === created.id) ? prev : [created, ...prev]))
        }
        onUpdated={(updated) =>
          setRepairs((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
        }
        showToast={showToast}
      />
      <RepairDetailModal
        isOpen={Boolean(detailOrder)}
        order={detailOrder}
        onClose={() => {
          setDetailId(null);
          setDetailFallback(null);
        }}
        onEdit={(order) => openEdit(order)}
        onDelete={
          detailOrder && canDeleteOrder(detailOrder)
            ? (order) => {
                setDetailId(null);
                setDetailFallback(null);
                setDeleteTarget(order);
              }
            : undefined
        }
        showToast={showToast}
      />
      <RepairTicketPreviewModal isOpen={Boolean(livePreviewOrder)} order={livePreviewOrder} onClose={() => setPreviewOrder(null)} showToast={showToast} />

      {deleteTarget &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(0,0,0,0.65)',
              backdropFilter: 'blur(4px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 100000,
              padding: 16,
            }}
            onClick={(e) => {
              if (e.target === e.currentTarget && !deleting) setDeleteTarget(null);
            }}
          >
            <div
              className="card"
              style={{
                width: '100%',
                maxWidth: 440,
                padding: 24,
                background: 'var(--bg-card)',
                border: '1px solid var(--border-medium)',
                display: 'flex',
                flexDirection: 'column',
                gap: 16,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 12,
                    background: 'rgba(239, 68, 68, 0.14)',
                    color: 'var(--accent-danger)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <AlertTriangle size={22} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>¿Eliminar orden {formatOrderNumber(deleteTarget.orderNumber)}?</h3>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>{deleteTarget.barcode}</div>
                </div>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--bg-app)', border: '1px solid var(--border-light)', fontSize: '0.86rem' }}>
                <div>
                  <strong style={{ color: 'var(--text-primary)' }}>{deleteTarget.customerName}</strong>
                  {deleteTarget.customerPhone ? ` · ${deleteTarget.customerPhone}` : ''}
                </div>
                <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                  {deleteTarget.brand} {deleteTarget.model}
                  {deleteTarget.reportedIssue ? ` — ${deleteTarget.reportedIssue}` : ''}
                </div>
              </div>
              <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
                Esta acción eliminará el registro permanentemente y no se puede deshacer.
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                <button type="button" className="btn btn-outline" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                  Cancelar (Esc)
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={deleting}
                  onClick={() => void confirmDelete()}
                  style={{
                    background: 'var(--accent-danger)',
                    color: '#fff',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    border: 'none',
                  }}
                >
                  <Trash2 size={15} /> {deleting ? 'Eliminando...' : 'Eliminar (Enter)'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

export default CellphoneRepairs;
