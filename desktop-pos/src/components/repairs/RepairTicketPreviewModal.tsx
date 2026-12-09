import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Printer, User, Wrench, Tag, Package } from 'lucide-react';
import type { RepairOrder } from '../../firebase/repairsService';
import { useAuth } from '../../context/AuthContext';
import {
  buildRepairPrintDocument,
  formatOrderNumber,
  printRepairTickets,
  type RepairPaperWidth,
  type RepairPrintInclude,
  type RepairStoreInfo,
} from '../../utils/repairTicketPrinter';

interface RepairTicketPreviewModalProps {
  isOpen: boolean;
  order: RepairOrder | null;
  onClose: () => void;
  store?: RepairStoreInfo;
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}

const PAPER_KEY = 'repair_ticket_paper_width';

const SECTIONS: { key: keyof RepairPrintInclude; title: string; icon: React.ReactNode }[] = [
  { key: 'client', title: 'Ticket Cliente', icon: <User size={14} /> },
  { key: 'tech', title: 'Orden Técnica · Taller', icon: <Wrench size={14} /> },
  { key: 'label', title: 'Etiqueta Móvil', icon: <Tag size={14} /> },
];

const RepairTicketPreviewModal: React.FC<RepairTicketPreviewModalProps> = ({ isOpen, order, onClose, store, showToast }) => {
  const { userData } = useAuth();
  const [paperWidth, setPaperWidth] = useState<RepairPaperWidth>(() =>
    localStorage.getItem(PAPER_KEY) === '58' ? 58 : 80
  );

  const storeInfo: RepairStoreInfo = useMemo(
    () =>
      store || {
        companyName: userData?.companyName,
        logoUrl: userData?.logoUrl,
        taxId: userData?.taxId,
        address: userData?.address,
        phone: userData?.phone,
        currency: userData?.currency || 'RD$',
        ticketFooter: userData?.ticketFooter,
      },
    [store, userData]
  );

  useEffect(() => {
    localStorage.setItem(PAPER_KEY, String(paperWidth));
  }, [paperWidth]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  const previews = useMemo(() => {
    if (!order) return [];
    return SECTIONS.map((s) => ({
      ...s,
      html: buildRepairPrintDocument(order, storeInfo, { paperWidth, include: { [s.key]: true } }),
    }));
  }, [order, storeInfo, paperWidth]);

  if (!isOpen || !order) return null;

  const doPrint = (include: RepairPrintInclude, label: string) => {
    const ok = printRepairTickets(order, storeInfo, { paperWidth, include });
    if (showToast) showToast(ok ? `Enviando a impresora: ${label}` : 'No se pudo imprimir', ok ? 'success' : 'error');
  };

  const frameWidth = paperWidth === 58 ? 230 : 310;

  return createPortal(
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 100001, padding: '24px' }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ width: '100%', maxWidth: '1100px', maxHeight: '94vh', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ padding: '16px 24px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-app)', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Printer size={20} /> Impresión de Orden {formatOrderNumber(order.orderNumber)}
            </h2>
            <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              {order.barcode} · {[order.brand, order.model].filter(Boolean).join(' ')} · {order.customerName}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Papel:</span>
            {([80, 58] as RepairPaperWidth[]).map((w) => (
              <button
                key={w}
                type="button"
                className={`btn ${paperWidth === w ? 'btn-primary' : 'btn-outline'}`}
                onClick={() => setPaperWidth(w)}
                style={{ padding: '6px 12px', fontSize: '0.8rem' }}
              >
                {w}mm
              </button>
            ))}
            <button type="button" className="btn btn-outline" onClick={onClose} style={{ padding: '6px', border: 'none' }}>
              <X size={20} />
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflow: 'auto', padding: '20px', display: 'flex', gap: '20px', justifyContent: 'center', alignItems: 'flex-start', background: 'var(--bg-app)' }}>
          {previews.map((p) => (
            <div key={p.key} style={{ display: 'flex', flexDirection: 'column', gap: 8, flexShrink: 0 }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                {p.icon} {p.title}
              </div>
              <iframe
                title={p.title}
                srcDoc={p.html}
                style={{ width: frameWidth, height: '58vh', border: '1px solid var(--border-medium)', borderRadius: 'var(--radius-md)', background: '#fff', boxShadow: 'var(--shadow-lg)' }}
              />
            </div>
          ))}
        </div>

        <div style={{ padding: '14px 24px', borderTop: '1px solid var(--border-medium)', display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline" onClick={() => doPrint({ client: true }, 'Ticket cliente')} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <User size={16} /> Solo Cliente
          </button>
          <button type="button" className="btn btn-outline" onClick={() => doPrint({ tech: true }, 'Orden técnica')} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Wrench size={16} /> Solo Técnico
          </button>
          <button type="button" className="btn btn-outline" onClick={() => doPrint({ label: true }, 'Etiqueta móvil')} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <Tag size={16} /> Solo Etiqueta Móvil
          </button>
          <button
            type="button"
            className="btn btn-primary"
            autoFocus
            onClick={() => doPrint({ client: true, tech: true, label: true }, 'Paquete completo')}
            style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}
          >
            <Package size={16} /> Imprimir Paquete Completo
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default RepairTicketPreviewModal;
