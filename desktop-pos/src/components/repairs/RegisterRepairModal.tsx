import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Save, Smartphone, User, AlertTriangle, Wallet, ScanLine, Pencil } from 'lucide-react';
import { addRepair, updateRepair, type RepairOrder, type NewRepairInput } from '../../firebase/repairsService';
import { subscribeToCustomers } from '../../firebase/customersService';
import { useAuth } from '../../context/AuthContext';
import { createScanDetector } from '../../utils/scanDetector';
import { formatOrderNumber } from '../../utils/repairTicketPrinter';
import RepairTicketPreviewModal from './RepairTicketPreviewModal';

interface RegisterRepairModalProps {
  isOpen: boolean;
  onClose: () => void;
  editingOrder?: RepairOrder | null;
  onCreated?: (order: RepairOrder) => void;
  onUpdated?: (order: RepairOrder) => void;
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}

export const REPAIR_BRANDS = ['Apple', 'Samsung', 'Xiaomi', 'Motorola', 'Huawei', 'Tecno', 'Otro'];
export const REPAIR_ACCESSORIES = ['SIM', 'Funda', 'Cargador', 'MicroSD'];
export const REPAIR_ISSUE_CHIPS = [
  'Pantalla / Display',
  'Pin de carga',
  'Batería',
  'Mojado',
  'Software / Cuenta',
  'Audio / Micrófono',
  'Cámara',
  'Señal',
];
const TECH_KEY = 'repair_technicians';

interface FormState {
  customerId: string;
  customerName: string;
  customerPhone: string;
  brand: string;
  customBrand: string;
  model: string;
  serialImei: string;
  devicePhoneNumber: string;
  quantity: string;
  unlockCode: string;
  accessories: string[];
  reportedIssue: string;
  assignedTechnician: string;
  estimatedDate: string;
  estimatedCost: string;
  deposit: string;
}

const emptyForm = (): FormState => ({
  customerId: '',
  customerName: '',
  customerPhone: '',
  brand: 'Samsung',
  customBrand: '',
  model: '',
  serialImei: '',
  devicePhoneNumber: '',
  quantity: '1',
  unlockCode: '',
  accessories: [],
  reportedIssue: '',
  assignedTechnician: localStorage.getItem('repair_last_technician') || '',
  estimatedDate: '',
  estimatedCost: '',
  deposit: '',
});

const parseMoney = (v: string) => {
  const n = parseFloat(String(v || '').replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
};

export const repairInputStyle: React.CSSProperties = {
  background: 'var(--bg-app)',
  border: '1px solid var(--border-medium)',
  color: 'var(--text-primary)',
  padding: '10px 12px',
  borderRadius: 'var(--radius-md)',
  outline: 'none',
  width: '100%',
  fontSize: '0.9rem',
};

export const repairLabelStyle: React.CSSProperties = {
  fontSize: '0.8rem',
  fontWeight: 600,
  color: 'var(--text-secondary)',
  display: 'block',
  marginBottom: 6,
};

const sectionTitle: React.CSSProperties = {
  fontSize: '0.75rem',
  fontWeight: 800,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'var(--accent-primary)',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  margin: 0,
};

const chipStyle = (active: boolean): React.CSSProperties => ({
  padding: '6px 12px',
  borderRadius: 999,
  border: `1px solid ${active ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
  background: active ? 'var(--accent-primary)' : 'var(--bg-app)',
  color: active ? '#fff' : 'var(--text-primary)',
  fontSize: '0.8rem',
  fontWeight: 600,
  cursor: 'pointer',
});

const formFromOrder = (order: RepairOrder): FormState => {
  const knownBrand = REPAIR_BRANDS.includes(order.brand) && order.brand !== 'Otro';
  let estDate = '';
  if (order.estimatedDeliveryAt) {
    const d = new Date(order.estimatedDeliveryAt);
    if (!isNaN(d.getTime())) estDate = d.toISOString().split('T')[0];
  }
  return {
    customerId: order.customerId || '',
    customerName: order.customerName || '',
    customerPhone: order.customerPhone || '',
    brand: knownBrand ? order.brand : order.brand ? 'Otro' : 'Samsung',
    customBrand: knownBrand ? '' : order.brand || '',
    model: order.model || '',
    serialImei: order.serialImei || '',
    devicePhoneNumber: order.devicePhoneNumber || '',
    quantity: String(order.quantity || 1),
    unlockCode: order.unlockCode || '',
    accessories: Array.isArray(order.accessories) ? order.accessories : [],
    reportedIssue: order.reportedIssue || '',
    assignedTechnician: order.assignedTechnician || '',
    estimatedDate: estDate,
    estimatedCost: Number(order.estimatedCost) > 0 ? String(order.estimatedCost) : '',
    deposit: Number(order.deposit) > 0 ? String(order.deposit) : '',
  };
};

const RegisterRepairModal: React.FC<RegisterRepairModalProps> = ({
  isOpen,
  onClose,
  editingOrder = null,
  onCreated,
  onUpdated,
  showToast,
}) => {
  const isEditMode = Boolean(editingOrder);
  const { userData, companyId, currentUser } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const currency = userData?.currency || 'RD$';

  const [form, setForm] = useState<FormState>(emptyForm);
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [saving, setSaving] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [createdOrder, setCreatedOrder] = useState<RepairOrder | null>(null);
  const [technicians, setTechnicians] = useState<string[]>([]);

  const formRef = useRef<HTMLFormElement>(null);
  const customerRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const issueRef = useRef<HTMLTextAreaElement>(null);
  const serialRef = useRef<HTMLInputElement>(null);
  const formStateRef = useRef(form);
  formStateRef.current = form;

  useEffect(() => {
    if (!isOpen) return;
    setForm(editingOrder ? formFromOrder(editingOrder) : emptyForm());
    setErrors({});
    setCreatedOrder(null);
    try {
      setTechnicians(JSON.parse(localStorage.getItem(TECH_KEY) || '[]'));
    } catch {
      setTechnicians([]);
    }
    setTimeout(() => customerRef.current?.focus(), 50);
    const unsub = subscribeToCustomers(effectiveCompanyId, (data) => setCustomers(Array.isArray(data) ? data : []));
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [isOpen, editingOrder, effectiveCompanyId]);

  // Escape cierra (si no está abierta la vista previa del ticket)
  useEffect(() => {
    if (!isOpen || createdOrder) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showSuggestions) {
          setShowSuggestions(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, createdOrder, onClose, showSuggestions]);

  // Lector de códigos: un escaneo en cualquier campo llena el Serial / IMEI
  useEffect(() => {
    if (!isOpen || createdOrder) return;
    const detector = createScanDetector();
    let before: FormState | null = null;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      const { isFirstKey, code } = detector.push(e.key, e.timeStamp);
      if (isFirstKey) before = formStateRef.current;
      if (code && before) {
        e.preventDefault();
        e.stopPropagation();
        setForm({ ...before, serialImei: code });
        setTimeout(() => serialRef.current?.focus(), 0);
        showToast?.(`IMEI / Serial escaneado: ${code}`, 'info');
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, createdOrder, showToast]);

  const suggestions = useMemo(() => {
    const q = form.customerName.trim().toLowerCase();
    if (!q) return [];
    return customers
      .filter((c) => {
        const name = String(c?.name || '').toLowerCase();
        const phone = String(c?.phone || '');
        return name.includes(q) || (phone && phone.replace(/\D/g, '').includes(q.replace(/\D/g, '') || '@@'));
      })
      .slice(0, 6);
  }, [customers, form.customerName]);

  if (!isOpen) return null;

  if (createdOrder) {
    return (
      <RepairTicketPreviewModal
        isOpen
        order={createdOrder}
        showToast={showToast}
        onClose={() => {
          setCreatedOrder(null);
          onClose();
        }}
      />
    );
  }

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key]) setErrors((er) => ({ ...er, [key]: undefined }));
  };

  const selectCustomer = (c: any) => {
    setForm((f) => ({
      ...f,
      customerId: String(c?.id || ''),
      customerName: String(c?.name || ''),
      customerPhone: String(c?.phone || f.customerPhone || ''),
    }));
    setErrors((er) => ({ ...er, customerName: undefined }));
    setShowSuggestions(false);
    setHighlight(-1);
  };

  const toggleAccessory = (a: string) =>
    set('accessories', form.accessories.includes(a) ? form.accessories.filter((x) => x !== a) : [...form.accessories, a]);

  const appendIssue = (chip: string) => {
    const current = form.reportedIssue.trim();
    if (current.toLowerCase().includes(chip.toLowerCase())) return;
    set('reportedIssue', current ? `${current}, ${chip}` : chip);
    issueRef.current?.focus();
  };

  const estimated = parseMoney(form.estimatedCost);
  const deposit = parseMoney(form.deposit);
  const balance = Math.max(0, estimated - deposit);

  const validate = (): boolean => {
    const er: Partial<Record<keyof FormState, string>> = {};
    if (!form.customerName.trim()) er.customerName = 'Indica el cliente';
    if (!form.model.trim()) er.model = 'Indica el modelo';
    if (!form.reportedIssue.trim()) er.reportedIssue = 'Describe el fallo';
    if (form.brand === 'Otro' && !form.customBrand.trim()) er.customBrand = 'Escribe la marca';
    if (deposit < 0 || estimated < 0) er.deposit = 'Montos inválidos';
    else if (estimated > 0 && deposit > estimated) er.deposit = 'El abono no puede superar el precio';
    setErrors(er);
    if (er.customerName) customerRef.current?.focus();
    else if (er.model) modelRef.current?.focus();
    else if (er.reportedIssue) issueRef.current?.focus();
    return Object.keys(er).length === 0;
  };

  const handleSave = async () => {
    if (saving || !validate()) return;
    setSaving(true);
    try {
      const tech = form.assignedTechnician.trim();
      if (tech) {
        localStorage.setItem('repair_last_technician', tech);
        if (!technicians.includes(tech)) localStorage.setItem(TECH_KEY, JSON.stringify([...technicians, tech].slice(-20)));
      }
      const input: NewRepairInput = {
        customerId: form.customerId || undefined,
        customerName: form.customerName.trim(),
        customerPhone: form.customerPhone.trim(),
        brand: form.brand === 'Otro' ? form.customBrand.trim() : form.brand,
        model: form.model.trim(),
        serialImei: form.serialImei.trim(),
        devicePhoneNumber: form.devicePhoneNumber.trim(),
        quantity: Math.max(1, Math.floor(Number(form.quantity) || 1)),
        unlockCode: form.unlockCode.trim(),
        accessories: form.accessories,
        reportedIssue: form.reportedIssue.trim(),
        assignedTechnician: tech,
        estimatedDeliveryAt: form.estimatedDate ? new Date(`${form.estimatedDate}T18:00:00`).toISOString() : undefined,
        estimatedCost: estimated,
        deposit,
      };
      if (editingOrder) {
        await updateRepair(editingOrder.id, {
          ...input,
          estimatedDeliveryAt: input.estimatedDeliveryAt || '',
        });
        const updatedOrder: RepairOrder = {
          ...editingOrder,
          ...input,
          estimatedDeliveryAt: input.estimatedDeliveryAt || '',
        };
        showToast?.(`Orden ${formatOrderNumber(editingOrder.orderNumber)} actualizada correctamente`, 'success');
        onUpdated?.(updatedOrder);
        onClose();
      } else {
        const order = await addRepair(effectiveCompanyId, input, currentUser?.name || userData?.name || '');
        showToast?.(`Orden #${String(order.orderNumber).padStart(4, '0')} registrada (${order.barcode})`, 'success');
        onCreated?.(order);
        setCreatedOrder(order);
      }
    } catch (err) {
      console.error(err);
      showToast?.(editingOrder ? 'No se pudo actualizar la orden' : 'No se pudo registrar el equipo', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key !== 'Enter') return;
    const target = e.target as HTMLElement;
    if (e.ctrlKey) {
      e.preventDefault();
      void handleSave();
      return;
    }
    if (target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON') return;
    e.preventDefault();
    const fields = Array.from(formRef.current?.querySelectorAll<HTMLElement>('[data-nav]') || []);
    const idx = fields.indexOf(target);
    const next = idx >= 0 ? fields[idx + 1] : undefined;
    if (next) next.focus();
    else void handleSave();
  };

  const errorText = (key: keyof FormState) =>
    errors[key] ? <span style={{ color: 'var(--accent-danger)', fontSize: '0.75rem', fontWeight: 600 }}>{errors[key]}</span> : null;

  const inputWithError = (key: keyof FormState): React.CSSProperties => ({
    ...repairInputStyle,
    borderColor: errors[key] ? 'var(--accent-danger)' : 'var(--border-medium)',
  });

  return createPortal(
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99999, padding: '24px' }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ width: '100%', maxWidth: '820px', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ padding: '18px 24px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-app)' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
              {isEditMode ? <Pencil size={19} /> : <Smartphone size={20} />}
              {isEditMode && editingOrder
                ? `Editar Orden ${formatOrderNumber(editingOrder.orderNumber)} (${editingOrder.barcode})`
                : 'Registrar Equipo para Reparación'}
            </h2>
            <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
              Enter pasa al siguiente campo · Ctrl+Enter guarda · Esc cierra
            </p>
          </div>
          <button type="button" className="btn btn-outline" onClick={onClose} style={{ padding: '6px', border: 'none' }}>
            <X size={20} />
          </button>
        </div>

        <div style={{ padding: '20px 24px', overflowY: 'auto', maxHeight: '72vh' }}>
          <form
            ref={formRef}
            onKeyDown={handleFormKeyDown}
            onSubmit={(e) => {
              e.preventDefault();
              void handleSave();
            }}
            style={{ display: 'flex', flexDirection: 'column', gap: 18 }}
          >
            {/* CLIENTE */}
            <h3 style={sectionTitle}><User size={14} /> Cliente</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 14 }}>
              <div style={{ position: 'relative' }}>
                <label style={repairLabelStyle}>Cliente *</label>
                <input
                  ref={customerRef}
                  data-nav
                  type="text"
                  autoComplete="off"
                  value={form.customerName}
                  placeholder="Nombre del cliente (buscar o escribir)"
                  onChange={(e) => {
                    setForm((f) => ({ ...f, customerName: e.target.value, customerId: '' }));
                    if (errors.customerName) setErrors((er) => ({ ...er, customerName: undefined }));
                    setShowSuggestions(true);
                    setHighlight(-1);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                  onKeyDown={(e) => {
                    if (!showSuggestions || suggestions.length === 0) return;
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setHighlight((h) => Math.min(suggestions.length - 1, h + 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setHighlight((h) => Math.max(0, h - 1));
                    } else if (e.key === 'Enter' && highlight >= 0) {
                      selectCustomer(suggestions[highlight]);
                    }
                  }}
                  style={inputWithError('customerName')}
                />
                {errorText('customerName')}
                {showSuggestions && suggestions.length > 0 && (
                  <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 10, background: 'var(--bg-card)', border: '1px solid var(--border-medium)', borderRadius: 'var(--radius-md)', boxShadow: 'var(--shadow-lg)', marginTop: 4, overflow: 'hidden' }}>
                    {suggestions.map((c, i) => (
                      <div
                        key={c.id || i}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          selectCustomer(c);
                        }}
                        onMouseEnter={() => setHighlight(i)}
                        style={{ padding: '8px 12px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: 8, background: i === highlight ? 'var(--bg-app)' : 'transparent', fontSize: '0.85rem' }}
                      >
                        <span style={{ fontWeight: 600 }}>{c.name}</span>
                        <span style={{ color: 'var(--text-muted)' }}>{c.phone || ''}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label style={repairLabelStyle}>Teléfono del cliente</label>
                <input data-nav type="tel" value={form.customerPhone} placeholder="809-000-0000" onChange={(e) => set('customerPhone', e.target.value)} style={repairInputStyle} />
              </div>
            </div>

            {/* EQUIPO */}
            <h3 style={sectionTitle}><Smartphone size={14} /> Equipo</h3>
            <div>
              <label style={repairLabelStyle}>Marca</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {REPAIR_BRANDS.map((b) => (
                  <button key={b} type="button" tabIndex={-1} onClick={() => set('brand', b)} style={chipStyle(form.brand === b)}>
                    {b}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: form.brand === 'Otro' ? '1fr 2fr' : '1fr', gap: 14 }}>
              {form.brand === 'Otro' && (
                <div>
                  <label style={repairLabelStyle}>Marca (otra) *</label>
                  <input data-nav type="text" value={form.customBrand} placeholder="Ej. ZTE" onChange={(e) => set('customBrand', e.target.value)} style={inputWithError('customBrand')} />
                  {errorText('customBrand')}
                </div>
              )}
              <div>
                <label style={repairLabelStyle}>Modelo *</label>
                <input ref={modelRef} data-nav type="text" value={form.model} placeholder="Ej. Galaxy A54 / iPhone 13 Pro" onChange={(e) => set('model', e.target.value)} style={inputWithError('model')} />
                {errorText('model')}
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1.4fr 0.6fr', gap: 14 }}>
              <div>
                <label style={{ ...repairLabelStyle, display: 'flex', alignItems: 'center', gap: 6 }}>
                  Serial / IMEI <ScanLine size={13} style={{ color: 'var(--accent-primary)' }} />
                </label>
                <input ref={serialRef} data-nav type="text" value={form.serialImei} placeholder="Escanee o escriba" onChange={(e) => set('serialImei', e.target.value)} style={{ ...repairInputStyle, fontFamily: 'monospace' }} />
              </div>
              <div>
                <label style={{ ...repairLabelStyle, display: 'flex', justifyContent: 'space-between' }}>
                  <span>Número del móvil</span>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => set('devicePhoneNumber', form.customerPhone)}
                    disabled={!form.customerPhone}
                    style={{ background: 'none', border: 'none', color: 'var(--accent-primary)', fontSize: '0.72rem', fontWeight: 700, cursor: form.customerPhone ? 'pointer' : 'not-allowed', padding: 0, opacity: form.customerPhone ? 1 : 0.5 }}
                  >
                    Mismo del cliente
                  </button>
                </label>
                <input data-nav type="tel" value={form.devicePhoneNumber} placeholder="Línea del equipo" onChange={(e) => set('devicePhoneNumber', e.target.value)} style={repairInputStyle} />
              </div>
              <div>
                <label style={repairLabelStyle}>Cantidad</label>
                <input data-nav type="number" min={1} value={form.quantity} onChange={(e) => set('quantity', e.target.value)} style={repairInputStyle} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: 14, alignItems: 'end' }}>
              <div>
                <label style={repairLabelStyle}>Clave / Patrón (opcional)</label>
                <input data-nav type="text" value={form.unlockCode} placeholder="Ej. 1234 o L-Z" onChange={(e) => set('unlockCode', e.target.value)} style={repairInputStyle} />
              </div>
              <div>
                <label style={repairLabelStyle}>Accesorios recibidos</label>
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', padding: '8px 0' }}>
                  {REPAIR_ACCESSORIES.map((a) => (
                    <label key={a} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', cursor: 'pointer' }}>
                      <input type="checkbox" checked={form.accessories.includes(a)} onChange={() => toggleAccessory(a)} />
                      {a}
                    </label>
                  ))}
                </div>
              </div>
            </div>

            {/* FALLO */}
            <h3 style={sectionTitle}><AlertTriangle size={14} /> Fallo reportado</h3>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {REPAIR_ISSUE_CHIPS.map((c) => (
                <button key={c} type="button" tabIndex={-1} onClick={() => appendIssue(c)} style={chipStyle(form.reportedIssue.toLowerCase().includes(c.toLowerCase()))}>
                  + {c}
                </button>
              ))}
            </div>
            <div>
              <textarea
                ref={issueRef}
                data-nav
                rows={3}
                value={form.reportedIssue}
                placeholder="Describe el problema que reporta el cliente *"
                onChange={(e) => set('reportedIssue', e.target.value)}
                onKeyDown={(e) => {
                  // Enter (sin Shift) también avanza; Shift+Enter hace salto de línea
                  if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey) {
                    e.preventDefault();
                    const fields = Array.from(formRef.current?.querySelectorAll<HTMLElement>('[data-nav]') || []);
                    const next = fields[fields.indexOf(e.currentTarget) + 1];
                    next?.focus();
                  }
                }}
                style={{ ...inputWithError('reportedIssue'), resize: 'vertical', fontFamily: 'inherit' }}
              />
              {errorText('reportedIssue')}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div>
                <label style={repairLabelStyle}>Técnico asignado</label>
                <input data-nav type="text" list="repair-technicians" value={form.assignedTechnician} placeholder="Nombre del técnico" onChange={(e) => set('assignedTechnician', e.target.value)} style={repairInputStyle} />
                <datalist id="repair-technicians">
                  {technicians.map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
              </div>
              <div>
                <label style={repairLabelStyle}>Fecha estimada de entrega</label>
                <input data-nav type="date" value={form.estimatedDate} onChange={(e) => set('estimatedDate', e.target.value)} style={repairInputStyle} />
              </div>
            </div>

            {/* COBRO */}
            <h3 style={sectionTitle}><Wallet size={14} /> Presupuesto</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14, alignItems: 'start' }}>
              <div>
                <label style={repairLabelStyle}>Precio estimado ({currency})</label>
                <input data-nav type="number" min={0} step="0.01" value={form.estimatedCost} placeholder="0.00" onChange={(e) => set('estimatedCost', e.target.value)} style={repairInputStyle} />
              </div>
              <div>
                <label style={repairLabelStyle}>Abono ({currency})</label>
                <input data-nav type="number" min={0} step="0.01" value={form.deposit} placeholder="0.00" onChange={(e) => set('deposit', e.target.value)} style={inputWithError('deposit')} />
                {errorText('deposit')}
              </div>
              <div style={{ padding: '10px 14px', borderRadius: 'var(--radius-md)', border: '1px dashed var(--border-medium)', background: 'var(--bg-app)' }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Saldo pendiente</div>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, color: balance > 0 ? 'var(--accent-danger)' : 'var(--accent-success)' }}>
                  {currency}{balance.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>
            </div>
          </form>
        </div>

        <div style={{ padding: '14px 24px', borderTop: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void handleSave()} style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, opacity: saving ? 0.7 : 1 }}>
            <Save size={18} /> {saving ? 'Guardando...' : isEditMode ? 'Guardar Cambios' : 'Registrar e Imprimir'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default RegisterRepairModal;
