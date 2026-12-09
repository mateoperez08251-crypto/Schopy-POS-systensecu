import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { reportClientError } from '../services/errorReporter';

interface Props {
  children: React.ReactNode;
  companyId?: string | null;
  companyName?: string;
  userName?: string;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, errorMessage: error?.message || 'Error inesperado en pantalla' };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    if (this.props.companyId) {
      reportClientError({
        companyId: this.props.companyId,
        companyName: this.props.companyName || 'Tienda',
        userName: this.props.userName || 'Usuario',
        severity: 'critical',
        source: 'React.ErrorBoundary',
        message: error?.message || 'Crash de interfaz',
        stack: `${error?.stack || ''}\n${info?.componentStack || ''}`,
      });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-app)', padding: '24px' }}>
          <div className="card" style={{ maxWidth: '440px', width: '100%', padding: '32px', textAlign: 'center' }}>
            <AlertTriangle size={44} color="var(--accent-danger)" style={{ margin: '0 auto 14px' }} />
            <h2 style={{ fontSize: '1.35rem', fontWeight: 800, marginBottom: '8px' }}>Ocurrió un inconveniente</h2>
            <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '18px' }}>
              El error fue reportado automáticamente al equipo de soporte técnico.
            </p>
            <code style={{ display: 'block', padding: '10px', borderRadius: '8px', background: 'var(--bg-app)', fontSize: '0.78rem', color: 'var(--accent-danger)', marginBottom: '20px', wordBreak: 'break-word' }}>
              {this.state.errorMessage}
            </code>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="btn btn-primary"
              style={{ width: '100%', padding: '12px' }}
            >
              <RotateCcw size={16} /> Recargar Schopy POS
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
