import React from 'react';
import { ShieldAlert, MessageCircle, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const AccountBlockedScreen: React.FC = () => {
  const { blockReason, firebaseLogout, userData } = useAuth();

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg-app)',
        padding: '24px',
      }}
    >
      <div
        className="card"
        style={{
          maxWidth: '460px',
          width: '100%',
          padding: '38px 32px',
          textAlign: 'center',
          border: '1px solid var(--accent-danger)',
          boxShadow: 'var(--shadow-lg)',
        }}
      >
        <div
          style={{
            width: '68px',
            height: '68px',
            borderRadius: '50%',
            background: 'var(--accent-danger-light)',
            color: 'var(--accent-danger)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 18px',
          }}
        >
          <ShieldAlert size={34} />
        </div>

        <h1 style={{ fontSize: '1.55rem', fontWeight: 800, color: 'var(--text-primary)', marginBottom: '10px' }}>
          Cuenta Suspendida Temporalmente
        </h1>

        <p style={{ color: 'var(--text-secondary)', fontSize: '0.95rem', lineHeight: 1.55, marginBottom: '20px' }}>
          {blockReason || 'El acceso para esta empresa ha sido suspendido desde administración.'}
        </p>

        {userData?.companyName && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: '10px',
              background: 'var(--bg-app)',
              fontSize: '0.84rem',
              color: 'var(--text-secondary)',
              marginBottom: '22px',
            }}
          >
            Empresa: <strong style={{ color: 'var(--text-primary)' }}>{userData.companyName}</strong>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <a
            href="https://wa.me/18296324220"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary"
            style={{ width: '100%', padding: '13px', textDecoration: 'none', fontWeight: 700 }}
          >
            <MessageCircle size={18} /> Contactar Soporte por WhatsApp
          </a>

          <button
            type="button"
            onClick={firebaseLogout}
            className="btn btn-outline"
            style={{ width: '100%', padding: '12px' }}
          >
            <LogOut size={16} /> Cambiar Cuenta de Empresa
          </button>
        </div>
      </div>
    </div>
  );
};

export default AccountBlockedScreen;
