import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import es, { TranslationKey } from './es';
import en from './en';
import deCH from './deCH';
import type { Dictionary } from './es';

export type LanguageCode = 'es' | 'en' | 'de-CH';

export const LANGUAGES: { code: LanguageCode; label: string; flag: string; locale: string }[] = [
  { code: 'es', label: 'Español', flag: '🇩🇴', locale: 'es-DO' },
  { code: 'en', label: 'English', flag: '🇺🇸', locale: 'en-US' },
  { code: 'de-CH', label: 'Deutsch (Schweiz)', flag: '🇨🇭', locale: 'de-CH' },
];

const DICTIONARIES: Record<LanguageCode, Dictionary> = { es, en, 'de-CH': deCH };
const STORAGE_KEY = 'schopy_language';

const isLanguageCode = (v: unknown): v is LanguageCode => v === 'es' || v === 'en' || v === 'de-CH';

const readStoredLanguage = (): LanguageCode => {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isLanguageCode(v) ? v : 'es';
  } catch {
    return 'es';
  }
};

/** Traductor sin React (tickets, Excel, utilidades). Si falta una traducción usa el español. */
export const translate = (lang: LanguageCode, key: TranslationKey, vars?: Record<string, string | number>): string => {
  let text = DICTIONARIES[lang]?.[key] ?? es[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) text = text.split(`{${k}}`).join(String(v));
  }
  return text;
};

export const getCurrentLanguage = (): LanguageCode => readStoredLanguage();
export const getCurrentLocale = (): string =>
  LANGUAGES.find((l) => l.code === readStoredLanguage())?.locale || 'es-DO';

interface LanguageContextType {
  language: LanguageCode;
  locale: string;
  setLanguage: (lang: LanguageCode) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const LanguageContext = createContext<LanguageContextType>({
  language: 'es',
  locale: 'es-DO',
  setLanguage: () => {},
  t: (key, vars) => translate('es', key, vars),
});

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [language, setLanguageState] = useState<LanguageCode>(readStoredLanguage);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const setLanguage = useCallback((lang: LanguageCode) => {
    setLanguageState(lang);
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      /* cuota llena: se mantiene en memoria */
    }
  }, []);

  const value = useMemo<LanguageContextType>(
    () => ({
      language,
      locale: LANGUAGES.find((l) => l.code === language)?.locale || 'es-DO',
      setLanguage,
      t: (key, vars) => translate(language, key, vars),
    }),
    [language, setLanguage]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export const useLanguage = () => useContext(LanguageContext);
export const useT = () => useContext(LanguageContext).t;
