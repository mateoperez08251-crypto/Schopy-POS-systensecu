import React from 'react';

/** Ramita de pino y acebo con frutos rojos para la esquina de la tarjeta del logo en el menú lateral. */
export const SidebarPineSprig: React.FC = () => (
  <svg
    className="sidebar-pine-sprig"
    viewBox="0 0 92 78"
    width="76"
    height="64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    {/* Agujas de pino de fondo */}
    <g stroke="#14532D" strokeWidth="2.4" strokeLinecap="round">
      <line x1="78" y1="8" x2="26" y2="26" />
      <line x1="74" y1="12" x2="48" y2="62" />
      <line x1="80" y1="16" x2="72" y2="70" />
    </g>
    <g stroke="#16A34A" strokeWidth="1.6" strokeLinecap="round" opacity="0.88">
      <line x1="64" y1="14" x2="40" y2="6" />
      <line x1="56" y1="18" x2="32" y2="16" />
      <line x1="48" y1="22" x2="24" y2="30" />
      <line x1="66" y1="22" x2="42" y2="36" />
      <line x1="60" y1="30" x2="38" y2="48" />
      <line x1="58" y1="38" x2="46" y2="60" />
      <line x1="72" y1="26" x2="58" y2="54" />
      <line x1="76" y1="32" x2="68" y2="64" />
      <line x1="80" y1="40" x2="84" y2="62" />
    </g>
    {/* Hojas de acebo */}
    <path
      d="M78 12 C62 8 48 16 44 28 C54 28 62 32 68 38 C74 30 78 22 78 12 Z"
      fill="#15803D"
      stroke="#052E16"
      strokeWidth="1.2"
    />
    <path
      d="M80 18 C88 32 82 48 70 54 C68 44 64 36 58 30 C66 24 72 20 80 18 Z"
      fill="#166534"
      stroke="#052E16"
      strokeWidth="1.2"
    />
    {/* Frutos rojos brillantes */}
    <circle cx="64" cy="24" r="5" fill="#DC2626" stroke="#7F1D1D" strokeWidth="1" />
    <circle cx="72" cy="30" r="4.6" fill="#EF4444" stroke="#7F1D1D" strokeWidth="1" />
    <circle cx="62" cy="33" r="4.2" fill="#B91C1C" stroke="#7F1D1D" strokeWidth="1" />
    <circle cx="62.5" cy="22.3" r="1.4" fill="#FECACA" />
    <circle cx="70.6" cy="28.4" r="1.3" fill="#FECACA" />
  </svg>
);

/** Montículo de nieve esculpida para el borde inferior del menú lateral. */
export const SidebarSnowDrift: React.FC = () => (
  <div className="sidebar-snow-drift" aria-hidden="true">
    <svg viewBox="0 0 260 44" preserveAspectRatio="none" width="100%" height="36" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="snowGradMain" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="65%" stopColor="#E2ECF7" />
          <stop offset="100%" stopColor="#CBD8E8" />
        </linearGradient>
        <linearGradient id="snowGradBack" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#DBEAFE" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#94A3B8" stopOpacity="0.4" />
        </linearGradient>
      </defs>
      <path d="M0,44 L0,22 Q55,4 118,22 Q186,36 260,18 L260,44 Z" fill="url(#snowGradBack)" />
      <path d="M0,44 L0,16 Q42,2 96,20 Q152,36 208,24 Q238,18 260,26 L260,44 Z" fill="url(#snowGradMain)" />
    </svg>
  </div>
);
