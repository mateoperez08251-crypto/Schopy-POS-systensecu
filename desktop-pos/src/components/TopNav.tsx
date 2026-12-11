import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  LayoutDashboard,
  Search,
  Bell,
  Mail,
  Share2,
  ShieldAlert,
  AlertTriangle,
  BellOff,
  ShoppingCart,
  FileText,
  History,
  Package,
  X,
  RotateCcw,
  Trash2,
  Mic,
  MicOff,
  CheckCheck,
  Moon,
  Sun,
  Smartphone,
  Settings as SettingsIcon,
  Users,
  Truck,
  Wallet,
  Barcode,
  Server,
  Cloud,
  RefreshCw,
  ClipboardList,
  CreditCard,
  Wrench,
  PackagePlus,
} from 'lucide-react';
import { subscribeSyncStatus, SyncRuntimeState } from '../services/lanSync';
import LanConfigModal from './settings/LanConfigModal';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase/config';
import { store } from '../services/store';
import { useVoiceAssistant } from '../context/VoiceAssistantContext';
import { useSeasonalTheme } from '../context/SeasonalThemeContext';
import { useT } from '../i18n/LanguageContext';
import GoldenHolidayGreeting from '../theme/GoldenHolidayGreeting';
import FairyLightsGarland from '../theme/FairyLightsGarland';
import {
  loadPersistedStringSet,
  savePersistedStringSet,
  saveDarkModePreference,
} from '../services/uiPrefsStorage';

let hasPlayedNotificationDing = false;

interface AdminInboxMessage {
  id: string;
  targetCompanyId: string;
  title: string;
  body: string;
  category?: 'aviso' | 'actualizacion' | 'pago' | 'urgente';
  createdAt: string;
}

const getDismissedNotifsKey = (cid: string) => `schopy_dismissed_notifs_${cid || 'local'}`;
const getReadMsgsKey = (cid: string) => `schopy_read_admin_msgs_${cid || 'local'}`;
const getHiddenMsgsKey = (cid: string) => `schopy_hidden_admin_msgs_${cid || 'local'}`;

function parseExpiration(raw: any): { date: Date; key: string } | null {
  if (!raw) return null;
  try {
    if (typeof raw === 'object' && typeof raw.toDate === 'function') {
      const d = raw.toDate();
      if (!isNaN(d.getTime())) return { date: d, key: d.toISOString().slice(0, 10) };
    }
    if (typeof raw === 'object' && typeof raw.seconds === 'number') {
      const d = new Date(raw.seconds * 1000);
      if (!isNaN(d.getTime())) return { date: d, key: d.toISOString().slice(0, 10) };
    }
    const d = new Date(raw);
    if (!isNaN(d.getTime())) return { date: d, key: String(raw).slice(0, 20) };
  } catch {
    return null;
  }
  return null;
}

const TopNav = ({ title = '', inventory }: { title?: string; inventory?: any[] }) => {
  const [isDarkMode, setIsDarkMode] = useState(() => document.body.classList.contains('dark-mode'));
  const [showNotifications, setShowNotifications] = useState(false);
  const [expandedNotifs, setExpandedNotifs] = useState(false);
  const [showMails, setShowMails] = useState(false);
  const [showReturns, setShowReturns] = useState(false);
  const [returnsList, setReturnsList] = useState<any[]>([]);
  const [isAddingReturn, setIsAddingReturn] = useState(false);
  const [returnSearchTerm, setReturnSearchTerm] = useState('');
  const [selectedReturnProduct, setSelectedReturnProduct] = useState<any | null>(null);
  const [newReturnNote, setNewReturnNote] = useState('');
  const [returnSupplier, setReturnSupplier] = useState('');
  const [showPopupNotification, setShowPopupNotification] = useState(false);
  const [localInventoryItems, setLocalInventoryItems] = useState<any[]>([]);
  const inventoryItems = inventory ?? localInventoryItems;
  const [adminMessages, setAdminMessages] = useState<AdminInboxMessage[]>([]);
  const [aiCommandInput, setAiCommandInput] = useState('');
  const [syncStatus, setSyncStatus] = useState<SyncRuntimeState | null>(null);
  const [isLanModalOpen, setIsLanModalOpen] = useState(false);

  useEffect(() => subscribeSyncStatus(setSyncStatus), []);

  // Estado persistente en IndexedDB (inmune a cuota de localStorage y sin límite de 500 alertas)
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [dismissedNotifIds, setDismissedNotifIds] = useState<Set<string>>(() => new Set());
  const [readMsgIds, setReadMsgIds] = useState<Set<string>>(() => new Set());
  const [hiddenMsgIds, setHiddenMsgIds] = useState<Set<string>>(() => new Set());

  const notifRef = useRef<HTMLDivElement>(null);
  const mailRef = useRef<HTMLDivElement>(null);
  const returnsRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const { companyId, userData } = useAuth();
  const voiceCtx = useVoiceAssistant();
  const { isChristmas } = useSeasonalTheme();
  const t = useT();
  const effectiveCid = userData?.companyId || companyId || 'local';

  // Sincronizar clase dark-mode si IndexedDB la aplicó justo después del primer render
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setIsDarkMode(document.body.classList.contains('dark-mode'));
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  // Cargar sets persistentes de notificaciones leídas y correos desde IndexedDB
  useEffect(() => {
    let active = true;
    setPrefsLoaded(false);

    Promise.all([
      loadPersistedStringSet(getDismissedNotifsKey(effectiveCid)),
      loadPersistedStringSet(getReadMsgsKey(effectiveCid)),
      loadPersistedStringSet(getHiddenMsgsKey(effectiveCid)),
    ]).then(([dismissed, readMsgs, hiddenMsgs]) => {
      if (!active) return;
      setDismissedNotifIds(dismissed);
      setReadMsgIds(readMsgs);
      setHiddenMsgIds(hiddenMsgs);
      setPrefsLoaded(true);
    });

    return () => {
      active = false;
    };
  }, [effectiveCid]);

  // Suscripción a devoluciones (y solo a inventario si no vino ya desde App.tsx)
  useEffect(() => {
    if (!companyId) return;
    const unsubInv =
      inventory === undefined
        ? store.inventory.subscribe(companyId, (items) => setLocalInventoryItems(items))
        : null;
    const unsubRet = store.returns.subscribe(companyId, (items) => {
      setReturnsList(items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
    });
    return () => {
      unsubInv?.();
      unsubRet();
    };
  }, [companyId, inventory === undefined]);

  // Suscripción en tiempo real a mensajes enviados desde el Panel Super Admin (Bandeja de Entrada)
  useEffect(() => {
    if (!companyId) return;
    const q = query(collection(db, 'admin_messages'), where('targetCompanyId', 'in', [companyId, 'ALL']));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: AdminInboxMessage[] = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as any) }))
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        setAdminMessages(list);
      },
      () => {}
    );
    return () => unsub();
  }, [companyId]);

  const visibleAdminMessages = useMemo(
    () => adminMessages.filter((m) => !hiddenMsgIds.has(m.id)),
    [adminMessages, hiddenMsgIds]
  );

  const unreadAdminMessages = useMemo(
    () => visibleAdminMessages.filter((m) => !readMsgIds.has(m.id)),
    [visibleAdminMessages, readMsgIds]
  );

  const markAllMessagesRead = () => {
    const next = new Set(readMsgIds);
    visibleAdminMessages.forEach((m) => next.add(m.id));
    setReadMsgIds(next);
    void savePersistedStringSet(getReadMsgsKey(effectiveCid), next);
  };

  const markMessageRead = (id: string) => {
    if (readMsgIds.has(id)) return;
    const next = new Set(readMsgIds);
    next.add(id);
    setReadMsgIds(next);
    void savePersistedStringSet(getReadMsgsKey(effectiveCid), next);
  };

  const dismissAdminMessage = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextHidden = new Set(hiddenMsgIds);
    nextHidden.add(id);
    setHiddenMsgIds(nextHidden);
    void savePersistedStringSet(getHiddenMsgsKey(effectiveCid), nextHidden);

    if (!readMsgIds.has(id)) {
      const nextRead = new Set(readMsgIds);
      nextRead.add(id);
      setReadMsgIds(nextRead);
      void savePersistedStringSet(getReadMsgsKey(effectiveCid), nextRead);
    }
  };

  // Calcular notificaciones de inventario filtrando SIEMPRE por el estado persistente en memoria + IndexedDB
  const notifications = useMemo(() => {
    if (!prefsLoaded) return [];

    const now = new Date();
    const in7days = new Date();
    in7days.setDate(now.getDate() + 7);

    const list: any[] = [];

    inventoryItems.forEach((item, idx) => {
      const itemKey = String(item.id || item.code || item.name || idx);
      const stock = Number(item.stock) || 0;
      const exp = parseExpiration(item.expirationDate);

      if (exp && exp.date <= now) {
        const sig = `exp-${itemKey}-${exp.key}`;
        if (!dismissedNotifIds.has(sig)) {
          list.push({
            id: sig,
            icon: AlertTriangle,
            title: `VENCIDO: ${item.name}`,
            desc: `Este producto venció el ${exp.date.toLocaleDateString('es-DO')}. Retíralo de la venta.`,
            time: 'Urgente',
            type: 'danger',
            priority: 1,
          });
        }
      } else if (exp && exp.date > now && exp.date <= in7days) {
        const sig = `expiring-${itemKey}-${exp.key}`;
        if (!dismissedNotifIds.has(sig)) {
          const daysLeft = Math.ceil((exp.date.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
          list.push({
            id: sig,
            icon: AlertTriangle,
            title: `Por vencer: ${item.name}`,
            desc: `Vence en ${daysLeft} día${daysLeft !== 1 ? 's' : ''} (${exp.date.toLocaleDateString('es-DO')}).`,
            time: 'Pronto',
            type: 'warning',
            priority: 3,
          });
        }
      }

      if (stock <= 0) {
        const sig = `out-${itemKey}`;
        if (!dismissedNotifIds.has(sig)) {
          list.push({
            id: sig,
            icon: Package,
            title: `${item.name} — AGOTADO`,
            desc: `Este producto tiene 0 unidades. Solicita reabastecimiento urgente.`,
            time: 'Ahora',
            type: 'danger',
            priority: 2,
          });
        }
      } else if (stock <= 5) {
        const sig = `low-${itemKey}-${stock}`;
        if (!dismissedNotifIds.has(sig)) {
          list.push({
            id: sig,
            icon: AlertTriangle,
            title: `Stock bajo: ${item.name}`,
            desc: `Solo quedan ${stock} unidades disponibles.`,
            time: 'Ahora',
            type: 'warning',
            priority: 4,
          });
        }
      }
    });

    list.sort((a, b) => a.priority - b.priority);
    return list;
  }, [inventoryItems, dismissedNotifIds, prefsLoaded]);

  const playDing = () => {
    try {
      const AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioContext) return;
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(440, ctx.currentTime + 0.5);
      gainNode.gain.setValueAtTime(0, ctx.currentTime);
      gainNode.gain.linearRampToValueAtTime(0.25, ctx.currentTime + 0.05);
      gainNode.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.9);
      osc.start(ctx.currentTime);
      osc.stop(ctx.currentTime + 0.9);
    } catch {}
  };

  // Sonar SOLO si ya cargaron las preferencias persistentes y realmente hay alertas nuevas sin leer
  useEffect(() => {
    if (!prefsLoaded) return;
    if (notifications.length > 0 && !hasPlayedNotificationDing) {
      hasPlayedNotificationDing = true;
      playDing();
      setShowPopupNotification(true);
      const timer = setTimeout(() => setShowPopupNotification(false), 5000);
      return () => clearTimeout(timer);
    }
  }, [prefsLoaded, notifications.length]);

  const dismissAllNotifications = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (notifications.length === 0) return;
    const next = new Set(dismissedNotifIds);
    notifications.forEach((n) => next.add(n.id));
    setDismissedNotifIds(next);
    setShowPopupNotification(false);
    void savePersistedStringSet(getDismissedNotifsKey(effectiveCid), next);
  };

  const dismissSingleNotification = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = new Set(dismissedNotifIds);
    next.add(id);
    setDismissedNotifIds(next);
    void savePersistedStringSet(getDismissedNotifsKey(effectiveCid), next);
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) setShowNotifications(false);
      if (mailRef.current && !mailRef.current.contains(event.target as Node)) setShowMails(false);
      if (returnsRef.current && !returnsRef.current.contains(event.target as Node)) setShowReturns(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const toggleTheme = () => {
    const next = !isDarkMode;
    setIsDarkMode(next);
    document.body.classList.toggle('dark-mode', next);
    document.documentElement.classList.toggle('dark-mode', next);
    void saveDarkModePreference(next);
  };

  let currentTitle = title;
  let CurrentIcon = LayoutDashboard;
  switch (location.pathname) {
    case '/': currentTitle = t('title.dashboard'); CurrentIcon = LayoutDashboard; break;
    case '/pos': currentTitle = t('title.pos'); CurrentIcon = ShoppingCart; break;
    case '/voucher-pos': currentTitle = t('title.voucherPos'); CurrentIcon = FileText; break;
    case '/quotes': currentTitle = 'Cotizaciones'; CurrentIcon = ClipboardList; break;
    case '/credit-accounts': currentTitle = 'Cuentas por Cobrar'; CurrentIcon = CreditCard; break;
    case '/mechanics-dashboard': currentTitle = t('title.mechanics'); CurrentIcon = Wrench; break;
    case '/sales-history': currentTitle = t('title.salesHistory'); CurrentIcon = History; break;
    case '/inventory': currentTitle = t('title.inventory'); CurrentIcon = Package; break;
    case '/inventory-lookup': currentTitle = 'Consulta de Inventario'; CurrentIcon = Package; break;
    case '/audit': currentTitle = t('title.audit'); CurrentIcon = ShieldAlert; break;
    case '/repairs': currentTitle = t('title.repairs'); CurrentIcon = Smartphone; break;
    case '/settings': currentTitle = t('title.settings'); CurrentIcon = SettingsIcon; break;
    case '/customers': currentTitle = t('title.customers'); CurrentIcon = Users; break;
    case '/suppliers': currentTitle = t('title.suppliers'); CurrentIcon = Truck; break;
    case '/receivings/new': currentTitle = 'Nueva Entrada de Mercancía'; CurrentIcon = PackagePlus; break;
    case '/receivings': currentTitle = t('title.receivings'); CurrentIcon = Truck; break;
    case '/cash-register': currentTitle = t('title.cash'); CurrentIcon = Wallet; break;
    case '/barcode-generator': currentTitle = t('title.barcodes'); CurrentIcon = Barcode; break;
    default: currentTitle = title || 'Schopy POS'; CurrentIcon = LayoutDashboard;
  }

  const handleDeleteReturn = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await store.returns.remove(id);
    } catch (err) {
      console.error('Error deleting return:', err);
    }
  };

  const inlineVoiceText =
    voiceCtx?.interimTranscript ||
    (voiceCtx?.isProcessing ? 'Procesando...' : voiceCtx?.isListening ? 'Escuchando...' : voiceCtx?.lastReplyText);

  const isPosFlush =
    location.pathname === '/pos' ||
    location.pathname === '/voucher-pos' ||
    location.pathname === '/quotes' ||
    location.pathname === '/sales-history' ||
    location.pathname === '/credit-accounts' ||
    location.pathname === '/cash-register' ||
    location.pathname === '/inventory' ||
    location.pathname === '/receivings/new' ||
    location.pathname === '/mechanics-dashboard';

  return (
    <>
    <header
      className="flex-between"
      style={
        isPosFlush
          ? {
              marginBottom: 0,
              padding: '9px 18px',
              borderBottom: '1px solid var(--border-medium)',
              background: 'var(--pos-surface)',
              gap: '12px',
              flexWrap: 'wrap',
              flexShrink: 0,
            }
          : { marginBottom: '28px', gap: '16px', flexWrap: 'wrap' }
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: isPosFlush ? '9px' : '12px', flexWrap: 'wrap' }}>
        <CurrentIcon size={isPosFlush ? 20 : 24} color="var(--accent-primary)" />
        <h1
          style={{
            fontSize: isPosFlush ? '1.12rem' : '1.5rem',
            fontWeight: 700,
            letterSpacing: '-0.02em',
            lineHeight: 1.2,
          }}
        >
          {currentTitle}
        </h1>
        {isChristmas && <GoldenHolidayGreeting text={t('seasonal.greeting')} size="compact" />}
      </div>

      {/* Estado de Voz IA Integrado en Línea (SIN modales ni burbujas flotantes; solo si está activado en Configuración) */}
      {voiceCtx && voiceCtx.isEnabled && (voiceCtx.isListening || voiceCtx.isProcessing || voiceCtx.isSpeaking || inlineVoiceText) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '6px 12px',
            borderRadius: '6px',
            background: 'var(--accent-primary-light)',
            border: `1px solid ${voiceCtx.isListening ? 'var(--accent-danger)' : 'var(--accent-primary)'}`,
            maxWidth: '420px',
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'flex-end', gap: '2px', height: '14px', flexShrink: 0 }}>
            {[0.5, 1, 0.7, 0.9].map((f, i) => (
              <span
                key={i}
                style={{
                  width: '3px',
                  height: voiceCtx.isListening ? `${Math.max(4, Math.min(14, Math.round((voiceCtx.micLevel * f) / 6)))}px` : '5px',
                  background: voiceCtx.isListening ? 'var(--accent-danger)' : 'var(--accent-primary)',
                  borderRadius: '2px',
                  transition: 'height 0.08s ease',
                }}
              />
            ))}
          </div>
          <span
            style={{
              fontSize: '0.8rem',
              fontWeight: 600,
              color: 'var(--text-primary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={inlineVoiceText || ''}
          >
            {voiceCtx.interimTranscript ? `Escuché: "${voiceCtx.interimTranscript}"` : inlineVoiceText}
          </span>
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: isPosFlush ? '10px' : '14px', marginLeft: 'auto' }}>
        {/* Barra rápida de comandos IA / búsqueda */}
        <form
          data-ignore-pos-enter="true"
          onSubmit={(e) => {
            e.preventDefault();
            if (!aiCommandInput.trim() || !voiceCtx) return;
            voiceCtx.sendTextCommand(aiCommandInput.trim());
            setAiCommandInput('');
          }}
          style={{ position: 'relative', width: isPosFlush ? '230px' : '270px' }}
        >
          <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input
            type="text"
            value={aiCommandInput}
            onChange={(e) => setAiCommandInput(e.target.value)}
            placeholder={voiceCtx?.isEnabled ? 'Pregunta, guía o comando IA...' : 'Buscar o escribir comando...'}
            style={{
              width: '100%',
              padding: isPosFlush
                ? voiceCtx?.isEnabled
                  ? '7px 36px 7px 34px'
                  : '7px 12px 7px 34px'
                : voiceCtx?.isEnabled
                ? '10px 38px 10px 36px'
                : '10px 12px 10px 36px',
              borderRadius: isPosFlush ? '8px' : '100px',
              border: '1px solid var(--border-medium)',
              background: isPosFlush ? 'var(--pos-input-bg)' : 'var(--bg-card)',
              color: 'var(--text-primary)',
              outline: 'none',
              fontSize: isPosFlush ? '0.82rem' : '0.85rem',
            }}
          />
          {voiceCtx && voiceCtx.isEnabled && (
            <button
              type="button"
              onClick={voiceCtx.toggleListening}
              title="Hablar por micrófono (F4)"
              style={{
                position: 'absolute',
                right: '6px',
                top: '50%',
                transform: 'translateY(-50%)',
                width: '28px',
                height: '28px',
                borderRadius: '50%',
                border: 'none',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: voiceCtx.isListening ? 'var(--accent-danger)' : 'var(--accent-primary-light)',
                color: voiceCtx.isListening ? '#FFFFFF' : 'var(--accent-primary)',
              }}
            >
              {voiceCtx.isListening ? <MicOff size={14} /> : <Mic size={14} />}
            </button>
          )}
        </form>

        <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
          {/* Indicador interactivo de Sincronización en Disco / LAN / Firebase (abre modal de Red LAN/IP) */}
          {syncStatus && (
            <button
              type="button"
              onClick={() => setIsLanModalOpen(true)}
              title={
                syncStatus.pendingWrites > 0
                  ? `Guardando ${syncStatus.pendingWrites} cambio(s) en la nube y disco. Haz clic para ver Red LAN y Carpeta de Datos.`
                  : syncStatus.role === 'principal'
                  ? `PC Principal (Servidor LAN activo: ${syncStatus.lanUrls[0] || 'LAN'}). Haz clic para ver IP o cambiar configuración`
                  : syncStatus.role === 'secondary'
                  ? syncStatus.lanStatus === 'connected'
                    ? `Conectado a PC Principal (${syncStatus.principalUrl}). Haz clic para configurar Red LAN`
                    : `Sin conexión con PC Principal (${syncStatus.principalUrl || 'sin IP'}). Haz clic para reconectar`
                  : `Datos protegidos en disco (${syncStatus.dataDir || 'Documentos\\SchopyPOS'}) y Firebase. Haz clic para configurar Red LAN / PC Principal`
              }
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 10px',
                borderRadius: '6px',
                fontSize: '0.74rem',
                fontWeight: 600,
                whiteSpace: 'nowrap',
                cursor: 'pointer',
                border: '1px solid',
                borderColor:
                  syncStatus.pendingWrites > 0
                    ? 'var(--accent-warning)'
                    : syncStatus.role === 'secondary' && syncStatus.lanStatus === 'disconnected'
                    ? 'var(--accent-danger)'
                    : 'var(--accent-success)',
                background:
                  syncStatus.pendingWrites > 0
                    ? 'var(--accent-warning-light)'
                    : syncStatus.role === 'secondary' && syncStatus.lanStatus === 'disconnected'
                    ? 'var(--accent-danger-light)'
                    : 'var(--accent-success-light)',
                color:
                  syncStatus.pendingWrites > 0
                    ? 'var(--accent-warning)'
                    : syncStatus.role === 'secondary' && syncStatus.lanStatus === 'disconnected'
                    ? 'var(--accent-danger)'
                    : 'var(--accent-success)',
              }}
            >
              {syncStatus.pendingWrites > 0 ? (
                <>
                  <RefreshCw size={13} /> Guardando ({syncStatus.pendingWrites})
                </>
              ) : syncStatus.role === 'principal' ? (
                <>
                  <Server size={13} /> PC Principal LAN
                </>
              ) : syncStatus.role === 'secondary' ? (
                <>
                  <Server size={13} /> {syncStatus.lanStatus === 'connected' ? 'LAN Activa' : 'LAN Desconectada'}
                </>
              ) : (
                <>
                  <Cloud size={13} /> Red LAN / Datos
                </>
              )}
            </button>
          )}

          {/* Botón Pro de Modo Oscuro / Claro */}
          <button
            type="button"
            onClick={toggleTheme}
            className="theme-pill-btn"
            title={isDarkMode ? 'Cambiar a Modo Claro' : 'Cambiar a Modo Oscuro Pro'}
          >
            {isDarkMode ? <Sun size={15} color="var(--accent-warning)" /> : <Moon size={15} color="var(--accent-primary)" />}
            <span>{isDarkMode ? 'Claro' : 'Oscuro'}</span>
          </button>

          {/* Menú de Devoluciones */}
          <div style={{ position: 'relative' }} ref={returnsRef}>
            <div
              className="bell-button top-icon-btn"
              onClick={() => {
                setShowReturns(!showReturns);
                setIsAddingReturn(false);
              }}
              title="Gestor de Devoluciones"
            >
              <RotateCcw className="bell-icon" size={18} color="var(--text-secondary)" />
              {returnsList.length > 0 && (
                <div style={{ position: 'absolute', top: -2, right: -2, width: 8, height: 8, background: 'var(--accent-warning, #F59E0B)', borderRadius: '50%' }}></div>
              )}
            </div>

            {showReturns && (
              <div className="top-dropdown-panel" style={{ position: 'absolute', top: '44px', right: 0, width: '360px', borderRadius: '14px', zIndex: 100, animation: 'popIn 0.2s ease-out', display: 'flex', flexDirection: 'column', maxHeight: '500px' }}>
                <div style={{ padding: '16px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h4 style={{ fontWeight: 700, fontSize: '0.95rem' }}>Gestor de Devoluciones</h4>
                  {!isAddingReturn && (
                    <button onClick={() => { setIsAddingReturn(true); setReturnSearchTerm(''); setSelectedReturnProduct(null); setNewReturnNote(''); }} style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' }}>+ Nuevo</button>
                  )}
                </div>
                <div style={{ padding: '16px', overflowY: 'auto', flex: 1 }}>
                  {!isAddingReturn ? (
                    returnsList.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '20px 0', color: 'var(--text-muted)' }}>
                        <RotateCcw size={24} style={{ margin: '0 auto 8px auto', opacity: 0.5 }} />
                        <p style={{ fontSize: '0.85rem' }}>No hay devoluciones pendientes.</p>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {returnsList.map((ret, index) => (
                          <div key={index} style={{ padding: '12px', borderRadius: '10px', border: '1px solid var(--border-light)', background: 'var(--bg-app)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '4px' }}>
                              <h5 style={{ margin: 0, fontSize: '0.85rem', fontWeight: 600 }}>{ret.productName}</h5>
                              <button onClick={(e) => handleDeleteReturn(ret.id, e)} style={{ background: 'transparent', border: 'none', color: 'var(--accent-danger)', cursor: 'pointer', padding: '2px' }}>
                                <Trash2 size={14} />
                              </button>
                            </div>
                            <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: '0 0 6px 0' }}>{ret.note}</p>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: '0.7rem', color: 'var(--accent-primary)', fontWeight: 500 }}>Suplidor: {ret.supplier || 'No especificado'}</span>
                              <span style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>{ret.date}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      {!selectedReturnProduct ? (
                        <div>
                          <label style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '4px', display: 'block' }}>Buscar Producto:</label>
                          <input type="text" placeholder="Nombre del producto..." value={returnSearchTerm} onChange={(e) => setReturnSearchTerm(e.target.value)} style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
                          {returnSearchTerm.trim().length > 0 && (
                            <div style={{ marginTop: '8px', border: '1px solid var(--border-light)', borderRadius: '6px', maxHeight: '120px', overflowY: 'auto' }}>
                              {inventoryItems.filter((item) => item.name.toLowerCase().includes(returnSearchTerm.toLowerCase())).slice(0, 10).map((item) => (
                                <div key={item.id} onClick={() => setSelectedReturnProduct(item)} style={{ padding: '8px', borderBottom: '1px solid var(--border-light)', cursor: 'pointer', fontSize: '0.8rem' }}>
                                  {item.name}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div style={{ padding: '8px 12px', borderRadius: '6px', background: 'var(--accent-primary-light)', color: 'var(--accent-primary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{selectedReturnProduct.name}</span>
                          <button onClick={() => setSelectedReturnProduct(null)} style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', cursor: 'pointer' }}><X size={14} /></button>
                        </div>
                      )}
                      <div>
                        <label style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '4px', display: 'block' }}>Motivo de Devolución:</label>
                        <textarea value={newReturnNote} onChange={(e) => setNewReturnNote(e.target.value)} placeholder="Ej: Roto, caducado..." style={{ width: '100%', minHeight: '60px', padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', resize: 'vertical', outline: 'none' }} />
                      </div>
                      <div>
                        <label style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '4px', display: 'block' }}>Suplidor Encargado (Opcional):</label>
                        <input type="text" value={returnSupplier} onChange={(e) => setReturnSupplier(e.target.value)} placeholder="Ej: Proveedor XYZ" style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none' }} />
                      </div>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button onClick={() => setIsAddingReturn(false)} className="btn btn-outline" style={{ flex: 1, padding: '6px' }}>Cancelar</button>
                        <button
                          onClick={async () => {
                            if (!selectedReturnProduct || !newReturnNote.trim() || !companyId) return;
                            try {
                              await store.returns.create(companyId, {
                                productId: selectedReturnProduct.id,
                                productName: selectedReturnProduct.name,
                                supplier: returnSupplier.trim() || selectedReturnProduct.supplier || 'No especificado',
                                note: newReturnNote,
                              });
                              setIsAddingReturn(false);
                              setNewReturnNote('');
                              setReturnSupplier('');
                              setSelectedReturnProduct(null);
                            } catch (e) {
                              console.error('Error al guardar devolución:', e);
                            }
                          }}
                          className="btn btn-primary"
                          style={{ flex: 1, padding: '6px' }}
                        >
                          Guardar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Menú de Notificaciones (persistencia ilimitada en IndexedDB — nunca vuelven al marcar leídas ni al reiniciar) */}
          <div style={{ position: 'relative' }} ref={notifRef}>
            <div
              className="bell-button top-icon-btn"
              onClick={() => setShowNotifications(!showNotifications)}
              title={notifications.length > 0 ? `${notifications.length} nueva(s): ${notifications[0].title}` : 'Notificaciones'}
            >
              <Bell className="bell-icon" size={18} color="var(--text-secondary)" />
              {notifications.length > 0 && (
                <div style={{ position: 'absolute', top: -2, right: -2, width: 8, height: 8, background: 'var(--accent-danger)', borderRadius: '50%' }}></div>
              )}

              {showPopupNotification && notifications.length > 0 && (
                <div
                  className="animate-pop top-dropdown-panel"
                  style={{
                    position: 'absolute',
                    top: '100%',
                    right: '50%',
                    transform: 'translateX(50%)',
                    marginTop: '14px',
                    borderRadius: '14px',
                    padding: '12px 16px',
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    gap: '12px',
                    alignItems: 'center',
                    zIndex: 110,
                    cursor: 'default',
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: 'var(--accent-danger)', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <Bell size={16} />
                  </div>
                  <div style={{ textAlign: 'left' }}>
                    <p style={{ fontSize: '0.75rem', color: 'var(--accent-danger)', fontWeight: 800, marginBottom: '2px' }}>NUEVA ALERTA</p>
                    <p style={{ fontSize: '0.9rem', fontWeight: 600 }}>{notifications[0].title}</p>
                  </div>
                </div>
              )}
            </div>

            {showNotifications && (
              <div className="top-dropdown-panel" style={{ position: 'absolute', top: '44px', right: 0, width: '360px', borderRadius: '14px', zIndex: 100, animation: 'popIn 0.2s ease-out', overflow: 'hidden' }}>
                <div style={{ padding: '16px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h4 style={{ fontWeight: 700, fontSize: '0.95rem' }}>Notificaciones ({notifications.length})</h4>
                  {notifications.length > 0 && (
                    <button
                      type="button"
                      onClick={dismissAllNotifications}
                      style={{ background: 'transparent', border: 'none', fontSize: '0.76rem', color: 'var(--accent-primary)', cursor: 'pointer', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                    >
                      <CheckCheck size={14} /> Marcar todo leído
                    </button>
                  )}
                </div>
                <div style={{ maxHeight: expandedNotifs ? '520px' : '300px', overflowY: 'auto' }}>
                  {notifications.length === 0 ? (
                    <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                      <BellOff size={32} style={{ margin: '0 auto 12px', opacity: 0.5 }} />
                      <p style={{ fontSize: '0.85rem', fontWeight: 600 }}>Sin notificaciones pendientes</p>
                    </div>
                  ) : (
                    notifications.slice(0, expandedNotifs ? 100 : 25).map((notif) => {
                      const Icon = notif.icon;
                      const bgColor = notif.type === 'danger' ? 'var(--accent-danger)' : notif.type === 'warning' ? 'var(--accent-warning)' : 'var(--accent-success)';
                      const highlightBg = notif.type === 'danger' ? 'var(--accent-danger-light)' : 'transparent';
                      const titleColor = notif.type === 'danger' ? 'var(--accent-danger)' : 'var(--text-primary)';
                      return (
                        <div key={notif.id} style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-light)', display: 'flex', gap: '12px', background: highlightBg, alignItems: 'flex-start' }}>
                          <div style={{ width: '30px', height: '30px', borderRadius: '50%', background: bgColor, color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            <Icon size={15} />
                          </div>
                          <div style={{ flex: 1 }}>
                            <p style={{ fontSize: '0.84rem', fontWeight: 700, color: titleColor, marginBottom: '3px' }}>{notif.title}</p>
                            <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{notif.desc}</p>
                            <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{notif.time}</span>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => dismissSingleNotification(notif.id, e)}
                            style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '2px' }}
                            title="Marcar como leída"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
                {notifications.length > 3 && (
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedNotifs(!expandedNotifs);
                    }}
                    style={{ padding: '12px', borderTop: '1px solid var(--border-light)', textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)', cursor: 'pointer', fontWeight: 600 }}
                  >
                    {expandedNotifs ? 'Ver menos' : `Ver más alertas (${notifications.length} en total)`}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Bandeja de Entrada vinculada en tiempo real con el Panel Super Admin */}
          <div style={{ position: 'relative' }} ref={mailRef}>
            <div
              className="bell-button top-icon-btn"
              onClick={() => setShowMails(!showMails)}
              title={unreadAdminMessages.length > 0 ? `${unreadAdminMessages.length} mensaje(s) sin leer` : 'Bandeja de Entrada'}
            >
              <Mail className="bell-icon" size={18} color="var(--text-secondary)" />
              {unreadAdminMessages.length > 0 && (
                <div style={{ position: 'absolute', top: -2, right: -2, width: 8, height: 8, background: 'var(--accent-danger)', borderRadius: '50%' }}></div>
              )}
            </div>

            {showMails && (
              <div className="top-dropdown-panel" style={{ position: 'absolute', top: '44px', right: 0, width: '360px', borderRadius: '14px', zIndex: 100, animation: 'popIn 0.2s ease-out', overflow: 'hidden' }}>
                <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h4 style={{ fontWeight: 700, fontSize: '0.95rem' }}>
                    Bandeja de Entrada {unreadAdminMessages.length > 0 ? `(${unreadAdminMessages.length})` : ''}
                  </h4>
                  {unreadAdminMessages.length > 0 && (
                    <button
                      type="button"
                      onClick={markAllMessagesRead}
                      style={{ background: 'transparent', border: 'none', fontSize: '0.74rem', color: 'var(--accent-primary)', cursor: 'pointer', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                    >
                      <CheckCheck size={14} /> Marcar leídos
                    </button>
                  )}
                </div>

                <div style={{ maxHeight: '340px', overflowY: 'auto' }}>
                  {visibleAdminMessages.length === 0 ? (
                    <div style={{ padding: '38px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                      <Mail size={30} style={{ margin: '0 auto 10px', opacity: 0.45 }} />
                      <p style={{ fontSize: '0.85rem', fontWeight: 500 }}>No hay mensajes nuevos</p>
                    </div>
                  ) : (
                    visibleAdminMessages.map((msg) => {
                      const isUnread = !readMsgIds.has(msg.id);
                      const accentColor =
                        msg.category === 'urgente'
                          ? 'var(--accent-danger)'
                          : msg.category === 'pago'
                            ? 'var(--accent-warning)'
                            : msg.category === 'actualizacion'
                              ? 'var(--accent-success)'
                              : 'var(--accent-primary)';
                      return (
                        <div
                          key={msg.id}
                          onClick={() => markMessageRead(msg.id)}
                          style={{
                            padding: '14px 16px',
                            borderBottom: '1px solid var(--border-light)',
                            cursor: 'pointer',
                            background: isUnread ? 'var(--accent-primary-light)' : 'transparent',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                            <span style={{ fontSize: '0.85rem', fontWeight: isUnread ? 800 : 600, color: 'var(--text-primary)' }}>{msg.title}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                              {isUnread ? (
                                <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: accentColor }} />
                              ) : (
                                <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 600 }}>Leído</span>
                              )}
                              <button
                                type="button"
                                onClick={(e) => dismissAdminMessage(msg.id, e)}
                                title="Ocultar mensaje"
                                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '2px', display: 'flex' }}
                              >
                                <X size={13} />
                              </button>
                            </div>
                          </div>
                          <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.45, marginBottom: '6px' }}>{msg.body}</p>
                          <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                            Soporte Schopy, {new Date(msg.createdAt).toLocaleString()}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="top-icon-btn" title="Compartir">
            <Share2 size={18} color="var(--text-secondary)" />
          </div>
        </div>
      </div>
    </header>
    {isChristmas && <FairyLightsGarland />}
    <LanConfigModal isOpen={isLanModalOpen} onClose={() => setIsLanModalOpen(false)} />
    </>
  );
};

export default TopNav;
