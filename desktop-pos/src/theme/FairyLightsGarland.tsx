import React from 'react';

const BULB_COLORS = [
  { core: '#FFF7D6', fill: '#FBBF24', glow: 'rgba(251, 191, 36, 0.78)' }, // dorado cálido
  { core: '#FFE4E6', fill: '#EF4444', glow: 'rgba(239, 68, 68, 0.75)' },  // rojo rubí
  { core: '#DCFCE7', fill: '#22C55E', glow: 'rgba(34, 197, 94, 0.75)' },  // verde pino
  { core: '#FFF9DB', fill: '#FDE047', glow: 'rgba(253, 224, 71, 0.8)' },  // ámbar suave
  { core: '#E0F2FE', fill: '#38BDF8', glow: 'rgba(56, 189, 248, 0.72)' }, // hielo cian
];

/**
 * Guirnalda de luces navideñas colgantes con cable arqueado (catenaria)
 * y bombillos brillantes con halo suave.
 */
const FairyLightsGarland: React.FC = () => {
  // 5 arcos suaves a lo largo de 1000px de ancho SVG
  const wirePath =
    'M0,4 Q100,24 200,7 Q300,24 400,7 Q500,24 600,7 Q700,24 800,7 Q900,24 1000,4';

  const bulbs: { x: number; y: number; colorIdx: number }[] = [];
  const total = 26;
  for (let i = 0; i < total; i++) {
    const x = 18 + (i * (964 / (total - 1)));
    // Calcular la curva aproximada de cada arco de 200px
    const localT = (x % 200) / 200;
    const archDip = 4 * localT * (1 - localT) * 14;
    const y = 6 + archDip;
    bulbs.push({ x, y, colorIdx: i % BULB_COLORS.length });
  }

  return (
    <div className="seasonal-garland-wrap" aria-hidden="true">
      <svg
        viewBox="0 0 1000 38"
        preserveAspectRatio="none"
        className="seasonal-garland-svg"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <filter id="garlandGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3.4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Cable principal oscuro con brillo sutil */}
        <path d={wirePath} stroke="rgba(22, 34, 28, 0.9)" strokeWidth="2.4" fill="none" />
        <path d={wirePath} stroke="rgba(148, 163, 184, 0.35)" strokeWidth="0.9" fill="none" />

        {/* Bombillos colgantes */}
        {bulbs.map((b, idx) => {
          const palette = BULB_COLORS[b.colorIdx];
          return (
            <g
              key={idx}
              className="garland-bulb"
              style={{ animationDelay: `${-(idx * 0.27)}s` }}
            >
              {/* Halo luminoso */}
              <circle cx={b.x} cy={b.y + 8} r="10" fill={palette.glow} opacity="0.34" />
              {/* Casquillo */}
              <rect x={b.x - 2} y={b.y - 1} width="4" height="3.5" rx="0.8" fill="#1E293B" />
              {/* Bombillo en gota */}
              <ellipse
                cx={b.x}
                cy={b.y + 7.5}
                rx="3.4"
                ry="5.2"
                fill={palette.fill}
                filter="url(#garlandGlow)"
              />
              {/* Filamento brillante */}
              <ellipse cx={b.x - 0.8} cy={b.y + 6.5} rx="1.2" ry="2.2" fill={palette.core} />
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export default FairyLightsGarland;
