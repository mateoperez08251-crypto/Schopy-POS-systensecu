import React, { useState, useRef } from 'react';
import { auth } from '../firebase/config';
import { useSeasonalTheme } from '../context/SeasonalThemeContext';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword } from 'firebase/auth';
import { Mail, Lock, Eye, EyeOff, ArrowRight, AlertCircle, Moon, Sun } from 'lucide-react';

const CompanyAuthScreen: React.FC = () => {
  const { logoSrc } = useSeasonalTheme();
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [isDark, setIsDark] = useState(() => document.body.classList.contains('dark-mode'));
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const toggleDarkMode = () => {
    const next = !isDark;
    setIsDark(next);
    document.body.classList.toggle('dark-mode', next);
    localStorage.setItem('schopy_dark_mode', String(next));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setError('');
    setLoading(true);

    try {
      if (isLogin) {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        setError('Correo o contraseña incorrectos. Verifica tus datos e intenta de nuevo.');
      } else if (code === 'auth/email-already-in-use') {
        setError('Este correo ya tiene una empresa registrada.');
      } else if (code === 'auth/weak-password') {
        setError('La contraseña debe tener al menos 6 caracteres.');
      } else {
        setError(err?.message || 'Error al conectar con el servidor de Schopy.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        minHeight: '100vh',
        background: isDark
          ? 'radial-gradient(circle at top, rgba(99, 102, 241, 0.16), var(--bg-app) 58%)'
          : 'radial-gradient(circle at top, rgba(99, 102, 241, 0.08), var(--bg-app) 62%)',
        color: 'var(--text-primary)',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        position: 'relative',
      }}
    >
      <button
        type="button"
        onClick={toggleDarkMode}
        className="btn btn-outline"
        style={{ position: 'absolute', top: '20px', right: '24px', padding: '8px 12px', borderRadius: '999px', fontSize: '0.8rem' }}
      >
        {isDark ? <Sun size={15} /> : <Moon size={15} />}
        {isDark ? 'Claro' : 'Oscuro'}
      </button>

      <div
        className="card"
        style={{
          padding: '38px 34px',
          borderRadius: '22px',
          width: '100%',
          maxWidth: '420px',
          boxShadow: 'var(--shadow-lg)',
        }}
      >
        <div style={{ textAlign: 'center', marginBottom: '28px' }}>
          <img
            src={logoSrc}
            alt="Schopy POS"
            style={{
              width: '62px',
              height: '62px',
              margin: '0 auto 14px',
              display: 'block',
              objectFit: 'contain',
            }}
          />
          <h2 style={{ fontSize: '1.55rem', fontWeight: 800, margin: '0 0 6px 0', color: 'var(--text-primary)' }}>
            {isLogin ? 'Conectar Empresa' : 'Registrar Empresa'}
          </h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', margin: 0 }}>
            Vincula esta PC de caja con tu cuenta de Schopy POS
          </p>
        </div>

        {error && (
          <div
            style={{
              background: 'var(--accent-danger-light)',
              color: 'var(--accent-danger)',
              padding: '12px 14px',
              borderRadius: '10px',
              marginBottom: '18px',
              fontSize: '0.85rem',
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
            }}
          >
            <AlertCircle size={16} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Correo Electrónico
            </label>
            <div style={{ position: 'relative' }}>
              <Mail size={16} style={{ position: 'absolute', left: '13px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                type="email"
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !password) {
                    e.preventDefault();
                    passwordInputRef.current?.focus();
                  }
                }}
                placeholder="empresa@correo.com"
                required
                style={{
                  width: '100%',
                  padding: '12px 14px 12px 40px',
                  borderRadius: '10px',
                  border: '1px solid var(--border-medium)',
                  background: 'var(--bg-app)',
                  color: 'var(--text-primary)',
                  fontSize: '0.95rem',
                  outline: 'none',
                }}
              />
            </div>
          </div>

          <div>
            <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              Contraseña
            </label>
            <div style={{ position: 'relative' }}>
              <Lock size={16} style={{ position: 'absolute', left: '13px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                ref={passwordInputRef}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                style={{
                  width: '100%',
                  padding: '12px 42px 12px 40px',
                  borderRadius: '10px',
                  border: '1px solid var(--border-medium)',
                  background: 'var(--bg-app)',
                  color: 'var(--text-primary)',
                  fontSize: '0.95rem',
                  outline: 'none',
                }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                style={{
                  position: 'absolute',
                  right: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  color: 'var(--text-muted)',
                  display: 'flex',
                }}
                tabIndex={-1}
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="btn btn-primary"
            style={{ width: '100%', padding: '14px', borderRadius: '12px', fontWeight: 700, fontSize: '1rem', marginTop: '6px' }}
          >
            {loading ? 'Conectando...' : isLogin ? 'Iniciar Sesión (Enter)' : 'Crear Cuenta (Enter)'}
            {!loading && <ArrowRight size={18} />}
          </button>
        </form>

        <div style={{ textAlign: 'center', marginTop: '22px' }}>
          <button
            type="button"
            onClick={() => {
              setIsLogin(!isLogin);
              setError('');
            }}
            style={{ background: 'none', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer', fontSize: '0.88rem', fontWeight: 600 }}
          >
            {isLogin ? '¿No tienes cuenta? Registra tu empresa' : '¿Ya tienes cuenta? Inicia Sesión'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CompanyAuthScreen;
