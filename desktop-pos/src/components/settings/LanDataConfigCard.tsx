import React, { useEffect, useState } from 'react';
import {
  FolderOpen,
  Server,
  Monitor,
  Laptop,
  Wifi,
  CheckCircle2,
  AlertTriangle,
  Copy,
  Check,
  RefreshCw,
  CloudUpload,
  CloudDownload,
  ShieldCheck,
} from 'lucide-react';
import { getDataPaths, openDataFolderInExplorer, DataPathsInfo } from '../../services/diskStorage';
import { performBackupNow, pullDataFromFirebaseCloud } from '../../services/autoBackup';
import { useAuth } from '../../context/AuthContext';
import {
  getLanConfig,
  applyLanRoleConfiguration,
  testLanConnection,
  subscribeSyncStatus,
  PcNetworkRole,
  SyncRuntimeState,
} from '../../services/lanSync';

interface LanDataConfigCardProps {
  compact?: boolean;
}

const LanDataConfigCard: React.FC<LanDataConfigCardProps> = ({ compact = false }) => {
  const { userData, companyId } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const [paths, setPaths] = useState<DataPathsInfo | null>(null);
  const [role, setRole] = useState<PcNetworkRole>(() => getLanConfig().role);
  const [principalHost, setPrincipalHost] = useState(() => getLanConfig().principalHost);
  const [port, setPort] = useState(() => String(getLanConfig().port || 17420));
  const [syncState, setSyncState] = useState<SyncRuntimeState | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [cloudAction, setCloudAction] = useState<'idle' | 'pushing' | 'pulling'>('idle');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedIp, setCopiedIp] = useState(false);

  const handleManualCloudUpload = async () => {
    setCloudAction('pushing');
    setFeedback(null);
    try {
      const res = await performBackupNow(effectiveCompanyId, userData?.name || 'Respaldo Manual');
      setFeedback({
        ok: res.success,
        text: res.success
          ? 'Copia enviada hacia la nube Firebase correctamente (tus datos locales no fueron modificados).'
          : 'No se pudo subir el respaldo a Firebase. Verifica tu conexión a internet.',
      });
    } finally {
      setCloudAction('idle');
    }
  };

  const handleManualCloudPull = async () => {
    const confirmed = window.confirm(
      '¿Seguro que deseas TRAER los datos desde la nube Firebase hacia esta PC?\n\n' +
        'Antes de reemplazar, el programa guardará una copia de seguridad automática de los datos actuales en Documentos\\SchopyPOS\\Respaldos.'
    );
    if (!confirmed) return;

    setCloudAction('pulling');
    setFeedback(null);
    try {
      const res = await pullDataFromFirebaseCloud(effectiveCompanyId);
      if (res.success) {
        const inv = res.restored.inventory || 0;
        const sales = res.restored.sales || 0;
        const cust = res.restored.customers || 0;
        const sup = res.restored.suppliers || 0;
        setFeedback({
          ok: true,
          text: `Datos restaurados desde Firebase a esta PC: ${inv} productos, ${sales} ventas, ${cust} clientes, ${sup} proveedores.`,
        });
      } else {
        setFeedback({ ok: false, text: res.message || 'No se pudieron traer los datos desde Firebase.' });
      }
    } finally {
      setCloudAction('idle');
    }
  };

  useEffect(() => {
    void getDataPaths().then(setPaths);
    return subscribeSyncStatus((s) => setSyncState(s));
  }, []);

  const handleApply = async (nextRole: PcNetworkRole = role) => {
    setBusy(true);
    setFeedback(null);
    try {
      const parsedPort = parseInt(port, 10) || 17420;
      const result = await applyLanRoleConfiguration({
        role: nextRole,
        principalHost: principalHost.trim(),
        port: parsedPort,
      });
      setRole(nextRole);
      if (nextRole === 'principal') {
        setFeedback({
          ok: result.lanStatus === 'hosting',
          text:
            result.lanStatus === 'hosting'
              ? `Esta PC ahora es la PC Principal (Servidor LAN activo en ${result.lanUrls[0] || `puerto ${parsedPort}`}).`
              : 'No se pudo abrir el puerto LAN. Verifica que otro programa no use ese puerto.',
        });
      } else if (nextRole === 'secondary') {
        setFeedback({
          ok: result.lanStatus === 'connected',
          text:
            result.lanStatus === 'connected'
              ? `Conectado correctamente a la PC Principal (${result.principalUrl}).`
              : 'Configuración guardada, pero no se detectó respuesta de la PC Principal. Verifica la IP y que esté encendida.',
        });
      } else {
        setFeedback({ ok: true, text: 'Modo PC Única activo (carpeta visible + respaldo en Firebase).' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const parsedPort = parseInt(port, 10) || 17420;
      const res = await testLanConnection(principalHost, parsedPort);
      setFeedback({
        ok: res.ok,
        text: res.ok
          ? `¡Conexión LAN exitosa con "${res.hostName || 'PC Principal'}" (${res.url})!`
          : res.error || 'No se pudo conectar.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handlePrincipalHostChange = (raw: string) => {
    const cleaned = raw.replace(/^https?:\/\//i, '').trim();
    const match = cleaned.match(/^([^:]+):(\d{2,5})$/);
    if (match) {
      setPrincipalHost(match[1]);
      setPort(match[2]);
    } else {
      setPrincipalHost(raw);
    }
  };

  const detectedIps = paths?.lanIps && paths.lanIps.length > 0 ? paths.lanIps : ['127.0.0.1'];
  const primaryLanIp = detectedIps[0];
  const copyAddress = (ip = primaryLanIp) => {
    const val = `${ip}:${parseInt(port, 10) || 17420}`;
    void navigator.clipboard?.writeText(val);
    setCopiedIp(true);
    setTimeout(() => setCopiedIp(false), 2000);
  };

  return (
    <div className="card" style={{ padding: compact ? '20px' : '24px' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          borderBottom: '1px solid var(--border-light)',
          paddingBottom: '14px',
          marginBottom: '18px',
        }}
      >
        <div>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Server size={20} color="var(--accent-primary)" /> Red LAN (PC Principal) y Carpeta de Datos Visible
          </h2>
          <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Los datos reales viven en esta PC / red LAN. Firebase solo recibe copias hacia la nube y nunca sobrescribe tus datos automáticamente.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-outline"
          onClick={() => void openDataFolderInExplorer()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            borderColor: 'var(--accent-primary)',
            color: 'var(--accent-primary)',
            fontWeight: 700,
          }}
        >
          <FolderOpen size={16} /> Abrir Carpeta en Explorador
        </button>
      </div>

      {/* Ruta física visible en Windows */}
      <div
        style={{
          padding: '12px 14px',
          borderRadius: '10px',
          background: 'var(--bg-app)',
          border: '1px solid var(--border-medium)',
          marginBottom: '18px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
            Ubicación real de archivos de datos en esta PC
          </div>
          <div style={{ fontFamily: 'monospace', fontSize: '0.86rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '2px', wordBreak: 'break-all' }}>
            {paths?.rootDir || 'Documentos\\SchopyPOS'}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>
            Subcarpetas: <b>Datos</b> (JSON atómicos) · <b>Respaldos</b> · <b>Reportes_Excel</b> · <b>Reportes_PDF</b>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-outline" style={{ padding: '6px 10px', fontSize: '0.76rem' }} onClick={() => void openDataFolderInExplorer('Datos')}>
            Datos
          </button>
          <button type="button" className="btn btn-outline" style={{ padding: '6px 10px', fontSize: '0.76rem' }} onClick={() => void openDataFolderInExplorer('Reportes_Excel')}>
            Excel
          </button>
          <button type="button" className="btn btn-outline" style={{ padding: '6px 10px', fontSize: '0.76rem' }} onClick={() => void openDataFolderInExplorer('Respaldos')}>
            Respaldos
          </button>
        </div>
      </div>

      {/* Selector de Rol de PC en LAN */}
      <div style={{ marginBottom: '16px' }}>
        <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '8px' }}>
          Rol de esta computadora en tu negocio
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: '10px' }}>
          {[
            {
              id: 'principal' as PcNetworkRole,
              title: 'PC Principal (Servidor LAN)',
              desc: 'Dueña de los datos en disco y LAN. Envía copias solo de ida hacia Firebase (nunca se sobrescribe sola).',
              icon: Server,
            },
            {
              id: 'secondary' as PcNetworkRole,
              title: 'PC Caja Secundaria (LAN)',
              desc: 'Trabaja 100% contra la PC Principal por IP/LAN (sin tocar Firebase ni depender de internet).',
              icon: Monitor,
            },
            {
              id: 'standalone' as PcNetworkRole,
              title: 'PC Única (Independiente)',
              desc: 'Datos en disco visible local y respaldo unidireccional hacia Firebase (solo PC → Nube).',
              icon: Laptop,
            },
          ].map((opt) => {
            const Icon = opt.icon;
            const active = role === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={busy}
                onClick={() => {
                  setRole(opt.id);
                  if (opt.id !== 'secondary') {
                    void handleApply(opt.id);
                  }
                }}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: `2px solid ${active ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                  background: active ? 'var(--accent-primary-light)' : 'var(--bg-app)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 800, fontSize: '0.86rem', color: active ? 'var(--accent-primary)' : 'var(--text-primary)' }}>
                  <Icon size={17} /> {opt.title}
                </div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                  {opt.desc}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Detalle cuando es PC Principal */}
      {role === 'principal' && (
        <div
          style={{
            padding: '14px 16px',
            borderRadius: '12px',
            background: 'rgba(16, 185, 129, 0.08)',
            border: '1px solid rgba(16, 185, 129, 0.35)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700, fontSize: '0.88rem', color: 'var(--accent-success)' }}>
                <Wifi size={16} />
                {syncState?.lanStatus === 'hosting'
                  ? 'Servidor LAN Activo en esta PC Principal'
                  : 'Configurado como PC Principal'}
              </div>
              <p style={{ margin: '4px 0 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                En las otras PCs (Cajas Secundarias), escribe esta IP LAN:
                <strong style={{ marginLeft: '6px', fontFamily: 'monospace', color: 'var(--text-primary)' }}>
                  {primaryLanIp}:{parseInt(port, 10) || 17420}
                </strong>
              </p>
              {detectedIps.length > 1 && (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px', alignItems: 'center' }}>
                  <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>Otras IPs detectadas:</span>
                  {detectedIps.slice(1).map((ip) => (
                    <button
                      key={ip}
                      type="button"
                      onClick={() => copyAddress(ip)}
                      style={{
                        padding: '2px 7px',
                        borderRadius: '6px',
                        border: '1px solid var(--border-medium)',
                        background: 'var(--bg-card)',
                        fontFamily: 'monospace',
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                      }}
                    >
                      {ip}:{parseInt(port, 10) || 17420}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => copyAddress(primaryLanIp)}
              style={{ padding: '7px 12px', fontSize: '0.8rem', fontWeight: 700 }}
            >
              {copiedIp ? <><Check size={14} color="var(--accent-success)" /> Copiado</> : <><Copy size={14} /> Copiar IP</>}
            </button>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', borderTop: '1px dashed rgba(16,185,129,0.3)', paddingTop: '8px', lineHeight: 1.45 }}>
            <b>Tip:</b> Si Windows Firewall pide permiso al activar esta opción, pulsa <b>Permitir acceso</b> en redes privadas.
            Todas las cajas conectadas a esta IP trabajarán juntas por cable/Wi-Fi incluso si se cae el internet.
          </div>
        </div>
      )}

      {/* Detalle cuando es PC Secundaria */}
      {role === 'secondary' && (
        <div
          style={{
            padding: '14px 16px',
            borderRadius: '12px',
            background: 'var(--bg-app)',
            border: '1px solid var(--border-medium)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 110px', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                IP de la PC Principal en tu red LAN
              </label>
              <input
                type="text"
                value={principalHost}
                onChange={(e) => handlePrincipalHostChange(e.target.value)}
                placeholder="Ej. 192.168.1.15 o 192.168.1.15:17420"
                style={{
                  width: '100%',
                  padding: '9px 12px',
                  borderRadius: '8px',
                  border: '1px solid var(--border-medium)',
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  fontFamily: 'monospace',
                  fontWeight: 700,
                }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px' }}>
                Puerto
              </label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                style={{
                  width: '100%',
                  padding: '9px 10px',
                  borderRadius: '8px',
                  border: '1px solid var(--border-medium)',
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  fontFamily: 'monospace',
                  fontWeight: 700,
                }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => void handleTest()}
              disabled={testing || !principalHost.trim()}
              style={{ fontWeight: 700 }}
            >
              <RefreshCw size={15} /> {testing ? 'Probando...' : 'Probar Conexión LAN'}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleApply('secondary')}
              disabled={busy || !principalHost.trim()}
              style={{ fontWeight: 700 }}
            >
              Conectar a PC Principal
            </button>
          </div>
        </div>
      )}

      {/* Control manual de respaldo unidireccional Firebase (solo en PC Principal o Única) */}
      {role !== 'secondary' && (
        <div
          style={{
            marginTop: '14px',
            padding: '14px 16px',
            borderRadius: '12px',
            background: 'var(--bg-app)',
            border: '1px solid var(--border-medium)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', fontWeight: 700, color: 'var(--text-primary)' }}>
            <ShieldCheck size={17} color="var(--accent-success)" />
            Firebase en modo Solo Respaldo (PC → Nube)
          </div>
          <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            Firebase <strong>nunca sobrescribe ni borra</strong> tus productos, ventas, clientes o proveedores automáticamente.
            Solo envía copias hacia la nube. Si alguna vez cambias de PC o deseas recuperar datos de la nube, usa el botón manual de abajo.
          </p>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-outline"
              disabled={cloudAction !== 'idle'}
              onClick={() => void handleManualCloudUpload()}
              style={{ fontWeight: 700, fontSize: '0.8rem', borderColor: 'var(--accent-success)', color: 'var(--accent-success)' }}
            >
              <CloudUpload size={15} /> {cloudAction === 'pushing' ? 'Subiendo a Firebase...' : 'Subir Respaldo a Firebase (PC → Nube)'}
            </button>
            <button
              type="button"
              className="btn btn-outline"
              disabled={cloudAction !== 'idle'}
              onClick={() => void handleManualCloudPull()}
              style={{ fontWeight: 700, fontSize: '0.8rem', borderColor: '#D97706', color: '#B45309' }}
            >
              <CloudDownload size={15} /> {cloudAction === 'pulling' ? 'Trayendo desde Firebase...' : 'Traer Datos desde Firebase (Nube → PC)'}
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          style={{
            marginTop: '12px',
            padding: '10px 14px',
            borderRadius: '8px',
            background: feedback.ok ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
            color: feedback.ok ? 'var(--accent-success)' : 'var(--accent-danger)',
            border: `1px solid ${feedback.ok ? 'var(--accent-success)' : 'var(--accent-danger)'}`,
            fontSize: '0.82rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          {feedback.ok ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>{feedback.text}</span>
        </div>
      )}
    </div>
  );
};

export default LanDataConfigCard;

