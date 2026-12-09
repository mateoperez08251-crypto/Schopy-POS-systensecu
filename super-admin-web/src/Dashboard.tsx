import React, { useState, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import { db } from './firebase';
import { doc, setDoc } from 'firebase/firestore';
import {
  LogOut,
  Plus,
  CheckCircle,
  AlertTriangle,
  Lock,
  Unlock,
  Search,
  Sparkles,
  Trash2,
  Activity,
  ChevronDown,
  ChevronUp,
  Bug,
  Mail,
  Send,
  Pencil,
  Contrast,
  X,
  Crown,
  UserCheck,
  FlaskConical,
  Upload,
  Copy,
  Power,
  Palette,
  Snowflake,
  Package,
} from 'lucide-react';
import { getAuth, signOut } from 'firebase/auth';
import {
  subscribeCompanies,
  updateCompanyProfile,
  deleteCompanyAccount,
  syncFirebaseAuthUsers,
  fetchCompanyUsageStats,
  toggleCompanyBlock,
  updateCompanyPremiumFeature,
  setCompanyAllPremium,
  subscribeGlobalPremiumFeatures,
  setGlobalPremiumFeature,
  setGlobalAllPremium,
  formatFirestoreError,
  subscribeSaasPayments,
  recordSaasPayment,
  deleteSaasPayment,
  subscribeErrorLogs,
  resolveErrorLog,
  deleteErrorLog,
  subscribeAdminMessages,
  sendAdminMessage,
  deleteAdminMessage,
  PREMIUM_FEATURES_CATALOG,
  ALL_TRUE_FEATURES,
  ALL_FALSE_FEATURES,
  subscribeGlobalTheme,
  setGlobalTheme,
  setCompanyThemeOverride,
  DEFAULT_GLOBAL_THEME,
  isValidMMDD,
} from './companyService';
import type {
  Company,
  AccountType,
  SaasPayment,
  ClientErrorLog,
  AdminMessage,
  PremiumFeatureMap,
  PremiumFeatureKey,
  FirebaseAuthImportRecord,
  PosThemeId,
  GlobalThemeConfig,
  CompanyThemeOverride,
} from './companyService';
import { PosThemePreview, PanelThemePreview } from './theme/ThemePreviews';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';

type TabKey = 'revenue' | 'clients' | 'premium' | 'styles' | 'messages' | 'errors' | 'new';

// Capa navideña del panel: chunk aparte, solo se descarga si el tema del panel = christmas
const SeasonalLayer = lazy(() => import('./theme/SeasonalLayer'));

const PANEL_THEME_KEY = 'schopy_sa_panel_theme';
const MONTHS_ES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];

function formatMMDD(mmdd: string): string {
  if (!isValidMMDD(mmdd)) return mmdd || '--';
  const [mm, dd] = mmdd.split('-');
  return `${dd} ${MONTHS_ES[Number(mm) - 1]}`;
}

/** true si la fecha de hoy (MM-DD) cae dentro del rango, soportando rangos que cruzan año (12-01 → 01-06). */
function isTodayInRange(start: string, end: string, now = new Date()): boolean {
  if (!isValidMMDD(start) || !isValidMMDD(end)) return false;
  const today = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return start <= end ? today >= start && today <= end : today >= start || today <= end;
}

function getVersionMajor(v?: string): number {
  const m = String(v || '').match(/(\d+)/);
  return m ? parseInt(m[1], 10) : NaN;
}

const THEME_OVERRIDE_LABELS: Record<CompanyThemeOverride, string> = {
  inherit: 'Usar global',
  standard: 'Estándar',
  christmas: 'Navidad',
};

function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Sin registro';
  const ts = new Date(iso).getTime();
  if (isNaN(ts)) return 'Sin registro';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return 'Ahora';
  if (diffMin < 60) return `Hace ${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Hace ${diffHr}h`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return 'Ayer';
  if (diffDays < 30) return `Hace ${diffDays}d`;
  return new Date(iso).toLocaleDateString('es-DO');
}

function formatClock(iso?: string): string {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

const ROLE_META: Record<AccountType, { badge: string; className: string; label: string }> = {
  owner: { badge: '[DUEÑO · YO]', className: 'tac-badge tac-badge-owner', label: 'Yo (Dueño)' },
  client: { badge: '[CLIENTE]', className: 'tac-badge tac-badge-client', label: 'Cliente' },
  demo: { badge: '[DEMO]', className: 'tac-badge tac-badge-demo', label: 'Demo / Prueba' },
};

const Dashboard: React.FC = () => {
  const [activeTab, setActiveTab] = useState<TabKey>('clients');
  const [isLightMode, setIsLightMode] = useState(() => localStorage.getItem('schopy_sa_light') === 'true');
  const [companies, setCompanies] = useState<Company[]>([]);
  const [payments, setPayments] = useState<SaasPayment[]>([]);
  const [errorLogs, setErrorLogs] = useState<ClientErrorLog[]>([]);
  const [adminMessages, setAdminMessages] = useState<AdminMessage[]>([]);
  const [globalFeatures, setGlobalFeatures] = useState<Partial<PremiumFeatureMap>>({});
  const [usageCache, setUsageCache] = useState<Record<string, { salesCount: number; inventoryCount: number }>>({});
  const [loadingUsageId, setLoadingUsageId] = useState<string | null>(null);
  const [expandedPremiumClientId, setExpandedPremiumClientId] = useState<string | null>(null);
  const [expandedErrorId, setExpandedErrorId] = useState<string | null>(null);

  // Filtros
  const [clientSearch, setClientSearch] = useState('');
  const [clientFilter, setClientFilter] = useState<'all' | 'clients' | 'active' | 'blocked'>('all');
  const [premiumSearch, setPremiumSearch] = useState('');
  const [errorFilter, setErrorFilter] = useState<'open' | 'resolved' | 'all'>('open');

  // Correo Rápido (barra derecha) y Tab Correo completo
  const [quickMsgTarget, setQuickMsgTarget] = useState('ALL');
  const [quickMsgText, setQuickMsgText] = useState('');
  const [msgTargetId, setMsgTargetId] = useState('ALL');
  const [msgTitle, setMsgTitle] = useState('');
  const [msgBody, setMsgBody] = useState('');
  const [msgCategory, setMsgCategory] = useState<AdminMessage['category']>('aviso');
  const [sendingMsg, setSendingMsg] = useState(false);

  // Editor de Perfil / Nombre / Correo / Rol (Cliente vs Dueño)
  const [editingCompany, setEditingCompany] = useState<Company | null>(null);
  const [editBusinessName, setEditBusinessName] = useState('');
  const [editOwnerName, setEditOwnerName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editAccountType, setEditAccountType] = useState<AccountType>('client');
  const [editNotes, setEditNotes] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Modal de Sincronización de Correos desde Firebase Auth
  const [showAuthSyncModal, setShowAuthSyncModal] = useState(false);
  const [authSyncRawText, setAuthSyncRawText] = useState('');
  const [authSyncCreateMissing, setAuthSyncCreateMissing] = useState(true);
  const [authSyncRemoveMissing, setAuthSyncRemoveMissing] = useState(false);
  const [syncingAuth, setSyncingAuth] = useState(false);

  // Bloqueo y Eliminación rápida
  const [blockingCompany, setBlockingCompany] = useState<Company | null>(null);
  const [blockReasonInput, setBlockReasonInput] = useState('Acceso restringido temporalmente por administración.');
  const [deletingCompany, setDeletingCompany] = useState<Company | null>(null);
  const [deletingCompanyBusy, setDeletingCompanyBusy] = useState(false);

  // Registro manual de Venta / Licencia (SIN suscripciones)
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [payCompanyId, setPayCompanyId] = useState('');
  const [payAmount, setPayAmount] = useState('150');
  const [payType, setPayType] = useState<SaasPayment['type']>('licencia');
  const [payNote, setPayNote] = useState('');

  // Nueva Cuenta (SIN suscripción ni días de prueba)
  const [email, setEmail] = useState('');
  const [uid, setUid] = useState('');
  const [storeName, setStoreName] = useState('');
  const [newOwnerName, setNewOwnerName] = useState('');
  const [newAccountType, setNewAccountType] = useState<AccountType>('client');
  const [newStoreNotes, setNewStoreNotes] = useState('');
  const [newStorePremium, setNewStorePremium] = useState(true);
  const [initialSaleAmount, setInitialSaleAmount] = useState('');
  const [formLoading, setFormLoading] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'warning' | 'error'; title: string; text: string } | null>(null);
  const [globalConfigError, setGlobalConfigError] = useState<string | null>(null);
  const [pendingGlobalKeys, setPendingGlobalKeys] = useState<Record<string, boolean>>({});
  const [pendingGlobalAll, setPendingGlobalAll] = useState(false);
  const [pendingCompanyKeys, setPendingCompanyKeys] = useState<Record<string, boolean>>({});
  const toastTimerRef = useRef<number | null>(null);

  // ESTILOS DEL SISTEMA
  const [globalTheme, setGlobalThemeState] = useState<GlobalThemeConfig>(DEFAULT_GLOBAL_THEME);
  const [themeConfigError, setThemeConfigError] = useState<string | null>(null);
  const [pendingTheme, setPendingTheme] = useState(false);
  const [scheduleDraft, setScheduleDraft] = useState({
    start: DEFAULT_GLOBAL_THEME.scheduleStart,
    end: DEFAULT_GLOBAL_THEME.scheduleEnd,
  });
  const [panelTheme, setPanelTheme] = useState<PosThemeId>(() =>
    localStorage.getItem(PANEL_THEME_KEY) === 'christmas' ? 'christmas' : 'standard'
  );
  const isPanelXmas = panelTheme === 'christmas';

  useEffect(() => {
    localStorage.setItem(PANEL_THEME_KEY, panelTheme);
  }, [panelTheme]);

  useEffect(() => {
    setScheduleDraft({ start: globalTheme.scheduleStart, end: globalTheme.scheduleEnd });
  }, [globalTheme.scheduleStart, globalTheme.scheduleEnd]);

  useEffect(() => {
    const unsubTheme = subscribeGlobalTheme(
      (cfg) => {
        setGlobalThemeState(cfg);
        setThemeConfigError(null);
      },
      (err) => {
        const info = formatFirestoreError(err, 'global_config/theme');
        setThemeConfigError(info.message);
      }
    );
    return () => unsubTheme();
  }, []);

  useEffect(() => {
    document.body.classList.toggle('light-mode', isLightMode);
    localStorage.setItem('schopy_sa_light', String(isLightMode));
  }, [isLightMode]);

  useEffect(() => {
    const unsubCompanies = subscribeCompanies(setCompanies, ({ companyId: cid, email: removedEmail, source }) => {
      flash(
        `Cuenta ${removedEmail || cid} eliminada en Firestore (${source}) y sincronizada en el panel.`,
        'warning',
        'SINCRONIZACIÓN FIRESTORE'
      );
    });
    const unsubGlobal = subscribeGlobalPremiumFeatures(
      (features) => {
        setGlobalFeatures(features);
        setGlobalConfigError(null);
      },
      (err) => {
        const info = formatFirestoreError(err);
        setGlobalConfigError(info.message);
      }
    );
    const unsubPayments = subscribeSaasPayments(setPayments);
    const unsubErrors = subscribeErrorLogs(setErrorLogs);
    const unsubMsgs = subscribeAdminMessages(setAdminMessages);
    return () => {
      unsubCompanies();
      unsubGlobal();
      unsubPayments();
      unsubErrors();
      unsubMsgs();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Esc para cerrar modales tácticos
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deletingCompany && !deletingCompanyBusy) setDeletingCompany(null);
        else if (editingCompany) setEditingCompany(null);
        else if (blockingCompany) setBlockingCompany(null);
        else if (showAuthSyncModal) setShowAuthSyncModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingCompany, blockingCompany, showAuthSyncModal, deletingCompany, deletingCompanyBusy]);

  const flash = (text: string, type: 'success' | 'warning' | 'error' = 'success', title?: string) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    const defaultTitle =
      type === 'error' ? 'ERROR AL GUARDAR' : type === 'warning' ? 'MÓDULO DESACTIVADO' : 'CAMBIO APLICADO';
    setFeedback({ type, title: title || defaultTitle, text });
    const duration = type === 'error' ? 7500 : 4200;
    toastTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      toastTimerRef.current = null;
    }, duration);
  };

  const handleToggleGlobalFeature = async (
    feat: { key: PremiumFeatureKey; shortLabel: string; label: string },
    nextEnabled: boolean
  ) => {
    if (pendingGlobalKeys[feat.key] || pendingGlobalAll) return;
    const prevValue = globalFeatures[feat.key] === true;

    // Actualización optimista inmediata para respuesta visual instantánea del switch
    setPendingGlobalKeys((prev) => ({ ...prev, [feat.key]: true }));
    setGlobalFeatures((prev) => ({ ...prev, [feat.key]: nextEnabled }));

    try {
      await setGlobalPremiumFeature(feat.key, nextEnabled);
      setGlobalConfigError(null);
      if (nextEnabled) {
        flash(
          `"${feat.label}" activado para TODOS los clientes en tiempo real.`,
          'success',
          'CONTROL GLOBAL ACTIVADO'
        );
      } else {
        flash(
          `"${feat.label}" desactivado globalmente. Ahora se controla por cliente individual.`,
          'warning',
          'CONTROL GLOBAL DESACTIVADO'
        );
      }
    } catch (err) {
      // Revertir el switch si Firestore rechazó la escritura
      setGlobalFeatures((prev) => ({ ...prev, [feat.key]: prevValue }));
      const info = formatFirestoreError(err);
      setGlobalConfigError(info.message);
      flash(info.message, 'error', info.isPermission ? 'PERMISO DENEGADO EN FIRESTORE' : 'ERROR EN CONTROL GLOBAL');
    } finally {
      setPendingGlobalKeys((prev) => ({ ...prev, [feat.key]: false }));
    }
  };

  const handleSetAllGlobal = async (nextEnabled: boolean) => {
    if (pendingGlobalAll) return;
    const prevSnapshot = { ...globalFeatures };

    setPendingGlobalAll(true);
    setGlobalFeatures(nextEnabled ? { ...ALL_TRUE_FEATURES } : { ...ALL_FALSE_FEATURES });

    try {
      await setGlobalAllPremium(nextEnabled);
      setGlobalConfigError(null);
      if (nextEnabled) {
        flash(
          'Los 6 módulos Premium fueron ACTIVADOS globalmente para TODOS los clientes.',
          'success',
          'TODOS LOS MÓDULOS ACTIVADOS'
        );
      } else {
        flash(
          'Todos los módulos globales fueron DESACTIVADOS. El control volvió a ser individual por cliente.',
          'warning',
          'CONTROL GLOBAL DESACTIVADO'
        );
      }
    } catch (err) {
      setGlobalFeatures(prevSnapshot);
      const info = formatFirestoreError(err);
      setGlobalConfigError(info.message);
      flash(info.message, 'error', info.isPermission ? 'PERMISO DENEGADO EN FIRESTORE' : 'ERROR EN CONTROL GLOBAL');
    } finally {
      setPendingGlobalAll(false);
    }
  };

  const handleToggleCompanyFeature = async (
    company: Company,
    feat: { key: PremiumFeatureKey; shortLabel: string },
    nextEnabled: boolean
  ) => {
    // Si el módulo está forzado ON desde el Control Global, avisar claramente al usuario
    if (globalFeatures[feat.key] === true && !nextEnabled) {
      flash(
        `"${feat.shortLabel}" está ENCENDIDO en el Control Global arriba. Apágalo arriba primero para desactivarlo solo en ${company.companyName}.`,
        'warning',
        'CONTROL GLOBAL ACTIVO'
      );
      return;
    }

    const opKey = `${company.id}:${feat.key}`;
    if (pendingCompanyKeys[opKey]) return;

    const prevFeatures = { ...company.premiumFeatures };
    const prevIsPremium = company.isPremium;
    const nextFeatures = { ...company.premiumFeatures, [feat.key]: nextEnabled };
    const nextIsPremium = Object.values(nextFeatures).some(Boolean);

    setPendingCompanyKeys((prev) => ({ ...prev, [opKey]: true }));
    setCompanies((prev) =>
      prev.map((c) =>
        c.id === company.id ? { ...c, premiumFeatures: nextFeatures, isPremium: nextIsPremium } : c
      )
    );

    try {
      await updateCompanyPremiumFeature(company, prevFeatures, feat.key, nextEnabled);
      if (nextEnabled) {
        flash(`"${feat.shortLabel}" ACTIVADO para ${company.companyName}.`, 'success', 'MÓDULO ACTIVADO');
      } else {
        flash(`"${feat.shortLabel}" DESACTIVADO para ${company.companyName}.`, 'warning', 'MÓDULO DESACTIVADO');
      }
    } catch (err) {
      setCompanies((prev) =>
        prev.map((c) =>
          c.id === company.id ? { ...c, premiumFeatures: prevFeatures, isPremium: prevIsPremium } : c
        )
      );
      const info = formatFirestoreError(err);
      flash(info.message, 'error', 'ERROR AL ACTUALIZAR CLIENTE');
    } finally {
      setPendingCompanyKeys((prev) => ({ ...prev, [opKey]: false }));
    }
  };

  const handleSetCompanyAllPremium = async (company: Company, nextEnabled: boolean) => {
    const opKey = `${company.id}:ALL`;
    if (pendingCompanyKeys[opKey]) return;

    const prevFeatures = { ...company.premiumFeatures };
    const prevIsPremium = company.isPremium;
    const nextFeatures = nextEnabled ? { ...ALL_TRUE_FEATURES } : { ...ALL_FALSE_FEATURES };

    setPendingCompanyKeys((prev) => ({ ...prev, [opKey]: true }));
    setCompanies((prev) =>
      prev.map((c) =>
        c.id === company.id ? { ...c, premiumFeatures: nextFeatures, isPremium: nextEnabled } : c
      )
    );

    try {
      await setCompanyAllPremium(company, nextEnabled);
      if (nextEnabled) {
        flash(`Todos los módulos ACTIVADOS para ${company.companyName}.`, 'success', 'PREMIUM ACTIVADO');
      } else {
        const anyGlobalOn = PREMIUM_FEATURES_CATALOG.some((f) => globalFeatures[f.key] === true);
        flash(
          anyGlobalOn
            ? `Módulos individuales DESACTIVADOS para ${company.companyName} (los que estén ON en Control Global arriba seguirán activos).`
            : `Todos los módulos DESACTIVADOS para ${company.companyName}.`,
          'warning',
          'PREMIUM DESACTIVADO'
        );
      }
    } catch (err) {
      setCompanies((prev) =>
        prev.map((c) =>
          c.id === company.id ? { ...c, premiumFeatures: prevFeatures, isPremium: prevIsPremium } : c
        )
      );
      const info = formatFirestoreError(err);
      flash(info.message, 'error', 'ERROR AL ACTUALIZAR CLIENTE');
    } finally {
      setPendingCompanyKeys((prev) => ({ ...prev, [opKey]: false }));
    }
  };

  /* ---------------- ESTILOS DEL SISTEMA (global_config/theme) ---------------- */
  const handleUpdateGlobalTheme = async (
    partial: Partial<Omit<GlobalThemeConfig, 'updatedAt'>>,
    success: { text: string; title: string; type?: 'success' | 'warning' }
  ) => {
    if (pendingTheme) return;
    const prevSnapshot = { ...globalTheme };
    setPendingTheme(true);
    setGlobalThemeState((prev) => ({ ...prev, ...partial }));
    try {
      await setGlobalTheme(partial);
      setThemeConfigError(null);
      flash(success.text, success.type || 'success', success.title);
    } catch (err) {
      setGlobalThemeState(prevSnapshot);
      setScheduleDraft({ start: prevSnapshot.scheduleStart, end: prevSnapshot.scheduleEnd });
      const info = formatFirestoreError(err, 'global_config/theme');
      if (info.isPermission) setThemeConfigError(info.message);
      flash(info.message, 'error', info.isPermission ? 'PERMISO DENEGADO EN FIRESTORE' : 'ERROR EN ESTILOS');
    } finally {
      setPendingTheme(false);
    }
  };

  const handleSelectPosTheme = (theme: PosThemeId) => {
    if (theme === globalTheme.posTheme) return;
    handleUpdateGlobalTheme(
      { posTheme: theme },
      theme === 'christmas'
        ? {
            text: globalTheme.scheduleEnabled
              ? `Estilo NAVIDAD activado para todos entre ${formatMMDD(globalTheme.scheduleStart)} y ${formatMMDD(globalTheme.scheduleEnd)}.`
              : 'Estilo NAVIDAD · FELICES FIESTAS activado para TODOS los clientes en tiempo real.',
            title: 'ESTILO NAVIDEÑO ACTIVADO',
          }
        : { text: 'Todos los clientes volvieron al estilo ESTÁNDAR.', title: 'ESTILO ESTÁNDAR ACTIVADO' }
    );
  };

  const handleToggleSchedule = (enabled: boolean) => {
    handleUpdateGlobalTheme(
      { scheduleEnabled: enabled },
      enabled
        ? {
            text: `Programado: ${formatMMDD(globalTheme.scheduleStart)} – ${formatMMDD(globalTheme.scheduleEnd)}. Fuera de ese rango los clientes usan Estándar.`,
            title: 'FECHAS PROGRAMADAS',
          }
        : { text: 'Programación desactivada. El estilo elegido aplica todos los días.', title: 'PROGRAMACIÓN APAGADA', type: 'warning' }
    );
  };

  const commitScheduleDraft = () => {
    const start = scheduleDraft.start.trim();
    const end = scheduleDraft.end.trim();
    if (start === globalTheme.scheduleStart && end === globalTheme.scheduleEnd) return;
    if (!isValidMMDD(start) || !isValidMMDD(end)) {
      setScheduleDraft({ start: globalTheme.scheduleStart, end: globalTheme.scheduleEnd });
      flash('Usa el formato MM-DD (ej. 12-01 para 01 DIC).', 'error', 'FECHA INVÁLIDA');
      return;
    }
    handleUpdateGlobalTheme(
      { scheduleStart: start, scheduleEnd: end },
      { text: `Rango actualizado: ${formatMMDD(start)} – ${formatMMDD(end)}.`, title: 'FECHAS GUARDADAS' }
    );
  };

  const handleSelectPanelTheme = (theme: PosThemeId) => {
    if (theme === panelTheme) return;
    setPanelTheme(theme);
    flash(
      theme === 'christmas' ? 'Panel en modo TÁCTICO NAVIDEÑO (solo en este navegador).' : 'Panel en modo TÁCTICO ESTÁNDAR.',
      'success',
      'PANEL DE CONTROL'
    );
  };

  const handleSetCompanyTheme = async (company: Company, value: CompanyThemeOverride) => {
    const opKey = `${company.id}:theme`;
    if (pendingCompanyKeys[opKey] || company.themeOverride === value) return;
    const prevValue = company.themeOverride;
    setPendingCompanyKeys((prev) => ({ ...prev, [opKey]: true }));
    setCompanies((prev) => prev.map((c) => (c.id === company.id ? { ...c, themeOverride: value } : c)));
    try {
      await setCompanyThemeOverride(company, value);
      flash(
        value === 'inherit'
          ? `${company.companyName} ahora usa el estilo GLOBAL.`
          : `${company.companyName} fijado en estilo ${THEME_OVERRIDE_LABELS[value].toUpperCase()}.`,
        'success',
        'ESTILO POR CLIENTE'
      );
    } catch (err) {
      setCompanies((prev) => prev.map((c) => (c.id === company.id ? { ...c, themeOverride: prevValue } : c)));
      const info = formatFirestoreError(err, `users/${company.id}`);
      flash(info.message, 'error', 'ERROR AL ACTUALIZAR CLIENTE');
    } finally {
      setPendingCompanyKeys((prev) => ({ ...prev, [opKey]: false }));
    }
  };

  const renderThemeOverrideSelect = (company: Company, compact = false) => (
    <select
      className="tac-input mono"
      style={{ width: compact ? '150px' : '100%', padding: '6px 9px', fontSize: '0.76rem' }}
      value={company.themeOverride}
      disabled={Boolean(pendingCompanyKeys[`${company.id}:theme`])}
      onChange={(e) => handleSetCompanyTheme(company, e.target.value as CompanyThemeOverride)}
      title="Estilo del programa de facturación para este cliente"
    >
      <option value="inherit">Usar global</option>
      <option value="standard">Estándar</option>
      <option value="christmas">Navidad</option>
    </select>
  );

  // Estilo efectivo que verán HOY los clientes que usan el global
  const globalEffectiveTheme: PosThemeId =
    globalTheme.posTheme === 'christmas' &&
    (!globalTheme.scheduleEnabled || isTodayInRange(globalTheme.scheduleStart, globalTheme.scheduleEnd))
      ? 'christmas'
      : 'standard';

  const isFeatureOnForCompany = (company: Company, key: PremiumFeatureKey) => {
    if (globalFeatures[key] === true) return true;
    if (company.premiumFeatures && company.premiumFeatures[key] !== undefined) {
      return Boolean(company.premiumFeatures[key]);
    }
    return Boolean(company.isPremium);
  };

  const countActiveFeaturesForCompany = (company: Company) =>
    PREMIUM_FEATURES_CATALOG.filter((f) => isFeatureOnForCompany(company, f.key)).length;

  // Métricas reales (SIN suscripciones / SIN MRR, separando tu cuenta de tus clientes reales)
  const metrics = useMemo(() => {
    const realClients = companies.filter((c) => c.accountType === 'client');
    const activeClients = realClients.filter((c) => !c.blocked);
    const blockedClients = realClients.filter((c) => c.blocked);
    const premiumActiveClients = realClients.filter((c) =>
      PREMIUM_FEATURES_CATALOG.some((f) => isFeatureOnForCompany(c, f.key))
    );

    const now = new Date();
    const thisMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const thisMonthPayments = payments.filter((p) => String(p.createdAt || '').startsWith(thisMonthKey));
    const collectedThisMonth = thisMonthPayments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
    const totalCollected = payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
    const avgSale = payments.length > 0 ? totalCollected / payments.length : 0;
    const openErrorsCount = errorLogs.filter((e) => !e.resolved).length;

    const monthNames = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
    const monthlySeries: { name: string; ganancias: number; ventas: number }[] = [];
    for (let offset = 5; offset >= 0; offset--) {
      const d = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const mPays = payments.filter((p) => String(p.createdAt || '').startsWith(key));
      const sum = mPays.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
      monthlySeries.push({
        name: monthNames[d.getMonth()],
        ganancias: Math.round(sum * 100) / 100,
        ventas: mPays.length,
      });
    }

    return {
      realClientsCount: realClients.length,
      activeClientsCount: activeClients.length,
      blockedClientsCount: blockedClients.length,
      premiumActiveCount: premiumActiveClients.length,
      collectedThisMonth,
      totalCollected,
      avgSale,
      thisMonthSalesCount: thisMonthPayments.length,
      openErrorsCount,
      monthlySeries,
    };
  }, [companies, payments, errorLogs, globalFeatures]);

  const filteredCompanies = useMemo(() => {
    return companies.filter((c) => {
      if (clientFilter === 'clients' && c.accountType !== 'client') return false;
      if (clientFilter === 'active' && c.blocked) return false;
      if (clientFilter === 'blocked' && !c.blocked) return false;
      if (clientSearch.trim()) {
        const q = clientSearch.toLowerCase();
        return (
          c.companyName.toLowerCase().includes(q) ||
          c.ownerName.toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          c.companyId.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [companies, clientFilter, clientSearch]);

  const filteredPremiumCompanies = useMemo(() => {
    if (!premiumSearch.trim()) return companies;
    const q = premiumSearch.toLowerCase();
    return companies.filter(
      (c) =>
        c.companyName.toLowerCase().includes(q) ||
        c.ownerName.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q)
    );
  }, [companies, premiumSearch]);

  const filteredErrors = useMemo(() => {
    return errorLogs.filter((e) => {
      if (errorFilter === 'open') return !e.resolved;
      if (errorFilter === 'resolved') return e.resolved;
      return true;
    });
  }, [errorLogs, errorFilter]);

  // Feed en vivo para la columna derecha táctica
  const liveActivityFeed = useMemo(() => {
    type FeedItem = { id: string; time: string; sortKey: string; actor: string; detail: string; tone: 'emerald' | 'cyan' | 'danger' };
    const items: FeedItem[] = [];

    companies.forEach((c) => {
      if (c.lastSeenAt) {
        items.push({
          id: `seen-${c.id}`,
          time: formatClock(c.lastSeenAt),
          sortKey: c.lastSeenAt,
          actor: c.companyName,
          detail: c.blocked ? 'Bloqueada' : `Sync OK · v${c.appVersion || '1.2'}`,
          tone: c.blocked ? 'danger' : 'emerald',
        });
      }
    });

    adminMessages.slice(0, 5).forEach((m) => {
      items.push({
        id: `msg-${m.id}`,
        time: formatClock(m.createdAt),
        sortKey: m.createdAt,
        actor: m.targetCompanyName,
        detail: `Correo: ${m.title}`,
        tone: 'cyan',
      });
    });

    errorLogs
      .filter((e) => !e.resolved)
      .slice(0, 4)
      .forEach((e) => {
        items.push({
          id: `err-${e.id}`,
          time: formatClock(e.createdAt),
          sortKey: e.createdAt,
          actor: e.companyName,
          detail: `Error: ${e.message.slice(0, 32)}`,
          tone: 'danger',
        });
      });

    return items.sort((a, b) => b.sortKey.localeCompare(a.sortKey)).slice(0, 6);
  }, [companies, adminMessages, errorLogs]);

  const openProfileEditor = (company: Company) => {
    setEditingCompany(company);
    setEditBusinessName(company.companyName);
    setEditOwnerName(company.ownerName);
    setEditEmail(company.email || '');
    setEditAccountType(company.accountType);
    setEditNotes(company.notes);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCompany) return;
    setSavingProfile(true);
    try {
      await updateCompanyProfile(editingCompany, {
        companyName: editBusinessName,
        ownerName: editOwnerName,
        email: editEmail,
        accountType: editAccountType,
        notes: editNotes,
      });
      flash(`Perfil actualizado: "${editBusinessName.trim() || editingCompany.companyName}" (${ROLE_META[editAccountType].label}).`);
      setEditingCompany(null);
    } catch {
      flash('Error al guardar los cambios. Revisa tus reglas de Firestore.', 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const parseFirebaseAuthExportText = (raw: string): FirebaseAuthImportRecord[] => {
    const trimmed = raw.trim();
    if (!trimmed) return [];

    // 1. Formato JSON oficial de `firebase auth:export --format=json`
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed.users) ? parsed.users : [];
        return arr
          .map((u: any) => ({
            uid: String(u.localId || u.uid || u.id || '').trim(),
            email: String(u.email || '').trim(),
            displayName: String(u.displayName || '').trim(),
          }))
          .filter((r: FirebaseAuthImportRecord) => r.uid && r.email);
      } catch {
        // continuar con parser CSV / texto
      }
    }

    // 2. Formato CSV oficial de `firebase auth:export` o líneas "UID, correo@dominio.com"
    const results: FirebaseAuthImportRecord[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean) continue;
      const parts = clean.split(/[,;\t]+/).map((p) => p.replace(/^"|"$/g, '').trim());
      const emailPart = parts.find((p) => p.includes('@') && p.includes('.'));
      if (!emailPart) continue;
      const uidPart = parts.find((p) => p !== emailPart && p.length >= 6);
      if (uidPart) {
        results.push({ uid: uidPart, email: emailPart });
      }
    }
    return results;
  };

  const handleAuthFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setAuthSyncRawText(text);
  };

  const handleRunAuthSync = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseFirebaseAuthExportText(authSyncRawText);
    if (parsed.length === 0) {
      flash('No se detectaron pares UID + correo válidos. Revisa el JSON o CSV pegado.', 'error');
      return;
    }
    setSyncingAuth(true);
    try {
      const { updated, created, deleted } = await syncFirebaseAuthUsers(
        parsed,
        companies,
        authSyncCreateMissing,
        authSyncRemoveMissing
      );
      flash(
        `Sincronización completa: ${updated} actualizadas, ${created} agregadas${deleted > 0 ? ` y ${deleted} eliminadas` : ''}.`
      );
      setAuthSyncRawText('');
      setAuthSyncRemoveMissing(false);
      setShowAuthSyncModal(false);
    } catch {
      flash('Error de permisos al sincronizar. Verifica tus reglas de Firestore.', 'error');
    } finally {
      setSyncingAuth(false);
    }
  };

  const handleConfirmDeleteCompany = async () => {
    if (!deletingCompany || deletingCompanyBusy) return;
    setDeletingCompanyBusy(true);
    const target = deletingCompany;
    try {
      await deleteCompanyAccount(target);
      setCompanies((prev) => prev.filter((c) => c.companyId !== target.companyId));
      setDeletingCompany(null);
      flash(
        `Cuenta "${target.companyName}" (${target.email || target.companyId}) eliminada de Firestore y del panel.`,
        'warning',
        'CUENTA ELIMINADA'
      );
    } catch (err) {
      const info = formatFirestoreError(err, `users/${target.id}`);
      flash(info.message, 'error', 'ERROR AL ELIMINAR');
    } finally {
      setDeletingCompanyBusy(false);
    }
  };

  const handleCopyText = (val: string, label: string) => {
    navigator.clipboard?.writeText(val).catch(() => {});
    flash(`${label} copiado: ${val}`);
  };

  const handleInspectPremiumDetails = async (company: Company) => {
    const isOpening = expandedPremiumClientId !== company.id;
    setExpandedPremiumClientId(isOpening ? company.id : null);
    if (isOpening && !usageCache[company.companyId]) {
      setLoadingUsageId(company.companyId);
      const stats = await fetchCompanyUsageStats(company.companyId);
      setUsageCache((prev) => ({ ...prev, [company.companyId]: stats }));
      setLoadingUsageId(null);
    }
  };

  const handleConfirmBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!blockingCompany) return;
    try {
      await toggleCompanyBlock(blockingCompany, true, blockReasonInput.trim());
      flash(`Acceso bloqueado para "${blockingCompany.companyName}".`, 'warning', 'CUENTA BLOQUEADA');
      setBlockingCompany(null);
    } catch (err) {
      const info = formatFirestoreError(err);
      flash(info.message, 'error', 'ERROR AL BLOQUEAR');
    }
  };

  const handleUnblock = async (company: Company) => {
    try {
      await toggleCompanyBlock(company, false, '');
      flash(`Acceso reactivado para "${company.companyName}".`, 'success', 'CUENTA REACTIVADA');
    } catch (err) {
      const info = formatFirestoreError(err);
      flash(info.message, 'error', 'ERROR AL DESBLOQUEAR');
    }
  };

  const handleQuickSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickMsgText.trim()) return;
    setSendingMsg(true);
    try {
      const targetComp = companies.find((c) => c.companyId === quickMsgTarget);
      await sendAdminMessage({
        targetCompanyId: quickMsgTarget,
        targetCompanyName: quickMsgTarget === 'ALL' ? 'Todos los clientes' : targetComp?.companyName || quickMsgTarget,
        title: 'Aviso de Soporte Schopy',
        body: quickMsgText.trim(),
        category: 'aviso',
      });
      setQuickMsgText('');
      flash(`Mensaje enviado a ${quickMsgTarget === 'ALL' ? 'TODOS' : targetComp?.companyName || 'la cuenta'}.`);
    } catch {
      flash('Error al enviar mensaje. Verifica las reglas de Firestore.', 'error');
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSendAdminMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgTitle.trim() || !msgBody.trim()) return;
    setSendingMsg(true);
    try {
      const targetComp = companies.find((c) => c.companyId === msgTargetId);
      await sendAdminMessage({
        targetCompanyId: msgTargetId,
        targetCompanyName: msgTargetId === 'ALL' ? 'Todos los clientes' : targetComp?.companyName || msgTargetId,
        title: msgTitle.trim(),
        body: msgBody.trim(),
        category: msgCategory,
      });
      setMsgTitle('');
      setMsgBody('');
      flash(`Correo enviado a ${msgTargetId === 'ALL' ? 'TODOS los clientes' : targetComp?.companyName || 'la tienda'}.`);
    } catch {
      flash('Error al enviar correo. Verifica las reglas de Firestore.', 'error');
    } finally {
      setSendingMsg(false);
    }
  };

  const handleManualPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = companies.find((c) => c.companyId === payCompanyId);
    const amount = parseFloat(payAmount);
    if (!amount || amount <= 0) return;
    await recordSaasPayment({
      companyId: target?.companyId || 'direct',
      companyName: target?.companyName || 'Venta Directa de Software',
      amount,
      type: payType,
      note: payNote.trim() || 'Venta directa',
    });
    setPayNote('');
    setShowPaymentForm(false);
    flash(`Venta de $${amount.toFixed(2)} registrada en tus ingresos.`);
  };

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormLoading(true);
    try {
      const companyId = uid.trim();
      const nowIso = new Date().toISOString();
      const initialPrice = parseFloat(initialSaleAmount) || 0;

      await setDoc(doc(db, 'users', companyId), {
        companyId,
        companyName: storeName.trim(),
        ownerName: newOwnerName.trim(),
        accountType: newAccountType,
        notes: newStoreNotes.trim(),
        role: 'admin',
        name: newOwnerName.trim() || 'Administrador Principal',
        email: email.trim(),
        createdAt: nowIso,
        status: 'activa',
        blocked: false,
        blockReason: '',
        isPremium: newStorePremium,
        premiumFeatures: newStorePremium ? { ...ALL_TRUE_FEATURES } : {},
      });

      await setDoc(
        doc(db, 'companies', companyId),
        {
          companyName: storeName.trim(),
          ownerName: newOwnerName.trim(),
          accountType: newAccountType,
        },
        { merge: true }
      ).catch(() => {});

      if (initialPrice > 0) {
        await recordSaasPayment({
          companyId,
          companyName: storeName.trim(),
          amount: initialPrice,
          type: 'licencia',
          note: 'Venta inicial de licencia Schopy POS',
        });
      }

      flash(`Cuenta "${storeName}" creada (${ROLE_META[newAccountType].label}).`);
      setEmail('');
      setUid('');
      setStoreName('');
      setNewOwnerName('');
      setNewAccountType('client');
      setNewStoreNotes('');
      setInitialSaleAmount('');
      setActiveTab('clients');
    } catch {
      flash('Error de permisos en Firestore. Publica firestore.rules primero.', 'error');
    } finally {
      setFormLoading(false);
    }
  };

  const handleLogout = async () => {
    await signOut(getAuth());
  };

  const navTabs: { key: TabKey; label: string; badge?: number }[] = [
    { key: 'revenue', label: 'INGRESOS' },
    { key: 'clients', label: 'CLIENTES' },
    { key: 'premium', label: 'PREMIUM' },
    { key: 'styles', label: 'ESTILOS' },
    { key: 'messages', label: 'CORREO' },
    { key: 'errors', label: 'ERRORES', badge: metrics.openErrorsCount },
    { key: 'new', label: '+ CUENTA' },
  ];

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-app)', color: 'var(--text-primary)' }}>
      {isPanelXmas && (
        <Suspense fallback={null}>
          <SeasonalLayer />
        </Suspense>
      )}
      {/* BARRA SUPERIOR TELEMÉTRICA (ESTILO 3 · SCHOPY // CONTROL CMD) */}
      <header className="tac-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <img
            src={isPanelXmas ? '/logo-mark-navidad.svg' : '/logo-mark.svg'}
            alt="Schopy Control"
            style={{ width: '32px', height: '32px', display: 'block', flexShrink: 0, objectFit: 'contain' }}
          />
          <span className="mono" style={{ fontSize: '0.96rem', fontWeight: 700, letterSpacing: '0.07em' }}>
            SCHOPY <span style={{ color: 'var(--text-muted)' }}>//</span> CONTROL
          </span>
          <span
            className="mono"
            style={{
              fontSize: '0.66rem',
              padding: '2px 6px',
              border: '1px solid var(--grid-line-strong)',
              borderRadius: '3px',
              color: 'var(--text-secondary)',
            }}
          >
            CMD
          </span>
        </div>

        <nav style={{ display: 'flex', alignItems: 'center', gap: '2px', height: '100%' }}>
          {navTabs.map((t) => (
            <button
              key={t.key}
              className={`tac-nav-tab ${activeTab === t.key ? 'active' : ''}`}
              onClick={() => setActiveTab(t.key)}
            >
              {t.label}
              {t.badge !== undefined && t.badge > 0 && (
                <span
                  style={{
                    background: 'var(--accent-danger)',
                    color: '#FFFFFF',
                    fontSize: '0.65rem',
                    padding: '1px 5px',
                    borderRadius: '3px',
                  }}
                >
                  {t.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          {isPanelXmas && (
            <span className="sa-xmas-badge" title="Panel en modo Táctico Navideño">
              <Snowflake size={12} /> TEMPORADA NAVIDEÑA
            </span>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
            <span className="tac-live-dot" />
            <span className="mono" style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--accent-emerald)', letterSpacing: '0.06em' }}>
              SISTEMA ONLINE
            </span>
          </div>

          <button
            className="tac-icon-btn"
            onClick={() => setIsLightMode((v) => !v)}
            title={isLightMode ? 'Cambiar a Modo Oscuro Táctico' : 'Cambiar a Modo Claro'}
          >
            <Contrast size={15} />
          </button>

          <button className="tac-icon-btn" onClick={handleLogout} title="Cerrar sesión">
            <LogOut size={15} />
          </button>
        </div>
      </header>

      {/* BANDA DE MÉTRICAS ARQUITECTÓNICAS (4 COLUMNAS CON DIVISORES 1PX · SIN SUSCRIPCIONES) */}
      <section
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          borderBottom: '1px solid var(--grid-line)',
          background: 'var(--bg-panel)',
        }}
      >
        <div
          onClick={() => setActiveTab('revenue')}
          style={{ padding: '18px 24px', borderRight: '1px solid var(--grid-line)', cursor: 'pointer' }}
        >
          <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)', letterSpacing: '0.08em' }}>
            VENTAS TOTALES
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginTop: '6px' }}>
            <span style={{ fontSize: '1.85rem', fontWeight: 700, letterSpacing: '-0.02em' }}>
              ${metrics.totalCollected.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
            </span>
            <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--accent-cyan-bright)' }}>
              +${metrics.collectedThisMonth.toFixed(0)} mes
            </span>
          </div>
        </div>

        <div
          onClick={() => setActiveTab('clients')}
          style={{ padding: '18px 24px', borderRight: '1px solid var(--grid-line)', cursor: 'pointer' }}
        >
          <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)', letterSpacing: '0.08em' }}>
            CLIENTES REALES
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginTop: '6px' }}>
            <span style={{ fontSize: '1.85rem', fontWeight: 700 }}>{metrics.realClientsCount}</span>
            <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
              {metrics.activeClientsCount} activos · {metrics.blockedClientsCount} bloq.
            </span>
          </div>
        </div>

        <div
          onClick={() => setActiveTab('premium')}
          style={{ padding: '18px 24px', borderRight: '1px solid var(--grid-line)', cursor: 'pointer' }}
        >
          <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)', letterSpacing: '0.08em' }}>
            PREMIUM ACTIVOS
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginTop: '6px' }}>
            <span style={{ fontSize: '1.85rem', fontWeight: 700, color: 'var(--accent-cyan-bright)' }}>
              {metrics.premiumActiveCount}
            </span>
            <span className="mono" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
              de {metrics.realClientsCount} clientes
            </span>
          </div>
        </div>

        <div
          onClick={() => setActiveTab('errors')}
          style={{ padding: '18px 24px', cursor: 'pointer', position: 'relative' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)', letterSpacing: '0.08em' }}>
              ERRORES ABIERTOS
            </span>
            <span
              style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                background: metrics.openErrorsCount === 0 ? 'var(--accent-emerald)' : 'var(--accent-danger)',
                boxShadow:
                  metrics.openErrorsCount === 0
                    ? '0 0 8px rgba(52, 211, 153, 0.7)'
                    : '0 0 8px rgba(255, 69, 58, 0.7)',
              }}
            />
          </div>
          <div style={{ marginTop: '6px' }}>
            <span
              style={{
                fontSize: '1.85rem',
                fontWeight: 700,
                color: metrics.openErrorsCount === 0 ? 'var(--accent-emerald)' : 'var(--accent-danger)',
              }}
            >
              {metrics.openErrorsCount}
            </span>
          </div>
        </div>
      </section>

      {/* NOTIFICACIÓN FLOTANTE TÁCTICA (SIEMPRE VISIBLE SIN IMPORTAR EL SCROLL) */}
      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className="tac-toast"
          style={{
            position: 'fixed',
            bottom: '24px',
            right: '24px',
            zIndex: 9999,
            maxWidth: '420px',
            minWidth: '300px',
            background: 'var(--bg-panel)',
            border: `1px solid ${
              feedback.type === 'error'
                ? 'var(--accent-danger)'
                : feedback.type === 'warning'
                  ? 'var(--accent-amber)'
                  : 'var(--accent-cyan-bright)'
            }`,
            boxShadow:
              feedback.type === 'error'
                ? '0 14px 36px rgba(0, 0, 0, 0.55), 0 0 18px rgba(255, 69, 58, 0.25)'
                : feedback.type === 'warning'
                  ? '0 14px 36px rgba(0, 0, 0, 0.55), 0 0 18px rgba(251, 191, 36, 0.22)'
                  : '0 14px 36px rgba(0, 0, 0, 0.55), 0 0 18px rgba(6, 182, 212, 0.28)',
            borderRadius: '6px',
            padding: '14px 16px',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px',
          }}
        >
          <div
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              background:
                feedback.type === 'error'
                  ? 'var(--accent-danger-soft)'
                  : feedback.type === 'warning'
                    ? 'var(--accent-amber-soft)'
                    : 'var(--accent-cyan-soft)',
              color:
                feedback.type === 'error'
                  ? 'var(--accent-danger)'
                  : feedback.type === 'warning'
                    ? 'var(--accent-amber)'
                    : 'var(--accent-cyan-bright)',
            }}
          >
            {feedback.type === 'error' ? (
              <AlertTriangle size={17} />
            ) : feedback.type === 'warning' ? (
              <Power size={17} />
            ) : (
              <CheckCircle size={17} />
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              className="mono"
              style={{
                fontSize: '0.72rem',
                fontWeight: 700,
                letterSpacing: '0.07em',
                color:
                  feedback.type === 'error'
                    ? 'var(--accent-danger)'
                    : feedback.type === 'warning'
                      ? 'var(--accent-amber)'
                      : 'var(--accent-cyan-bright)',
              }}
            >
              {feedback.title}
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-primary)', marginTop: '3px', lineHeight: 1.4 }}>
              {feedback.text}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            title="Cerrar aviso"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
              padding: '2px',
              display: 'inline-flex',
              flexShrink: 0,
            }}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* CONTENIDO PRINCIPAL */}
      <main style={{ flex: 1, padding: '18px 22px', display: 'flex', flexDirection: 'column' }}>
        {/* ================================================================
            TAB: CLIENTES (CONSOLA 70% + ACCESOS RÁPIDOS & CORREO 30%)
            ================================================================ */}
        {activeTab === 'clients' && (
          <div
            className="tac-fade"
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1fr) 340px',
              border: '1px solid var(--grid-line)',
              borderRadius: '4px',
              background: 'var(--bg-panel)',
              overflow: 'hidden',
              flex: 1,
            }}
          >
            {/* Columna Izquierda 70%: Consola de Clientes */}
            <div style={{ borderRight: '1px solid var(--grid-line)', display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <div
                style={{
                  padding: '14px 18px',
                  borderBottom: '1px solid var(--grid-line)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <span className="mono" style={{ fontSize: '0.82rem', fontWeight: 700, letterSpacing: '0.08em' }}>
                    CONSOLA DE CLIENTES
                  </span>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {(
                      [
                        { id: 'all', label: 'TODOS' },
                        { id: 'clients', label: 'CLIENTES' },
                        { id: 'active', label: 'ACTIVOS' },
                        { id: 'blocked', label: 'BLOQUEADOS' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        className={`tac-btn ${clientFilter === f.id ? 'tac-btn-cyan' : ''}`}
                        style={{ padding: '4px 9px', fontSize: '0.68rem' }}
                        onClick={() => setClientFilter(f.id)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="tac-btn"
                    style={{ padding: '6px 10px', fontSize: '0.7rem' }}
                    onClick={() => setShowAuthSyncModal(true)}
                    title="Importar o sincronizar todos los correos registrados en Firebase Authentication"
                  >
                    <Upload size={13} /> SYNC CORREOS FIREBASE
                  </button>
                  <div style={{ position: 'relative', width: '210px' }}>
                    <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                    <input
                      type="text"
                      className="tac-input"
                      style={{ padding: '6px 10px 6px 32px', fontSize: '0.8rem' }}
                      placeholder="Filtrar cliente o correo..."
                      value={clientSearch}
                      onChange={(e) => setClientSearch(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div style={{ overflowX: 'auto', flex: 1 }}>
                <table className="tac-table">
                  <thead>
                    <tr>
                      <th>NEGOCIO / CLIENTE</th>
                      <th>CORREO FIREBASE</th>
                      <th>ROL</th>
                      <th>VERSIÓN</th>
                      <th>ACTIVIDAD</th>
                      <th>ACCESO</th>
                      <th style={{ textAlign: 'right' }}>ACCIONES</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCompanies.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: 'center', padding: '42px', color: 'var(--text-muted)' }} className="mono">
                          NO HAY CUENTAS QUE COINCIDAN CON EL FILTRO
                        </td>
                      </tr>
                    ) : (
                      filteredCompanies.map((company) => {
                        const roleInfo = ROLE_META[company.accountType];
                        const isOwner = company.accountType === 'owner';
                        return (
                          <tr key={company.id}>
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <span style={{ fontWeight: 600, fontSize: '0.92rem', color: 'var(--text-primary)' }}>
                                  {company.companyName}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openProfileEditor(company)}
                                  title="Editar nombre, correo, dueño y tipo de cuenta"
                                  style={{
                                    background: 'transparent',
                                    border: 'none',
                                    color: 'var(--text-muted)',
                                    cursor: 'pointer',
                                    padding: '2px',
                                    display: 'inline-flex',
                                  }}
                                >
                                  <Pencil size={13} />
                                </button>
                              </div>
                              {company.ownerName && (
                                <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                                  {company.ownerName}
                                </div>
                              )}
                            </td>

                            <td>
                              {company.email ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--accent-cyan-bright)', fontWeight: 600 }}>
                                      {company.email}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleCopyText(company.email, 'Correo')}
                                      title="Copiar correo"
                                      style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '1px', display: 'inline-flex' }}
                                    >
                                      <Copy size={12} />
                                    </button>
                                  </div>
                                  <span
                                    className="mono"
                                    style={{ fontSize: '0.65rem', color: 'var(--text-muted)', cursor: 'pointer' }}
                                    onClick={() => handleCopyText(company.companyId, 'UID')}
                                    title={`Clic para copiar UID completo: ${company.companyId}`}
                                  >
                                    UID: {company.companyId.slice(0, 12)}…
                                  </span>
                                </div>
                              ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                                  <button
                                    type="button"
                                    onClick={() => openProfileEditor(company)}
                                    className="tac-badge tac-badge-owner"
                                    style={{ cursor: 'pointer', fontSize: '0.67rem' }}
                                    title="Este cliente aún no ha abierto el POS actualizado. Clic para escribir su correo o usa SYNC CORREOS FIREBASE."
                                  >
                                    [SIN CORREO · ASIGNAR]
                                  </button>
                                  <span
                                    className="mono"
                                    style={{ fontSize: '0.65rem', color: 'var(--text-muted)', cursor: 'pointer' }}
                                    onClick={() => handleCopyText(company.companyId, 'UID')}
                                    title={`Clic para copiar UID completo: ${company.companyId}`}
                                  >
                                    UID: {company.companyId.slice(0, 14)}…
                                  </span>
                                </div>
                              )}
                            </td>

                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  onClick={() => openProfileEditor(company)}
                                  className={roleInfo.className}
                                  style={{ cursor: 'pointer' }}
                                  title="Clic para cambiar entre Dueño (Yo), Cliente o Demo"
                                >
                                  {roleInfo.badge}
                                </button>
                                {company.blocked && <span className="tac-badge tac-badge-blocked">[BLOQ]</span>}
                              </div>
                            </td>

                            <td className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                              {company.appVersion ? (
                                getVersionMajor(company.appVersion) >= 2 ? (
                                  <span className="tac-version tac-version-ok" title="Actualizado a Schopy POS 2.0">
                                    v{company.appVersion}
                                  </span>
                                ) : (
                                  <span className="tac-version tac-version-old" title="Pendiente de actualizar a 2.0">
                                    v{company.appVersion}
                                  </span>
                                )
                              ) : (
                                '—'
                              )}
                            </td>

                            <td className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                              {formatRelativeTime(company.lastSeenAt)}
                            </td>

                            <td>
                              <label
                                className="tac-switch"
                                title={
                                  isOwner
                                    ? 'Tu cuenta de Dueño está protegida contra bloqueo accidental'
                                    : company.blocked
                                      ? 'Reactivar acceso del cliente'
                                      : 'Bloquear acceso en tiempo real'
                                }
                              >
                                <input
                                  type="checkbox"
                                  checked={!company.blocked}
                                  disabled={isOwner}
                                  onChange={(e) => {
                                    if (isOwner) return;
                                    if (!e.target.checked) {
                                      setBlockingCompany(company);
                                      setBlockReasonInput('Acceso restringido temporalmente por administración.');
                                    } else {
                                      handleUnblock(company);
                                    }
                                  }}
                                />
                                <span className="tac-switch-track" />
                              </label>
                            </td>

                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: '6px' }}>
                                <button
                                  className="tac-icon-btn"
                                  title="Editar nombre y rol"
                                  onClick={() => openProfileEditor(company)}
                                >
                                  <Pencil size={14} />
                                </button>
                                <button
                                  className="tac-icon-btn"
                                  title={isOwner ? 'Cuenta del dueño protegida' : company.blocked ? 'Desbloquear cuenta' : 'Bloquear cuenta'}
                                  disabled={isOwner}
                                  onClick={() => {
                                    if (isOwner) return;
                                    if (company.blocked) handleUnblock(company);
                                    else {
                                      setBlockingCompany(company);
                                      setBlockReasonInput('Acceso restringido temporalmente por administración.');
                                    }
                                  }}
                                  style={
                                    company.blocked
                                      ? { borderColor: 'var(--accent-danger)', color: 'var(--accent-danger)' }
                                      : undefined
                                  }
                                >
                                  {company.blocked ? <Unlock size={14} /> : <Lock size={14} />}
                                </button>
                                <button
                                  className="tac-icon-btn"
                                  title="Enviar correo al POS de este cliente"
                                  onClick={() => {
                                    setMsgTargetId(company.companyId);
                                    setActiveTab('messages');
                                  }}
                                >
                                  <Mail size={14} />
                                </button>
                                {!isOwner && (
                                  <button
                                    className="tac-icon-btn"
                                    title="Eliminar cuenta de Firestore y del panel"
                                    onClick={() => setDeletingCompany(company)}
                                    style={{ borderColor: 'rgba(255, 69, 58, 0.35)', color: 'var(--accent-danger)' }}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Columna Derecha 30%: Accesos Rápidos Premium + Actividad y Correo Rápido */}
            <aside style={{ display: 'flex', flexDirection: 'column', background: 'var(--bg-panel)' }}>
              {/* Bloque Superior: Accesos Rápidos Premium (Global) */}
              <div style={{ borderBottom: '1px solid var(--grid-line)' }}>
                <div
                  style={{
                    padding: '14px 16px',
                    borderBottom: '1px solid var(--grid-line)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span className="mono" style={{ fontSize: '0.73rem', fontWeight: 700, letterSpacing: '0.06em' }}>
                    ACCESOS RÁPIDOS PREMIUM <span style={{ color: 'var(--text-muted)' }}>(GLOBAL)</span>
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                  {PREMIUM_FEATURES_CATALOG.slice(0, 4).map((feat, idx) => {
                    const isGlobal = globalFeatures[feat.key] === true;
                    const isSaving = Boolean(pendingGlobalKeys[feat.key] || pendingGlobalAll);
                    return (
                      <div
                        key={feat.key}
                        style={{
                          padding: '14px 14px',
                          borderRight: idx % 2 === 0 ? '1px solid var(--grid-line)' : 'none',
                          borderBottom: idx < 2 ? '1px solid var(--grid-line)' : 'none',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                          background: isGlobal ? 'rgba(6, 182, 212, 0.06)' : 'transparent',
                          transition: 'background 0.2s ease',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                          <label className="tac-switch">
                            <input
                              type="checkbox"
                              checked={isGlobal}
                              disabled={isSaving}
                              onChange={(e) => handleToggleGlobalFeature(feat, e.target.checked)}
                            />
                            <span className="tac-switch-track" />
                          </label>
                          <span
                            className="mono"
                            style={{
                              fontSize: '0.62rem',
                              fontWeight: 700,
                              color: isGlobal ? 'var(--accent-cyan-bright)' : 'var(--text-muted)',
                            }}
                          >
                            {isSaving ? '...' : isGlobal ? 'ON' : 'OFF'}
                          </span>
                        </div>
                        <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)' }}>
                          {feat.shortLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('premium')}
                  className="mono"
                  style={{
                    width: '100%',
                    padding: '9px 14px',
                    border: 'none',
                    borderTop: '1px solid var(--grid-line)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--accent-cyan-bright)',
                    fontSize: '0.7rem',
                    fontWeight: 600,
                    letterSpacing: '0.06em',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  VER TODOS LOS MÓDULOS Y DETALLES →
                </button>
              </div>

              {/* Bloque Inferior: Actividad y Correo Rápido */}
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
                <div style={{ padding: '13px 16px', borderBottom: '1px solid var(--grid-line)' }}>
                  <span className="mono" style={{ fontSize: '0.73rem', fontWeight: 700, letterSpacing: '0.06em' }}>
                    ACTIVIDAD Y CORREO RÁPIDO
                  </span>
                </div>

                <div style={{ flex: 1, padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: '10px', overflowY: 'auto' }}>
                  {liveActivityFeed.length === 0 ? (
                    <p className="mono" style={{ fontSize: '0.74rem', color: 'var(--text-muted)', padding: '12px 0' }}>
                      Sin actividad reciente registrada.
                    </p>
                  ) : (
                    liveActivityFeed.map((ev) => (
                      <div key={ev.id} style={{ fontSize: '0.78rem', lineHeight: 1.4, display: 'flex', gap: '8px', alignItems: 'baseline' }}>
                        <span className="mono" style={{ fontSize: '0.7rem', color: 'var(--text-muted)', flexShrink: 0 }}>
                          {ev.time}
                        </span>
                        <span style={{ color: 'var(--text-primary)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {ev.actor}
                        </span>
                        <span
                          className="mono"
                          style={{
                            fontSize: '0.7rem',
                            color:
                              ev.tone === 'emerald'
                                ? 'var(--accent-emerald)'
                                : ev.tone === 'danger'
                                  ? 'var(--accent-danger)'
                                  : 'var(--accent-cyan-bright)',
                            marginLeft: 'auto',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {ev.detail}
                        </span>
                      </div>
                    ))
                  )}
                </div>

                {/* Barra de Envío Rápido */}
                <form
                  onSubmit={handleQuickSend}
                  style={{
                    padding: '12px',
                    borderTop: '1px solid var(--grid-line)',
                    background: 'var(--bg-elevated)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  }}
                >
                  <select
                    className="tac-input"
                    style={{ padding: '6px 9px', fontSize: '0.76rem' }}
                    value={quickMsgTarget}
                    onChange={(e) => setQuickMsgTarget(e.target.value)}
                  >
                    <option value="ALL">Destino: TODOS los clientes</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.companyId}>
                        {c.companyName} {c.accountType === 'owner' ? '(Yo)' : ''}
                      </option>
                    ))}
                  </select>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type="text"
                      className="tac-input"
                      style={{ padding: '7px 10px', fontSize: '0.78rem' }}
                      placeholder="Mensaje rápido al POS..."
                      value={quickMsgText}
                      onChange={(e) => setQuickMsgText(e.target.value)}
                    />
                    <button
                      type="submit"
                      disabled={sendingMsg || !quickMsgText.trim()}
                      className="tac-btn tac-btn-cyan"
                      style={{ padding: '7px 12px', flexShrink: 0 }}
                    >
                      ENVIAR
                    </button>
                  </div>
                </form>
              </div>
            </aside>
          </div>
        )}

        {/* ================================================================
            TAB: OPCIONES PREMIUM (GLOBAL + VER DETALLES Y CONTROL INDIVIDUAL)
            ================================================================ */}
        {activeTab === 'premium' && (
          <div className="tac-fade" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
            {/* Control Global */}
            <div className="tac-frame">
              <div
                style={{
                  padding: '16px 20px',
                  borderBottom: '1px solid var(--grid-line)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div>
                  <div className="mono" style={{ fontSize: '0.86rem', fontWeight: 700, letterSpacing: '0.07em' }}>
                    CONTROL GLOBAL DE MÓDULOS PREMIUM
                  </div>
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                    Enciende un módulo aquí para liberarlo a TODOS tus clientes a la vez, o apágalo para controlarlo cliente por cliente abajo.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    className="tac-btn tac-btn-cyan"
                    disabled={pendingGlobalAll}
                    onClick={() => handleSetAllGlobal(true)}
                  >
                    <Sparkles size={14} /> {pendingGlobalAll ? 'APLICANDO...' : 'LIBERAR TODO (TODOS)'}
                  </button>
                  <button
                    type="button"
                    className="tac-btn"
                    disabled={pendingGlobalAll}
                    onClick={() => handleSetAllGlobal(false)}
                  >
                    {pendingGlobalAll ? 'APLICANDO...' : 'CONTROL INDIVIDUAL'}
                  </button>
                </div>
              </div>

              {globalConfigError && (
                <div
                  style={{
                    padding: '14px 20px',
                    borderBottom: '1px solid var(--grid-line)',
                    background: 'var(--accent-danger-soft)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', maxWidth: '760px' }}>
                    <AlertTriangle size={18} style={{ color: 'var(--accent-danger)', flexShrink: 0, marginTop: '2px' }} />
                    <div>
                      <div className="mono" style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--accent-danger)' }}>
                        BLOQUEO DE REGLAS EN FIRESTORE (global_config/features)
                      </div>
                      <p style={{ fontSize: '0.8rem', color: 'var(--text-primary)', marginTop: '2px', lineHeight: 1.4 }}>
                        {globalConfigError}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="tac-btn tac-btn-danger"
                    onClick={() => {
                      const snippet = `match /global_config/{configId} {\n  allow read: if request.auth != null;\n  allow write: if request.auth != null && request.auth.token.email == "mateoperez08251@gmail.com";\n}`;
                      navigator.clipboard?.writeText(snippet).catch(() => {});
                      flash(
                        'Regla copiada. Pégala en Firebase Console → Firestore Database → Reglas y pulsa "Publicar".',
                        'success',
                        'REGLA COPIADA'
                      );
                    }}
                  >
                    <Copy size={13} /> COPIAR REGLA global_config
                  </button>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))' }}>
                {PREMIUM_FEATURES_CATALOG.map((feat) => {
                  const isGlobal = globalFeatures[feat.key] === true;
                  const isSaving = Boolean(pendingGlobalKeys[feat.key] || pendingGlobalAll);
                  return (
                    <div
                      key={feat.key}
                      style={{
                        padding: '18px 20px',
                        borderRight: '1px solid var(--grid-line)',
                        borderBottom: '1px solid var(--grid-line)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '8px',
                        background: isGlobal ? 'rgba(6, 182, 212, 0.07)' : 'transparent',
                        boxShadow: isGlobal ? 'inset 0 2px 0 var(--accent-cyan)' : 'none',
                        transition: 'background 0.2s ease, box-shadow 0.2s ease',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                        <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>{feat.label}</span>
                        <label className="tac-switch" title={isGlobal ? 'Clic para desactivar globalmente' : 'Clic para activar globalmente'}>
                          <input
                            type="checkbox"
                            checked={isGlobal}
                            disabled={isSaving}
                            onChange={(e) => handleToggleGlobalFeature(feat, e.target.checked)}
                          />
                          <span className="tac-switch-track" />
                        </label>
                      </div>
                      <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>{feat.description}</p>
                      <span
                        className="mono"
                        style={{
                          fontSize: '0.67rem',
                          fontWeight: 700,
                          color: isSaving
                            ? 'var(--accent-amber)'
                            : isGlobal
                              ? 'var(--accent-cyan-bright)'
                              : 'var(--text-muted)',
                        }}
                      >
                        {isSaving
                          ? '◌ GUARDANDO EN FIRESTORE...'
                          : isGlobal
                            ? '● ACTIVADO PARA TODOS LOS CLIENTES'
                            : '○ DESACTIVADO · CONTROL INDIVIDUAL POR CLIENTE'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Control Individual + VER DETALLES por Cliente (movido aquí para más flexibilidad) */}
            <div className="tac-frame" style={{ overflow: 'hidden' }}>
              <div
                style={{
                  padding: '14px 20px',
                  borderBottom: '1px solid var(--grid-line)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div>
                  <div className="mono" style={{ fontSize: '0.84rem', fontWeight: 700, letterSpacing: '0.07em' }}>
                    MÓDULOS INDIVIDUALES Y DETALLES POR CLIENTE
                  </div>
                  <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    Pulsa "VER DETALLES" en cualquier cuenta para ver su uso real (ventas, inventario, ID) y activar módulos uno por uno.
                  </p>
                </div>
                <div style={{ position: 'relative', width: '260px' }}>
                  <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    type="text"
                    className="tac-input"
                    style={{ padding: '7px 10px 7px 32px', fontSize: '0.8rem' }}
                    placeholder="Buscar negocio o dueño..."
                    value={premiumSearch}
                    onChange={(e) => setPremiumSearch(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ overflowX: 'auto' }}>
                <table className="tac-table">
                  <thead>
                    <tr>
                      <th>NEGOCIO / CUENTA</th>
                      <th>ROL</th>
                      <th>MÓDULOS ACTIVOS</th>
                      <th>VOZ IA RÁPIDO</th>
                      <th style={{ textAlign: 'right' }}>DETALLES Y CONTROL</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPremiumCompanies.map((company) => {
                      const isExpanded = expandedPremiumClientId === company.id;
                      const stats = usageCache[company.companyId];
                      const activeCount = countActiveFeaturesForCompany(company);
                      const roleInfo = ROLE_META[company.accountType];
                      return (
                        <React.Fragment key={company.id}>
                          <tr>
                            <td>
                              <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>{company.companyName}</div>
                              <div className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                                {company.ownerName ? `${company.ownerName} · ` : ''}
                                {company.email}
                              </div>
                            </td>
                            <td>
                              <span className={roleInfo.className}>{roleInfo.badge}</span>
                            </td>
                            <td className="mono" style={{ fontSize: '0.82rem', fontWeight: 700, color: activeCount > 0 ? 'var(--accent-cyan-bright)' : 'var(--text-muted)' }}>
                              {activeCount} / {PREMIUM_FEATURES_CATALOG.length}
                            </td>
                            <td>
                              <label
                                className="tac-switch"
                                title={
                                  globalFeatures.voiceAI === true
                                    ? 'Voz IA está activado globalmente arriba'
                                    : 'Activar o desactivar Voz IA para esta cuenta'
                                }
                              >
                                <input
                                  type="checkbox"
                                  checked={isFeatureOnForCompany(company, 'voiceAI')}
                                  disabled={Boolean(pendingCompanyKeys[`${company.id}:voiceAI`])}
                                  onChange={(e) =>
                                    handleToggleCompanyFeature(
                                      company,
                                      { key: 'voiceAI', shortLabel: 'Voz IA + Guía' },
                                      e.target.checked
                                    )
                                  }
                                />
                                <span className="tac-switch-track" />
                              </label>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'inline-flex', gap: '8px' }}>
                                <button
                                  className={`tac-btn ${isExpanded ? 'tac-btn-cyan' : ''}`}
                                  onClick={() => handleInspectPremiumDetails(company)}
                                >
                                  {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                  VER DETALLES
                                </button>
                              </div>
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr style={{ background: 'var(--bg-app)' }}>
                              <td colSpan={5} style={{ padding: '18px 22px' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 1fr) minmax(0, 2fr)', gap: '18px', alignItems: 'start' }}>
                                  {/* Ficha de Detalles y Uso Real */}
                                  <div className="tac-frame" style={{ padding: '16px' }}>
                                    <div
                                      className="mono"
                                      style={{
                                        fontSize: '0.75rem',
                                        fontWeight: 700,
                                        color: 'var(--accent-cyan-bright)',
                                        marginBottom: '12px',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                      }}
                                    >
                                      <Activity size={14} /> USO REAL Y DETALLES DE CUENTA
                                    </div>
                                    {loadingUsageId === company.companyId ? (
                                      <p className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                                        Consultando Firestore...
                                      </p>
                                    ) : (
                                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.82rem' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                          <span style={{ color: 'var(--text-secondary)' }}>Facturas emitidas:</span>
                                          <strong className="mono">{stats?.salesCount ?? 0}</strong>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                          <span style={{ color: 'var(--text-secondary)' }}>Productos en inventario:</span>
                                          <strong className="mono">{stats?.inventoryCount ?? 0}</strong>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                          <span style={{ color: 'var(--text-secondary)' }}>Versión POS:</span>
                                          <strong className="mono">{company.appVersion ? `v${company.appVersion}` : 'N/A'}</strong>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                          <span style={{ color: 'var(--text-secondary)' }}>Última actividad:</span>
                                          <strong className="mono">{formatRelativeTime(company.lastSeenAt)}</strong>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                                          <span style={{ color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                            <Palette size={13} /> Estilo POS:
                                          </span>
                                          {renderThemeOverrideSelect(company, true)}
                                        </div>
                                        <div style={{ borderTop: '1px solid var(--grid-line)', paddingTop: '8px', marginTop: '4px' }}>
                                          <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>ID EMPRESA</div>
                                          <code className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', wordBreak: 'break-all' }}>
                                            {company.companyId}
                                          </code>
                                        </div>
                                        {company.notes && (
                                          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', background: 'var(--bg-elevated)', padding: '8px', borderRadius: '4px' }}>
                                            Nota: {company.notes}
                                          </div>
                                        )}
                                        {company.blockReason && (
                                          <div className="mono" style={{ fontSize: '0.74rem', color: 'var(--accent-danger)' }}>
                                            BLOQUEO: {company.blockReason}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  {/* Switches Individuales */}
                                  <div className="tac-frame" style={{ padding: '16px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                                      <span className="mono" style={{ fontSize: '0.76rem', fontWeight: 700, letterSpacing: '0.06em' }}>
                                        OPCIONES PREMIUM PARA {company.companyName.toUpperCase()}
                                      </span>
                                      <div style={{ display: 'flex', gap: '8px' }}>
                                        <button
                                          type="button"
                                          className="tac-btn tac-btn-cyan"
                                          style={{ padding: '5px 10px', fontSize: '0.7rem' }}
                                          disabled={Boolean(pendingCompanyKeys[`${company.id}:ALL`])}
                                          onClick={() => handleSetCompanyAllPremium(company, true)}
                                        >
                                          LIBERAR TODO
                                        </button>
                                        <button
                                          type="button"
                                          className="tac-btn"
                                          style={{ padding: '5px 10px', fontSize: '0.7rem' }}
                                          disabled={Boolean(pendingCompanyKeys[`${company.id}:ALL`])}
                                          onClick={() => handleSetCompanyAllPremium(company, false)}
                                        >
                                          RESTRINGIR TODO
                                        </button>
                                      </div>
                                    </div>

                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                                      {PREMIUM_FEATURES_CATALOG.map((feat) => {
                                        const isGloballyForced = globalFeatures[feat.key] === true;
                                        const isOn = isFeatureOnForCompany(company, feat.key);
                                        const isSaving = Boolean(
                                          pendingCompanyKeys[`${company.id}:${feat.key}`] ||
                                            pendingCompanyKeys[`${company.id}:ALL`]
                                        );
                                        return (
                                          <div
                                            key={feat.key}
                                            style={{
                                              display: 'flex',
                                              justifyContent: 'space-between',
                                              alignItems: 'center',
                                              gap: '10px',
                                              padding: '10px 12px',
                                              background: 'var(--bg-elevated)',
                                              border: `1px solid ${isOn ? 'rgba(6, 182, 212, 0.35)' : 'var(--grid-line)'}`,
                                              borderRadius: '4px',
                                            }}
                                          >
                                            <div>
                                              <div style={{ fontSize: '0.82rem', fontWeight: 600 }}>{feat.shortLabel}</div>
                                              <div
                                                className="mono"
                                                style={{
                                                  fontSize: '0.64rem',
                                                  color: isGloballyForced
                                                    ? 'var(--accent-cyan-bright)'
                                                    : isOn
                                                      ? 'var(--accent-emerald)'
                                                      : 'var(--text-muted)',
                                                }}
                                              >
                                                {isGloballyForced ? 'GLOBAL ON (ARRIBA)' : isOn ? 'ACTIVO' : 'DESACTIVADO'}
                                              </div>
                                            </div>
                                            <label className="tac-switch">
                                              <input
                                                type="checkbox"
                                                checked={isOn}
                                                disabled={isSaving}
                                                onChange={(e) => handleToggleCompanyFeature(company, feat, e.target.checked)}
                                              />
                                              <span className="tac-switch-track" />
                                            </label>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            TAB: ESTILOS DEL SISTEMA (POS + PANEL + POR CLIENTE)
            ================================================================ */}
        {activeTab === 'styles' && (
          <div className="tac-fade" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
            <div className="tac-frame">
              <div
                style={{
                  padding: '16px 20px',
                  borderBottom: '1px solid var(--grid-line)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '12px',
                }}
              >
                <div>
                  <div className="mono" style={{ fontSize: '0.86rem', fontWeight: 700, letterSpacing: '0.07em', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Palette size={15} style={{ color: 'var(--accent-cyan-bright)' }} /> ESTILOS DEL SISTEMA
                  </div>
                  <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                    Cambia el aspecto del programa de facturación de todos tus clientes en tiempo real, y el de este panel.
                  </p>
                </div>
                <span
                  className="mono"
                  style={{
                    fontSize: '0.7rem',
                    fontWeight: 700,
                    padding: '5px 10px',
                    borderRadius: '4px',
                    border: `1px solid ${globalEffectiveTheme === 'christmas' ? 'rgba(52, 211, 153, 0.5)' : 'var(--grid-line-strong)'}`,
                    color: pendingTheme
                      ? 'var(--accent-amber)'
                      : globalEffectiveTheme === 'christmas'
                        ? 'var(--accent-emerald)'
                        : 'var(--text-secondary)',
                    background: globalEffectiveTheme === 'christmas' ? 'var(--accent-emerald-soft)' : 'var(--bg-elevated)',
                  }}
                >
                  {pendingTheme
                    ? '◌ GUARDANDO EN FIRESTORE...'
                    : `HOY LOS CLIENTES VEN: ${globalEffectiveTheme === 'christmas' ? 'NAVIDAD' : 'ESTÁNDAR'}`}
                </span>
              </div>

              {themeConfigError && (
                <div
                  style={{
                    padding: '14px 20px',
                    borderBottom: '1px solid var(--grid-line)',
                    background: 'var(--accent-danger-soft)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', maxWidth: '760px' }}>
                    <AlertTriangle size={18} style={{ color: 'var(--accent-danger)', flexShrink: 0, marginTop: '2px' }} />
                    <div>
                      <div className="mono" style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--accent-danger)' }}>
                        BLOQUEO DE REGLAS EN FIRESTORE (global_config/theme)
                      </div>
                      <p style={{ fontSize: '0.8rem', color: 'var(--text-primary)', marginTop: '2px', lineHeight: 1.4 }}>
                        {themeConfigError}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="tac-btn tac-btn-danger"
                    onClick={() => {
                      const snippet = `match /global_config/{configId} {\n  allow read: if request.auth != null;\n  allow write: if request.auth != null && request.auth.token.email == "mateoperez08251@gmail.com";\n}`;
                      navigator.clipboard?.writeText(snippet).catch(() => {});
                      flash(
                        'Regla copiada. Pégala en Firebase Console → Firestore Database → Reglas y pulsa "Publicar".',
                        'success',
                        'REGLA COPIADA'
                      );
                    }}
                  >
                    <Copy size={13} /> COPIAR REGLA global_config
                  </button>
                </div>
              )}

              <div className="tac-styles-grid">
                {/* PROGRAMA DE FACTURACIÓN */}
                <div className="tac-styles-section">
                  <div className="mono tac-styles-heading">PROGRAMA DE FACTURACIÓN</div>
                  <div className="tac-theme-options">
                    {(
                      [
                        { id: 'standard', label: 'ESTÁNDAR' },
                        { id: 'christmas', label: 'NAVIDAD · FELICES FIESTAS' },
                      ] as { id: PosThemeId; label: string }[]
                    ).map((opt) => {
                      const selected = globalTheme.posTheme === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`tac-theme-option ${selected ? 'selected' : ''}`}
                          aria-pressed={selected}
                          disabled={pendingTheme}
                          onClick={() => handleSelectPosTheme(opt.id)}
                        >
                          <div className="tac-theme-thumb">
                            <PosThemePreview variant={opt.id} />
                            {selected && <span className="tac-theme-active-badge">ACTIVO PARA TODOS</span>}
                          </div>
                          <span className="tac-theme-label">{opt.label}</span>
                        </button>
                      );
                    })}
                    <button type="button" className="tac-theme-option" disabled aria-disabled="true">
                      <div className="tac-theme-thumb tac-theme-thumb-soon">
                        <Package size={22} />
                      </div>
                      <span className="tac-theme-label">PRÓXIMAMENTE</span>
                    </button>
                  </div>

                  <div className="tac-schedule-row">
                    <label className="tac-switch" title="Activar el estilo solo dentro de un rango de fechas">
                      <input
                        type="checkbox"
                        checked={globalTheme.scheduleEnabled}
                        disabled={pendingTheme}
                        onChange={(e) => handleToggleSchedule(e.target.checked)}
                      />
                      <span className="tac-switch-track" />
                    </label>
                    <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.05em' }}>
                      PROGRAMAR FECHAS: {formatMMDD(globalTheme.scheduleStart)} – {formatMMDD(globalTheme.scheduleEnd)}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                      <input
                        type="text"
                        className="tac-input mono"
                        style={{ width: '78px', padding: '6px 8px', fontSize: '0.78rem', textAlign: 'center' }}
                        value={scheduleDraft.start}
                        maxLength={5}
                        placeholder="MM-DD"
                        aria-label="Fecha de inicio (MM-DD)"
                        disabled={pendingTheme || !globalTheme.scheduleEnabled}
                        onChange={(e) => setScheduleDraft((d) => ({ ...d, start: e.target.value }))}
                        onBlur={commitScheduleDraft}
                        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                      />
                      <span className="mono" style={{ color: 'var(--text-muted)' }}>→</span>
                      <input
                        type="text"
                        className="tac-input mono"
                        style={{ width: '78px', padding: '6px 8px', fontSize: '0.78rem', textAlign: 'center' }}
                        value={scheduleDraft.end}
                        maxLength={5}
                        placeholder="MM-DD"
                        aria-label="Fecha de fin (MM-DD)"
                        disabled={pendingTheme || !globalTheme.scheduleEnabled}
                        onChange={(e) => setScheduleDraft((d) => ({ ...d, end: e.target.value }))}
                        onBlur={commitScheduleDraft}
                        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                      />
                    </div>
                  </div>
                  <p style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '8px', lineHeight: 1.45 }}>
                    {globalTheme.scheduleEnabled
                      ? `Con fechas programadas, el estilo elegido solo se muestra entre ${formatMMDD(globalTheme.scheduleStart)} y ${formatMMDD(globalTheme.scheduleEnd)}. Fuera de ese rango los clientes usan Estándar automáticamente.`
                      : 'Sin programar, el estilo elegido se aplica todos los días. Activa "Programar fechas" para que vuelva solo a Estándar fuera de temporada.'}
                  </p>
                </div>

                {/* PANEL DE CONTROL */}
                <div className="tac-styles-section">
                  <div className="mono tac-styles-heading">PANEL DE CONTROL</div>
                  <div className="tac-theme-options tac-theme-options-2">
                    {(
                      [
                        { id: 'standard', label: 'TÁCTICO ESTÁNDAR' },
                        { id: 'christmas', label: 'TÁCTICO NAVIDEÑO' },
                      ] as { id: PosThemeId; label: string }[]
                    ).map((opt) => {
                      const selected = panelTheme === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`tac-theme-option ${selected ? 'selected' : ''}`}
                          aria-pressed={selected}
                          onClick={() => handleSelectPanelTheme(opt.id)}
                        >
                          <div className="tac-theme-thumb">
                            <PanelThemePreview variant={opt.id} />
                            {selected && <span className="tac-theme-active-badge">EN USO</span>}
                          </div>
                          <span className="tac-theme-label">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <p style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '10px', lineHeight: 1.45 }}>
                    Solo cambia el aspecto de este panel en este navegador. No afecta a tus clientes.
                  </p>
                </div>
              </div>
            </div>

            {/* ESTILO POR CLIENTE */}
            <div className="tac-frame" style={{ overflow: 'hidden' }}>
              <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--grid-line)' }}>
                <div className="mono" style={{ fontSize: '0.84rem', fontWeight: 700, letterSpacing: '0.07em' }}>
                  ESTILO POR CLIENTE
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  "Usar global" sigue la configuración de arriba. Estándar o Navidad fija el estilo solo para ese cliente.
                </p>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="tac-table">
                  <thead>
                    <tr>
                      <th>NEGOCIO / CUENTA</th>
                      <th>VERSIÓN</th>
                      <th>ESTILO ASIGNADO</th>
                      <th>RESULTADO HOY</th>
                    </tr>
                  </thead>
                  <tbody>
                    {companies.map((company) => {
                      const effective: PosThemeId =
                        company.themeOverride === 'inherit' ? globalEffectiveTheme : company.themeOverride;
                      return (
                        <tr key={company.id}>
                          <td style={{ padding: '9px 16px' }}>
                            <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{company.companyName}</div>
                            <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
                              {company.email || company.companyId}
                            </div>
                          </td>
                          <td className="mono" style={{ fontSize: '0.78rem', padding: '9px 16px' }}>
                            {company.appVersion ? (
                              <span
                                className={`tac-version ${getVersionMajor(company.appVersion) >= 2 ? 'tac-version-ok' : 'tac-version-old'}`}
                                title={getVersionMajor(company.appVersion) >= 2 ? 'Actualizado a Schopy POS 2.0' : 'Pendiente de actualizar a 2.0'}
                              >
                                v{company.appVersion}
                              </span>
                            ) : (
                              <span style={{ color: 'var(--text-muted)' }}>—</span>
                            )}
                          </td>
                          <td style={{ padding: '9px 16px' }}>{renderThemeOverrideSelect(company, true)}</td>
                          <td className="mono" style={{ fontSize: '0.74rem', fontWeight: 700, padding: '9px 16px' }}>
                            <span style={{ color: effective === 'christmas' ? 'var(--accent-emerald)' : 'var(--text-secondary)' }}>
                              {effective === 'christmas' ? '❄ NAVIDAD' : 'ESTÁNDAR'}
                            </span>
                            <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>
                              {company.themeOverride === 'inherit' ? ' · GLOBAL' : ' · FIJO'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {companies.length === 0 && (
                      <tr>
                        <td colSpan={4} className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'center', padding: '20px' }}>
                          Sin cuentas registradas.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            TAB: INGRESOS Y VENTAS DIRECTAS DEL SOFTWARE (SIN SUSCRIPCIONES)
            ================================================================ */}
        {activeTab === 'revenue' && (
          <div className="tac-fade" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <h2 className="mono" style={{ fontSize: '0.96rem', fontWeight: 700, letterSpacing: '0.07em' }}>
                  INGRESOS Y VENTAS DE LICENCIAS
                </h2>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                  Control de ventas directas del programa, módulos Premium y soporte (sin esquema de suscripciones).
                </p>
              </div>
              <button className="tac-btn tac-btn-cyan" onClick={() => setShowPaymentForm((v) => !v)}>
                <Plus size={15} /> REGISTRAR VENTA / PAGO
              </button>
            </div>

            {showPaymentForm && (
              <form
                onSubmit={handleManualPayment}
                className="tac-frame tac-fade"
                style={{ padding: '18px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '12px', alignItems: 'end' }}
              >
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    CLIENTE / TIENDA
                  </label>
                  <select className="tac-input" value={payCompanyId} onChange={(e) => setPayCompanyId(e.target.value)}>
                    <option value="">Venta Directa / Nuevo Cliente</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.companyId}>{c.companyName}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    CONCEPTO
                  </label>
                  <select className="tac-input" value={payType} onChange={(e) => setPayType(e.target.value as any)}>
                    <option value="licencia">Licencia del Software</option>
                    <option value="premium">Activación Módulo Premium</option>
                    <option value="soporte">Instalación / Soporte</option>
                    <option value="otro">Otro Pago</option>
                  </select>
                </div>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    MONTO ($)
                  </label>
                  <input type="number" step="0.01" className="tac-input" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} required />
                </div>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    NOTA
                  </label>
                  <input type="text" className="tac-input" placeholder="Ej: Transferencia Banreservas..." value={payNote} onChange={(e) => setPayNote(e.target.value)} />
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button type="submit" className="tac-btn tac-btn-cyan" style={{ flex: 1 }}>GUARDAR</button>
                  <button type="button" className="tac-btn" onClick={() => setShowPaymentForm(false)}>X</button>
                </div>
              </form>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(260px, 1fr)', gap: '18px' }}>
              <div className="tac-frame" style={{ padding: '20px' }}>
                <div className="mono" style={{ fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.06em', marginBottom: '14px' }}>
                  EVOLUCIÓN DE INGRESOS (ÚLTIMOS 6 MESES)
                </div>
                <div style={{ width: '100%', height: '230px' }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={metrics.monthlySeries}>
                      <defs>
                        <linearGradient id="cyanArea" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#06B6D4" stopOpacity={0.38} />
                          <stop offset="95%" stopColor="#06B6D4" stopOpacity={0.0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-line)" vertical={false} />
                      <XAxis dataKey="name" stroke="var(--text-muted)" fontSize={11} />
                      <YAxis stroke="var(--text-muted)" fontSize={11} />
                      <Tooltip
                        contentStyle={{
                          background: 'var(--bg-panel)',
                          border: '1px solid var(--grid-line-strong)',
                          borderRadius: '4px',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '0.78rem',
                        }}
                      />
                      <Area type="monotone" dataKey="ganancias" stroke="#22D3EE" strokeWidth={2.5} fill="url(#cyanArea)" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="tac-frame" style={{ padding: '20px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '14px' }}>
                <div className="mono" style={{ fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.06em' }}>
                  RESUMEN FINANCIERO
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ padding: '12px', background: 'var(--bg-elevated)', border: '1px solid var(--grid-line)', borderRadius: '4px' }}>
                    <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>COBRADO ESTE MES</div>
                    <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--accent-cyan-bright)', marginTop: '3px' }}>
                      ${metrics.collectedThisMonth.toFixed(2)}
                    </div>
                  </div>
                  <div style={{ padding: '12px', background: 'var(--bg-elevated)', border: '1px solid var(--grid-line)', borderRadius: '4px' }}>
                    <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>VENTAS REGISTRADAS</div>
                    <div style={{ fontSize: '1.4rem', fontWeight: 700, marginTop: '3px' }}>{payments.length}</div>
                  </div>
                  <div style={{ padding: '12px', background: 'var(--bg-elevated)', border: '1px solid var(--grid-line)', borderRadius: '4px' }}>
                    <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>TICKET PROMEDIO</div>
                    <div style={{ fontSize: '1.4rem', fontWeight: 700, color: 'var(--accent-emerald)', marginTop: '3px' }}>
                      ${metrics.avgSale.toFixed(2)}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="tac-frame" style={{ overflow: 'hidden' }}>
              <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--grid-line)' }}>
                <span className="mono" style={{ fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.06em' }}>
                  HISTORIAL DE VENTAS DEL SOFTWARE
                </span>
              </div>
              {payments.length === 0 ? (
                <div className="mono" style={{ padding: '36px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                  AÚN NO HAY VENTAS REGISTRADAS. USA "+ REGISTRAR VENTA / PAGO" ARRIBA.
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="tac-table">
                    <thead>
                      <tr>
                        <th>CLIENTE</th>
                        <th>CONCEPTO</th>
                        <th>NOTA</th>
                        <th>FECHA</th>
                        <th style={{ textAlign: 'right' }}>MONTO</th>
                        <th style={{ textAlign: 'center' }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {payments.slice(0, 25).map((p) => (
                        <tr key={p.id}>
                          <td style={{ fontWeight: 600 }}>{p.companyName}</td>
                          <td className="mono" style={{ fontSize: '0.76rem', color: 'var(--accent-cyan-bright)', textTransform: 'uppercase' }}>
                            {p.type}
                          </td>
                          <td style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>{p.note || '—'}</td>
                          <td className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                            {new Date(p.createdAt).toLocaleDateString('es-DO')}
                          </td>
                          <td className="mono" style={{ textAlign: 'right', fontWeight: 700, color: 'var(--accent-emerald)' }}>
                            +${Number(p.amount).toFixed(2)}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <button className="tac-icon-btn" onClick={() => deleteSaasPayment(p.id)} title="Eliminar registro">
                              <Trash2 size={13} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================================================================
            TAB: CORREO / MENSAJES AL POS
            ================================================================ */}
        {activeTab === 'messages' && (
          <div className="tac-fade" style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1fr) minmax(0, 1.35fr)', gap: '18px', alignItems: 'start' }}>
            <form onSubmit={handleSendAdminMessage} className="tac-frame" style={{ padding: '22px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <div className="mono" style={{ fontSize: '0.86rem', fontWeight: 700, letterSpacing: '0.07em', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Send size={16} color="var(--accent-cyan-bright)" /> ENVIAR CORREO AL POS
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Llega en vivo a la Bandeja de Entrada (ícono de correo) del punto de venta.
                </p>
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  DESTINATARIO
                </label>
                <select className="tac-input" value={msgTargetId} onChange={(e) => setMsgTargetId(e.target.value)}>
                  <option value="ALL">TODOS LOS CLIENTES (Difusión global)</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.companyId}>
                      {c.companyName} {c.ownerName ? `· ${c.ownerName}` : ''} ({ROLE_META[c.accountType].label})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  CATEGORÍA
                </label>
                <select className="tac-input" value={msgCategory} onChange={(e) => setMsgCategory(e.target.value as any)}>
                  <option value="aviso">Aviso General</option>
                  <option value="actualizacion">Nueva Actualización / Mejora</option>
                  <option value="pago">Facturación / Pago</option>
                  <option value="urgente">Urgente / Mantenimiento</option>
                </select>
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  ASUNTO
                </label>
                <input
                  type="text"
                  className="tac-input"
                  placeholder="Ej: Nueva actualización lista en Schopy POS"
                  value={msgTitle}
                  onChange={(e) => setMsgTitle(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  MENSAJE
                </label>
                <textarea
                  className="tac-input"
                  rows={5}
                  placeholder="Escribe el comunicado para tu cliente..."
                  value={msgBody}
                  onChange={(e) => setMsgBody(e.target.value)}
                  required
                  style={{ resize: 'vertical' }}
                />
              </div>

              <button type="submit" disabled={sendingMsg} className="tac-btn tac-btn-cyan" style={{ padding: '11px' }}>
                <Mail size={15} /> {sendingMsg ? 'ENVIANDO...' : 'ENVIAR A BANDEJA POS'}
              </button>
            </form>

            <div className="tac-frame" style={{ overflow: 'hidden' }}>
              <div style={{ padding: '15px 18px', borderBottom: '1px solid var(--grid-line)' }}>
                <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 700, letterSpacing: '0.07em' }}>
                  MENSAJES ENVIADOS ({adminMessages.length})
                </span>
              </div>
              {adminMessages.length === 0 ? (
                <div className="mono" style={{ padding: '44px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
                  NO HAS ENVIADO MENSAJES TODAVÍA.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {adminMessages.map((m) => (
                    <div key={m.id} style={{ padding: '14px 18px', borderBottom: '1px solid var(--grid-line)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span className="tac-badge tac-badge-demo">
                            {m.targetCompanyId === 'ALL' ? 'TODOS' : m.targetCompanyName}
                          </span>
                          <strong style={{ fontSize: '0.9rem' }}>{m.title}</strong>
                        </div>
                        <button className="tac-icon-btn" onClick={() => deleteAdminMessage(m.id)} title="Eliminar mensaje">
                          <Trash2 size={13} />
                        </button>
                      </div>
                      <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.45, marginBottom: '6px' }}>{m.body}</p>
                      <span className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                        {m.category.toUpperCase()} · {new Date(m.createdAt).toLocaleString('es-DO')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================================================================
            TAB: MONITOR DE ERRORES EN VIVO
            ================================================================ */}
        {activeTab === 'errors' && (
          <div className="tac-fade" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <h2 className="mono" style={{ fontSize: '0.94rem', fontWeight: 700, letterSpacing: '0.07em', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Bug size={17} color="var(--accent-danger)" /> MONITOR DE ERRORES EN VIVO
                </h2>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                  Reportes automáticos de fallos detectados en los POS de tus clientes.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                {(['open', 'resolved', 'all'] as const).map((f) => (
                  <button
                    key={f}
                    className={`tac-btn ${errorFilter === f ? 'tac-btn-cyan' : ''}`}
                    onClick={() => setErrorFilter(f)}
                  >
                    {f === 'open' ? 'ABIERTOS' : f === 'resolved' ? 'RESUELTOS' : 'TODOS'}
                  </button>
                ))}
              </div>
            </div>

            {filteredErrors.length === 0 ? (
              <div className="tac-frame" style={{ padding: '48px', textAlign: 'center' }}>
                <CheckCircle size={36} color="var(--accent-emerald)" style={{ marginBottom: '10px' }} />
                <div className="mono" style={{ fontSize: '0.88rem', fontWeight: 700 }}>SISTEMA SIN ERRORES PENDIENTES</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {filteredErrors.map((err) => {
                  const isOpen = expandedErrorId === err.id;
                  return (
                    <div
                      key={err.id}
                      className="tac-frame"
                      style={{
                        padding: '15px 18px',
                        borderLeft: `3px solid ${err.resolved ? 'var(--accent-emerald)' : 'var(--accent-danger)'}`,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' }}>
                            <span className={err.resolved ? 'tac-badge tac-badge-client' : 'tac-badge tac-badge-blocked'}>
                              {err.resolved ? '[RESUELTO]' : `[${err.severity.toUpperCase()}]`}
                            </span>
                            <strong>{err.companyName}</strong>
                            <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                              {err.source} · {err.route || '/'} · v{err.appVersion || '?'}
                            </span>
                          </div>
                          <div className="mono" style={{ fontSize: '0.82rem', color: 'var(--text-primary)' }}>{err.message}</div>
                          <div className="mono" style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '5px' }}>
                            {new Date(err.createdAt).toLocaleString('es-DO')}
                          </div>
                        </div>

                        <div style={{ display: 'flex', gap: '6px' }}>
                          {err.stack && (
                            <button className="tac-btn" onClick={() => setExpandedErrorId(isOpen ? null : err.id)}>
                              {isOpen ? 'OCULTAR' : 'STACK'}
                            </button>
                          )}
                          <button
                            className={`tac-btn ${err.resolved ? '' : 'tac-btn-emerald'}`}
                            onClick={() => resolveErrorLog(err.id, !err.resolved)}
                          >
                            {err.resolved ? 'REABRIR' : 'RESOLVER'}
                          </button>
                          <button className="tac-icon-btn" onClick={() => deleteErrorLog(err.id)} title="Eliminar">
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                      {isOpen && err.stack && (
                        <pre
                          className="mono"
                          style={{
                            marginTop: '12px',
                            padding: '12px',
                            borderRadius: '4px',
                            background: 'var(--bg-app)',
                            border: '1px solid var(--grid-line)',
                            fontSize: '0.72rem',
                            color: 'var(--text-secondary)',
                            overflowX: 'auto',
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {err.stack}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================================================================
            TAB: NUEVA CUENTA / TIENDA (SIN SUSCRIPCIONES NI DÍAS DE PRUEBA)
            ================================================================ */}
        {activeTab === 'new' && (
          <div className="tac-fade" style={{ maxWidth: '640px' }}>
            <form onSubmit={handleCreateCompany} className="tac-frame" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ borderBottom: '1px solid var(--grid-line)', paddingBottom: '12px' }}>
                <div className="mono" style={{ fontSize: '0.9rem', fontWeight: 700, letterSpacing: '0.07em' }}>
                  REGISTRAR NUEVA CUENTA / CLIENTE
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '3px' }}>
                  Asocia el UID de Firebase Authentication con el nombre del negocio, persona y tipo de cuenta.
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    NOMBRE DEL NEGOCIO
                  </label>
                  <input
                    type="text"
                    className="tac-input"
                    required
                    placeholder="Ej: Ferretería El Progreso"
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    NOMBRE DEL CLIENTE / DUEÑO
                  </label>
                  <input
                    type="text"
                    className="tac-input"
                    placeholder="Ej: Carlos Méndez"
                    value={newOwnerName}
                    onChange={(e) => setNewOwnerName(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    CORREO DE ACCESO
                  </label>
                  <input
                    type="email"
                    className="tac-input"
                    required
                    placeholder="cliente@negocio.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    UID DE FIREBASE AUTH
                  </label>
                  <input
                    type="text"
                    className="tac-input mono"
                    required
                    placeholder="Pega el UID exacto"
                    value={uid}
                    onChange={(e) => setUid(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '6px' }}>
                  TIPO DE CUENTA
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                  {(
                    [
                      { id: 'client', label: '[CLIENTE]', icon: UserCheck },
                      { id: 'owner', label: '[DUEÑO · YO]', icon: Crown },
                      { id: 'demo', label: '[DEMO]', icon: FlaskConical },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = newAccountType === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setNewAccountType(opt.id)}
                        className={`tac-btn ${active ? 'tac-btn-cyan' : ''}`}
                        style={{ padding: '10px' }}
                      >
                        <Icon size={14} /> {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', alignItems: 'center' }}>
                <div>
                  <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                    PRECIO VENTA LICENCIA (OPCIONAL $)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    className="tac-input"
                    placeholder="Ej: 250 (se suma a Ingresos)"
                    value={initialSaleAmount}
                    onChange={(e) => setInitialSaleAmount(e.target.value)}
                  />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', paddingTop: '18px', fontSize: '0.84rem', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={newStorePremium}
                    onChange={(e) => setNewStorePremium(e.target.checked)}
                    style={{ width: '16px', height: '16px', accentColor: 'var(--accent-cyan)' }}
                  />
                  Incluir funciones Premium
                </label>
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  NOTA INTERNA (OPCIONAL)
                </label>
                <input
                  type="text"
                  className="tac-input"
                  placeholder="Ej: Teléfono, ciudad o acuerdo de licencia..."
                  value={newStoreNotes}
                  onChange={(e) => setNewStoreNotes(e.target.value)}
                />
              </div>

              <button type="submit" disabled={formLoading} className="tac-btn tac-btn-cyan" style={{ padding: '12px' }}>
                {formLoading ? 'REGISTRANDO...' : 'CREAR CUENTA Y ACTIVAR ACCESO'}
              </button>
            </form>
          </div>
        )}
      </main>

      {/* ================================================================
          MODAL: EDITAR NOMBRE, DUEÑO Y ROL ([CLIENTE] / [DUEÑO · YO] / [DEMO])
          ================================================================ */}
      {editingCompany && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.72)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '20px',
          }}
          onClick={() => setEditingCompany(null)}
        >
          <form
            onSubmit={handleSaveProfile}
            onClick={(e) => e.stopPropagation()}
            className="tac-frame tac-fade"
            style={{ width: '100%', maxWidth: '460px', overflow: 'hidden' }}
          >
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--grid-line)',
                background: 'var(--bg-elevated)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--accent-cyan-bright)' }}>
                EDITAR IDENTIDAD DE CUENTA
              </span>
              <button
                type="button"
                onClick={() => setEditingCompany(null)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex' }}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  NOMBRE DEL NEGOCIO / ETIQUETA
                </label>
                <input
                  type="text"
                  autoFocus
                  className="tac-input"
                  value={editBusinessName}
                  onChange={(e) => setEditBusinessName(e.target.value)}
                  placeholder="Ej: Ferretería El Progreso o Mi Cuenta"
                  required
                />
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  NOMBRE DE LA PERSONA (DUEÑO / CONTACTO)
                </label>
                <input
                  type="text"
                  className="tac-input"
                  value={editOwnerName}
                  onChange={(e) => setEditOwnerName(e.target.value)}
                  placeholder="Ej: Carlos Méndez o Mateo Pérez"
                />
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '6px' }}>
                  ¿QUIÉN ES ESTA CUENTA?
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                  {(
                    [
                      { id: 'client', label: '[CLIENTE]', icon: UserCheck },
                      { id: 'owner', label: '[DUEÑO · YO]', icon: Crown },
                      { id: 'demo', label: '[DEMO]', icon: FlaskConical },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = editAccountType === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setEditAccountType(opt.id)}
                        className={`tac-btn ${active ? 'tac-btn-cyan' : ''}`}
                        style={{ padding: '9px 6px', fontSize: '0.7rem' }}
                      >
                        <Icon size={13} /> {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  CORREO REGISTRADO EN FIREBASE
                </label>
                <input
                  type="email"
                  className="tac-input mono"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  placeholder="cliente@gmail.com"
                />
              </div>

              <div>
                <label className="mono" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '5px' }}>
                  NOTA PRIVADA (OPCIONAL)
                </label>
                <input
                  type="text"
                  className="tac-input"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Ej: WhatsApp, ubicación, tipo de negocio..."
                />
              </div>

              <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                UID EMPRESA: {editingCompany.companyId}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                <button type="button" className="tac-btn" onClick={() => setEditingCompany(null)}>
                  CANCELAR (ESC)
                </button>
                <button type="submit" disabled={savingProfile} className="tac-btn tac-btn-cyan">
                  {savingProfile ? 'GUARDANDO...' : 'GUARDAR (ENTER)'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================
          MODAL: SINCRONIZAR CORREOS DESDE FIREBASE AUTHENTICATION
          ================================================================ */}
      {showAuthSyncModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.74)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '20px',
          }}
          onClick={() => setShowAuthSyncModal(false)}
        >
          <form
            onSubmit={handleRunAuthSync}
            onClick={(e) => e.stopPropagation()}
            className="tac-frame tac-fade"
            style={{ width: '100%', maxWidth: '580px', overflow: 'hidden' }}
          >
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--grid-line)',
                background: 'var(--bg-elevated)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--accent-cyan-bright)' }}>
                SINCRONIZAR CORREOS DE FIREBASE AUTH
              </span>
              <button
                type="button"
                onClick={() => setShowAuthSyncModal(false)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', display: 'flex' }}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Por seguridad de Google, el navegador no puede listar las cuentas de Firebase Authentication solo.
                Las tiendas nuevas ya sincronizan su correo automáticamente al abrir Schopy POS; para traer <strong>todos tus correos históricos de golpe</strong>, exporta con Firebase CLI y súbelo aquí:
              </p>

              <div
                style={{
                  padding: '10px 12px',
                  background: 'var(--bg-app)',
                  border: '1px solid var(--grid-line-strong)',
                  borderRadius: '4px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                }}
              >
                <code className="mono" style={{ fontSize: '0.72rem', color: 'var(--accent-cyan-bright)', wordBreak: 'break-all' }}>
                  firebase auth:export auth_users.json --format=json --project schopy-pos-technology
                </code>
                <button
                  type="button"
                  className="tac-icon-btn"
                  title="Copiar comando"
                  onClick={() =>
                    handleCopyText(
                      'firebase auth:export auth_users.json --format=json --project schopy-pos-technology',
                      'Comando'
                    )
                  }
                >
                  <Copy size={13} />
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                <label className="tac-btn" style={{ cursor: 'pointer' }}>
                  <Upload size={14} /> SUBIR auth_users.json / .csv
                  <input type="file" accept=".json,.csv,.txt" onChange={handleAuthFileUpload} style={{ display: 'none' }} />
                </label>
                <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--accent-emerald)' }}>
                  {authSyncRawText.trim()
                    ? `${parseFirebaseAuthExportText(authSyncRawText).length} correo(s) detectados`
                    : 'O pega líneas UID, correo abajo'}
                </span>
              </div>

              <textarea
                className="tac-input mono"
                rows={6}
                placeholder={'Pega aquí el contenido de auth_users.json, o líneas simples:\nUID_FIREBASE_1, tienda1@gmail.com\nUID_FIREBASE_2, tienda2@gmail.com'}
                value={authSyncRawText}
                onChange={(e) => setAuthSyncRawText(e.target.value)}
                style={{ fontSize: '0.75rem', resize: 'vertical' }}
              />

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={authSyncCreateMissing}
                  onChange={(e) => setAuthSyncCreateMissing(e.target.checked)}
                  style={{ width: '15px', height: '15px', accentColor: 'var(--accent-cyan)' }}
                />
                Agregar también los correos de Firebase que todavía no tenían ficha en Firestore
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', cursor: 'pointer', color: 'var(--accent-danger)' }}>
                <input
                  type="checkbox"
                  checked={authSyncRemoveMissing}
                  onChange={(e) => setAuthSyncRemoveMissing(e.target.checked)}
                  style={{ width: '15px', height: '15px', accentColor: 'var(--accent-danger)' }}
                />
                Eliminar del panel las cuentas que ya fueron borradas de Firebase Auth (no toca tu cuenta Dueño)
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" className="tac-btn" onClick={() => setShowAuthSyncModal(false)}>
                  CANCELAR (ESC)
                </button>
                <button
                  type="submit"
                  disabled={syncingAuth || parseFirebaseAuthExportText(authSyncRawText).length === 0}
                  className="tac-btn tac-btn-cyan"
                >
                  {syncingAuth ? 'SINCRONIZANDO...' : 'SINCRONIZAR CORREOS AHORA'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================
          MODAL: CONFIRMAR BLOQUEO EN TIEMPO REAL
          ================================================================ */}
      {blockingCompany && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.72)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '20px',
          }}
          onClick={() => setBlockingCompany(null)}
        >
          <form
            onSubmit={handleConfirmBlock}
            onClick={(e) => e.stopPropagation()}
            className="tac-frame tac-fade"
            style={{ width: '100%', maxWidth: '430px', borderColor: 'var(--accent-danger)', overflow: 'hidden' }}
          >
            <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--grid-line)', background: 'var(--accent-danger-soft)', color: 'var(--accent-danger)', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Lock size={15} />
              <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                BLOQUEAR ACCESO: {blockingCompany.companyName.toUpperCase()}
              </span>
            </div>
            <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                El punto de venta de este cliente se bloqueará al instante en tiempo real con el mensaje que escribas:
              </p>
              <input
                type="text"
                autoFocus
                className="tac-input"
                value={blockReasonInput}
                onChange={(e) => setBlockReasonInput(e.target.value)}
                required
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" className="tac-btn" onClick={() => setBlockingCompany(null)}>
                  CANCELAR
                </button>
                <button type="submit" className="tac-btn tac-btn-danger">
                  CONFIRMAR BLOQUEO
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ================================================================
          MODAL: ELIMINAR CUENTA DE FIRESTORE Y DEL PANEL
          ================================================================ */}
      {deletingCompany && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.74)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: '20px',
          }}
          onClick={() => {
            if (!deletingCompanyBusy) setDeletingCompany(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="tac-frame tac-fade"
            style={{ width: '100%', maxWidth: '450px', borderColor: 'var(--accent-danger)', overflow: 'hidden' }}
          >
            <div
              style={{
                padding: '14px 18px',
                borderBottom: '1px solid var(--grid-line)',
                background: 'var(--accent-danger-soft)',
                color: 'var(--accent-danger)',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <Trash2 size={15} />
              <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 700 }}>
                ELIMINAR CUENTA DEL PANEL Y FIRESTORE
              </span>
            </div>
            <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: '4px',
                  background: 'var(--bg-app)',
                  border: '1px solid var(--grid-line)',
                  fontSize: '0.84rem',
                }}
              >
                <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{deletingCompany.companyName}</div>
                {deletingCompany.email && (
                  <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--accent-cyan-bright)', marginTop: '3px' }}>
                    {deletingCompany.email}
                  </div>
                )}
                <div className="mono" style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: '4px' }}>
                  UID: {deletingCompany.companyId}
                </div>
              </div>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                Se eliminarán sus fichas de <code className="mono">users</code> y <code className="mono">companies</code> en Firestore para que desaparezca definitivamente del panel.
              </p>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button
                  type="button"
                  className="tac-btn"
                  disabled={deletingCompanyBusy}
                  onClick={() => setDeletingCompany(null)}
                >
                  CANCELAR (ESC)
                </button>
                <button
                  type="button"
                  className="tac-btn tac-btn-danger"
                  disabled={deletingCompanyBusy}
                  onClick={() => void handleConfirmDeleteCompany()}
                >
                  {deletingCompanyBusy ? 'ELIMINANDO...' : 'ELIMINAR DEFINITIVAMENTE'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Dashboard;
