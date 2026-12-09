import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuth } from './AuthContext';

/**
 * Tema estacional (Navidad). Prioridad:
 * 1. Estilo forzado por el Super Admin a esta tienda (users/{companyId}.themeOverride)
 * 2. Preferencia local "Apagado" del dueño de la tienda
 * 3. Estilo global del Panel (global_config/theme), respetando sus fechas programadas
 * 4. Preferencia local "Siempre" o "Automático (1 dic – 6 ene)"
 */
export type PosThemeId = 'standard' | 'christmas';
export type SeasonalPref = 'auto' | 'always' | 'off';
export type ThemeOverride = 'inherit' | PosThemeId;

interface GlobalThemeConfig {
  posTheme: PosThemeId;
  scheduleEnabled: boolean;
  scheduleStart: string; // MM-DD
  scheduleEnd: string; // MM-DD
}

const DEFAULT_GLOBAL: GlobalThemeConfig = {
  posTheme: 'standard',
  scheduleEnabled: false,
  scheduleStart: '12-01',
  scheduleEnd: '01-06',
};

const PREF_KEY = 'schopy_seasonal_pref';
const MOTION_KEY = 'schopy_reduce_motion';
const CACHE_KEY = 'schopy_theme_cache';

const readLS = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const writeLS = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignorar */
  }
};

/** ¿Hoy (MM-DD) cae dentro del rango? Soporta rangos que cruzan el año (12-01 → 01-06). */
export const isDateInRange = (start: string, end: string, now = new Date()): boolean => {
  const today = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const valid = (s: string) => /^\d{2}-\d{2}$/.test(s);
  if (!valid(start) || !valid(end)) return false;
  return start <= end ? today >= start && today <= end : today >= start || today <= end;
};

interface SeasonalThemeContextType {
  isChristmas: boolean;
  pref: SeasonalPref;
  setPref: (p: SeasonalPref) => void;
  reduceMotion: boolean;
  setReduceMotion: (v: boolean) => void;
  forcedByAdmin: boolean;
  logoSrc: string;
}

const SeasonalThemeContext = createContext<SeasonalThemeContextType>({
  isChristmas: false,
  pref: 'auto',
  setPref: () => {},
  reduceMotion: false,
  setReduceMotion: () => {},
  forcedByAdmin: false,
  logoSrc: '/logo-mark.svg',
});

export const SeasonalThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { companyId } = useAuth();

  const cached = (() => {
    try {
      return JSON.parse(readLS(CACHE_KEY) || '{}');
    } catch {
      return {};
    }
  })();

  const [pref, setPrefState] = useState<SeasonalPref>(() => {
    const v = readLS(PREF_KEY);
    return v === 'always' || v === 'off' || v === 'auto' ? v : 'auto';
  });
  const [reduceMotion, setReduceMotionState] = useState<boolean>(() => readLS(MOTION_KEY) === 'true');
  const [globalTheme, setGlobalTheme] = useState<GlobalThemeConfig>({ ...DEFAULT_GLOBAL, ...(cached.global || {}) });
  const [override, setOverride] = useState<ThemeOverride>(cached.override || 'inherit');
  const [tick, setTick] = useState(0);

  // Revisar la fecha cada hora para que el modo automático cambie solo a medianoche
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 60 * 60 * 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!companyId) return;
    const unsubGlobal = onSnapshot(
      doc(db, 'global_config', 'theme'),
      (snap) => {
        const data = (snap.exists() ? snap.data() : {}) as Partial<GlobalThemeConfig>;
        setGlobalTheme({
          posTheme: data.posTheme === 'christmas' ? 'christmas' : 'standard',
          scheduleEnabled: data.scheduleEnabled === true,
          scheduleStart: typeof data.scheduleStart === 'string' ? data.scheduleStart : DEFAULT_GLOBAL.scheduleStart,
          scheduleEnd: typeof data.scheduleEnd === 'string' ? data.scheduleEnd : DEFAULT_GLOBAL.scheduleEnd,
        });
      },
      (err) => console.warn('No se pudo leer global_config/theme:', err?.code || err)
    );
    const unsubCompany = onSnapshot(
      doc(db, 'users', companyId),
      (snap) => {
        const v = snap.data()?.themeOverride;
        setOverride(v === 'standard' || v === 'christmas' ? v : 'inherit');
      },
      () => {}
    );
    return () => {
      unsubGlobal();
      unsubCompany();
    };
  }, [companyId]);

  useEffect(() => {
    writeLS(CACHE_KEY, JSON.stringify({ global: globalTheme, override }));
  }, [globalTheme, override]);

  const isChristmas = useMemo(() => {
    void tick;
    if (override !== 'inherit') return override === 'christmas';
    if (pref === 'off') return false;
    if (globalTheme.posTheme === 'christmas') {
      return !globalTheme.scheduleEnabled || isDateInRange(globalTheme.scheduleStart, globalTheme.scheduleEnd);
    }
    if (pref === 'always') return true;
    return isDateInRange('12-01', '01-06');
  }, [override, pref, globalTheme, tick]);

  useEffect(() => {
    document.body.classList.toggle('theme-christmas', isChristmas);
    document.body.classList.toggle('reduce-motion', reduceMotion);
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (favicon) favicon.href = isChristmas ? '/logo-mark-navidad.svg' : '/favicon.svg';
  }, [isChristmas, reduceMotion]);

  const setPref = useCallback((p: SeasonalPref) => {
    setPrefState(p);
    writeLS(PREF_KEY, p);
  }, []);

  const setReduceMotion = useCallback((v: boolean) => {
    setReduceMotionState(v);
    writeLS(MOTION_KEY, String(v));
  }, []);

  const value = useMemo<SeasonalThemeContextType>(
    () => ({
      isChristmas,
      pref,
      setPref,
      reduceMotion,
      setReduceMotion,
      forcedByAdmin: override !== 'inherit',
      logoSrc: isChristmas ? '/logo-mark-navidad.svg' : '/logo-mark.svg',
    }),
    [isChristmas, pref, setPref, reduceMotion, setReduceMotion, override]
  );

  return <SeasonalThemeContext.Provider value={value}>{children}</SeasonalThemeContext.Provider>;
};

export const useSeasonalTheme = () => useContext(SeasonalThemeContext);
