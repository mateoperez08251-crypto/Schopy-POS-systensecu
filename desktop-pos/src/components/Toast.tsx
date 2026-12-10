import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, AlertTriangle, X } from 'lucide-react';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

interface ToastProps {
  message: string;
  type?: ToastType;
  onClose: () => void;
  duration?: number;
}

const Toast: React.FC<ToastProps> = ({ message, type = 'info', onClose, duration = 4000 }) => {
  const [isVisible, setIsVisible] = useState(true);

  useEffect(() => {
    if (duration > 0) {
      const timer = setTimeout(() => {
        handleClose();
      }, duration);
      return () => clearTimeout(timer);
    }
  }, [duration]);

  const handleClose = () => {
    setIsVisible(false);
    setTimeout(onClose, 300); // Wait for fade out animation
  };

  const styles = {
    success: { bg: 'var(--accent-success-light)', border: 'var(--accent-success)', text: 'var(--accent-success)', icon: <CheckCircle2 color="var(--accent-success)" size={20} /> },
    error: { bg: 'var(--accent-danger-light)', border: 'var(--accent-danger)', text: 'var(--accent-danger)', icon: <AlertCircle color="var(--accent-danger)" size={20} /> },
    warning: { bg: 'var(--accent-warning-light)', border: 'var(--accent-warning)', text: 'var(--accent-warning)', icon: <AlertTriangle color="var(--accent-warning)" size={20} /> },
    info: { bg: 'var(--accent-primary-light)', border: 'var(--accent-primary)', text: 'var(--accent-primary)', icon: <Info color="var(--accent-primary)" size={20} /> },
  };

  const currentStyle = styles[type];

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      padding: '12px 16px',
      backgroundColor: 'var(--bg-card)',
      border: `1px solid ${currentStyle.border}`,
      borderRadius: '8px',
      boxShadow: 'var(--shadow-lg)',
      minWidth: '300px',
      maxWidth: '450px',
      opacity: isVisible ? 1 : 0,
      transform: isVisible ? 'translateY(0)' : 'translateY(-8px)',
      transition: 'opacity 160ms ease, transform 160ms ease',
      position: 'relative'
    }}>
      <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center' }}>
        {currentStyle.icon}
      </div>
      <div style={{ flex: 1, color: 'var(--text-primary)', fontSize: '0.88rem', fontWeight: 600, lineHeight: 1.4 }}>
        {message}
      </div>
      <button 
        onClick={handleClose}
        style={{
          background: 'none',
          border: 'none',
          padding: '4px',
          cursor: 'pointer',
          color: 'var(--text-secondary)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transition: 'color 150ms ease, background-color 150ms ease',
          borderRadius: '6px',
          marginRight: '-4px'
        }}
        onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--text-primary)'; e.currentTarget.style.backgroundColor = 'var(--bg-elevated)'; }}
        onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--text-secondary)'; e.currentTarget.style.backgroundColor = 'transparent'; }}
      >
        <X size={16} />
      </button>
    </div>
  );
};

export default Toast;
