import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { AuthProvider } from './context/AuthContext';
import { BusinessProvider } from './context/BusinessContext';
import { SeasonalThemeProvider } from './context/SeasonalThemeContext';
import { LanguageProvider } from './i18n/LanguageContext';
import { bootstrapPersistence } from './services/autoBackup';
import { getSyncDarkModePreference, loadDarkModePreference } from './services/uiPrefsStorage';

// 0. Conectar repositorio ACID unificado (SQLite WAL / Dexie / LAN HTTP + espejo PC -> Firebase) antes del primer render
bootstrapPersistence();

function applyDarkModeClass(enabled: boolean) {
  document.body.classList.toggle('dark-mode', enabled);
  document.documentElement.classList.toggle('dark-mode', enabled);
}

// 1. Aplicar preferencia síncrona de modo oscuro antes del primer pintado (cero destellos blancos)
applyDarkModeClass(getSyncDarkModePreference());

// 2. Respaldo desde IndexedDB por si localStorage se llenó con caché de inventario
loadDarkModePreference().then((enabled) => {
  applyDarkModeClass(enabled);
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageProvider>
      <AuthProvider>
        <BusinessProvider>
          <SeasonalThemeProvider>
            <App />
          </SeasonalThemeProvider>
        </BusinessProvider>
      </AuthProvider>
    </LanguageProvider>
  </StrictMode>
);
