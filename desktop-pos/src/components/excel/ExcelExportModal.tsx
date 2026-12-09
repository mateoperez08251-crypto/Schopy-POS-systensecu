import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  FileSpreadsheet,
  BarChart3,
  Table2,
  Files,
  FileText,
  Download,
  Check,
  FolderOpen,
} from 'lucide-react';
import type { ExcelDeliveryMode, ExcelStyleMode } from '../../utils/excelExportPro';

export interface ExcelReportOption {
  id: string;
  label: string;
  description: string;
  defaultExecutive?: boolean;
}

interface ExcelExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  reports: ExcelReportOption[];
  isExporting?: boolean;
  onConfirm: (config: {
    style: ExcelStyleMode;
    delivery: ExcelDeliveryMode;
    reports: string[];
    includeBarChart: boolean;
  }) => Promise<void> | void;
}

const ExcelExportModal: React.FC<ExcelExportModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  reports,
  isExporting = false,
  onConfirm,
}) => {
  const [style, setStyle] = useState<ExcelStyleMode>('ejecutivo');
  const [delivery, setDelivery] = useState<ExcelDeliveryMode>('combined');
  const [includeBarChart, setIncludeBarChart] = useState<boolean>(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    const execDefaults = reports.filter((r) => r.defaultExecutive !== false).map((r) => r.id);
    setStyle('ejecutivo');
    setDelivery('combined');
    setIncludeBarChart(true);
    setSelectedIds(execDefaults.length > 0 ? execDefaults : reports.map((r) => r.id));
  }, [isOpen, reports]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExporting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isExporting, onClose]);

  if (!isOpen) return null;

  const handleStyleChange = (next: ExcelStyleMode) => {
    setStyle(next);
    if (next === 'completo') {
      setSelectedIds(reports.map((r) => r.id));
    } else {
      const execDefaults = reports.filter((r) => r.defaultExecutive !== false).map((r) => r.id);
      setSelectedIds(execDefaults.length > 0 ? execDefaults : reports.slice(0, 2).map((r) => r.id));
    }
  };

  const toggleReport = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSubmit = async () => {
    if (selectedIds.length === 0 || isExporting) return;
    await onConfirm({
      style,
      delivery,
      reports: selectedIds,
      includeBarChart,
    });
    onClose();
  };

  return createPortal(
    <div
      className="checkout-modal-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.65)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 99999,
        padding: '20px',
      }}
      onClick={() => !isExporting && onClose()}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '640px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 0,
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '18px 24px',
            borderBottom: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '40px',
                height: '40px',
                borderRadius: '10px',
                background: 'rgba(16, 185, 129, 0.14)',
                color: 'var(--accent-success)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <FileSpreadsheet size={22} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800 }}>{title}</h2>
              <p style={{ margin: '2px 0 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                {subtitle || 'Elige el estilo y los reportes que deseas exportar sin dibujos innecesarios'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-outline"
            onClick={onClose}
            disabled={isExporting}
            style={{ padding: '6px' }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '20px 24px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* 1. Forma del Excel */}
          <div>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '8px' }}>
              1. Formato del Excel
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <button
                type="button"
                onClick={() => handleStyleChange('ejecutivo')}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: `2px solid ${style === 'ejecutivo' ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                  background: style === 'ejecutivo' ? 'var(--accent-primary-light)' : 'var(--bg-app)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontWeight: 800, fontSize: '0.88rem', color: style === 'ejecutivo' ? 'var(--accent-primary)' : 'var(--text-primary)' }}>
                  <BarChart3 size={17} /> Excel Ejecutivo
                </div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                  Limpio y directo para gerencia: sin dibujos/pasteles, KPIs clave y 1 gráfica de barras sobria.
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleStyleChange('completo')}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: '12px',
                  border: `2px solid ${style === 'completo' ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                  background: style === 'completo' ? 'var(--accent-primary-light)' : 'var(--bg-app)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontWeight: 800, fontSize: '0.88rem', color: style === 'completo' ? 'var(--accent-primary)' : 'var(--text-primary)' }}>
                  <Table2 size={17} /> Excel Completo
                </div>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', lineHeight: 1.35 }}>
                  Todas las columnas operativas/contables, precios, márgenes, NCF, alertas y fórmulas verificadas.
                </span>
              </button>
            </div>
          </div>

          {/* 2. Selección desglosable de reportes */}
          <div>
            <div className="flex-between" style={{ marginBottom: '8px' }}>
              <label style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-secondary)' }}>
                2. Elige qué reportes incluir ({selectedIds.length} de {reports.length})
              </label>
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.length === reports.length ? [reports[0].id] : reports.map((r) => r.id)
                  )
                }
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'var(--accent-primary)',
                  fontSize: '0.76rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {selectedIds.length === reports.length ? 'Dejar solo 1' : 'Seleccionar todos'}
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {reports.map((rep) => {
                const checked = selectedIds.includes(rep.id);
                return (
                  <div
                    key={rep.id}
                    onClick={() => toggleReport(rep.id)}
                    style={{
                      padding: '10px 14px',
                      borderRadius: '10px',
                      border: `1px solid ${checked ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                      background: checked ? 'var(--accent-primary-light)' : 'var(--bg-app)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                    }}
                  >
                    <div
                      style={{
                        width: '20px',
                        height: '20px',
                        borderRadius: '6px',
                        border: `2px solid ${checked ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                        background: checked ? 'var(--accent-primary)' : 'var(--bg-card)',
                        color: '#fff',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {checked && <Check size={13} strokeWidth={3} />}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--text-primary)' }}>{rep.label}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{rep.description}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 3. Desglose de archivo y gráfica de barras */}
          <div
            style={{
              padding: '14px',
              borderRadius: '12px',
              background: 'var(--bg-app)',
              border: '1px solid var(--border-medium)',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                3. Entrega de archivos (se guardan en Documentos\SchopyPOS\Reportes_Excel)
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => setDelivery('combined')}
                  style={{
                    padding: '9px 10px',
                    borderRadius: '8px',
                    border: `1px solid ${delivery === 'combined' ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                    background: delivery === 'combined' ? 'var(--bg-card)' : 'transparent',
                    color: delivery === 'combined' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                  }}
                >
                  <FileText size={15} /> Un solo libro Excel
                </button>
                <button
                  type="button"
                  onClick={() => setDelivery('separate')}
                  style={{
                    padding: '9px 10px',
                    borderRadius: '8px',
                    border: `1px solid ${delivery === 'separate' ? 'var(--accent-primary)' : 'var(--border-medium)'}`,
                    background: delivery === 'separate' ? 'var(--bg-card)' : 'transparent',
                    color: delivery === 'separate' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    fontWeight: 700,
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                  }}
                >
                  <Files size={15} /> Desglosar en Excels aparte
                </button>
              </div>
            </div>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeBarChart}
                onChange={(e) => setIncludeBarChart(e.target.checked)}
                style={{ width: '16px', height: '16px', accentColor: 'var(--accent-primary)' }}
              />
              Incluir 1 gráfica de barras sobria en la hoja de resumen (sin dibujos ni pasteles)
            </label>
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '14px 24px',
            borderTop: '1px solid var(--border-medium)',
            background: 'var(--bg-app)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
            <FolderOpen size={14} /> Visible en Explorador al finalizar
          </span>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button type="button" className="btn btn-outline" onClick={onClose} disabled={isExporting}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={selectedIds.length === 0 || isExporting}
              onClick={() => void handleSubmit()}
              style={{ fontWeight: 700, padding: '10px 18px' }}
            >
              <Download size={16} />{' '}
              {isExporting
                ? 'Generando...'
                : delivery === 'separate' && selectedIds.length > 1
                ? `Exportar ${selectedIds.length} Excels`
                : 'Exportar Excel'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default ExcelExportModal;

