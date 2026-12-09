import React, { useState, useRef } from 'react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth } from './firebase';
import { Mail, Lock, Eye, EyeOff, ArrowRight, AlertCircle } from 'lucide-react';
import { SUPER_ADMIN_EMAIL } from './companyService';

interface LoginProps {
  onLogin: () => void;
}

const Login: React.FC<LoginProps> = ({ onLogin }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (email.trim().toLowerCase() !== SUPER_ADMIN_EMAIL) {
      setError('Acceso denegado. Solo la cuenta maestra puede entrar.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
      onLogin();
    } catch {
      setError('Credenciales incorrectas.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'radial-gradient(ellipse 65% 40% at 50% 0%, rgba(6, 182, 212, 0.12), transparent 70%), var(--bg-app)',
        padding: '24px',
      }}
    >
      <div className="tac-frame tac-fade" style={{ width: '100%', maxWidth: '420px', overflow: 'hidden' }}>
        {/* Header Táctico */}
        <div
          style={{
            padding: '16px 22px',
            borderBottom: '1px solid var(--grid-line)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--bg-elevated)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <img
              src="/logo-mark.svg"
              alt="Schopy Control"
              style={{ width: '32px', height: '32px', display: 'block', flexShrink: 0, objectFit: 'contain' }}
            />
            <span className="mono" style={{ fontWeight: 700, fontSize: '0.88rem', letterSpacing: '0.06em' }}>
              SCHOPY // CONTROL
            </span>
          </div>
          <span className="tac-badge tac-badge-demo">CMD</span>
        </div>

        <div style={{ padding: '30px 26px' }}>
          <div style={{ marginBottom: '24px' }}>
            <h1 style={{ fontSize: '1.35rem', fontWeight: 700, letterSpacing: '-0.02em' }}>Acceso Maestro</h1>
            <p className="mono" style={{ color: 'var(--text-secondary)', marginTop: '6px', fontSize: '0.74rem' }}>
              CONSOLA DE CLIENTES · INGRESOS · PREMIUM · TELEMETRÍA
            </p>
          </div>

          {error && (
            <div
              style={{
                background: 'var(--accent-danger-soft)',
                border: '1px solid rgba(255, 69, 58, 0.45)',
                color: 'var(--accent-danger)',
                padding: '10px 12px',
                borderRadius: '4px',
                marginBottom: '18px',
                fontSize: '0.82rem',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <AlertCircle size={15} />
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div>
              <label className="mono" style={{ display: 'block', marginBottom: '6px', color: 'var(--text-secondary)', fontSize: '0.72rem', fontWeight: 600 }}>
                CORREO MAESTRO
              </label>
              <div style={{ position: 'relative' }}>
                <Mail size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  type="email"
                  autoFocus
                  className="tac-input"
                  style={{ paddingLeft: '36px' }}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !password) {
                      e.preventDefault();
                      passwordRef.current?.focus();
                    }
                  }}
                  placeholder={SUPER_ADMIN_EMAIL}
                  required
                />
              </div>
            </div>

            <div>
              <label className="mono" style={{ display: 'block', marginBottom: '6px', color: 'var(--text-secondary)', fontSize: '0.72rem', fontWeight: 600 }}>
                CONTRASEÑA
              </label>
              <div style={{ position: 'relative' }}>
                <Lock size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  ref={passwordRef}
                  type={showPassword ? 'text' : 'password'}
                  className="tac-input"
                  style={{ paddingLeft: '36px', paddingRight: '40px' }}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword((v) => !v)}
                  style={{
                    position: 'absolute',
                    right: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-muted)',
                    cursor: 'pointer',
                    display: 'flex',
                  }}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="tac-btn tac-btn-cyan"
              style={{ width: '100%', padding: '12px', fontSize: '0.82rem', marginTop: '6px' }}
            >
              {loading ? 'VERIFICANDO...' : 'ENTRAR AL PANEL (ENTER)'}
              {!loading && <ArrowRight size={15} />}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

export default Login;
