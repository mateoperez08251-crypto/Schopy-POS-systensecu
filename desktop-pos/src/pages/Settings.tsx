import React, { useState, useEffect, useRef } from 'react';
import {
  Store,
  Settings as SettingsIcon,
  Printer,
  Shield,
  Save,
  Percent,
  MapPin,
  Phone,
  FileText,
  Mic,
  Volume2,
  Download,
  Trash2,
  CheckCircle2,
  BookOpen,
  Lock,
  Languages,
  Snowflake,
  ShieldCheck,
  ImagePlus,
  Upload,
} from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuth } from '../context/AuthContext';
import { useBusiness } from '../context/BusinessContext';
import { useVoiceAssistant } from '../context/VoiceAssistantContext';
import { BUSINESS_TYPES, BusinessTypeId } from '../config/businessTypes';
import { saleModule, type NcfSequences } from '../domain/sales';
import { store } from '../services/store';
import AdminAuthorizationModal from '../components/AdminAuthorizationModal';
import LanDataConfigCard from '../components/settings/LanDataConfigCard';
import { useSeasonalTheme, SeasonalPref } from '../context/SeasonalThemeContext';
import { LANGUAGES, useLanguage } from '../i18n/LanguageContext';
import { processStoreLogoFile } from '../utils/storeLogo';

const Settings: React.FC = () => {
  const { currentUser, refreshSettings, companyId } = useAuth();
  const { businessType, applyBusinessTypeLocally } = useBusiness();
  const voiceCtx = useVoiceAssistant();
  const { language, setLanguage, t } = useLanguage();
  const seasonal = useSeasonalTheme();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });

  // Config States
  const [companyName, setCompanyName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoDragging, setLogoDragging] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [taxId, setTaxId] = useState('');

  const [currency, setCurrency] = useState('$');
  const [taxRate, setTaxRate] = useState('16');
  const [taxEnabled, setTaxEnabled] = useState(true);

  const [ticketFooter, setTicketFooter] = useState('¡Gracias por su compra!');

  const [printerName, setPrinterName] = useState('');
  const [autoOpenDrawer, setAutoOpenDrawer] = useState(true);

  const [ncfConsumoSequence, setNcfConsumoSequence] = useState(1);
  const [ncfCreditoSequence, setNcfCreditoSequence] = useState(1);
  const [ncfBaseline, setNcfBaseline] = useState<NcfSequences | null>(null);

  const [requirePinForDiscount, setRequirePinForDiscount] = useState(false);
  const [requirePinForDelete, setRequirePinForDelete] = useState(false);
  const [skipPinLogin, setSkipPinLogin] = useState(false);

  // Cambio de PIN (Solo Admin)
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [isChangingPin, setIsChangingPin] = useState(false);

  useEffect(() => {
    const loadSettings = async () => {
      setLoading(true);
      try {
        const stored = localStorage.getItem('schopy_store_settings');
        if (stored) {
          const data = JSON.parse(stored);
          if (data.companyName) setCompanyName(data.companyName);
          if (typeof data.logoUrl === 'string') setLogoUrl(data.logoUrl);
          if (data.address) setAddress(data.address);
          if (data.phone) setPhone(data.phone);
          if (data.taxId) setTaxId(data.taxId);
          if (data.currency) setCurrency(data.currency);
          if (data.taxRate !== undefined) setTaxRate(data.taxRate.toString());
          if (data.taxEnabled !== undefined) setTaxEnabled(data.taxEnabled);
          if (data.ticketFooter) setTicketFooter(data.ticketFooter);
          if (data.printerName) setPrinterName(data.printerName);
          if (data.autoOpenDrawer !== undefined) setAutoOpenDrawer(data.autoOpenDrawer);
          if (data.requirePinForDiscount !== undefined) setRequirePinForDiscount(data.requirePinForDiscount);
          if (data.requirePinForDelete !== undefined) setRequirePinForDelete(data.requirePinForDelete);
          if (data.skipPinLogin !== undefined) setSkipPinLogin(Boolean(data.skipPinLogin));
        }
        // Lectura autoritativa de secuencias NCF desde SQLite WAL / LAN (ADR-0001)
        const ncfRes = await saleModule.ncf.readSequences();
        if (ncfRes.ok) {
          setNcfCreditoSequence(ncfRes.value.credito);
          setNcfConsumoSequence(ncfRes.value.consumo);
          setNcfBaseline({ credito: ncfRes.value.credito, consumo: ncfRes.value.consumo });
        }
      } catch (err) {
        console.error('Error loading settings:', err);
      }
      setLoading(false);
    };
    loadSettings();
  }, []);

  const persistStoreLogo = async (nextLogo: string, feedbackText: string) => {
    setLogoUrl(nextLogo);
    try {
      const existing = JSON.parse(localStorage.getItem('schopy_store_settings') || '{}');
      const nextSettings = { ...existing, logoUrl: nextLogo };
      localStorage.setItem('schopy_store_settings', JSON.stringify(nextSettings));
      refreshSettings();
      const effectiveCid = companyId || currentUser?.companyId;
      if (effectiveCid && effectiveCid !== 'local') {
        void setDoc(doc(db, 'companies', effectiveCid), { logoUrl: nextLogo }, { merge: true }).catch(() => {});
      }
      setMessage({ type: 'success', text: feedbackText });
      setTimeout(() => setMessage({ type: '', text: '' }), 3500);
    } catch (err) {
      console.error(err);
      setMessage({ type: 'error', text: 'No se pudo guardar el logo de la tienda.' });
    }
  };

  const handleLogoFileSelected = async (file?: File | null) => {
    if (!file || logoBusy) return;
    setLogoBusy(true);
    setMessage({ type: '', text: '' });
    try {
      const processed = await processStoreLogoFile(file);
      await persistStoreLogo(
        processed,
        'Logo de la tienda guardado. Ya se aplica automáticamente en todos los servicios, tickets, PDFs y Excel.'
      );
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'No se pudo procesar la imagen seleccionada.' });
    } finally {
      setLogoBusy(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  };

  const handleRemoveLogo = async () => {
    if (logoBusy) return;
    setLogoBusy(true);
    try {
      await persistStoreLogo('', 'Logo de la tienda eliminado. Se usará el ícono predeterminado.');
    } finally {
      setLogoBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser) return;

    setIsSaving(true);
    setMessage({ type: '', text: '' });

    try {
      const existing = JSON.parse(localStorage.getItem('schopy_store_settings') || '{}');
      const { ncfConsumoSequence: _oldB02, ncfCreditoSequence: _oldB01, ...restExisting } = existing;
      const settingsData = {
        ...restExisting,
        companyName,
        logoUrl,
        address,
        phone,
        taxId,
        currency,
        taxRate: parseFloat(taxRate) || 0,
        taxEnabled,
        ticketFooter,
        printerName,
        autoOpenDrawer,
        requirePinForDiscount,
        requirePinForDelete,
        skipPinLogin,
      };
      localStorage.setItem('schopy_store_settings', JSON.stringify(settingsData));

      // Solo actualiza en SQLite WAL / LAN si el usuario cambió explícitamente B01 o B02 (ADR-0001)
      if (ncfBaseline) {
        const ncfSave = await saleModule.ncf.saveIfChanged(ncfBaseline, {
          credito: Number(ncfCreditoSequence) || 1,
          consumo: Number(ncfConsumoSequence) || 1,
        });
        if (!ncfSave.ok) {
          setMessage({ type: 'error', text: ncfSave.error.message });
          setIsSaving(false);
          return;
        }
        setNcfBaseline({ credito: ncfSave.value.snapshot.credito, consumo: ncfSave.value.snapshot.consumo });
        setNcfCreditoSequence(ncfSave.value.snapshot.credito);
        setNcfConsumoSequence(ncfSave.value.snapshot.consumo);
      }
      refreshSettings();

      const effectiveCid = companyId || currentUser?.companyId;
      if (effectiveCid && effectiveCid !== 'local') {
        void setDoc(
          doc(db, 'companies', effectiveCid),
          { companyName, logoUrl },
          { merge: true }
        ).catch(() => {});
      }

      if (newPin.length === 4) {
        if (currentUser.pin && currentUser.pin !== currentPin) {
          setMessage({ type: 'error', text: 'Configuración guardada. Pero el PIN actual es incorrecto, no se cambió el PIN.' });
          setIsSaving(false);
          return;
        }
        await store.staff.update(currentUser.id, { pin: newPin });
        setCurrentPin('');
        setNewPin('');
        sessionStorage.setItem('schopy_active_pin', newPin);
        currentUser.pin = newPin;
        setMessage({ type: 'success', text: 'Configuración y nuevo PIN guardados exitosamente.' });
      } else {
        setMessage({ type: 'success', text: 'Configuración guardada exitosamente.' });
      }

      setTimeout(() => setMessage({ type: '', text: '' }), 3000);
    } catch (err) {
      console.error(err);
      setMessage({ type: 'error', text: 'Error al guardar la configuración.' });
    }

    setIsSaving(false);
  };

  const handleChangePin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!currentUser) return;

    if (currentUser.pin && currentUser.pin !== currentPin) {
      setMessage({ type: 'error', text: 'El PIN actual es incorrecto.' });
      return;
    }

    if (newPin.length !== 4) {
      setMessage({ type: 'error', text: 'El nuevo PIN debe tener exactamente 4 dígitos numéricos.' });
      return;
    }

    setIsChangingPin(true);
    setMessage({ type: '', text: '' });

    try {
      await store.staff.update(currentUser.id, { pin: newPin });
      setMessage({ type: 'success', text: 'PIN actualizado exitosamente. En el próximo inicio de sesión, usa tu nuevo PIN.' });
      setCurrentPin('');
      setNewPin('');
      sessionStorage.setItem('schopy_active_pin', newPin);
      currentUser.pin = newPin;
    } catch (err) {
      console.error(err);
      setMessage({ type: 'error', text: 'Error al cambiar el PIN.' });
    }

    setIsChangingPin(false);
  };

  if (loading) {
    return (
      <div style={{ padding: '24px', height: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
        <div className="loader"><svg viewBox="0 0 80 80"><circle r="32" cy="40" cx="40" id="test"></circle></svg></div>
      </div>
    );
  }

  return (
    <div style={{ padding: '24px', maxWidth: '900px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800, margin: 0, display: 'flex', alignItems: 'center', gap: '12px' }}>
            <SettingsIcon size={28} color="var(--accent-primary)" /> Configuración
          </h1>
          <p style={{ color: 'var(--text-secondary)', margin: '4px 0 0 0' }}>Personaliza tu punto de venta, acceso, tickets y asistente de voz</p>
        </div>
        <button onClick={handleSave} disabled={isSaving} className="btn btn-primary" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Save size={18} /> {isSaving ? 'Guardando...' : 'Guardar Cambios (Enter)'}
        </button>
      </div>

      {message.text && (
        <div
          style={{
            padding: '12px 16px',
            marginBottom: '24px',
            borderRadius: '8px',
            background: message.type === 'success' ? 'var(--accent-success-light)' : 'var(--accent-danger-light)',
            color: message.type === 'success' ? 'var(--accent-success)' : 'var(--accent-danger)',
            border: `1px solid ${message.type === 'success' ? 'var(--accent-success)' : 'var(--accent-danger)'}`,
            fontWeight: 600,
          }}
        >
          {message.text}
        </div>
      )}

      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        {/* Sección: Asistente de Voz IA (Opción Activable Interna · 1 Solo Modelo Optimizado) */}
        {voiceCtx && (
          <div
            className="card"
            style={{
              padding: '24px',
              border: voiceCtx.isEnabled ? '1px solid var(--accent-primary)' : '1px solid var(--border-light)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-light)', paddingBottom: '14px', marginBottom: '18px', gap: '16px' }}>
              <div>
                <h2 style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Mic size={20} color="var(--accent-primary)" /> Asistente de Voz IA & Guía Interactiva
                </h2>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Vende, factura, consulta el inventario por micrófono y aprende el sistema con guía visual paso a paso.
                </p>
              </div>

              {voiceCtx.canUseVoicePremium ? (
                <div className="toggle-switch" title="Activar o desactivar el Asistente de Voz IA">
                  <label className="switch-label">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={voiceCtx.isEnabled}
                      onChange={(e) => voiceCtx.setVoiceAiEnabled(e.target.checked)}
                    />
                    <span className="slider"></span>
                  </label>
                </div>
              ) : (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '6px 12px',
                    borderRadius: '999px',
                    background: 'var(--accent-primary-light)',
                    color: 'var(--accent-primary)',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Lock size={13} /> Función Premium
                </span>
              )}
            </div>

            {!voiceCtx.canUseVoicePremium ? (
              <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', margin: 0 }}>
                Esta opción está controlada por tu plan. Contacta a soporte técnico para habilitar el Asistente de Voz IA en tu tienda.
              </p>
            ) : !voiceCtx.isEnabled ? (
              <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', margin: 0 }}>
                Desactivado (0 MB de RAM en uso). Enciende el interruptor de arriba si deseas facturar y recibir guías por micrófono.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                {/* Bloque del Modelo Único Optimizado (8 GB RAM) */}
                <div
                  style={{
                    padding: '16px',
                    borderRadius: '12px',
                    background: 'var(--bg-app)',
                    border: '1px solid var(--border-light)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                    <div>
                      <div style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                        Modelo Único: {voiceCtx.modelStatus.modelName}
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                        PC detectada: {voiceCtx.hardwareInfo.totalRamGb} GB RAM ({voiceCtx.hardwareInfo.availableRamGb} GB libres) · Consumo máximo ~1.3 GB RAM
                      </div>
                    </div>

                    {voiceCtx.modelStatus.installed ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.8rem', fontWeight: 700, color: 'var(--accent-success)' }}>
                          <CheckCircle2 size={16} /> Listo en esta PC
                        </span>
                        <button
                          type="button"
                          onClick={voiceCtx.uninstallSingleModel}
                          className="btn btn-outline"
                          style={{ padding: '6px 10px', fontSize: '0.76rem', color: 'var(--accent-danger)' }}
                        >
                          <Trash2 size={13} /> Desinstalar
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={voiceCtx.installSingleModel}
                        disabled={voiceCtx.installProgress !== null}
                        className="btn btn-primary"
                        style={{ padding: '8px 14px', fontSize: '0.82rem' }}
                      >
                        <Download size={15} />
                        {voiceCtx.installProgress ? 'Instalando...' : 'Descargar Asistente Local (~1 GB)'}
                      </button>
                    )}
                  </div>

                  {voiceCtx.installProgress && (
                    <div>
                      <div className="flex-between" style={{ fontSize: '0.76rem', fontWeight: 600, marginBottom: '6px', color: 'var(--accent-primary)' }}>
                        <span>{voiceCtx.installProgress.stage}</span>
                        <span>{voiceCtx.installProgress.percent}%</span>
                      </div>
                      <div style={{ width: '100%', height: '8px', borderRadius: '99px', background: 'var(--border-medium)', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${voiceCtx.installProgress.percent}%`,
                            height: '100%',
                            background: 'var(--accent-primary)',
                            transition: 'width 0.25s ease',
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Voz Natural + Micrófono */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Voz Neuronal Natural (Español)
                    </label>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <select
                        value={voiceCtx.voiceGender}
                        onChange={(e) => voiceCtx.setVoiceGender(e.target.value as any)}
                        style={{ flex: 1, padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }}
                      >
                        <option value="female">Femenina Natural (Dominicana / Latina)</option>
                        <option value="male">Masculina Natural (Dominicana / Latina)</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => voiceCtx.testNaturalVoice()}
                        className="btn btn-outline"
                        style={{ padding: '0 12px', whiteSpace: 'nowrap' }}
                      >
                        <Volume2 size={15} /> Probar
                      </button>
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                      Micrófono de Caja
                    </label>
                    <select
                      value={voiceCtx.selectedMicId}
                      onChange={(e) => voiceCtx.setSelectedMicId(e.target.value)}
                      style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }}
                    >
                      <option value="">Micrófono predeterminado de Windows</option>
                      {voiceCtx.availableMics.map((m, i) => (
                        <option key={m.deviceId || i} value={m.deviceId}>
                          {m.label || `Micrófono ${i + 1}`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Preferencias de uso + Prueba de Guía Interactiva */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '18px', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '18px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.86rem', fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={voiceCtx.handsFreeMode}
                        onChange={(e) => voiceCtx.setHandsFreeMode(e.target.checked)}
                        style={{ width: '16px', height: '16px', accentColor: 'var(--accent-primary)' }}
                      />
                      Escucha continua (Manos Libres · Atajo F4)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.86rem', fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={voiceCtx.autoPrintVoiceSales}
                        onChange={(e) => voiceCtx.setAutoPrintVoiceSales(e.target.checked)}
                        style={{ width: '16px', height: '16px', accentColor: 'var(--accent-primary)' }}
                      />
                      Imprimir recibo al cobrar por voz
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() => voiceCtx.startGuide('cash-close', true)}
                    className="btn btn-outline"
                    style={{ fontSize: '0.8rem', borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }}
                  >
                    <BookOpen size={14} /> Probar Guía Interactiva
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Sección: Datos de la Empresa (Identidad Global para todos los servicios) */}
        <div className="card" style={{ padding: '24px' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--border-light)', paddingBottom: '12px' }}>
            <Store size={20} color="var(--accent-primary)" /> Datos de la Empresa y Logo Global (Todos los Servicios)
          </h2>

          {/* Bloque de Logo Global de la Tienda */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setLogoDragging(true);
            }}
            onDragLeave={() => setLogoDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setLogoDragging(false);
              void handleLogoFileSelected(e.dataTransfer.files?.[0]);
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '18px',
              flexWrap: 'wrap',
              padding: '16px',
              marginBottom: '20px',
              borderRadius: '12px',
              background: 'var(--bg-app)',
              border: `2px dashed ${logoDragging ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
              transition: 'border-color 0.2s ease',
            }}
          >
            <div
              style={{
                width: '88px',
                height: '88px',
                borderRadius: '14px',
                border: '1px solid var(--border-medium)',
                background: 'var(--bg-card)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
                flexShrink: 0,
                padding: '6px',
              }}
            >
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt="Logo de la tienda"
                  style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' }}
                />
              ) : (
                <ImagePlus size={30} color="var(--text-muted)" />
              )}
            </div>

            <div style={{ flex: 1, minWidth: '220px' }}>
              <div style={{ fontSize: '0.94rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                Logo de tu Tienda / Negocio
              </div>
              <p style={{ margin: '4px 0 12px', fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                Sube o arrastra tu logo (PNG, JPG, WEBP o SVG). Se aplicará automáticamente en <strong>todos los servicios</strong>:
                barra lateral, tickets de venta, recibos y órdenes de Servicio Técnico, cortes de caja, comprobantes PDF y reportes Excel.
              </p>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  onChange={(e) => void handleLogoFileSelected(e.target.files?.[0])}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  disabled={logoBusy}
                  onClick={() => logoInputRef.current?.click()}
                  className="btn btn-primary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', padding: '8px 14px', fontSize: '0.84rem' }}
                >
                  <Upload size={15} /> {logoBusy ? 'Procesando...' : logoUrl ? 'Cambiar Logo' : 'Subir Logo'}
                </button>
                {logoUrl && (
                  <button
                    type="button"
                    disabled={logoBusy}
                    onClick={() => void handleRemoveLogo()}
                    className="btn btn-outline"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '8px 12px',
                      fontSize: '0.82rem',
                      color: 'var(--accent-danger)',
                      borderColor: 'var(--accent-danger)',
                    }}
                  >
                    <Trash2 size={14} /> Quitar Logo
                  </button>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Nombre de la Tienda</label>
              <input type="text" value={companyName} onChange={(e) => setCompanyName(e.target.value)} style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>RNC / Cédula</label>
              <div style={{ position: 'relative' }}>
                <FileText size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input type="text" value={taxId} onChange={(e) => setTaxId(e.target.value)} placeholder="Ej. 130123456" style={{ width: '100%', padding: '10px 10px 10px 36px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
              </div>
            </div>
            <div style={{ gridColumn: 'span 2' }}>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Dirección</label>
              <div style={{ position: 'relative' }}>
                <MapPin size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Calle Principal 123..." style={{ width: '100%', padding: '10px 10px 10px 36px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Teléfono</label>
              <div style={{ position: 'relative' }}>
                <Phone size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input type="text" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 234 567 890" style={{ width: '100%', padding: '10px 10px 10px 36px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
              </div>
            </div>
          </div>
        </div>

        {/* Sección: Tipo de Negocio (protegido con la cuenta maestra de Firebase) */}
        {currentUser?.role === 'admin' && (
          <div className="card" style={{ padding: '24px' }}>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Store size={20} color="var(--accent-primary)" /> {t('settings.business.title')}
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: '220px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Lock size={15} color="var(--text-muted)" />
                {businessType ? BUSINESS_TYPES[businessType].label : '—'}
              </div>
              <button type="button" className="btn btn-outline" onClick={() => setAuthModalOpen(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                <ShieldCheck size={16} /> {t('settings.business.change')}
              </button>
            </div>
            <p style={{ margin: '8px 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
              {t('settings.business.desc')} {t('settings.business.locked')}
            </p>
            <AdminAuthorizationModal
              isOpen={authModalOpen}
              companyId={companyId || currentUser?.companyId || ''}
              currentType={businessType}
              initialTarget={null}
              onClose={() => setAuthModalOpen(false)}
              onAuthorized={(newType: BusinessTypeId, authorizedBy: string) => {
                const previous = businessType ? BUSINESS_TYPES[businessType].label : 'Sin definir';
                applyBusinessTypeLocally(newType);
                setAuthModalOpen(false);
                setMessage({ type: 'success', text: t('auth.success', { type: BUSINESS_TYPES[newType].label }) });
                setTimeout(() => setMessage({ type: '', text: '' }), 3500);
                void store.auditLogs.log({
                  companyId: companyId || currentUser?.companyId || 'local',
                  userId: currentUser?.id || 'local',
                  userName: currentUser?.name || 'Administrador',
                  action: 'Tipo de Negocio Cambiado',
                  details: `De "${previous}" a "${BUSINESS_TYPES[newType].label}". Autorizado por ${authorizedBy}.`,
                  severity: 'warning',
                });
              }}
            />
          </div>
        )}

        {/* Sección: Idioma del Sistema */}
        <div className="card" style={{ padding: '24px' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Languages size={20} color="var(--accent-primary)" /> {t('settings.language.title')}
          </h2>
          <p style={{ margin: '0 0 14px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>{t('settings.language.desc')}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px' }}>
            {LANGUAGES.map((lang) => {
              const active = language === lang.code;
              return (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => setLanguage(lang.code)}
                  aria-pressed={active}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 14px', borderRadius: '10px', cursor: 'pointer',
                    border: `2px solid ${active ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                    background: active ? 'var(--accent-primary-light, rgba(99,102,241,0.1))' : 'var(--bg-app)',
                    color: 'var(--text-primary)', fontWeight: active ? 700 : 500, fontSize: '0.92rem', textAlign: 'left',
                  }}
                >
                  <span style={{ fontSize: '1.3rem' }}>{lang.flag}</span>
                  {lang.label}
                  {active && <CheckCircle2 size={16} color="var(--accent-primary)" style={{ marginLeft: 'auto' }} />}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sección: Tema Estacional */}
        <div className="card" style={{ padding: '24px' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Snowflake size={20} color="var(--accent-primary)" /> {t('settings.seasonal.title')}
            {seasonal.isChristmas && (
              <span style={{ marginLeft: '8px', fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: '999px', background: 'rgba(16,185,129,0.12)', color: 'var(--accent-success)' }}>
                🎄 {t('settings.seasonal.activeNow')}
              </span>
            )}
          </h2>
          <p style={{ margin: '0 0 14px', fontSize: '0.82rem', color: 'var(--text-muted)' }}>{t('settings.seasonal.desc')}</p>
          {seasonal.forcedByAdmin && (
            <p style={{ margin: '0 0 12px', fontSize: '0.82rem', color: 'var(--accent-primary)', fontWeight: 600 }}>{t('settings.seasonal.forced')}</p>
          )}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', opacity: seasonal.forcedByAdmin ? 0.55 : 1 }}>
            {(['auto', 'always', 'off'] as SeasonalPref[]).map((p) => {
              const active = seasonal.pref === p;
              return (
                <button
                  key={p}
                  type="button"
                  disabled={seasonal.forcedByAdmin}
                  onClick={() => seasonal.setPref(p)}
                  className={active ? 'btn btn-primary' : 'btn btn-outline'}
                  style={{ padding: '9px 14px', fontSize: '0.86rem' }}
                >
                  {t(p === 'auto' ? 'settings.seasonal.auto' : p === 'always' ? 'settings.seasonal.always' : 'settings.seasonal.off')}
                </button>
              );
            })}
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '14px', cursor: 'pointer', fontSize: '0.88rem', fontWeight: 500 }}>
            <input
              type="checkbox"
              checked={seasonal.reduceMotion}
              onChange={(e) => seasonal.setReduceMotion(e.target.checked)}
              style={{ width: '18px', height: '18px', accentColor: 'var(--accent-primary)' }}
            />
            {t('settings.seasonal.reduceMotion')}
          </label>
        </div>

        {/* Sección: Preferencias del Sistema */}
        <div className="card" style={{ padding: '24px' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--border-light)', paddingBottom: '12px' }}>
            <SettingsIcon size={20} color="var(--accent-primary)" /> Preferencias del Sistema
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Símbolo de Moneda</label>
              <select value={currency} onChange={(e) => setCurrency(e.target.value)} style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }}>
                <option value="$">$ (Dólares / Pesos)</option>
                <option value="€">€ (Euros)</option>
                <option value="£">£ (Libras)</option>
                <option value="Bs">Bs (Bolívares)</option>
                <option value="S/">S/ (Soles)</option>
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>ITBIS / Impuesto (%)</label>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                <div style={{ position: 'relative', flex: 1 }}>
                  <Percent size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input type="number" step="0.1" min="0" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} onWheel={(e) => (e.target as HTMLInputElement).blur()} placeholder="Ej. 18" disabled={!taxEnabled} style={{ width: '100%', padding: '10px 10px 10px 36px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none', opacity: taxEnabled ? 1 : 0.5 }} />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', whiteSpace: 'nowrap', fontSize: '0.9rem', fontWeight: 600 }}>
                  <input type="checkbox" checked={taxEnabled} onChange={(e) => setTaxEnabled(e.target.checked)} style={{ width: '18px', height: '18px', accentColor: 'var(--accent-primary)' }} />
                  Activar IVA
                </label>
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginTop: '16px', borderTop: '1px dashed var(--border-medium)', paddingTop: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Secuencia NCF (Consumo B02)</label>
              <input type="number" min="1" value={ncfConsumoSequence} onChange={(e) => setNcfConsumoSequence(parseInt(e.target.value) || 1)} onWheel={(e) => (e.target as HTMLInputElement).blur()} style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Siguiente: B02{String(ncfConsumoSequence).padStart(8, '0')}</span>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Secuencia NCF (Crédito B01)</label>
              <input type="number" min="1" value={ncfCreditoSequence} onChange={(e) => setNcfCreditoSequence(parseInt(e.target.value) || 1)} onWheel={(e) => (e.target as HTMLInputElement).blur()} style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Siguiente: B01{String(ncfCreditoSequence).padStart(8, '0')}</span>
            </div>
          </div>
        </div>

        {/* Sección: Red LAN (PC Principal) y Carpeta de Datos Visible */}
        <LanDataConfigCard />

        {/* Sección: Impresión */}
        <div className="card" style={{ padding: '24px' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--border-light)', paddingBottom: '12px' }}>
            <Printer size={20} color="var(--accent-primary)" /> Configuración de Impresión
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Nombre de Impresora Térmica en Windows</label>
              <input type="text" value={printerName} onChange={(e) => setPrinterName(e.target.value)} placeholder="Ej. XP-80C o POS-58" style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
              <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '6px' }}>Requerido para abrir la caja registradora de forma directa.</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-start', paddingTop: '32px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', whiteSpace: 'nowrap', fontSize: '0.9rem', fontWeight: 600 }}>
                <input type="checkbox" checked={autoOpenDrawer} onChange={(e) => setAutoOpenDrawer(e.target.checked)} style={{ width: '18px', height: '18px', accentColor: 'var(--accent-primary)' }} />
                Abrir caja registradora al cobrar en Efectivo
              </label>
            </div>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Mensaje de Pie de Página en Ticket</label>
            <input type="text" value={ticketFooter} onChange={(e) => setTicketFooter(e.target.value)} placeholder="Ej. ¡Gracias por su compra! Síganos en Instagram" style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
            <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '6px' }}>Este texto aparecerá al final de todos los recibos impresos.</p>
          </div>
        </div>

        {/* Sección: Seguridad y Acceso Rápido */}
        <div className="card" style={{ padding: '24px' }}>
          <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--border-light)', paddingBottom: '12px' }}>
            <Shield size={20} color="var(--accent-primary)" /> Seguridad y Acceso en Caja
          </h2>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={skipPinLogin}
                onChange={(e) => setSkipPinLogin(e.target.checked)}
                style={{ width: '18px', height: '18px', accentColor: 'var(--accent-primary)' }}
              />
              <div>
                <span style={{ display: 'block', fontWeight: 600, fontSize: '0.9rem' }}>Omitir PIN al iniciar sesión (Entrada Automática)</span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Si solo existe 1 usuario sin cajeros, Schopy POS abrirá directo al sistema sin pedir PIN. Con varios usuarios, permite entrar con 1 clic o Enter.
                </span>
              </div>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer' }}>
              <input type="checkbox" checked={requirePinForDiscount} onChange={(e) => setRequirePinForDiscount(e.target.checked)} style={{ width: '18px', height: '18px', accentColor: 'var(--accent-primary)' }} />
              <div>
                <span style={{ display: 'block', fontWeight: 600, fontSize: '0.9rem' }}>Exigir PIN para aplicar descuentos</span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>El cajero deberá ingresar un PIN de supervisor para dar descuentos.</span>
              </div>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer' }}>
              <input type="checkbox" checked={requirePinForDelete} onChange={(e) => setRequirePinForDelete(e.target.checked)} style={{ width: '18px', height: '18px', accentColor: 'var(--accent-primary)' }} />
              <div>
                <span style={{ display: 'block', fontWeight: 600, fontSize: '0.9rem' }}>Exigir PIN para eliminar productos</span>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>El cajero deberá ingresar un PIN de supervisor para sacar algo del carrito.</span>
              </div>
            </label>
          </div>
        </div>

        {/* Sección: Cambio de PIN (Solo Administradores) */}
        {currentUser?.role === 'admin' && (
          <div className="card" style={{ padding: '24px', border: '1px solid var(--accent-primary)', boxShadow: '0 4px 15px rgba(79, 70, 229, 0.1)' }}>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '20px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--border-light)', paddingBottom: '12px' }}>
              <Shield size={20} color="var(--accent-primary)" /> Cambiar PIN de Acceso (Admin)
            </h2>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', alignItems: 'end' }}>
              {currentUser.pin && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>PIN Actual</label>
                  <input
                    type="password"
                    maxLength={4}
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="****"
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }}
                  />
                </div>
              )}
              <div>
                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>Nuevo PIN (4 dígitos)</label>
                <input
                  type="password"
                  maxLength={4}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newPin.length === 4) {
                      e.preventDefault();
                      handleChangePin();
                    }
                  }}
                  placeholder="****"
                  style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }}
                />
              </div>
            </div>

            <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => handleChangePin()}
                disabled={isChangingPin || (Boolean(currentUser.pin) && !currentPin) || newPin.length !== 4}
                className="btn btn-primary"
              >
                {isChangingPin ? 'Cambiando...' : 'Actualizar PIN'}
              </button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
};

export default Settings;
