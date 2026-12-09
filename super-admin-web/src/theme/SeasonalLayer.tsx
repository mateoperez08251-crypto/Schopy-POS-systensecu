import { useEffect, useRef } from 'react';
import './christmas.css';

/**
 * Capa estacional "Táctico Navideño" para SCHOPY // CONTROL:
 * - Tira de luces LED arqueadas multicolores a lo largo del borde superior
 * - Nieve ligera + copos cristalinos de 6 puntas en canvas (30fps, pausa si está oculta)
 * - Par de esferas de cristal 3D SVG (cian escarchado + negro-dorado con destellos)
 * - Escarcha y nieve esculpida con carámbanos en los bordes superiores de .tac-frame
 */

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  alpha: number;
  crystal: boolean;
  rot: number;
  rotSpeed: number;
}

const MAX_FLAKES = 68;
const FRAME_MS = 1000 / 30;

const PANEL_BULBS = [
  { fill: '#EF4444', core: '#FFE4E6', glow: 'rgba(239, 68, 68, 0.8)' },
  { fill: '#22D3EE', core: '#ECFEFF', glow: 'rgba(34, 211, 238, 0.85)' },
  { fill: '#22C55E', core: '#DCFCE7', glow: 'rgba(34, 197, 94, 0.8)' },
  { fill: '#FBBF24', core: '#FEF9C3', glow: 'rgba(251, 191, 36, 0.82)' },
];

function drawCrystal(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot: number, color: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(0.8, r * 0.22);
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -r);
    ctx.moveTo(0, -r * 0.56);
    ctx.lineTo(r * 0.28, -r * 0.78);
    ctx.moveTo(0, -r * 0.56);
    ctx.lineTo(-r * 0.28, -r * 0.78);
    ctx.stroke();
  }
  ctx.restore();
}

function PanelLedGarland() {
  const wirePath =
    'M0,2 Q83,16 166,4 Q250,16 333,4 Q416,16 500,4 Q583,16 666,4 Q750,16 833,4 Q916,16 1000,2';
  const total = 32;
  const bulbs = Array.from({ length: total }, (_, i) => {
    const x = 14 + i * (972 / (total - 1));
    const localT = (x % 166.6) / 166.6;
    const dip = 4 * localT * (1 - localT) * 10;
    return { x, y: 3 + dip, c: PANEL_BULBS[i % PANEL_BULBS.length] };
  });

  return (
    <div className="sa-xmas-garland" aria-hidden="true">
      <svg viewBox="0 0 1000 26" preserveAspectRatio="none" width="100%" height="26">
        <defs>
          <filter id="saBulbGlow" x="-45%" y="-45%" width="190%" height="190%">
            <feGaussianBlur stdDeviation="2.6" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <path d={wirePath} stroke="rgba(15, 23, 42, 0.92)" strokeWidth="2" fill="none" />
        <path d={wirePath} stroke="rgba(148, 163, 184, 0.35)" strokeWidth="0.7" fill="none" />
        {bulbs.map((b, idx) => (
          <g key={idx} className="sa-xmas-bulb" style={{ animationDelay: `${-(idx * 0.22)}s` }}>
            <circle cx={b.x} cy={b.y + 6.5} r="8" fill={b.c.glow} opacity="0.34" />
            <rect x={b.x - 1.6} y={b.y - 1} width="3.2" height="2.8" rx="0.6" fill="#0F172A" />
            <ellipse cx={b.x} cy={b.y + 6} rx="2.8" ry="4.4" fill={b.c.fill} filter="url(#saBulbGlow)" />
            <ellipse cx={b.x - 0.6} cy={b.y + 5.2} rx="1" ry="1.8" fill={b.c.core} />
          </g>
        ))}
      </svg>
    </div>
  );
}

function PanelBaublePair() {
  return (
    <div className="sa-xmas-bauble-pair" aria-hidden="true">
      <svg width="136" height="92" viewBox="0 0 136 92" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <radialGradient id="saFrostCyan" cx="35%" cy="30%" r="68%">
            <stop offset="0%" stopColor="#ECFEFF" stopOpacity="0.95" />
            <stop offset="35%" stopColor="#67E8F9" stopOpacity="0.72" />
            <stop offset="78%" stopColor="#0E7490" stopOpacity="0.78" />
            <stop offset="100%" stopColor="#082F49" stopOpacity="0.9" />
          </radialGradient>
          <radialGradient id="saObsidianGold" cx="34%" cy="30%" r="68%">
            <stop offset="0%" stopColor="#FEF08A" stopOpacity="0.82" />
            <stop offset="28%" stopColor="#52525B" stopOpacity="0.82" />
            <stop offset="72%" stopColor="#18181B" stopOpacity="0.94" />
            <stop offset="100%" stopColor="#09090B" stopOpacity="0.98" />
          </radialGradient>
          <linearGradient id="saMetalCap" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#64748B" />
            <stop offset="50%" stopColor="#F1F5F9" />
            <stop offset="100%" stopColor="#475569" />
          </linearGradient>
          <linearGradient id="saGoldCap" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#854D0E" />
            <stop offset="50%" stopColor="#FDE68A" />
            <stop offset="100%" stopColor="#854D0E" />
          </linearGradient>
        </defs>

        {/* Esfera izquierda: Cristal Escarchado Cian */}
        <g className="sa-bauble-left" transform="translate(8, 12) rotate(8 32 40)">
          <circle cx="32" cy="5" r="3.6" stroke="#CBD5E1" strokeWidth="1.6" fill="none" />
          <rect x="25" y="8" width="14" height="7" rx="2" fill="url(#saMetalCap)" />
          <circle cx="32" cy="40" r="27" fill="url(#saFrostCyan)" stroke="rgba(165,243,252,0.75)" strokeWidth="1.3" />
          <ellipse cx="22" cy="29" rx="8.5" ry="5" transform="rotate(-28 22 29)" fill="rgba(255,255,255,0.55)" />
          <path d="M16 56 Q32 65 48 55" stroke="rgba(186,230,253,0.45)" strokeWidth="1.8" strokeLinecap="round" />
        </g>

        {/* Esfera derecha: Obsidiana Dorada con destellos */}
        <g className="sa-bauble-right" transform="translate(64, 10) rotate(-10 32 40)">
          <circle cx="32" cy="5" r="3.6" stroke="#FDE68A" strokeWidth="1.6" fill="none" />
          <rect x="25" y="8" width="14" height="7" rx="2" fill="url(#saGoldCap)" />
          <circle cx="32" cy="40" r="26" fill="url(#saObsidianGold)" stroke="rgba(251,191,36,0.55)" strokeWidth="1.2" />
          <ellipse cx="22" cy="30" rx="7.5" ry="4.5" transform="rotate(-28 22 30)" fill="rgba(254,240,138,0.45)" />
          <circle cx="40" cy="33" r="1.4" fill="#FDE68A" opacity="0.85" />
          <circle cx="36" cy="48" r="1.1" fill="#FBBF24" opacity="0.7" />
          <circle cx="24" cy="46" r="1.3" fill="#FEF08A" opacity="0.65" />
          <circle cx="45" cy="43" r="0.9" fill="#FDE68A" opacity="0.75" />
          <path d="M17 55 Q32 63 47 54" stroke="rgba(251,191,36,0.35)" strokeWidth="1.6" strokeLinecap="round" />
        </g>
      </svg>
    </div>
  );
}

export default function SeasonalLayer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    document.body.classList.add('sa-xmas');
    return () => document.body.classList.remove('sa-xmas');
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let rafId: number | null = null;
    let last = 0;

    const makeFlake = (randomY: boolean, idx = 0): Flake => {
      const crystal = idx % 7 === 0;
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -8,
        r: crystal ? 3.2 + Math.random() * 3.2 : 0.9 + Math.random() * 2.0,
        vy: crystal ? 12 + Math.random() * 16 : 15 + Math.random() * 26,
        vx: -4 + Math.random() * 8,
        phase: Math.random() * Math.PI * 2,
        alpha: crystal ? 0.36 + Math.random() * 0.34 : 0.35 + Math.random() * 0.5,
        crystal,
        rot: Math.random() * Math.PI,
        rotSpeed: (Math.random() - 0.5) * 0.7,
      };
    };

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const target = Math.min(MAX_FLAKES, Math.round((width * height) / 22000));
      if (flakes.length > target) flakes = flakes.slice(0, target);
      while (flakes.length < target) flakes.push(makeFlake(true, flakes.length));
    };

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const light = document.body.classList.contains('light-mode');
      const rgb = light ? '92, 130, 170' : '226, 242, 255';
      for (const f of flakes) {
        const color = `rgba(${rgb}, ${light ? f.alpha * 0.75 : f.alpha})`;
        if (f.crystal) {
          drawCrystal(ctx, f.x, f.y, f.r, f.rot, color);
        } else {
          ctx.beginPath();
          ctx.fillStyle = color;
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    const update = (dt: number) => {
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.phase += dt * 1.2;
        f.y += f.vy * dt;
        f.x += (f.vx + Math.sin(f.phase) * 6) * dt;
        if (f.crystal) f.rot += f.rotSpeed * dt;
        if (f.y > height + 8 || f.x < -12 || f.x > width + 12) {
          Object.assign(f, makeFlake(false, i));
        }
      }
    };

    const tick = (t: number) => {
      rafId = requestAnimationFrame(tick);
      if (t - last < FRAME_MS) return;
      const dt = last === 0 ? FRAME_MS / 1000 : Math.min((t - last) / 1000, 0.1);
      last = t;
      update(dt);
      draw();
    };

    const stop = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
      last = 0;
    };

    const start = () => {
      stop();
      if (reducedMq.matches) {
        draw();
        return;
      }
      if (document.hidden) return;
      rafId = requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };

    const onResize = () => {
      resize();
      if (reducedMq.matches || rafId === null) draw();
    };

    resize();
    start();

    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    reducedMq.addEventListener?.('change', start);

    const classObserver = new MutationObserver(() => {
      if (rafId === null) draw();
    });
    classObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    return () => {
      stop();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMq.removeEventListener?.('change', start);
      classObserver.disconnect();
    };
  }, []);

  return (
    <>
      <PanelLedGarland />
      <canvas ref={canvasRef} className="sa-xmas-snow" aria-hidden="true" />
      <PanelBaublePair />
    </>
  );
}
