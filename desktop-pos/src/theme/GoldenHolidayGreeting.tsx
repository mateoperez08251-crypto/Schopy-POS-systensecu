import React, { useId } from 'react';
import './christmas.css';

interface GoldenHolidayGreetingProps {
  text: string;
  size?: 'compact' | 'hero';
}

/**
 * Concepto 1 · Caligrafía Dorada con Guirnalda de Pino y Esferas de Vidrio.
 * Arte vectorial SVG con textura metálica dorada, guirnalda de pino iluminada,
 * destellos y dos esferas (rubí y esmeralda) colgando en hilos dorados.
 */
const GoldenHolidayGreeting: React.FC<GoldenHolidayGreetingProps> = ({ text, size = 'compact' }) => {
  const uid = useId().replace(/:/g, '');
  const isHero = size === 'hero';
  const width = isHero ? 340 : 218;
  const height = isHero ? 104 : 58;

  return (
    <div
      className={`golden-greeting ${isHero ? 'golden-greeting--hero' : 'golden-greeting--compact'}`}
      aria-label={text}
      title={text}
    >
      <svg
        viewBox="0 0 360 112"
        width={width}
        height={height}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        style={{ display: 'block', overflow: 'visible' }}
      >
        <defs>
          {/* Gradiente lámina de oro pulido */}
          <linearGradient id={`goldFoil-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFF4BE" />
            <stop offset="22%" stopColor="#F4C753" />
            <stop offset="48%" stopColor="#B87A19" />
            <stop offset="72%" stopColor="#FFE28A" />
            <stop offset="90%" stopColor="#C88A20" />
            <stop offset="100%" stopColor="#8C5910" />
          </linearGradient>

          {/* Relieve / sombra sutil para legibilidad en claro y oscuro */}
          <filter id={`goldShadow-${uid}`} x="-12%" y="-15%" width="124%" height="145%">
            <feDropShadow dx="0" dy="2" stdDeviation="2.2" floodColor="#1E1305" floodOpacity="0.65" />
          </filter>

          {/* Halo cálido para micro-luces */}
          <radialGradient id={`warmBulb-${uid}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FFFDE7" stopOpacity="1" />
            <stop offset="40%" stopColor="#FDE047" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
          </radialGradient>

          {/* Esfera Rubí 3D */}
          <radialGradient id={`rubyBall-${uid}`} cx="36%" cy="30%" r="65%">
            <stop offset="0%" stopColor="#FDA4AF" />
            <stop offset="30%" stopColor="#BE123C" />
            <stop offset="72%" stopColor="#7F1D1D" />
            <stop offset="100%" stopColor="#3B0813" />
          </radialGradient>

          {/* Esfera Esmeralda 3D */}
          <radialGradient id={`emeraldBall-${uid}`} cx="36%" cy="30%" r="65%">
            <stop offset="0%" stopColor="#86EFAC" />
            <stop offset="32%" stopColor="#15803D" />
            <stop offset="72%" stopColor="#064E3B" />
            <stop offset="100%" stopColor="#022C22" />
          </radialGradient>

          {/* Tapa metálica dorada */}
          <linearGradient id={`capGold-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#8A5A10" />
            <stop offset="50%" stopColor="#FDE68A" />
            <stop offset="100%" stopColor="#8A5A10" />
          </linearGradient>
        </defs>

        {/* Guirnalda curva de pino debajo de las letras */}
        <g className="golden-garland">
          {/* Ramas base oscuras */}
          <path
            d="M58 66 Q116 92 180 62 Q244 92 302 66"
            stroke="#14532D"
            strokeWidth="6.5"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M64 68 Q118 89 180 63 Q242 89 296 68"
            stroke="#166534"
            strokeWidth="3.5"
            strokeLinecap="round"
            fill="none"
          />
          {/* Agujas de pino lado izquierdo */}
          <g stroke="#228B4E" strokeWidth="1.5" strokeLinecap="round" opacity="0.92">
            <line x1="74" y1="71" x2="64" y2="60" />
            <line x1="76" y1="72" x2="67" y2="82" />
            <line x1="92" y1="76" x2="83" y2="64" />
            <line x1="95" y1="77" x2="88" y2="89" />
            <line x1="112" y1="79" x2="105" y2="66" />
            <line x1="114" y1="80" x2="110" y2="92" />
            <line x1="132" y1="77" x2="127" y2="64" />
            <line x1="135" y1="78" x2="134" y2="90" />
            <line x1="152" y1="72" x2="148" y2="60" />
            <line x1="155" y1="73" x2="157" y2="85" />
            <line x1="168" y1="67" x2="165" y2="56" />
          </g>
          {/* Agujas de pino lado derecho */}
          <g stroke="#228B4E" strokeWidth="1.5" strokeLinecap="round" opacity="0.92">
            <line x1="192" y1="67" x2="195" y2="56" />
            <line x1="208" y1="72" x2="212" y2="60" />
            <line x1="205" y1="73" x2="203" y2="85" />
            <line x1="228" y1="77" x2="233" y2="64" />
            <line x1="225" y1="78" x2="226" y2="90" />
            <line x1="248" y1="79" x2="255" y2="66" />
            <line x1="246" y1="80" x2="250" y2="92" />
            <line x1="268" y1="76" x2="277" y2="64" />
            <line x1="265" y1="77" x2="272" y2="89" />
            <line x1="286" y1="71" x2="296" y2="60" />
            <line x1="284" y1="72" x2="293" y2="82" />
          </g>
          {/* Micro-luces cálidas a lo largo de la guirnalda */}
          {[
            [82, 74], [104, 79], [126, 78], [148, 73], [170, 66],
            [190, 66], [212, 73], [234, 78], [256, 79], [278, 74],
          ].map(([cx, cy], idx) => (
            <g key={idx} className="golden-micro-bulb" style={{ animationDelay: `${-(idx * 0.25)}s` }}>
              <circle cx={cx} cy={cy} r="6.5" fill={`url(#warmBulb-${uid})`} />
              <circle cx={cx} cy={cy} r="2.1" fill="#FFFBEB" />
            </g>
          ))}
        </g>

        {/* Esfera izquierda (Rubí) colgando de hilo dorado */}
        <g className="golden-bauble golden-bauble--left">
          <line x1="48" y1="58" x2="48" y2="75" stroke="#EAB308" strokeWidth="1.2" />
          <circle cx="48" cy="74.5" r="2" stroke="#FDE68A" strokeWidth="1" fill="none" />
          <rect x="43.5" y="75.5" width="9" height="4.2" rx="1.2" fill={`url(#capGold-${uid})`} />
          <circle cx="48" cy="92" r="13.5" fill={`url(#rubyBall-${uid})`} stroke="rgba(253,164,175,0.35)" strokeWidth="0.8" />
          <ellipse cx="43.5" cy="87" rx="4.2" ry="2.6" transform="rotate(-28 43.5 87)" fill="rgba(255,255,255,0.45)" />
        </g>

        {/* Esfera derecha (Esmeralda) colgando de hilo dorado */}
        <g className="golden-bauble golden-bauble--right">
          <line x1="312" y1="58" x2="312" y2="75" stroke="#EAB308" strokeWidth="1.2" />
          <circle cx="312" cy="74.5" r="2" stroke="#FDE68A" strokeWidth="1" fill="none" />
          <rect x="307.5" y="75.5" width="9" height="4.2" rx="1.2" fill={`url(#capGold-${uid})`} />
          <circle cx="312" cy="92" r="13.5" fill={`url(#emeraldBall-${uid})`} stroke="rgba(134,239,172,0.35)" strokeWidth="0.8" />
          <ellipse cx="307.5" cy="87" rx="4.2" ry="2.6" transform="rotate(-28 307.5 87)" fill="rgba(255,255,255,0.42)" />
        </g>

        {/* Estrellas doradas 4 puntas */}
        {[
          [32, 34, 0.75], [146, 17, 1.0], [160, 25, 0.55], [296, 18, 0.65], [328, 30, 0.9],
        ].map(([x, y, s], idx) => (
          <path
            key={idx}
            className="golden-sparkle"
            style={{ animationDelay: `${-(idx * 0.45)}s` }}
            d={`M${x} ${y - 7 * s} L${x + 1.8 * s} ${y - 1.8 * s} L${x + 7 * s} ${y} L${x + 1.8 * s} ${y + 1.8 * s} L${x} ${y + 7 * s} L${x - 1.8 * s} ${y + 1.8 * s} L${x - 7 * s} ${y} L${x - 1.8 * s} ${y - 1.8 * s} Z`}
            fill="#FDE68A"
          />
        ))}

        {/* Caligrafía Dorada Principal */}
        <text
          x="180"
          y="53"
          textAnchor="middle"
          className="golden-script-text"
          fill={`url(#goldFoil-${uid})`}
          stroke="#784B0E"
          strokeWidth="0.9"
          paintOrder="stroke fill"
          filter={`url(#goldShadow-${uid})`}
        >
          {text}
        </text>
      </svg>
    </div>
  );
};

export default GoldenHolidayGreeting;
