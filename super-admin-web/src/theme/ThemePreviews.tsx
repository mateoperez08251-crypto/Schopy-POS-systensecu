/**
 * Mini-previsualizaciones SVG (sin imágenes) para la pestaña ESTILOS.
 */

type Variant = 'standard' | 'christmas';

const LIGHT_COLORS = ['#22D3EE', '#F43F5E', '#FBBF24'];

const Lights = ({ y, width }: { y: number; width: number }) => (
  <g>
    <path d={`M0 ${y} Q ${width / 4} ${y + 3} ${width / 2} ${y} T ${width} ${y}`} stroke="#334155" strokeWidth="0.5" fill="none" />
    {Array.from({ length: Math.floor(width / 9) }).map((_, i) => (
      <circle key={i} cx={4 + i * 9} cy={y + 1.2} r="1.3" fill={LIGHT_COLORS[i % 3]} />
    ))}
  </g>
);

const Snow = ({ seed = 1 }: { seed?: number }) => (
  <g fill="#E2F2FF" opacity="0.75">
    {Array.from({ length: 22 }).map((_, i) => {
      const x = (i * 37 * seed + 11) % 160;
      const y = (i * 23 + seed * 7) % 96;
      return <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 0.9 : 0.55} />;
    })}
  </g>
);

export const PosThemePreview = ({ variant }: { variant: Variant }) => {
  const xmas = variant === 'christmas';
  const tileColors = xmas
    ? ['#14532D', '#7F1D1D', '#1E3A4A', '#14532D', '#7F1D1D']
    : ['#1E2530', '#1E2530', '#1E2530', '#1E2530', '#1E2530'];
  return (
    <svg viewBox="0 0 160 96" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="160" height="96" fill={xmas ? '#08131A' : '#0B0E13'} />
      {/* topbar */}
      <rect width="160" height="9" fill={xmas ? '#0C1C24' : '#10141B'} />
      <rect x="4" y="3" width="14" height="3" rx="1" fill="#22D3EE" opacity="0.8" />
      {xmas && <Lights y={9} width={160} />}
      {/* sidebar */}
      <rect x="0" y="9" width="22" height="87" fill={xmas ? '#0A171E' : '#0E1218'} />
      {[0, 1, 2, 3, 4].map((i) => (
        <rect key={i} x="4" y={15 + i * 8} width="14" height="3" rx="1" fill={i === 0 ? '#22D3EE' : '#334155'} opacity={i === 0 ? 0.9 : 0.7} />
      ))}
      {/* productos */}
      {[0, 1].map((row) =>
        [0, 1, 2, 3, 4].map((col) => (
          <g key={`${row}-${col}`}>
            <rect
              x={27 + col * 18}
              y={16 + row * 20}
              width="15"
              height="16"
              rx="1.5"
              fill={tileColors[(col + row) % 5]}
              stroke={xmas && (col + row) % 3 === 0 ? '#34D399' : '#2A3340'}
              strokeWidth="0.5"
            />
            <rect x={31 + col * 18} y={20 + row * 20} width="7" height="5" rx="1" fill="#94A3B8" opacity="0.55" />
          </g>
        ))
      )}
      <rect x="27" y="58" width="87" height="32" rx="1.5" fill={xmas ? '#0C1C24' : '#10141B'} stroke="#1F2937" strokeWidth="0.5" />
      {/* carrito */}
      <rect x="118" y="13" width="38" height="79" rx="1.5" fill={xmas ? '#0C1C24' : '#10141B'} stroke="#1F2937" strokeWidth="0.5" />
      {[0, 1, 2, 3, 4].map((i) => (
        <g key={i}>
          <rect x="121" y={18 + i * 7} width="18" height="2.4" rx="1" fill="#475569" />
          <rect x="144" y={18 + i * 7} width="9" height="2.4" rx="1" fill="#64748B" />
        </g>
      ))}
      <rect x="121" y="80" width="32" height="8" rx="1.5" fill={xmas ? '#16A34A' : '#059669'} />
      {xmas && (
        <>
          {/* arbolito */}
          <polygon points="70,62 60,82 80,82" fill="#166534" />
          <polygon points="70,58 63,72 77,72" fill="#15803D" />
          <rect x="68" y="82" width="4" height="4" fill="#78350F" />
          <circle cx="70" cy="57" r="1.6" fill="#FBBF24" />
          <circle cx="66" cy="76" r="1" fill="#F43F5E" />
          <circle cx="74" cy="70" r="1" fill="#22D3EE" />
          <Snow seed={1} />
        </>
      )}
    </svg>
  );
};

export const PanelThemePreview = ({ variant }: { variant: Variant }) => {
  const xmas = variant === 'christmas';
  return (
    <svg viewBox="0 0 160 96" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="160" height="96" fill={xmas ? '#071016' : '#060709'} />
      <rect width="160" height="10" fill="#0A0C10" />
      <rect x="4" y="3.5" width="5" height="3" rx="0.8" fill="#22D3EE" />
      <rect x="11" y="4" width="20" height="2" rx="1" fill="#E2E8F0" opacity="0.8" />
      {[0, 1, 2, 3, 4].map((i) => (
        <rect key={i} x={60 + i * 13} y="4" width="10" height="2" rx="1" fill={i === 2 ? '#22D3EE' : '#475569'} />
      ))}
      {xmas ? (
        <rect x="128" y="2.5" width="18" height="5" rx="1" fill="rgba(186,230,253,0.25)" stroke="#7DD3FC" strokeWidth="0.4" />
      ) : (
        <circle cx="140" cy="5" r="1.6" fill="#34D399" />
      )}
      {xmas && <Lights y={10} width={160} />}
      {/* stats */}
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>
          <rect x={4 + i * 38.5} y="15" width="35" height="13" fill="#0A0C10" stroke="#1A2029" strokeWidth="0.5" />
          <rect x={7 + i * 38.5} y="19" width="10" height="4" rx="0.8" fill={i === 2 ? '#22D3EE' : i === 3 ? '#34D399' : '#E2E8F0'} opacity="0.85" />
        </g>
      ))}
      {/* frame */}
      <rect x="4" y="33" width="152" height="58" fill="#0A0C10" stroke={xmas ? '#164E63' : '#1A2029'} strokeWidth="0.6" />
      {xmas && <rect x="4" y="33" width="152" height="1.6" fill="#CFEEFF" opacity="0.8" />}
      <rect x="8" y="38" width="46" height="3" rx="1" fill="#E2E8F0" opacity="0.8" />
      <rect x="118" y="37" width="34" height="5" rx="1" fill="#06B6D4" />
      {[0, 1].map((row) =>
        [0, 1, 2].map((col) => (
          <g key={`${row}-${col}`}>
            <rect x={8 + col * 49} y={47 + row * 21} width="46" height="18" fill="none" stroke="#1A2029" strokeWidth="0.5" />
            <rect x={11 + col * 49} y={51 + row * 21} width="22" height="2.4" rx="1" fill="#CBD5E1" opacity="0.75" />
            <rect x={11 + col * 49} y={56 + row * 21} width="30" height="1.8" rx="0.9" fill="#475569" />
            <rect x={44 + col * 49} y={50 + row * 21} width="7" height="4" rx="2" fill={(row + col) % 2 ? '#06B6D4' : '#334155'} />
          </g>
        ))
      )}
      {xmas && (
        <>
          <circle cx="146" cy="82" r="4.5" fill="#0E4A5C" stroke="#7DD3FC" strokeWidth="0.4" />
          <circle cx="135" cy="84" r="4" fill="#4A3510" stroke="#FBBF24" strokeWidth="0.4" />
          <Snow seed={3} />
        </>
      )}
    </svg>
  );
};
