import React, { useEffect, useRef } from 'react';
import './christmas.css';

/**
 * Capa decorativa navideña completa para Schopy POS:
 * - Nieve cayendo + copos cristalinos de 6 puntas en canvas liviano (30fps, pausa si está oculta)
 * - Adornos 3D SVG de vidrio (rubí, oro, cristal escarchado, esmeralda) y caja de regalo 3D en los márgenes
 * - pointer-events: none en toda la capa para no bloquear jamás un clic
 */
const MAX_FLAKES = 40;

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
    ctx.moveTo(0, -r * 0.58);
    ctx.lineTo(r * 0.26, -r * 0.78);
    ctx.moveTo(0, -r * 0.58);
    ctx.lineTo(-r * 0.26, -r * 0.78);
    ctx.stroke();
  }
  ctx.restore();
}

const GlassBaubleSvg: React.FC<{
  variant: 'ruby' | 'gold' | 'emerald' | 'frost';
  size?: number;
}> = ({ variant, size = 46 }) => {
  const palette = {
    ruby: ['#FDA4AF', '#DC2626', '#7F1D1D', '#450A0A', 'rgba(253,164,175,0.45)'],
    gold: ['#FEF08A', '#EAB308', '#A16207', '#422006', 'rgba(254,240,138,0.45)'],
    emerald: ['#86EFAC', '#16A34A', '#065F46', '#022C22', 'rgba(134,239,172,0.45)'],
    frost: ['#FFFFFF', '#BAE6FD', '#64748B', '#1E293B', 'rgba(224,242,254,0.65)'],
  }[variant];
  const gid = `posBauble-${variant}`;

  return (
    <svg width={size} height={size + 12} viewBox="0 0 56 68" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <radialGradient id={gid} cx="34%" cy="28%" r="68%">
          <stop offset="0%" stopColor={palette[0]} stopOpacity={variant === 'frost' ? '0.92' : '1'} />
          <stop offset="32%" stopColor={palette[1]} stopOpacity={variant === 'frost' ? '0.42' : '0.95'} />
          <stop offset="74%" stopColor={palette[2]} stopOpacity={variant === 'frost' ? '0.45' : '0.98'} />
          <stop offset="100%" stopColor={palette[3]} stopOpacity={variant === 'frost' ? '0.6' : '1'} />
        </radialGradient>
        <linearGradient id={`${gid}-cap`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#94A3B8" />
          <stop offset="50%" stopColor="#F8FAFC" />
          <stop offset="100%" stopColor="#64748B" />
        </linearGradient>
      </defs>
      {/* Argolla superior */}
      <circle cx="28" cy="7" r="4" stroke="#E2E8F0" strokeWidth="1.8" fill="none" />
      {/* Casquillo metálico */}
      <rect x="21" y="10" width="14" height="7" rx="2" fill={`url(#${gid}-cap)`} stroke="rgba(15,23,42,0.35)" strokeWidth="0.8" />
      {/* Esfera de cristal 3D */}
      <circle cx="28" cy="40" r="23" fill={`url(#${gid})`} stroke={palette[4]} strokeWidth="1.2" />
      {/* Reflejo especular de vidrio */}
      <ellipse cx="20" cy="31" rx="7" ry="4.5" transform="rotate(-30 20 31)" fill="rgba(255,255,255,0.52)" />
      <circle cx="17" cy="28" r="2.2" fill="rgba(255,255,255,0.8)" />
      {/* Rebote inferior suave */}
      <path d="M16 54 Q28 61 40 53" stroke="rgba(255,255,255,0.28)" strokeWidth="1.8" strokeLinecap="round" fill="none" />
    </svg>
  );
};

const HolidayGiftSvg: React.FC = () => (
  <svg width="56" height="58" viewBox="0 0 64 66" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="giftBoxLeft" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#F5E6D3" />
        <stop offset="100%" stopColor="#C8A986" />
      </linearGradient>
      <linearGradient id="giftBoxRight" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#D6B996" />
        <stop offset="100%" stopColor="#9C7B56" />
      </linearGradient>
      <linearGradient id="giftRibbon" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#FDE68A" />
        <stop offset="50%" stopColor="#D97706" />
        <stop offset="100%" stopColor="#92400E" />
      </linearGradient>
      <linearGradient id="giftEmeraldRibbon" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#34D399" />
        <stop offset="100%" stopColor="#047857" />
      </linearGradient>
    </defs>
    {/* Sombra suave */}
    <ellipse cx="32" cy="60" rx="22" ry="4" fill="rgba(0,0,0,0.32)" />
    {/* Cara izquierda */}
    <polygon points="10,27 32,37 32,59 10,49" fill="url(#giftBoxLeft)" stroke="#785A3A" strokeWidth="1" />
    {/* Cara derecha */}
    <polygon points="32,37 54,27 54,49 32,59" fill="url(#giftBoxRight)" stroke="#6B4F32" strokeWidth="1" />
    {/* Tapa superior */}
    <polygon points="8,24 32,14 56,24 32,34" fill="#FFF7ED" stroke="#A68763" strokeWidth="1" />
    {/* Cinta roja/dorada cruzada */}
    <polygon points="19,29 25,32 25,55 19,52" fill="url(#giftRibbon)" />
    <polygon points="39,32 45,29 45,52 39,55" fill="url(#giftRibbon)" />
    <polygon points="18,19.5 24,17 46,27.5 40,30" fill="url(#giftRibbon)" />
    <polygon points="40,17 46,19.5 24,30 18,27.5" fill="url(#giftEmeraldRibbon)" opacity="0.88" />
    {/* Lazo superior */}
    <path d="M32 22 C24 10 16 14 21 21 C24 24 29 23 32 22 Z" fill="url(#giftRibbon)" stroke="#92400E" strokeWidth="0.8" />
    <path d="M32 22 C40 10 48 14 43 21 C40 24 35 23 32 22 Z" fill="url(#giftRibbon)" stroke="#92400E" strokeWidth="0.8" />
    <circle cx="32" cy="22" r="3.4" fill="#FEF08A" stroke="#B45309" strokeWidth="0.8" />
  </svg>
);

const SeasonalLayer: React.FC<{ reduceMotion: boolean }> = ({ reduceMotion }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      reduceMotion || (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    let width = 0;
    let height = 0;
    // Canvas decorativo a escala 1x y 20fps: mismo efecto visual suave con mínima carga GPU/CPU
    const dpr = 1;

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const count = prefersReduced ? 30 : Math.min(MAX_FLAKES, Math.round((width * height) / 22000));
    const flakes: Flake[] = Array.from({ length: count }, (_, idx) => {
      const crystal = idx % 6 === 0;
      return {
        x: Math.random() * width,
        y: Math.random() * height,
        r: crystal ? 3.5 + Math.random() * 3.5 : 0.9 + Math.random() * 2.1,
        vy: crystal ? 0.22 + Math.random() * 0.35 : 0.3 + Math.random() * 0.62,
        vx: -0.15 + Math.random() * 0.3,
        phase: Math.random() * Math.PI * 2,
        alpha: crystal ? 0.38 + Math.random() * 0.34 : 0.32 + Math.random() * 0.48,
        crystal,
        rot: Math.random() * Math.PI,
        rotSpeed: (Math.random() - 0.5) * 0.015,
      };
    });

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const isDark = document.body.classList.contains('dark-mode');
      const rgb = isDark ? '226, 242, 255' : '100, 145, 190';
      for (const f of flakes) {
        const alpha = isDark ? f.alpha : f.alpha * 0.55;
        const color = `rgba(${rgb}, ${alpha})`;
        if (f.crystal) {
          drawCrystal(ctx, f.x, f.y, f.r, f.rot, color);
        } else {
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        }
      }
    };

    let raf = 0;
    let last = 0;
    const FRAME_MS = 1000 / 20;

    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden || ts - last < FRAME_MS) return;
      last = ts;
      for (const f of flakes) {
        f.phase += 0.012;
        f.y += f.vy;
        f.x += f.vx + Math.sin(f.phase) * 0.28;
        if (f.crystal) f.rot += f.rotSpeed;
        if (f.y > height + 8) {
          f.y = -8;
          f.x = Math.random() * width;
        }
        if (f.x > width + 8) f.x = -8;
        if (f.x < -8) f.x = width + 8;
      }
      draw();
    };

    draw();
    if (!prefersReduced) raf = requestAnimationFrame(loop);
    window.addEventListener('resize', resize);

    const observer = new MutationObserver(() => {
      if (prefersReduced) draw();
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      observer.disconnect();
    };
  }, [reduceMotion]);

  return (
    <div className="seasonal-layer" aria-hidden="true">
      <canvas ref={canvasRef} className="seasonal-snow" />

      {/* Adornos de cristal 3D flotando en márgenes externos sin tapar controles */}
      <div className="seasonal-float-item seasonal-float--tl">
        <GlassBaubleSvg variant="ruby" size={40} />
      </div>
      <div className="seasonal-float-item seasonal-float--bl">
        <GlassBaubleSvg variant="gold" size={38} />
      </div>
      <div className="seasonal-float-item seasonal-float--tr">
        <GlassBaubleSvg variant="emerald" size={42} />
      </div>
      <div className="seasonal-float-item seasonal-float--mr">
        <GlassBaubleSvg variant="frost" size={46} />
      </div>
      <div className="seasonal-float-item seasonal-float--br">
        <HolidayGiftSvg />
      </div>
    </div>
  );
};

export default SeasonalLayer;
