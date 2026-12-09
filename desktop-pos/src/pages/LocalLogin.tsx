import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useSeasonalTheme } from '../context/SeasonalThemeContext';
import { useT } from '../i18n/LanguageContext';
import GoldenHolidayGreeting from '../theme/GoldenHolidayGreeting';
import { saveDarkModePreference } from '../services/uiPrefsStorage';
import { AlertCircle, User, LogOut, Keyboard, Delete, Moon, Sun, ArrowRight } from 'lucide-react';

const getShiftGreeting = (date: Date) => {
  const h = date.getHours();
  if (h < 12) return 'Buenos días · Turno Matutino';
  if (h < 19) return 'Buenas tardes · Turno Vespertino';
  return 'Buenas noches · Turno Nocturno';
};

const LocalLogin: React.FC = () => {
  const { logoSrc, isChristmas } = useSeasonalTheme();
  const t = useT();
  const { localLogin, forceLogin, hasAdmin, createInitialAdmin, staffList, firebaseLogout, skipPinLogin } = useAuth();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [shaking, setShaking] = useState(false);
  const [isFirstTime, setIsFirstTime] = useState(false);
  const [adminName, setAdminName] = useState('Administrador');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showTouchKeypad, setShowTouchKeypad] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [isDark, setIsDark] = useState(() => document.body.classList.contains('dark-mode'));
  const adminInputRef = useRef<HTMLInputElement>(null);

  // Reloj en vivo
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(id);
  }, []);

  // Preseleccionar último usuario usado
  useEffect(() => {
    setIsFirstTime(!hasAdmin);
    if (hasAdmin && staffList.length > 0) {
      const lastId = localStorage.getItem('schopy_last_user_id');
      const idx = lastId ? staffList.findIndex((u) => u.id === lastId) : -1;
      setSelectedIndex(idx >= 0 ? idx : 0);
    }
  }, [hasAdmin, staffList]);

  const selectedUser = !isFirstTime && staffList.length > 0 ? staffList[Math.min(selectedIndex, staffList.length - 1)] : null;
  const userNeedsPin = isFirstTime || Boolean(selectedUser && selectedUser.pin && !skipPinLogin);

  const triggerError = useCallback((msg: string) => {
    setError(msg);
    setShaking(true);
    setTimeout(() => setShaking(false), 380);
  }, []);

  const attemptLogin = useCallback(
    async (candidatePin: string, userOverride?: any) => {
      const targetUser = userOverride || selectedUser;
      const needsPinNow = isFirstTime || Boolean(targetUser && targetUser.pin && !skipPinLogin);

      if (!isFirstTime && targetUser && !needsPinNow) {
        forceLogin(targetUser);
        return;
      }

      if (needsPinNow && candidatePin.length < 4) {
        triggerError('Ingresa los 4 dígitos de tu PIN');
        return;
      }

      try {
        if (isFirstTime) {
          if (!adminName.trim()) {
            triggerError('Escribe el nombre del administrador');
            return;
          }
          await createInitialAdmin(adminName.trim(), candidatePin);
        } else if (targetUser) {
          const ok = await localLogin(candidatePin, targetUser.id);
          if (!ok) {
            triggerError('PIN incorrecto para este usuario');
            setPin('');
          }
        }
      } catch (err: any) {
        triggerError(err?.message || 'Error al iniciar sesión');
        setPin('');
      }
    },
    [selectedUser, isFirstTime, skipPinLogin, forceLogin, adminName, createInitialAdmin, localLogin, triggerError]
  );

  const pushDigit = useCallback(
    (digit: string) => {
      if (!userNeedsPin) return;
      setError('');
      setPin((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + digit;
        if (next.length === 4 && !isFirstTime) {
          // Auto-ingreso fluido al completar el 4to dígito
          setTimeout(() => attemptLogin(next), 90);
        }
        return next;
      });
    },
    [userNeedsPin, isFirstTime, attemptLogin]
  );

  const popDigit = useCallback(() => {
    setError('');
    setPin((prev) => prev.slice(0, -1));
  }, []);

  // Soporte total de teclado físico: 0-9, Backspace, Flechas izquierda/derecha, Enter
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      const typingInNameInput = activeTag === 'input' && document.activeElement === adminInputRef.current;

      if (e.key === 'Enter') {
        e.preventDefault();
        if (typingInNameInput && pin.length < 4) {
          adminInputRef.current?.blur();
          return;
        }
        attemptLogin(pin);
        return;
      }

      if (typingInNameInput) return;

      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        pushDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        popDigit();
      } else if (e.key === 'Escape') {
        setPin('');
        setError('');
      } else if (!isFirstTime && staffList.length > 1 && e.key === 'ArrowRight') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % staffList.length);
        setPin('');
        setError('');
      } else if (!isFirstTime && staffList.length > 1 && e.key === 'ArrowLeft') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + staffList.length) % staffList.length);
        setPin('');
        setError('');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pin, isFirstTime, staffList.length, attemptLogin, pushDigit, popDigit]);

  const toggleDarkMode = () => {
    const next = !isDark;
    setIsDark(next);
    document.body.classList.toggle('dark-mode', next);
    document.documentElement.classList.toggle('dark-mode', next);
    void saveDarkModePreference(next);
  };

  const timeString = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: isDark
          ? 'radial-gradient(circle at top, rgba(99, 102, 241, 0.14), var(--bg-app) 58%)'
          : 'radial-gradient(circle at top, rgba(99, 102, 241, 0.08), var(--bg-app) 62%)',
        padding: '24px',
        position: 'relative',
        transition: 'background 0.25s ease',
      }}
    >
      {/* Controles superiores discretos: Modo Oscuro y Cambiar Empresa */}
      <div style={{ position: 'absolute', top: '20px', right: '24px', display: 'flex', alignItems: 'center', gap: '10px' }}>
        <button
          type="button"
          onClick={toggleDarkMode}
          className="btn btn-outline"
          style={{ padding: '8px 12px', borderRadius: '999px', fontSize: '0.8rem' }}
          title="Alternar modo oscuro"
        >
          {isDark ? <Sun size={15} /> : <Moon size={15} />}
          {isDark ? 'Claro' : 'Oscuro'}
        </button>
        <button
          type="button"
          onClick={firebaseLogout}
          className="btn btn-outline"
          style={{ padding: '8px 12px', borderRadius: '999px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}
        >
          <LogOut size={15} /> Cambiar Empresa
        </button>
      </div>

      {/* Marca + Reloj en Vivo + Saludo Dinámico */}
      <div style={{ textAlign: 'center', marginBottom: '36px' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
          <img
            src={logoSrc}
            alt="Schopy POS"
            style={{ width: '42px', height: '42px', display: 'block', objectFit: 'contain' }}
          />
          <span style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.01em' }}>
            Schopy POS
          </span>
        </div>

        <div style={{ fontSize: '3rem', fontWeight: 800, color: 'var(--text-primary)', lineHeight: 1.05, letterSpacing: '-0.03em' }}>
          {timeString}
        </div>
        <p style={{ fontSize: '1rem', color: 'var(--text-secondary)', marginTop: '8px', fontWeight: 500 }}>
          {isFirstTime ? 'Configuración Inicial · Crea tu Administrador' : getShiftGreeting(now)}
        </p>
        {isChristmas && <GoldenHolidayGreeting text={t('seasonal.greeting')} size="hero" />}
      </div>

      {/* Zona Central: Configuración Inicial o Tarjetas Interactivas Minimalistas (Opción 2) */}
      {isFirstTime ? (
        <div
          className="ll-user-card is-selected"
          style={{ width: '100%', maxWidth: '380px', padding: '28px', display: 'flex', flexDirection: 'column', gap: '18px' }}
        >
          <div>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '6px' }}>
              Nombre del Administrador
            </label>
            <input
              ref={adminInputRef}
              autoFocus
              type="text"
              value={adminName}
              onChange={(e) => setAdminName(e.target.value)}
              style={{
                width: '100%',
                padding: '11px 14px',
                borderRadius: '10px',
                border: '1px solid var(--border-medium)',
                background: 'var(--bg-app)',
                color: 'var(--text-primary)',
                fontSize: '0.95rem',
                fontWeight: 600,
                outline: 'none',
              }}
            />
          </div>

          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginBottom: '12px', fontWeight: 600 }}>
              Define tu PIN maestro de 4 dígitos
            </div>
            <div className={shaking ? 'll-pin-shake' : ''} style={{ display: 'flex', justifyContent: 'center', gap: '12px' }}>
              {[0, 1, 2, 3].map((i) => {
                const filled = i < pin.length;
                const active = i === pin.length;
                return (
                  <div
                    key={i}
                    style={{
                      width: '52px',
                      height: '56px',
                      borderRadius: '12px',
                      border: `2px solid ${active ? 'var(--accent-primary)' : filled ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                      background: 'var(--bg-app)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: active ? '0 0 0 3px rgba(99, 102, 241, 0.2)' : 'none',
                      transition: 'all 0.16s ease',
                    }}
                  >
                    {filled && <div style={{ width: '12px', height: '12px', borderRadius: '50%', background: 'var(--accent-primary)' }} />}
                  </div>
                );
              })}
            </div>
          </div>

          {error && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', color: 'var(--accent-danger)', fontSize: '0.83rem', fontWeight: 600 }}>
              <AlertCircle size={15} /> {error}
            </div>
          )}

          <button
            type="button"
            onClick={() => attemptLogin(pin)}
            className="btn btn-primary"
            style={{ width: '100%', padding: '13px', borderRadius: '999px', fontSize: '0.98rem', fontWeight: 700 }}
          >
            Crear Administrador (Enter) <ArrowRight size={17} />
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '22px', width: '100%', maxWidth: '920px' }}>
          {/* Fila Horizontal de Tarjetas de Usuario */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '20px', flexWrap: 'wrap', width: '100%' }}>
            {staffList.map((u, idx) => {
              const isSelected = idx === Math.min(selectedIndex, staffList.length - 1);
              const needsPin = Boolean(u.pin && !skipPinLogin);

              return (
                <div
                  key={u.id}
                  onClick={() => {
                    if (isSelected) {
                      if (!needsPin) forceLogin(u);
                    } else {
                      setSelectedIndex(idx);
                      setPin('');
                      setError('');
                    }
                  }}
                  className={`ll-user-card ${isSelected ? 'is-selected' : ''}`}
                  style={{
                    width: isSelected ? '310px' : '195px',
                    padding: isSelected ? '26px 24px' : '22px 18px',
                    cursor: 'pointer',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '12px',
                    opacity: isSelected ? 1 : 0.78,
                  }}
                >
                  <div
                    style={{
                      width: isSelected ? '68px' : '56px',
                      height: isSelected ? '68px' : '56px',
                      borderRadius: '50%',
                      background: isSelected ? 'var(--accent-primary)' : 'var(--bg-app)',
                      border: isSelected ? '3px solid rgba(99, 102, 241, 0.28)' : '2px solid var(--border-medium)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      transition: 'all 0.2s ease',
                    }}
                  >
                    <User size={isSelected ? 30 : 24} color={isSelected ? '#FFFFFF' : 'var(--text-secondary)'} />
                  </div>

                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: isSelected ? '1.12rem' : '0.98rem', fontWeight: 800, color: 'var(--text-primary)', textTransform: 'capitalize' }}>
                      {u.name}
                    </div>
                    <div style={{ fontSize: '0.78rem', color: isSelected ? 'var(--accent-primary)' : 'var(--text-muted)', fontWeight: 600, marginTop: '2px' }}>
                      {u.role === 'admin' ? 'Administrador' : 'Cajero'}
                    </div>
                  </div>

                  {/* Despliegue limpio del PIN únicamente dentro de la tarjeta activa */}
                  {isSelected && (
                    <div
                      style={{
                        width: '100%',
                        paddingTop: '14px',
                        marginTop: '4px',
                        borderTop: '1px solid var(--border-light)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: '12px',
                      }}
                    >
                      {needsPin ? (
                        <>
                          <div className={shaking ? 'll-pin-shake' : ''} style={{ display: 'flex', gap: '10px', justifyContent: 'center' }}>
                            {[0, 1, 2, 3].map((slot) => {
                              const filled = slot < pin.length;
                              const active = slot === pin.length;
                              return (
                                <div
                                  key={slot}
                                  style={{
                                    width: '48px',
                                    height: '52px',
                                    borderRadius: '12px',
                                    border: `2px solid ${active ? 'var(--accent-primary)' : filled ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                                    background: 'var(--bg-app)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    boxShadow: active ? '0 0 0 3px rgba(99, 102, 241, 0.22)' : 'none',
                                    transition: 'all 0.15s ease',
                                  }}
                                >
                                  {filled ? (
                                    <div style={{ width: '11px', height: '11px', borderRadius: '50%', background: 'var(--accent-primary)' }} />
                                  ) : active ? (
                                    <div style={{ width: '2px', height: '20px', background: 'var(--accent-primary)', borderRadius: '2px', opacity: 0.85 }} />
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                          <span style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                            Escribe tu PIN en el teclado {staffList.length > 1 ? '· ← → cambiar usuario' : ''}
                          </span>
                        </>
                      ) : (
                        <span style={{ fontSize: '0.82rem', color: 'var(--accent-success)', fontWeight: 700 }}>
                          Acceso directo sin PIN activado
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {error && (
            <div
              style={{
                padding: '10px 16px',
                borderRadius: '10px',
                background: 'var(--accent-danger-light)',
                color: 'var(--accent-danger)',
                fontSize: '0.85rem',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <AlertCircle size={16} /> {error}
            </div>
          )}

          {/* Botón Principal + Teclado Táctil Opcional */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', width: '100%', maxWidth: '300px' }}>
            <button
              type="button"
              onClick={() => attemptLogin(pin)}
              className="btn btn-primary"
              style={{ width: '100%', padding: '13px 24px', borderRadius: '999px', fontSize: '1rem', fontWeight: 700 }}
            >
              Entrar (Enter) <ArrowRight size={18} />
            </button>

            {userNeedsPin && (
              <button
                type="button"
                onClick={() => setShowTouchKeypad((v) => !v)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  textDecoration: 'underline',
                  textUnderlineOffset: '3px',
                }}
              >
                <Keyboard size={14} />
                {showTouchKeypad ? 'Ocultar teclado táctil' : 'Mostrar teclado táctil'}
              </button>
            )}
          </div>

          {/* Teclado táctil compacto (solo visible si el cliente lo abre) */}
          {userNeedsPin && showTouchKeypad && (
            <div
              className="card animate-pop"
              style={{
                padding: '14px',
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 64px)',
                gap: '8px',
              }}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => pushDigit(String(n))}
                  className="btn btn-outline"
                  style={{ height: '48px', fontSize: '1.15rem', fontWeight: 700 }}
                >
                  {n}
                </button>
              ))}
              <button
                type="button"
                onClick={() => { setPin(''); setError(''); }}
                className="btn btn-outline"
                style={{ height: '48px', fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-secondary)' }}
              >
                C
              </button>
              <button
                type="button"
                onClick={() => pushDigit('0')}
                className="btn btn-outline"
                style={{ height: '48px', fontSize: '1.15rem', fontWeight: 700 }}
              >
                0
              </button>
              <button
                type="button"
                onClick={popDigit}
                className="btn btn-outline"
                style={{ height: '48px', color: 'var(--accent-danger)' }}
                title="Borrar dígito"
              >
                <Delete size={18} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default LocalLogin;
