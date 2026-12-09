import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Server } from 'lucide-react';
import LanDataConfigCard from './LanDataConfigCard';

interface LanConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const LanConfigModal: React.FC<LanConfigModalProps> = ({ isOpen, onClose }) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="checkout-modal-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.65)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 99999,
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '780px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <Server size={20} color="var(--accent-primary)" />
            <div>
              <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800 }}>
                Configurar Conexión LAN entre PCs (IP) y Carpeta de Datos
              </h2>
              <p style={{ margin: '2px 0 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Conecta varias cajas en tu red local usando una PC Principal + respaldo automático en Firebase
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            style={{ padding: '6px' }}
            title="Cerrar (ESC)"
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '18px 22px', overflowY: 'auto', flex: 1 }}>
          <LanDataConfigCard compact />
        </div>
      </div>
    </div>,
    document.body
  );
};

export default LanConfigModal;
