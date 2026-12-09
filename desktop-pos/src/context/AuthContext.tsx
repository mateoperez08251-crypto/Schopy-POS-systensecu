import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import type { FC, ReactNode } from 'react';
import { auth, db } from '../firebase/config';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { collection, query, where, onSnapshot, doc, setDoc } from 'firebase/firestore';
import { version as appVersion } from '../../package.json';
import {
  DEFAULT_PREMIUM_FEATURES,
  PremiumFeatureKey,
  PremiumFeatureMap,
} from '../config/premiumFeatures';

export interface UserData {
  id: string;
  role: 'admin' | 'cashier';
  name: string;
  pin: string;
  companyId?: string;
  email?: string;
  uid?: string;
  currency?: string;
  taxRate?: number;
  taxEnabled?: boolean;
  companyName?: string;
  logoUrl?: string;
  taxId?: string;
  address?: string;
  phone?: string;
  ticketFooter?: string;
  printerName?: string;
  autoOpenDrawer?: boolean;
  skipPinLogin?: boolean;
  voiceAiEnabled?: boolean;
}

interface CompanyLicenseState {
  loaded: boolean;
  status: string;
  blocked: boolean;
  blockReason: string;
  subscriptionEnd: string | null;
  daysRemaining: number | null;
  isPremium: boolean;
  companyFeatures: Partial<PremiumFeatureMap>;
}

interface AuthContextType {
  firebaseUser: FirebaseUser | null;
  companyId: string | null;
  currentUser: UserData | null;
  userData: UserData | null;
  hasAdmin: boolean;
  loading: boolean;
  staffList: UserData[];
  skipPinLogin: boolean;
  isCompanyBlocked: boolean;
  blockReason: string;
  daysRemaining: number | null;
  premiumFeatures: PremiumFeatureMap;
  hasPremium: (feature: PremiumFeatureKey) => boolean;
  localLogin: (pin: string, expectedUserId?: string) => Promise<boolean>;
  forceLogin: (user: UserData) => void;
  refreshSettings: () => void;
  logout: () => void;
  firebaseLogout: () => void;
  createInitialAdmin: (name: string, pin: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  firebaseUser: null,
  companyId: null,
  currentUser: null,
  userData: null,
  hasAdmin: false,
  loading: true,
  staffList: [],
  skipPinLogin: false,
  isCompanyBlocked: false,
  blockReason: '',
  daysRemaining: null,
  premiumFeatures: DEFAULT_PREMIUM_FEATURES,
  hasPremium: () => true,
  localLogin: async () => false,
  forceLogin: () => {},
  refreshSettings: () => {},
  logout: () => {},
  firebaseLogout: () => {},
  createInitialAdmin: async () => {},
});

export const useAuth = () => useContext(AuthContext);

function readStoreSettings(): Record<string, any> {
  try {
    const stored = localStorage.getItem('schopy_store_settings');
    return stored ? JSON.parse(stored) : {};
  } catch {
    return {};
  }
}

export const AuthProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserData | null>(null);
  const [staffList, setStaffList] = useState<UserData[]>([]);
  const [loading, setLoading] = useState(true);
  const [settingsVersion, setSettingsVersion] = useState(0);

  const [licenseState, setLicenseState] = useState<CompanyLicenseState>({
    loaded: false,
    status: 'activa',
    blocked: false,
    blockReason: '',
    subscriptionEnd: null,
    daysRemaining: null,
    isPremium: false,
    companyFeatures: {},
  });

  const [globalFeatures, setGlobalFeatures] = useState<Partial<PremiumFeatureMap>>({});

  // 1. Escuchar autenticación de Firebase
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      if (user) {
        setCompanyId(user.uid);
      } else {
        setCompanyId(null);
        setStaffList([]);
        setCurrentUser(null);
        setLoading(false);
      }
    });
    return () => unsub();
  }, []);

  // 2. Escuchar licencia / bloqueo remoto / módulos Premium de esta empresa + globales en tiempo real
  useEffect(() => {
    if (!companyId) return;

    const storeSettings = readStoreSettings();
    const companyPayload: Record<string, any> = {
      lastSeenAt: new Date().toISOString(),
      appVersion,
      platform: 'desktop-pos',
    };
    if (firebaseUser?.email) {
      companyPayload.email = firebaseUser.email;
    }
    if (storeSettings.companyName) {
      companyPayload.companyName = storeSettings.companyName;
    }

    // Registrar latido de actividad, correo de Firebase y versión instalada en companies/{companyId} para el panel Super Admin
    setDoc(doc(db, 'companies', companyId), companyPayload, { merge: true }).catch(() => {});

    // Sincronizar logo global de la tienda entre PCs de la misma empresa
    const unsubCompanyMeta = onSnapshot(
      doc(db, 'companies', companyId),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() || {};
        if (typeof data.logoUrl !== 'string') return;
        try {
          const stored = readStoreSettings();
          if ((stored.logoUrl || '') !== data.logoUrl) {
            const next = { ...stored, logoUrl: data.logoUrl };
            localStorage.setItem('schopy_store_settings', JSON.stringify(next));
            setCurrentUser((prev) => (prev ? { ...prev, logoUrl: data.logoUrl } : prev));
            setSettingsVersion((v) => v + 1);
          }
        } catch {
          /* noop */
        }
      },
      () => {}
    );

    const unsubCompanyDoc = onSnapshot(
      doc(db, 'users', companyId),
      (snap) => {
        if (!snap.exists()) {
          setLicenseState((prev) => ({ ...prev, loaded: true }));
          return;
        }
        const data = snap.data() || {};
        // Si la ficha principal en users/{companyId} no tiene el correo guardado todavía, sincronizarlo automáticamente
        if (firebaseUser?.email && !data.email) {
          setDoc(doc(db, 'users', companyId), { email: firebaseUser.email }, { merge: true }).catch(() => {});
        }
        let daysRemaining: number | null = null;
        if (data.subscriptionEnd) {
          const diff = new Date(data.subscriptionEnd).getTime() - Date.now();
          daysRemaining = Math.ceil(diff / (1000 * 3600 * 24));
        }
        const blocked = data.blocked === true || data.status === 'suspendida';
        setLicenseState({
          loaded: true,
          status: data.status || 'activa',
          blocked,
          blockReason: data.blockReason || (data.status === 'suspendida' ? 'Tu cuenta fue suspendida por administración.' : ''),
          subscriptionEnd: data.subscriptionEnd || null,
          daysRemaining,
          isPremium: Boolean(data.isPremium),
          companyFeatures: (data.premiumFeatures && typeof data.premiumFeatures === 'object') ? data.premiumFeatures : {},
        });
      },
      () => {}
    );

    const unsubGlobalConfig = onSnapshot(
      doc(db, 'global_config', 'features'),
      (snap) => {
        if (!snap.exists()) {
          setGlobalFeatures({});
          return;
        }
        const data = snap.data() || {};
        setGlobalFeatures(data as Partial<PremiumFeatureMap>);
      },
      () => {}
    );

    return () => {
      unsubCompanyMeta();
      unsubCompanyDoc();
      unsubGlobalConfig();
    };
  }, [companyId, firebaseUser?.email]);

  // 3. Si hay companyId, suscribirse al staff de Firestore + Auto-login inteligente (Skip PIN si es 1 solo usuario)
  useEffect(() => {
    if (!companyId) return;

    const q = query(collection(db, 'users'), where('companyId', '==', companyId));
    const unsub = onSnapshot(
      q,
      (snapshot) => {
        const staff = snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as UserData));
        setStaffList(staff);

        // Sincronizar correo de Firebase al documento admin de Firestore si faltaba (para que aparezca en el Panel Super Admin)
        if (firebaseUser?.email) {
          const adminWithoutEmail = staff.find((s) => s.role === 'admin' && !s.email);
          if (adminWithoutEmail) {
            setDoc(doc(db, 'users', adminWithoutEmail.id), { email: firebaseUser.email }, { merge: true }).catch(() => {});
          }
        }

        const storeSettings = readStoreSettings();
        const manualLogout = sessionStorage.getItem('schopy_manual_logout') === 'true';
        const savedPin = sessionStorage.getItem('schopy_active_pin');
        const savedUserId = sessionStorage.getItem('schopy_active_user_id');

        setCurrentUser((prev) => {
          if (prev) return prev;
          if (manualLogout) return null;

          // A) Restaurar sesión activa si recargó la vista
          if (savedUserId) {
            const matchedById = staff.find((s) => s.id === savedUserId);
            if (matchedById) return { ...matchedById, ...storeSettings };
          }
          if (savedPin) {
            const matchedByPin = staff.find((s) => s.pin === savedPin);
            if (matchedByPin) return { ...matchedByPin, ...storeSettings };
          }

          // B) Si en Configuración está activo "Omitir PIN" y solo existe 1 usuario (sin cajeros), entrar automáticamente
          const hasCashiers = staff.some((s) => s.role === 'cashier');
          if (storeSettings.skipPinLogin === true && staff.length === 1 && !hasCashiers) {
            const soleUser = staff[0];
            sessionStorage.setItem('schopy_active_user_id', soleUser.id);
            localStorage.setItem('schopy_last_user_id', soleUser.id);
            return { ...soleUser, ...storeSettings };
          }

          return null;
        });

        setLoading(false);
      },
      (error) => {
        console.error('Error cargando staff:', error);
        setLoading(false);
      }
    );

    return () => unsub();
  }, [companyId]);

  const hasAdmin = staffList.some((s) => s.role === 'admin');
  const skipPinLogin = useMemo(() => {
    void settingsVersion;
    return readStoreSettings().skipPinLogin === true;
  }, [settingsVersion]);

  // Fallback en tiempo real: si una cuenta vieja tiene bloqueo o premiumFeatures en su doc admin con ID timestamp
  const fallbackAdminDoc = useMemo(
    () => staffList.find((s: any) => s.role === 'admin' && (s.blocked !== undefined || s.premiumFeatures || s.isPremium !== undefined)) as any,
    [staffList]
  );

  const effectiveBlocked = licenseState.blocked || Boolean(fallbackAdminDoc?.blocked === true || fallbackAdminDoc?.status === 'suspendida');
  const effectiveBlockReason =
    licenseState.blockReason ||
    fallbackAdminDoc?.blockReason ||
    (effectiveBlocked ? 'Tu cuenta fue bloqueada temporalmente por administración.' : '');

  const premiumFeatures = useMemo<PremiumFeatureMap>(() => {
    const resolved: PremiumFeatureMap = { ...DEFAULT_PREMIUM_FEATURES };
    const keys = Object.keys(DEFAULT_PREMIUM_FEATURES) as PremiumFeatureKey[];

    // Combinar flags de users/{companyId} con fallback del doc admin si existiera
    const companyFeatures: Partial<PremiumFeatureMap> = {
      ...(fallbackAdminDoc?.premiumFeatures && typeof fallbackAdminDoc.premiumFeatures === 'object'
        ? fallbackAdminDoc.premiumFeatures
        : {}),
      ...licenseState.companyFeatures,
    };
    const isCompanyPremium = Boolean(licenseState.isPremium || fallbackAdminDoc?.isPremium);
    const hasExplicitPolicy =
      licenseState.loaded ||
      Object.keys(companyFeatures).length > 0 ||
      Object.keys(globalFeatures).length > 0;

    for (const key of keys) {
      // 1. Switch GLOBAL en Panel Super Admin = ON -> activo para todos al instante
      if (globalFeatures[key] === true) {
        resolved[key] = true;
        continue;
      }
      // 2. Switch INDIVIDUAL en Panel Super Admin -> manda exactamente lo configurado (true o false)
      if (companyFeatures[key] !== undefined) {
        resolved[key] = Boolean(companyFeatures[key]);
        continue;
      }
      // 3. Si la política de Firestore ya sincronizó, sigue exactamente el mismo criterio que el Panel Super Admin
      if (hasExplicitPolicy) {
        resolved[key] = isCompanyPremium;
      } else {
        resolved[key] = DEFAULT_PREMIUM_FEATURES[key];
      }
    }
    return resolved;
  }, [globalFeatures, licenseState, fallbackAdminDoc]);

  const hasPremium = useCallback(
    (feature: PremiumFeatureKey) => Boolean(premiumFeatures[feature]),
    [premiumFeatures]
  );

  const localLogin = async (pin: string, expectedUserId?: string): Promise<boolean> => {
    const user = expectedUserId
      ? staffList.find((s) => s.id === expectedUserId && (!s.pin || s.pin === pin))
      : staffList.find((s) => s.pin === pin);

    if (user) {
      const storeSettings = readStoreSettings();
      setCurrentUser({ ...user, ...storeSettings });
      sessionStorage.removeItem('schopy_manual_logout');
      sessionStorage.setItem('schopy_active_pin', user.pin || '');
      sessionStorage.setItem('schopy_active_user_id', user.id);
      localStorage.setItem('schopy_last_user_id', user.id);
      return true;
    }
    return false;
  };

  const forceLogin = (user: UserData) => {
    const storeSettings = readStoreSettings();
    setCurrentUser({ ...user, ...storeSettings });
    sessionStorage.removeItem('schopy_manual_logout');
    sessionStorage.setItem('schopy_active_pin', user.pin || '');
    sessionStorage.setItem('schopy_active_user_id', user.id);
    localStorage.setItem('schopy_last_user_id', user.id);
  };

  const refreshSettings = () => {
    setSettingsVersion((v) => v + 1);
    if (!currentUser) return;
    const storeSettings = readStoreSettings();
    setCurrentUser({ ...currentUser, ...storeSettings });
  };

  const logout = () => {
    sessionStorage.setItem('schopy_manual_logout', 'true');
    sessionStorage.removeItem('schopy_active_pin');
    sessionStorage.removeItem('schopy_active_user_id');
    setCurrentUser(null);
  };

  const firebaseLogout = () => {
    auth.signOut();
    logout();
  };

  const createInitialAdmin = async (name: string, pin: string) => {
    if (!companyId) return;
    const newAdminId = Date.now().toString();
    const adminRef = doc(db, 'users', newAdminId);
    const newAdmin = {
      name,
      pin,
      role: 'admin',
      companyId,
      email: firebaseUser?.email || '',
      createdAt: new Date().toISOString(),
    };
    await setDoc(adminRef, newAdmin);
    await localLogin(pin);
  };

  const value: AuthContextType = {
    firebaseUser,
    companyId,
    currentUser,
    userData: currentUser,
    hasAdmin,
    loading,
    staffList,
    skipPinLogin,
    isCompanyBlocked: effectiveBlocked,
    blockReason: effectiveBlockReason,
    daysRemaining: licenseState.daysRemaining,
    premiumFeatures,
    hasPremium,
    localLogin,
    forceLogin,
    refreshSettings,
    logout,
    firebaseLogout,
    createInitialAdmin,
  };

  return <AuthContext.Provider value={value}>{!loading && children}</AuthContext.Provider>;
};
