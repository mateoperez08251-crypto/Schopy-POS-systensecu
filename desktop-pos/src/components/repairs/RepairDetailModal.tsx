import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { X, Clock, Printer, ShoppingCart, CheckCircle2, Save, Smartphone, User, Lock, Wrench, Pencil, Trash2 } from 'lucide-react';
import {
  repairsDomain,
  REPAIR_STATUS_META,
  REPAIR_STATUS_ORDER,
  getRepairBalance,
  getRepairTotal,
  type RepairOrder,
  type RepairStatus,
} from '../../domain/repairs';
import { getRepairTimeInfo, SLA_COLORS } from '../../utils/repairTime';
import { useAuth } from '../../context/AuthContext';
import RepairTicketPreviewModal from './RepairTicketPreviewModal';
import { repairInputStyle, repairLabelStyle } from './RegisterRepairModal';
import { formatOrderNumber } from '../../utils/repairTicketPrinter';

interface RepairDetailModalProps {
  isOpen: boolean;
  order: RepairOrder | null;
  onClose: () => void;
  onEdit?: (order: RepairOrder) => void;
  onDelete?: (order: RepairOrder) => void;
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}

const fmtDate = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '—' : d.toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' });
};

const InfoRow: React.FC<{ label: React.ReactNode; value: React.ReactNode }> = ({ label, value }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '5px 0', borderBottom: '1px dashed var(--border-light)', fontSize: '0.85rem' }}>
    <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
    <span style={{ fontWeight: 600, textAlign: 'right', wordBreak: 'break-word' }}>{value || '—'}</span>
  </div>
);

const RepairDetailModal: React.FC<RepairDetailModalProps> = ({ isOpen, order, onClose, onEdit, onDelete, showToast }) => {
  const navigate = useNavigate();
  const { userData } = useAuth();
  const currency = userData?.currency || 'RD$';
  const [now, setNow] = useState(Date.now());
  const [diagnosis, setDiagnosis] = useState('');
  const [finalCost, setFinalCost] = useState('');
  const [technician, setTechnician] = useState('');
  const [saving, setSaving] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const orderId = order?.id;
  useEffect(() => {
    if (!order) return;
    setDiagnosis(order.technicalDiagnosis || '');
    setFinalCost(Number(order.finalCost) > 0 ? String(order.finalCost) : '');
    setTechnician(order.assignedTechnician || '');
    setPreviewOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  useEffect(() => {
    if (!isOpen) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || previewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, previewOpen, onClose]);

  if (!isOpen || !order) return null;

  const time = getRepairTimeInfo(order, now);
  const slaColor = SLA_COLORS[time.sla];
  const balance = getRepairBalance(order);
  const total = getRepairTotal(order);
  const meta = REPAIR_STATUS_META[order.status] || REPAIR_STATUS_META.recibido;
  const money = (n: number) => `${currency}${(Number(n) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const isDelivered = order.status === 'entregado';
  const dirty =
    diagnosis !== (order.technicalDiagnosis || '') ||
    (parseFloat(finalCost) || 0) !== (Number(order.finalCost) || 0) ||
    technician !== (order.assignedTechnician || '');

  const changeStatus = async (status: RepairStatus) => {
    if (status === order.status) return;
    if (status === 'entregado' && balance > 0) {
      showToast?.('Tiene saldo pendiente: cóbrelo en el POS antes de entregar', 'error');
      return;
    }
    try {
      await repairsDomain.update(order.id, { status });
      showToast?.(`Estado: ${REPAIR_STATUS_META[status].label}`, 'success');
    } catch {
      showToast?.('No se pudo cambiar el estado', 'error');
    }
  };

  const saveChanges = async () => {
    const cost = parseFloat(finalCost);
    if (finalCost && (isNaN(cost) || cost < 0)) {
      showToast?.('Costo final inválido', 'error');
      return;
    }
    setSaving(true);
    try {
      await repairsDomain.update(order.id, {
        technicalDiagnosis: diagnosis.trim(),
        finalCost: isNaN(cost) ? 0 : cost,
        assignedTechnician: technician.trim(),
      });
      showToast?.('Cambios guardados', 'success');
    } catch {
      showToast?.('No se pudieron guardar los cambios', 'error');
    } finally {
      setSaving(false);
    }
  };

  const deliverWithoutCharge = async () => {
    if (!window.confirm('¿Marcar este equipo como entregado sin cobro?')) return;
    try {
      await repairsDomain.update(order.id, { status: 'entregado' });
      showToast?.('Equipo marcado como entregado', 'success');
    } catch {
      showToast?.('No se pudo marcar como entregado', 'error');
    }
  };

  const goToPos = () => {
    onClose();
    navigate('/pos', { state: { repairCheckoutId: order.id } });
  };

  return createPortal(
    <>
      <div
        style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99999, padding: '24px' }}
        onClick={onClose}
      >
        <div
          className="card"
          style={{ width: '100%', maxWidth: '900px', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div style={{ padding: '16px 24px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-app)', gap: 12 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 10 }}>
                Orden {formatOrderNumber(order.orderNumber)}
                <span style={{ fontSize: '0.75rem', fontWeight: 700, padding: '3px 10px', borderRadius: 999, background: `${meta.color}22`, color: meta.color, border: `1px solid ${meta.color}55` }}>
                  {meta.label}
                </span>
              </h2>
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)', fontFamily: 'monospace' }}>{order.barcode}</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 14px', borderRadius: 'var(--radius-md)', border: `1px solid ${slaColor}66`, background: `${slaColor}14` }}>
                <Clock size={18} style={{ color: slaColor }} />
                <div>
                  <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{time.frozen ? 'Tiempo total en taller' : 'Tiempo en taller'}</div>
                  <div style={{ fontWeight: 800, color: slaColor }}>{time.label}</div>
                </div>
              </div>
              <button type="button" className="btn btn-outline" onClick={onClose} style={{ padding: '6px', border: 'none' }}>
                <X size={20} />
              </button>
            </div>
          </div>

          <div style={{ padding: '18px 24px', overflowY: 'auto', maxHeight: '70vh', display: 'flex', flexDirection: 'column', gap: 18 }}>
            {/* Stepper de estados */}
            <div>
              <label style={repairLabelStyle}>Estado de la reparación</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {REPAIR_STATUS_ORDER.map((s, i) => {
                  const m = REPAIR_STATUS_META[s];
                  const active = order.status === s;
                  const blocked = s === 'entregado' && balance > 0 && !active;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void changeStatus(s)}
                      disabled={blocked}
                      title={blocked ? 'Cobre el saldo en el POS para entregar' : m.label}
                      style={{
                        padding: '7px 12px',
                        borderRadius: 999,
                        border: `1px solid ${active ? m.color : 'var(--border-medium)'}`,
                        background: active ? m.color : 'var(--bg-app)',
                        color: active ? '#fff' : 'var(--text-primary)',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: blocked ? 'not-allowed' : 'pointer',
                        opacity: blocked ? 0.45 : 1,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span style={{ width: 18, height: 18, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.68rem', background: active ? 'rgba(255,255,255,0.25)' : `${m.color}22`, color: active ? '#fff' : m.color }}>
                        {i + 1}
                      </span>
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
              <div>
                <h4 style={{ margin: '0 0 6px', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-primary)' }}><Smartphone size={14} /> EQUIPO</h4>
                <InfoRow label="Equipo" value={[order.brand, order.model].filter(Boolean).join(' ')} />
                <InfoRow label="IMEI / Serial" value={<span style={{ fontFamily: 'monospace' }}>{order.serialImei}</span>} />
                <InfoRow label="Número del móvil" value={order.devicePhoneNumber} />
                <InfoRow label="Cantidad" value={order.quantity || 1} />
                <InfoRow label={<span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Lock size={12} /> Clave / Patrón</span>} value={order.unlockCode || 'Sin clave'} />
                <InfoRow label="Accesorios" value={order.accessories?.length ? order.accessories.join(', ') : 'Ninguno'} />
              </div>
              <div>
                <h4 style={{ margin: '0 0 6px', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-primary)' }}><User size={14} /> CLIENTE Y TIEMPOS</h4>
                <InfoRow label="Cliente" value={order.customerName} />
                <InfoRow label="Teléfono" value={order.customerPhone} />
                <InfoRow label="Recibido" value={fmtDate(order.receivedAt)} />
                <InfoRow label="Entrega estimada" value={order.estimatedDeliveryAt ? fmtDate(order.estimatedDeliveryAt) : '—'} />
                {order.completedAt && <InfoRow label="Terminado" value={fmtDate(order.completedAt)} />}
                {order.deliveredAt && <InfoRow label="Entregado" value={fmtDate(order.deliveredAt)} />}
                <InfoRow label="Registrado por" value={order.createdBy} />
              </div>
            </div>

            <div style={{ padding: '10px 14px', borderRadius: 'var(--radius-md)', background: 'var(--bg-app)', border: '1px solid var(--border-light)' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 4 }}>FALLO REPORTADO</div>
              <div style={{ whiteSpace: 'pre-wrap', fontSize: '0.9rem' }}>{order.reportedIssue}</div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 16 }}>
              <div>
                <label style={repairLabelStyle}><Wrench size={12} style={{ verticalAlign: 'middle' }} /> Diagnóstico técnico</label>
                <textarea rows={4} value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} placeholder="Qué se encontró y qué se reparó / cambió..." style={{ ...repairInputStyle, resize: 'vertical', fontFamily: 'inherit' }} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div>
                  <label style={repairLabelStyle}>Técnico</label>
                  <input type="text" value={technician} onChange={(e) => setTechnician(e.target.value)} style={repairInputStyle} />
                </div>
                <div>
                  <label style={repairLabelStyle}>Costo final ({currency})</label>
                  <input type="number" min={0} step="0.01" value={finalCost} disabled={order.paid} placeholder={String(order.estimatedCost || '0')} onChange={(e) => setFinalCost(e.target.value)} style={repairInputStyle} />
                </div>
              </div>
            </div>
            {dirty && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void saveChanges()} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Save size={16} /> {saving ? 'Guardando...' : 'Guardar cambios'}
                </button>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 }}>
              {[
                { label: Number(order.finalCost) > 0 ? 'Costo final' : 'Precio estimado', value: money(total), color: 'var(--text-primary)' },
                { label: 'Abono', value: money(order.deposit), color: 'var(--text-primary)' },
                { label: 'Saldo pendiente', value: money(balance), color: balance > 0 ? 'var(--accent-danger)' : 'var(--accent-success)' },
                { label: 'Pago', value: order.paid ? 'Cobrado' : 'Pendiente', color: order.paid ? 'var(--accent-success)' : 'var(--text-secondary)' },
              ].map((k) => (
                <div key={k.label} style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-light)', background: 'var(--bg-app)' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', fontWeight: 600 }}>{k.label}</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: k.color }}>{k.value}</div>
                </div>
              ))}
            </div>
          </div>

          <div style={{ padding: '14px 24px', borderTop: '1px solid var(--border-medium)', display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {onEdit && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => onEdit(order)}
                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <Pencil size={15} /> Editar datos
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => onDelete(order)}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, borderColor: 'var(--accent-danger)', color: 'var(--accent-danger)' }}
                >
                  <Trash2 size={15} /> Eliminar
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-outline" onClick={() => setPreviewOpen(true)} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Printer size={16} /> Reimprimir
              </button>
              {!isDelivered && balance <= 0 && (
                <button type="button" className="btn btn-outline" onClick={() => void deliverWithoutCharge()} style={{ display: 'flex', alignItems: 'center', gap: 6, borderColor: 'var(--accent-success)', color: 'var(--accent-success)' }}>
                  <CheckCircle2 size={16} /> Marcar entregado sin cobro
                </button>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={goToPos}
                disabled={order.paid || isDelivered}
                title={order.paid ? 'Esta orden ya fue cobrada' : ''}
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, opacity: order.paid || isDelivered ? 0.5 : 1 }}
              >
                <ShoppingCart size={16} /> Cobrar y Entregar en POS
              </button>
            </div>
          </div>
        </div>
      </div>
      <RepairTicketPreviewModal isOpen={previewOpen} order={order} onClose={() => setPreviewOpen(false)} showToast={showToast} />
    </>,
    document.body
  );
};

export default RepairDetailModal;
