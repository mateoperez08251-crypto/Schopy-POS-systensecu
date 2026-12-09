import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, X, Sparkles } from 'lucide-react';
import { useVoiceAssistant } from '../../context/VoiceAssistantContext';

interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

const InteractiveGuideOverlay: React.FC = () => {
  const ctx = useVoiceAssistant();
  const location = useLocation();
  const navigate = useNavigate();
  const [targetRect, setTargetRect] = useState<RectBox | null>(null);

  const activeGuide = ctx?.activeGuide || null;
  const stepIndex = ctx?.guideStepIndex || 0;
  const currentStep = activeGuide ? activeGuide.steps[stepIndex] : null;

  const measureTarget = useCallback(() => {
    if (!currentStep) {
      setTargetRect(null);
      return;
    }
    const el = document.querySelector(`[data-guide="${currentStep.targetGuideId}"]`) as HTMLElement | null;
    if (!el) {
      setTargetRect(null);
      return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const r = el.getBoundingClientRect();
    setTargetRect({
      top: r.top,
      left: r.left,
      width: r.width,
      height: r.height,
    });
  }, [currentStep]);

  // Navegar automáticamente si el paso exige otra ruta
  useEffect(() => {
    if (!currentStep) return;
    if (currentStep.route && location.pathname !== currentStep.route) {
      navigate(currentStep.route);
    }
  }, [currentStep, location.pathname, navigate]);

  // Medir posición en vivo al cambiar ruta, redimensionar o hacer scroll
  useEffect(() => {
    if (!currentStep) {
      setTargetRect(null);
      return;
    }
    const timer = setTimeout(measureTarget, 120);
    const interval = setInterval(measureTarget, 500);
    window.addEventListener('resize', measureTarget);
    window.addEventListener('scroll', measureTarget, true);

    return () => {
      clearTimeout(timer);
      clearInterval(interval);
      window.removeEventListener('resize', measureTarget);
      window.removeEventListener('scroll', measureTarget, true);
    };
  }, [currentStep, location.pathname, measureTarget]);

  // Avanzar automáticamente cuando el cliente hace clic en un botón señalado (y enfocar si es un input)
  useEffect(() => {
    if (!currentStep || !ctx) return;
    const el = document.querySelector(`[data-guide="${currentStep.targetGuideId}"]`) as HTMLElement | null;
    if (!el) return;

    const isField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
    if (isField) {
      el.focus();
      const onFieldKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          setTimeout(() => ctx.advanceGuide(), 120);
        }
      };
      el.addEventListener('keydown', onFieldKeyDown);
      return () => el.removeEventListener('keydown', onFieldKeyDown);
    }

    const onTargetInteract = () => {
      setTimeout(() => {
        ctx.advanceGuide();
      }, 140);
    };

    el.addEventListener('click', onTargetInteract);
    return () => el.removeEventListener('click', onTargetInteract);
  }, [currentStep, ctx, targetRect?.top]);

  // Atajos Enter (avanzar / ejecutar clic en el objetivo) y Escape (cerrar guía)
  useEffect(() => {
    if (!activeGuide || !currentStep || !ctx) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        ctx.stopGuide();
      } else if (e.key === 'Enter') {
        // Si está escribiendo en un input dentro del objetivo, dejar que avance
        const el = document.querySelector(`[data-guide="${currentStep.targetGuideId}"]`) as HTMLElement | null;
        if (el && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') {
          e.preventDefault();
          e.stopPropagation();
          el.click();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeGuide, currentStep, ctx]);

  if (!activeGuide || !currentStep || !ctx) return null;

  const totalSteps = activeGuide.steps.length;
  const isLastStep = stepIndex >= totalSteps - 1;

  // Posicionar la etiqueta cerca del elemento sin salirse de la pantalla
  const pad = 6;
  const boxTop = targetRect ? Math.max(8, targetRect.top - pad) : 120;
  const boxLeft = targetRect ? Math.max(8, targetRect.left - pad) : 280;
  const boxWidth = targetRect ? targetRect.width + pad * 2 : 0;
  const boxHeight = targetRect ? targetRect.height + pad * 2 : 0;

  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;

  const placeRight = targetRect ? boxLeft + boxWidth + 360 < viewportW : true;
  const tooltipLeft = targetRect
    ? placeRight
      ? boxLeft + boxWidth + 22
      : Math.max(16, boxLeft - 340)
    : Math.max(16, viewportW / 2 - 165);
  const tooltipTop = targetRect
    ? Math.min(viewportH - 190, Math.max(16, boxTop - 4))
    : 90;

  return createPortal(
    <>
      {/* Aro luminoso pulsante alrededor del elemento real (NO bloquea clics) */}
      {targetRect && (
        <div
          className="guide-spotlight-ring"
          style={{
            position: 'fixed',
            top: `${boxTop}px`,
            left: `${boxLeft}px`,
            width: `${boxWidth}px`,
            height: `${boxHeight}px`,
            borderRadius: '12px',
            border: '3px solid var(--accent-primary)',
            pointerEvents: 'none',
            zIndex: 99980,
            transition: 'all 0.25s cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        />
      )}

      {/* Etiqueta interactiva adjunta con flecha animada */}
      <div
        className="card animate-pop"
        style={{
          position: 'fixed',
          top: `${tooltipTop}px`,
          left: `${tooltipLeft}px`,
          width: '320px',
          padding: '16px 18px',
          zIndex: 99990,
          border: '2px solid var(--accent-primary)',
          boxShadow: 'var(--shadow-lg)',
          background: 'var(--bg-card)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '0.74rem',
              fontWeight: 800,
              color: 'var(--accent-primary)',
              background: 'var(--accent-primary-light)',
              padding: '3px 9px',
              borderRadius: '999px',
            }}
          >
            <Sparkles size={13} />
            Paso {stepIndex + 1} de {totalSteps} · {activeGuide.name}
          </div>
          <button
            type="button"
            onClick={ctx.stopGuide}
            style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', display: 'flex' }}
            title="Cerrar guía (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginBottom: '12px' }}>
          {targetRect && (
            <div className="guide-arrow-bounce" style={{ color: 'var(--accent-primary)', marginTop: '2px', flexShrink: 0 }}>
              {placeRight ? <ArrowLeft size={20} /> : <ArrowRight size={20} />}
            </div>
          )}
          <div>
            <div style={{ fontSize: '0.94rem', fontWeight: 800, color: 'var(--text-primary)', marginBottom: '3px' }}>
              {currentStep.title}
            </div>
            <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.45, margin: 0 }}>
              {currentStep.instruction}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <button
            type="button"
            onClick={ctx.stopGuide}
            className="btn btn-outline"
            style={{ padding: '6px 10px', fontSize: '0.76rem' }}
          >
            Ya entendí (Esc)
          </button>
          <button
            type="button"
            onClick={() => {
              const el = document.querySelector(`[data-guide="${currentStep.targetGuideId}"]`) as HTMLElement | null;
              if (el && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA' && !isLastStep) {
                el.click();
              } else {
                ctx.advanceGuide();
              }
            }}
            className="btn btn-primary"
            style={{ padding: '6px 12px', fontSize: '0.78rem', fontWeight: 700 }}
          >
            {isLastStep ? (
              <>
                <Check size={14} /> Terminar
              </>
            ) : (
              <>
                Siguiente (Enter) <ArrowRight size={14} />
              </>
            )}
          </button>
        </div>
      </div>
    </>,
    document.body
  );
};

export default InteractiveGuideOverlay;
