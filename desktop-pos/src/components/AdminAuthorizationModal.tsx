import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { initializeApp, deleteApp, FirebaseApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { getFirestore, doc, setDoc } from 'firebase/firestore';
import { ShieldCheck, Mail, Lock, Eye, EyeOff, X, AlertTriangle, Loader2 } from 'lucide-react';
import { firebaseConfig } from '../firebase/config';
import { SUPER_ADMIN_EMAIL } from '../config/superAdmin';
import { BUSINESS_TYPE_LIST, BusinessTypeId } from '../config/businessTypes';
import { useT } from '../i18n/LanguageContext';

const MAX_ATTEMPTS = 5;
const LOCK_SECONDS = 60;
const LOCK_KEY = 'schopy_admin_auth_lock';

interface Props {
  isOpen: boolean;
  companyId: string;
  currentType: BusinessTypeId | null;
  initialTarget: BusinessTypeId | null;
  onClose: () => void;
  /** Se llama solo si Firebase confirmó la cuenta maestra y el cambio quedó guardado. */
  onAuthorized: (newType: BusinessTypeId, authorizedBy: string) => void;
}

/**
 * Pide correo y contraseña de la cuenta maestra y los verifica EN VIVO contra Firebase
 * en una instancia secundaria (la sesión de la tienda no se toca). El cambio se escribe
 * con la sesión de la cuenta maestra, así las reglas de Firestore lo protegen de verdad.
 * La contraseña nunca se guarda.
 */
const AdminAuthorizationModal: React.FC<Props> = ({ isOpen, companyId, currentType, initialTarget, onClose, onAuthorized }) => {
  const t = useT();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [target, setTarget] = useState<BusinessTypeId | null>(initialTarget);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [lockLeft, setLockLeft] = useState(0);
  const attemptsRef = useRef(0);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTarget(initialTarget);
    setPassword('');
    setError('');
    const until = Number(localStorage.getItem(LOCK_KEY) || 0);
    setLockLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
  }, [isOpen, initialTarget]);

  useEffect(() => {
    if (lockLeft <= 0) return;
    const id = window.setInterval(() => setLockLeft((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(id);
  }, [lockLeft > 0]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, busy, onClose]);

  if (!isOpen) return null;

  const registerFailure = () => {
    attemptsRef.current += 1;
    if (attemptsRef.current >= MAX_ATTEMPTS) {
      localStorage.setItem(LOCK_KEY, String(Date.now() + LOCK_SECONDS * 1000));
      attemptsRef.current = 0;
      setLockLeft(LOCK_SECONDS);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || lockLeft > 0) return;
    setError('');

    if (!target || target === currentType) {
      setError(t('auth.sameType'));
      return;
    }
    if (!navigator.onLine) {
      setError(t('auth.errOffline'));
      return;
    }
    const cleanEmail = email.trim().toLowerCase();
    if (cleanEmail !== SUPER_ADMIN_EMAIL) {
      registerFailure();
      setError(t('auth.errNotMaster'));
      return;
    }

    setBusy(true);
    let secondary: FirebaseApp | null = null;
    try {
      secondary = initializeApp(firebaseConfig, `schopy-admin-verify-${Date.now()}`);
      const secAuth = getAuth(secondary);
      const cred = await signInWithEmailAndPassword(secAuth, cleanEmail, password);
      if ((cred.user.email || '').toLowerCase() !== SUPER_ADMIN_EMAIL) {
        registerFailure();
        setError(t('auth.errNotMaster'));
        await signOut(secAuth).catch(() => {});
        return;
      }

      // Escribir el cambio con la sesión de la cuenta maestra
      const secDb = getFirestore(secondary);
      await setDoc(
        doc(secDb, 'companies', companyId),
        {
          businessType: target,
          businessTypeChangedAt: new Date().toISOString(),
          businessTypeChangedBy: cleanEmail,
        },
        { merge: true }
      );
      await signOut(secAuth).catch(() => {});

      attemptsRef.current = 0;
      setPassword('');
      onAuthorized(target, cleanEmail);
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code.includes('wrong-password') || code.includes('invalid-credential') || code.includes('user-not-found') || code.includes('invalid-login')) {
        registerFailure();
        setError(t('auth.errWrong'));
      } else if (code.includes('too-many-requests')) {
        localStorage.setItem(LOCK_KEY, String(Date.now() + LOCK_SECONDS * 1000));
        setLockLeft(LOCK_SECONDS);
        setError(t('auth.errLocked', { s: LOCK_SECONDS }));
      } else if (code.includes('network')) {
        setError(t('auth.errOffline'));
      } else {
        console.error('Error en autorización de cuenta maestra:', err);
        setError(t('auth.errGeneric'));
      }
      passwordRef.current?.focus();
    } finally {
      setBusy(false);
      if (secondary) deleteApp(secondary).catch(() => {});
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '11px 12px 11px 38px',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-medium)',
    background: 'var(--bg-app)',
    color: 'var(--text-primary)',
    outline: 'none',
    fontSize: '0.92rem',
  };
  const labelStyle: React.CSSProperties = { display: 'block', fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' };

  return createPortal(
    <div
      className="checkout-modal-overlay"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100000, padding: '24px' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="card animate-modal"
        style={{ width: '100%', maxWidth: '440px', padding: '28px', background: 'var(--bg-card)', boxShadow: 'var(--shadow-lg)', position: 'relative' }}
      >
        <button type="button" onClick={onClose} disabled={busy} aria-label={t('auth.cancel')} style={{ position: 'absolute', top: '14px', right: '14px', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>
          <X size={18} />
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '8px' }}>
          <div style={{ width: '42px', height: '42px', borderRadius: '12px', background: 'var(--accent-primary-light, rgba(99,102,241,0.12))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <ShieldCheck size={22} color="var(--accent-primary)" />
          </div>
          <h2 style={{ fontSize: '1.2rem', fontWeight: 800 }}>{t('auth.title')}</h2>
        </div>
        <p style={{ fontSize: '0.86rem', color: 'var(--text-secondary)', marginBottom: '20px', lineHeight: 1.45 }}>{t('auth.subtitle')}</p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div>
            <label style={labelStyle}>{t('auth.newType')}</label>
            <select
              value={target || ''}
              onChange={(e) => setTarget(e.target.value as BusinessTypeId)}
              style={{ ...inputStyle, paddingLeft: '12px' }}
            >
              {BUSINESS_TYPE_LIST.map((type) => (
                <option key={type.id} value={type.id} disabled={type.id === currentType}>
                  {type.label}
                  {type.id === currentType ? ' (actual)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label style={labelStyle}>{t('auth.email')}</label>
            <div style={{ position: 'relative' }}>
              <Mail size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                type="email"
                autoFocus
                autoComplete="off"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !password) {
                    e.preventDefault();
                    passwordRef.current?.focus();
                  }
                }}
                style={inputStyle}
                required
              />
            </div>
          </div>

          <div>
            <label style={labelStyle}>{t('auth.password')}</label>
            <div style={{ position: 'relative' }}>
              <Lock size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                ref={passwordRef}
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ ...inputStyle, paddingRight: '40px' }}
                required
              />
              <button type="button" tabIndex={-1} onClick={() => setShowPassword((v) => !v)} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex' }}>
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {(error || lockLeft > 0) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 12px', borderRadius: 'var(--radius-sm)', background: 'rgba(239,68,68,0.1)', color: 'var(--accent-danger)', fontSize: '0.84rem', fontWeight: 600 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0 }} />
              {lockLeft > 0 ? t('auth.errLocked', { s: lockLeft }) : error}
            </div>
          )}

          <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
            <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy} style={{ flex: 1, padding: '12px' }}>
              {t('auth.cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || lockLeft > 0} style={{ flex: 1.4, padding: '12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              {busy && <Loader2 size={16} className="spin" style={{ animation: 'spin 1s linear infinite' }} />}
              {busy ? t('auth.verifying') : t('auth.confirm')}
            </button>
          </div>
        </div>
      </form>
    </div>,
    document.body
  );
};

export default AdminAuthorizationModal;
