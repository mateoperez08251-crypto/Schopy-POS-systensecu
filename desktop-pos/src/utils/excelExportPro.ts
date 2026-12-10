import ExcelJS from 'exceljs';
import { saveExportedFileToDisk } from '../services/diskStorage';

// ============================================================================
// Schopy POS — Motor de Exportación Excel Modular (v3.0)
// - Cálculos verificados al centavo (descuentos, ITBIS separado, sin sumar devueltas)
// - Estilo Ejecutivo limpio (sin dibujos/pasteles, solo 1 gráfica de barras sobria)
// - Estilo Completo (detalle operativo/contable con todas las columnas y fórmulas)
// - Desglosable: permite elegir reportes y exportarlos en archivos separados o combinados
// - Guardado físico directo en Documentos\SchopyPOS\Reportes_Excel\
// ============================================================================

export type ExcelStyleMode = 'simple' | 'ejecutivo' | 'completo';
export type ExcelDeliveryMode = 'combined' | 'separate';

export type InventoryReportId = 'inv_resumen' | 'inv_detalle' | 'inv_alertas' | 'inv_compras';
export type DashboardReportId = 'dash_resumen' | 'dash_financiero' | 'dash_productos_pagos';
export type SalesReportId = 'sales_resumen' | 'sales_detalle';

export type AnyExcelReportId = InventoryReportId | DashboardReportId | SalesReportId;

export interface ExcelExportCompanyMeta {
  companyName?: string;
  taxId?: string;
  currency?: string;
  generatedBy?: string;
  logoUrl?: string;
}

export interface ExcelExportOptions<TReport extends string = AnyExcelReportId> {
  style?: ExcelStyleMode;
  delivery?: ExcelDeliveryMode;
  reports?: TReport[];
  includeBarChart?: boolean;
}

export interface ExcelExportFileResult {
  fileName: string;
  savedPath: string | null;
  viaDisk: boolean;
}

export interface ExcelBatchExportResult {
  fileName: string;
  savedPath: string | null;
  files: ExcelExportFileResult[];
  count: number;
}

// ---------------------------------------------------------------------------
// Paleta corporativa sobria y helpers
// ---------------------------------------------------------------------------
const FONT = 'Calibri';
const CANVAS_FONT = '"Segoe UI", Calibri, Arial, sans-serif';

const C = {
  navy: 'FF0F172A',
  navy2: 'FF1E293B',
  slate700: 'FF334155',
  slate600: 'FF475569',
  slate500: 'FF64748B',
  slate400: 'FF94A3B8',
  slate300: 'FFCBD5E1',
  slate200: 'FFE2E8F0',
  slate100: 'FFF1F5F9',
  slate50: 'FFF8FAFC',
  white: 'FFFFFFFF',
  accent: 'FF059669',
  accentDark: 'FF047857',
  accentLight: 'FFD1FAE5',
  red: 'FFDC2626',
  redLight: 'FFFEE2E2',
  amber: 'FFB45309',
  amberLight: 'FFFEF3C7',
} as const;

const HEX = {
  navy: '#0F172A',
  navy2: '#1E293B',
  slate600: '#475569',
  slate500: '#64748B',
  slate400: '#94A3B8',
  slate300: '#CBD5E1',
  slate200: '#E2E8F0',
  accent: '#059669',
  amber: '#D97706',
  red: '#DC2626',
} as const;

const round2 = (n: number) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
const solid = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const font = (size: number, color: string = C.navy, extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({
  name: FONT,
  size,
  color: { argb: color },
  ...extra,
});
const thin = (argb: string = C.slate200): Partial<ExcelJS.Border> => ({ style: 'thin', color: { argb } });
const THIN_BORDER: Partial<ExcelJS.Borders> = { top: thin(), left: thin(), bottom: thin(), right: thin() };

/**
 * Toda fórmula lleva obligatoriamente su valor precalculado `result`
 * para garantizar 0 errores visuales en Excel, LibreOffice o vista protegida.
 */
const fx = (formula: string, result: number | string): ExcelJS.CellFormulaValue =>
  ({ formula, result }) as ExcelJS.CellFormulaValue;

function currencyFmt(currency = '$'): string {
  const safe = currency.replace(/"/g, '');
  return `"${safe}"#,##0.00;[Red]-"${safe}"#,##0.00`;
}

function formatMoneyText(val: number, currency = '$'): string {
  const v = Number(val) || 0;
  return `${v < 0 ? '-' : ''}${currency}${Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function compactMoney(val: number, currency = '$'): string {
  const v = Number(val) || 0;
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 1_000_000) return `${sign}${currency}${(a / 1_000_000).toFixed(1)}M`;
  if (a >= 1_000) return `${sign}${currency}${(a / 1_000).toFixed(1)}k`;
  return `${sign}${currency}${a.toFixed(0)}`;
}

const pctText = (x: number, digits = 1) => `${((Number(x) || 0) * 100).toFixed(digits)}%`;
const intText = (n: number) => Math.round(Number(n) || 0).toLocaleString('en-US');

function colLetter(n: number): string {
  let s = '';
  let x = n;
  while (x > 0) {
    const m = (x - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function localDateTag(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function parseMoney(v: unknown): number {
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  const cleaned = String(v ?? '0').replace(/[^0-9.-]/g, '');
  return parseFloat(cleaned) || 0;
}

function truncate(s: string, max: number): string {
  const str = String(s ?? '');
  return str.length > max ? `${str.slice(0, Math.max(1, max - 1))}…` : str;
}

function createWorkbook(): ExcelJS.Workbook {
  const ctor =
    (ExcelJS as any)?.Workbook ||
    (ExcelJS as any)?.default?.Workbook ||
    (globalThis as any)?.ExcelJS?.Workbook;
  if (!ctor) throw new Error('No se pudo inicializar el motor ExcelJS');
  const wb: ExcelJS.Workbook = new ctor();
  wb.creator = 'Schopy POS';
  wb.lastModifiedBy = 'Schopy POS';
  wb.created = new Date();
  wb.modified = new Date();
  try {
    wb.calcProperties = { ...(wb.calcProperties || {}), fullCalcOnLoad: true };
  } catch {
    /* noop */
  }
  return wb;
}

async function persistWorkbook(wb: ExcelJS.Workbook, fileName: string): Promise<ExcelExportFileResult> {
  const buffer = await wb.xlsx.writeBuffer();
  const saved = await saveExportedFileToDisk(
    'Reportes_Excel',
    fileName,
    buffer as ArrayBuffer,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  return { fileName, savedPath: saved.savedPath, viaDisk: saved.viaDisk };
}

interface ReportCtx {
  company: string;
  taxId: string;
  currency: string;
  curFmt: string;
  generatedBy: string;
  now: Date;
  nowStr: string;
  dateTag: string;
  reportTitle: string;
}

function makeCtx(meta: ExcelExportCompanyMeta, reportTitle: string): ReportCtx {
  const now = new Date();
  const currency = meta.currency || '$';
  return {
    company: (meta.companyName || 'Schopy POS').trim() || 'Schopy POS',
    taxId: (meta.taxId || '').trim(),
    currency,
    curFmt: currencyFmt(currency),
    generatedBy: (meta.generatedBy || '').trim() || 'Sistema Schopy POS',
    now,
    nowStr: now.toLocaleString('es-DO'),
    dateTag: localDateTag(now),
    reportTitle,
  };
}

const escHF = (s: string) => s.replace(/&/g, '&&');

function addReportSheet(
  wb: ExcelJS.Workbook,
  ctx: ReportCtx,
  name: string,
  opts: { freezeRow?: number; freezeCol?: number; tabColor?: string } = {}
): ExcelJS.Worksheet {
  const view: Partial<ExcelJS.WorksheetView> =
    opts.freezeRow || opts.freezeCol
      ? ({
          state: 'frozen',
          xSplit: opts.freezeCol || 0,
          ySplit: opts.freezeRow || 0,
          showGridLines: true,
        } as Partial<ExcelJS.WorksheetView>)
      : ({ showGridLines: true } as Partial<ExcelJS.WorksheetView>);

  const companyHF = /^\d/.test(ctx.company) ? ` ${ctx.company}` : ctx.company;
  return wb.addWorksheet(name.slice(0, 31), {
    views: [view],
    properties: { tabColor: { argb: opts.tabColor || C.navy } } as Partial<ExcelJS.WorksheetProperties>,
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      horizontalCentered: true,
      margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.55, header: 0.25, footer: 0.25 },
    },
    headerFooter: {
      oddHeader: `&L&"Calibri,Bold"&10${escHF(companyHF)}&R&"Calibri,Regular"&9${escHF(ctx.reportTitle)}`,
      oddFooter: `&L&"Calibri,Regular"&8Generado: ${escHF(ctx.nowStr)}&C&"Calibri,Regular"&8Página &P de &N&R&"Calibri,Regular"&8Schopy POS`,
    },
  });
}

/**
 * Hoja 100% plana sin colores, sin banners, sin cuadros ni gráficos:
 * Fila 1 = encabezados en texto negro negrita; Fila 2 en adelante = todos los datos completos.
 */
function addPlainSheet(wb: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  return wb.addWorksheet(name.slice(0, 31), {
    views: [{ state: 'frozen', ySplit: 1, showGridLines: true } as Partial<ExcelJS.WorksheetView>],
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
    },
  });
}

function writePlainTable<T>(
  ws: ExcelJS.Worksheet,
  ctx: ReportCtx,
  cols: TableCol[],
  items: T[],
  build: (item: T, r: number, idx: number) => ExcelJS.CellValue[],
  opts: {
    totals?: (first: number, last: number) => ExcelJS.CellValue[];
    extraTotalRows?: Array<(first: number, last: number) => ExcelJS.CellValue[]>;
    maxColWidth?: number;
  } = {}
) {
  const BLACK = 'FF000000';
  const hdr = ws.getRow(1);
  hdr.height = 22;
  cols.forEach((c, i) => {
    const cell = hdr.getCell(i + 1);
    cell.value = c.header;
    cell.font = { name: FONT, size: 10.5, bold: true, color: { argb: BLACK } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = { bottom: { style: 'thin', color: { argb: BLACK } } };
  });

  const firstRow = 2;
  items.forEach((item, idx) => {
    const r = firstRow + idx;
    const row = ws.getRow(r);
    row.height = 19;
    const vals = build(item, r, idx);
    vals.forEach((v, i) => {
      const cell = row.getCell(i + 1);
      cell.value = v;
      cell.font = { name: FONT, size: 10, color: { argb: BLACK } };
      applyFmt(cell, cols[i]?.fmt, ctx);
    });
  });

  const lastRow = firstRow + items.length - 1;
  if (items.length > 0) {
    ws.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: lastRow, column: cols.length },
    };
  }

  let nextRow = items.length > 0 ? lastRow + 1 : 2;
  if (items.length > 0 && opts.totals) {
    const tr = ws.getRow(nextRow);
    tr.height = 21;
    opts.totals(firstRow, lastRow).forEach((v, i) => {
      const cell = tr.getCell(i + 1);
      cell.value = v;
      cell.font = { name: FONT, size: 10, bold: true, color: { argb: BLACK } };
      applyFmt(cell, cols[i]?.fmt, ctx);
      cell.border = { top: { style: 'thin', color: { argb: BLACK } } };
    });
    nextRow += 1;
  }

  if (items.length > 0 && opts.extraTotalRows) {
    for (const rowFn of opts.extraTotalRows) {
      const er = ws.getRow(nextRow);
      er.height = 20;
      rowFn(firstRow, lastRow).forEach((v, i) => {
        const cell = er.getCell(i + 1);
        cell.value = v;
        cell.font = { name: FONT, size: 10, bold: true, color: { argb: BLACK } };
        applyFmt(cell, cols[i]?.fmt, ctx);
      });
      nextRow += 1;
    }
  }

  ws.pageSetup.printTitlesRow = '1:1';
  autoFitColumns(ws, { min: 10, max: opts.maxColWidth || 44 });
}

function writeBanner(ws: ExcelJS.Worksheet, ctx: ReportCtx, lastCol: number, title: string, subtitle: string) {
  const L = colLetter(Math.max(lastCol, 2));
  ws.mergeCells(`A1:${L}1`);
  const c1 = ws.getCell('A1');
  c1.value = `${ctx.company.toUpperCase()}  ·  ${title}`;
  c1.fill = solid(C.navy);
  c1.font = font(14, C.white, { bold: true });
  c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  ws.mergeCells(`A2:${L}2`);
  const c2 = ws.getCell('A2');
  c2.value = subtitle;
  c2.fill = solid(C.navy2);
  c2.font = font(9.5, C.slate300);
  c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 19;

  const r3 = ws.getRow(3);
  r3.height = 3;
  for (let c = 1; c <= Math.max(lastCol, 2); c++) r3.getCell(c).fill = solid(C.accent);
}

function writeSectionTitle(ws: ExcelJS.Worksheet, row: number, c1: number, c2: number, text: string) {
  if (c2 > c1) ws.mergeCells(row, c1, row, c2);
  const cell = ws.getCell(row, c1);
  cell.value = text.toUpperCase();
  cell.font = font(10.5, C.navy, { bold: true });
  cell.alignment = { vertical: 'bottom', horizontal: 'left' };
  for (let c = c1; c <= c2; c++) {
    ws.getCell(row, c).border = { bottom: { style: 'medium', color: { argb: C.accent } } };
  }
  ws.getRow(row).height = 21;
}

function writeKpiCard(
  ws: ExcelJS.Worksheet,
  c1: number,
  c2: number,
  row: number,
  label: string,
  value: ExcelJS.CellValue,
  numFmt?: string,
  caption?: string
) {
  for (let r = row; r <= row + 2; r++) {
    if (c2 > c1) ws.mergeCells(r, c1, r, c2);
  }
  ws.getRow(row).height = 17;
  ws.getRow(row + 1).height = 27;
  ws.getRow(row + 2).height = 16;

  const lbl = ws.getCell(row, c1);
  lbl.value = label.toUpperCase();
  lbl.font = font(8.5, C.slate500, { bold: true });
  lbl.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  const val = ws.getCell(row + 1, c1);
  val.value = value ?? '—';
  val.font = font(15, C.navy, { bold: true });
  val.alignment = { vertical: 'middle', horizontal: 'left', indent: 1, shrinkToFit: true };
  if (numFmt) val.numFmt = numFmt;

  const cap = ws.getCell(row + 2, c1);
  cap.value = caption || '';
  cap.font = font(8.5, C.slate500);
  cap.alignment = { vertical: 'top', horizontal: 'left', indent: 1, shrinkToFit: true };

  for (let r = row; r <= row + 2; r++) {
    for (let c = c1; c <= c2; c++) {
      const cell = ws.getCell(r, c);
      cell.fill = solid(r === row ? C.slate50 : C.white);
      cell.border = {
        top: r === row ? { style: 'medium', color: { argb: C.accent } } : undefined,
        bottom: r === row + 2 ? thin(C.slate300) : undefined,
        left: c === c1 ? thin(C.slate300) : undefined,
        right: c === c2 ? thin(C.slate300) : undefined,
      };
    }
  }
}

type ColFmt = 'text' | 'int' | 'money' | 'pct' | 'center' | 'dec' | 'date';
interface TableCol {
  header: string;
  fmt?: ColFmt;
}

interface TableResult {
  headerRow: number;
  firstRow: number;
  lastRow: number;
  totalRow: number | null;
  endRow: number;
  hasData: boolean;
  dataRef: (i: number) => string;
  col: (i: number) => string;
}

function applyFmt(cell: ExcelJS.Cell, fmt: ColFmt | undefined, ctx: ReportCtx) {
  switch (fmt) {
    case 'money':
      cell.numFmt = ctx.curFmt;
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
      break;
    case 'int':
      cell.numFmt = '#,##0';
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      break;
    case 'dec':
      cell.numFmt = '#,##0.00';
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
      break;
    case 'pct':
      cell.numFmt = '0.0%';
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
      break;
    case 'date':
      cell.numFmt = 'dd/mm/yyyy';
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      break;
    case 'center':
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      break;
    default:
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
  }
}

function writeTable<T>(
  ws: ExcelJS.Worksheet,
  ctx: ReportCtx,
  startRow: number,
  cols: TableCol[],
  items: T[],
  build: (item: T, r: number, idx: number) => ExcelJS.CellValue[],
  opts: {
    startCol?: number;
    title?: string;
    emptyText?: string;
    totals?: (first: number, last: number) => ExcelJS.CellValue[];
    extraTotalRows?: Array<(first: number, last: number) => ExcelJS.CellValue[]>;
    autoFilter?: boolean;
  } = {}
): TableResult {
  const sc = opts.startCol || 1;
  const ec = sc + cols.length - 1;
  let row = startRow;
  if (opts.title) {
    writeSectionTitle(ws, row, sc, ec, opts.title);
    row += 1;
  }
  const headerRow = row;
  const hdr = ws.getRow(headerRow);
  hdr.height = 24;
  cols.forEach((c, i) => {
    const cell = hdr.getCell(sc + i);
    cell.value = c.header;
    cell.fill = solid(C.navy);
    cell.font = font(9.5, C.white, { bold: true });
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = { top: thin(C.navy), bottom: thin(C.navy), left: thin(C.slate600), right: thin(C.slate600) };
  });

  const firstRow = headerRow + 1;
  const col = (i: number) => colLetter(sc + i);

  if (items.length === 0) {
    ws.mergeCells(firstRow, sc, firstRow, ec);
    const cell = ws.getCell(firstRow, sc);
    cell.value = opts.emptyText || 'Sin datos disponibles para este reporte';
    cell.font = font(9.5, C.slate500, { italic: true });
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.fill = solid(C.slate50);
    cell.border = THIN_BORDER;
    ws.getRow(firstRow).height = 22;
    return {
      headerRow,
      firstRow,
      lastRow: headerRow,
      totalRow: null,
      endRow: firstRow,
      hasData: false,
      dataRef: (i) => `${col(i)}${firstRow}:${col(i)}${firstRow}`,
      col,
    };
  }

  items.forEach((item, idx) => {
    const r = firstRow + idx;
    const values = build(item, r, idx);
    const rowObj = ws.getRow(r);
    rowObj.height = 19;
    cols.forEach((c, i) => {
      const cell = rowObj.getCell(sc + i);
      const v = values[i];
      cell.value = v === undefined ? null : v;
      cell.font = font(9.5, C.slate700);
      cell.border = { bottom: thin(C.slate200), left: thin(C.slate200), right: thin(C.slate200) };
      if (idx % 2 === 1) cell.fill = solid(C.slate50);
      applyFmt(cell, c.fmt, ctx);
    });
  });

  const lastRow = firstRow + items.length - 1;
  let totalRow: number | null = null;
  let endRow = lastRow;

  if (opts.totals) {
    totalRow = lastRow + 1;
    endRow = totalRow;
    const values = opts.totals(firstRow, lastRow);
    const rowObj = ws.getRow(totalRow);
    rowObj.height = 22;
    cols.forEach((c, i) => {
      const cell = rowObj.getCell(sc + i);
      const v = values[i];
      cell.value = v === undefined ? null : v;
      cell.fill = solid(C.slate100);
      cell.font = font(9.5, C.navy, { bold: true });
      cell.border = { top: { style: 'medium', color: { argb: C.navy } }, bottom: thin(C.slate300) };
      applyFmt(cell, c.fmt, ctx);
    });
  }

  if (opts.extraTotalRows && opts.extraTotalRows.length > 0) {
    opts.extraTotalRows.forEach((builder) => {
      endRow += 1;
      const values = builder(firstRow, lastRow);
      const rowObj = ws.getRow(endRow);
      rowObj.height = 20;
      cols.forEach((c, i) => {
        const cell = rowObj.getCell(sc + i);
        const v = values[i];
        cell.value = v === undefined ? null : v;
        cell.fill = solid(C.slate50);
        cell.font = font(9, C.slate600, { bold: true });
        cell.border = { bottom: thin(C.slate200) };
        applyFmt(cell, c.fmt, ctx);
      });
    });
  }

  if (opts.autoFilter) {
    ws.autoFilter = { from: { row: headerRow, column: sc }, to: { row: lastRow, column: ec } };
  }

  return {
    headerRow,
    firstRow,
    lastRow,
    totalRow,
    endRow,
    hasData: true,
    dataRef: (i) => `${col(i)}${firstRow}:${col(i)}${lastRow}`,
    col,
  };
}

function cellTextLength(cell: ExcelJS.Cell): number {
  const v = cell.value as any;
  if (v === null || v === undefined || v === '') return 0;
  const fmt = String(cell.numFmt || '');
  const numLen = (n: number) => {
    if (fmt.includes('%')) return (n * 100).toFixed(1).length + 1;
    const dec = fmt.includes('0.00') ? 2 : fmt.includes('0.0') ? 1 : 0;
    const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    const cur = /"([^"]*)"/.exec(fmt);
    return s.length + (n < 0 ? 1 : 0) + (cur ? cur[1].length : 0);
  };
  if (typeof v === 'number') return numLen(v);
  if (v instanceof Date) return 10;
  if (typeof v === 'object') {
    if ('formula' in v) {
      const res = v.result;
      if (typeof res === 'number') return numLen(res);
      if (res !== undefined && res !== null) return String(res).length;
      return 12;
    }
    return 10;
  }
  return String(v).split('\n').reduce((m, l) => Math.max(m, l.length), 0);
}

function autoFitColumns(ws: ExcelJS.Worksheet, opts: { min?: number; max?: number; fromRow?: number } = {}) {
  const min = opts.min ?? 10;
  const max = opts.max ?? 44;
  const from = opts.fromRow ?? 4;
  const count = ws.columnCount;
  for (let c = 1; c <= count; c++) {
    const column = ws.getColumn(c);
    let best = 0;
    column.eachCell({ includeEmpty: false }, (cell, rowNumber) => {
      if (rowNumber < from || cell.isMerged) return;
      const factor = cell.font?.bold ? 1.12 : 1;
      const len = cellTextLength(cell) * factor;
      if (len > best) best = len;
    });
    column.width = Math.min(max, Math.max(min, Math.ceil(best * 1.06 + 3)));
  }
}

// ---------------------------------------------------------------------------
// ÚNICA Gráfica Ejecutiva Sobria: Gráfica de Barras limpia (sin dibujos/pasteles)
// ---------------------------------------------------------------------------
interface BarSeries {
  name: string;
  color: string;
  values: number[];
}

function renderCleanBarChartBase64(options: {
  title: string;
  subtitle: string;
  categories: string[];
  series: BarSeries[];
  valueFormatter: (v: number) => string;
  orientation: 'vertical' | 'horizontal';
  width?: number;
  height?: number;
}): string | null {
  if (typeof document === 'undefined' || options.categories.length === 0) return null;
  const W = options.width || 1280;
  const H = options.height || 500;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = HEX.slate300;
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, W - 2, H - 2);

  // Encabezado sobrio
  ctx.fillStyle = HEX.navy;
  ctx.fillRect(0, 0, W, 64);
  ctx.fillStyle = HEX.accent;
  ctx.fillRect(0, 64, W, 3);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold 22px ${CANVAS_FONT}`;
  ctx.fillText(options.title, 26, 26);
  ctx.fillStyle = HEX.slate300;
  ctx.font = `500 14px ${CANVAS_FONT}`;
  ctx.fillText(options.subtitle, 26, 48);

  // Leyenda en encabezado derecho
  let lx = W - 26;
  ctx.font = `600 14px ${CANVAS_FONT}`;
  for (let i = options.series.length - 1; i >= 0; i--) {
    const s = options.series[i];
    const tw = ctx.measureText(s.name).width;
    lx -= tw;
    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'left';
    ctx.fillText(s.name, lx, 34);
    lx -= 20;
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, 27, 13, 13);
    lx -= 18;
  }

  const allVals = options.series.flatMap((s) => s.values.map((v) => Math.max(0, Number(v) || 0)));
  const maxVal = Math.max(1, ...allVals);

  if (options.orientation === 'horizontal') {
    const padL = 220;
    const padR = 120;
    const padT = 88;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = options.categories.length;
    const slotH = plotH / n;
    const barH = Math.min(22, Math.max(8, (slotH * 0.72) / options.series.length));

    // Líneas verticales sutiles
    for (let t = 0; t <= 4; t++) {
      const gx = padL + (plotW * t) / 4;
      ctx.strokeStyle = HEX.slate200;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, H - padB);
      ctx.stroke();
      ctx.fillStyle = HEX.slate500;
      ctx.font = `500 12px ${CANVAS_FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText(options.valueFormatter((maxVal * t) / 4), gx, H - 14);
    }

    options.categories.forEach((cat, idx) => {
      const cy = padT + idx * slotH + slotH / 2;
      ctx.fillStyle = HEX.navy;
      ctx.font = `600 14px ${CANVAS_FONT}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(truncate(cat, 24), padL - 14, cy);

      const groupH = barH * options.series.length + (options.series.length - 1) * 3;
      options.series.forEach((s, si) => {
        const val = Math.max(0, Number(s.values[idx]) || 0);
        const bw = Math.max(2, (val / maxVal) * plotW);
        const by = cy - groupH / 2 + si * (barH + 3);
        ctx.fillStyle = s.color;
        ctx.fillRect(padL, by, bw, barH);
        ctx.fillStyle = HEX.slate600;
        ctx.font = `600 12px ${CANVAS_FONT}`;
        ctx.textAlign = 'left';
        ctx.fillText(options.valueFormatter(val), padL + bw + 8, by + barH / 2);
      });
    });
  } else {
    const padL = 96;
    const padR = 28;
    const padT = 92;
    const padB = 64;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = options.categories.length;
    const slotW = plotW / n;
    const barW = Math.min(34, Math.max(10, (slotW * 0.72) / options.series.length));

    for (let t = 0; t <= 4; t++) {
      const gy = padT + plotH - (plotH * t) / 4;
      ctx.strokeStyle = HEX.slate200;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(W - padR, gy);
      ctx.stroke();
      ctx.fillStyle = HEX.slate500;
      ctx.font = `500 12px ${CANVAS_FONT}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(options.valueFormatter((maxVal * t) / 4), padL - 10, gy);
    }

    options.categories.forEach((cat, idx) => {
      const cx = padL + idx * slotW + slotW / 2;
      const groupW = barW * options.series.length + (options.series.length - 1) * 4;
      options.series.forEach((s, si) => {
        const val = Math.max(0, Number(s.values[idx]) || 0);
        const bh = Math.max(2, (val / maxVal) * plotH);
        const bx = cx - groupW / 2 + si * (barW + 4);
        const by = padT + plotH - bh;
        ctx.fillStyle = s.color;
        ctx.fillRect(bx, by, barW, bh);
      });
      ctx.fillStyle = HEX.navy;
      ctx.font = `600 13px ${CANVAS_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(truncate(cat, 12), cx, padT + plotH + 12);
    });
  }

  return canvas.toDataURL('image/png');
}

function placeBarChart(wb: ExcelJS.Workbook, ws: ExcelJS.Worksheet, base64: string | null, col: number, row: number, width: number, height: number) {
  if (!base64) return;
  try {
    const imgId = wb.addImage({ base64, extension: 'png' });
    ws.addImage(imgId, { tl: { col, row } as any, ext: { width, height } });
  } catch {
    /* noop */
  }
}

// ============================================================================
// 1. EXPORTAR INVENTARIO (MODULAR: EJECUTIVO / COMPLETO · SEPARADO / COMBINADO)
// ============================================================================
type StockStatus = 'AGOTADO' | 'STOCK BAJO' | 'ÓPTIMO';

interface InvRow {
  code: string;
  ref: string;
  name: string;
  category: string;
  supplier: string;
  location: string;
  stock: number;
  minStock: number;
  cost: number;
  price: number;
  priceFrequent: number;
  priceWholesale: number;
  costVal: number;
  saleVal: number;
  profitVal: number;
  marginPct: number;
  status: StockStatus;
  exp: Date | null;
  expired: boolean;
  expiring: boolean;
  daysToExp: number | null;
  suggested: number;
}

function prepareInventoryModel(inventory: any[]) {
  const list: any[] = Array.isArray(inventory) ? inventory : [];
  const now = new Date();
  const DAY = 86_400_000;

  // Siempre orden alfabético A-Z para consistencia con la vista de inventario
  const rows: InvRow[] = list
    .map((p) => {
      const stock = Math.max(0, Number(p?.stock) || 0);
      const rawMin = p?.minStock;
      const minStock =
        rawMin === '' || rawMin === null || rawMin === undefined
          ? 1
          : Math.max(0, Number(rawMin) || 0);
      const cost = Math.max(0, Number(p?.costPrice) || 0);
      const price = Math.max(0, Number(p?.price) || 0);
      const costVal = round2(stock * cost);
      const saleVal = round2(stock * price);
      const profitVal = round2(saleVal - costVal);
      const marginPct = saleVal > 0 ? profitVal / saleVal : 0;

      const expRaw = p?.expirationDate ? new Date(p.expirationDate) : null;
      const exp = expRaw && !isNaN(expRaw.getTime()) ? expRaw : null;
      const daysToExp = exp ? Math.ceil((exp.getTime() - now.getTime()) / DAY) : null;
      // Solo es STOCK BAJO si está estrictamente por debajo de su mínimo configurado
      const status: StockStatus =
        stock <= 0 ? 'AGOTADO' : minStock > 0 && stock < minStock ? 'STOCK BAJO' : 'ÓPTIMO';

      // Cantidad exacta a reponer para recuperar el stock mínimo (sin multiplicar x2 ni forzar mínimos artificiales de 5/10)
      const suggested =
        status === 'AGOTADO'
          ? Math.max(minStock, 1)
          : status === 'STOCK BAJO'
          ? Math.max(1, round2(minStock - stock))
          : 0;

      return {
        code: String(p?.code ?? ''),
        ref: String(p?.referenceCode ?? ''),
        name: String(p?.name ?? 'Sin nombre'),
        category: String(p?.category || 'General').trim() || 'General',
        supplier: String(p?.supplier || '').trim(),
        location: String(p?.location ?? ''),
        stock,
        minStock,
        cost,
        price,
        priceFrequent: Math.max(0, Number(p?.priceFrequent) || 0),
        priceWholesale: Math.max(0, Number(p?.priceWholesale) || 0),
        costVal,
        saleVal,
        profitVal,
        marginPct,
        status,
        exp,
        expired: daysToExp !== null && daysToExp <= 0,
        expiring: daysToExp !== null && daysToExp > 0 && daysToExp <= 30,
        daysToExp,
        suggested,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base', numeric: true }));

  const totalUnits = rows.reduce((a, r) => a + r.stock, 0);
  const totalCostVal = round2(rows.reduce((a, r) => a + r.costVal, 0));
  const totalSaleVal = round2(rows.reduce((a, r) => a + r.saleVal, 0));
  const potentialProfit = round2(totalSaleVal - totalCostVal);
  const avgMargin = totalSaleVal > 0 ? potentialProfit / totalSaleVal : 0;
  const missingCostCount = rows.filter((r) => r.stock > 0 && r.cost <= 0).length;

  const outRows = rows.filter((r) => r.status === 'AGOTADO');
  const lowRows = rows.filter((r) => r.status === 'STOCK BAJO');
  const expRows = rows.filter((r) => r.expired || r.expiring).sort((a, b) => (a.daysToExp ?? 0) - (b.daysToExp ?? 0));
  const alertRows = [...outRows, ...lowRows.sort((a, b) => a.stock - b.stock)];
  const outPurchaseUnits = round2(outRows.reduce((a, r) => a + r.suggested, 0));
  const outPurchaseCost = round2(outRows.reduce((a, r) => a + r.suggested * r.cost, 0));
  const purchaseUnits = round2(alertRows.reduce((a, r) => a + r.suggested, 0));
  const purchaseCost = round2(alertRows.reduce((a, r) => a + r.suggested * r.cost, 0));

  const categoryMap = new Map<string, { products: number; units: number; costVal: number; saleVal: number }>();
  rows.forEach((r) => {
    const c = categoryMap.get(r.category) || { products: 0, units: 0, costVal: 0, saleVal: 0 };
    c.products += 1;
    c.units += r.stock;
    c.costVal = round2(c.costVal + r.costVal);
    c.saleVal = round2(c.saleVal + r.saleVal);
    categoryMap.set(r.category, c);
  });
  const catEntries = [...categoryMap.entries()].sort((a, b) => b[1].saleVal - a[1].saleVal || b[1].units - a[1].units);

  const supplierMap = new Map<string, InvRow[]>();
  alertRows.forEach((r) => {
    const k = r.supplier || 'Sin suplidor asignado';
    const arr = supplierMap.get(k) || [];
    arr.push(r);
    supplierMap.set(k, arr);
  });
  const supplierEntries = [...supplierMap.entries()]
    .map(([name, items]) => ({
      name,
      items,
      units: items.reduce((a, r) => a + r.suggested, 0),
      cost: round2(items.reduce((a, r) => a + r.suggested * r.cost, 0)),
    }))
    .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name, 'es'));

  return {
    rows,
    totalUnits,
    totalCostVal,
    totalSaleVal,
    potentialProfit,
    avgMargin,
    missingCostCount,
    outRows,
    lowRows,
    expRows,
    alertRows,
    outPurchaseUnits,
    outPurchaseCost,
    purchaseUnits,
    purchaseCost,
    catEntries,
    supplierEntries,
  };
}

function appendInventorySheet(
  wb: ExcelJS.Workbook,
  ctx: ReportCtx,
  model: ReturnType<typeof prepareInventoryModel>,
  reportId: InventoryReportId,
  style: ExcelStyleMode,
  includeBarChart: boolean
) {
  const { currency, curFmt } = ctx;

  // MODO SIMPLE (SOLO TEXTO, SIN COLORES, FILA 1 DE TÍTULOS + TODAS LAS FILAS COMPLETAS)
  if (style === 'simple') {
    if (reportId === 'inv_detalle') {
      const ws = addPlainSheet(wb, 'Inventario');
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Código' },
          { header: 'Referencia' },
          { header: 'Nombre' },
          { header: 'Categoría' },
          { header: 'Suplidor' },
          { header: 'Ubicación' },
          { header: 'Stock', fmt: 'int' },
          { header: 'Stock Mínimo', fmt: 'int' },
          { header: 'Estado' },
          { header: 'Costo Unitario', fmt: 'money' },
          { header: 'Precio Venta', fmt: 'money' },
          { header: 'Precio Frecuente', fmt: 'money' },
          { header: 'Precio Mayorista', fmt: 'money' },
          { header: 'Valor Costo', fmt: 'money' },
          { header: 'Valor Venta', fmt: 'money' },
          { header: 'Ganancia Estimada', fmt: 'money' },
          { header: 'Margen %', fmt: 'pct' },
          { header: 'Vencimiento', fmt: 'date' },
        ],
        model.rows,
        (p, r) => [
          p.code,
          p.ref,
          p.name,
          p.category,
          p.supplier,
          p.location,
          p.stock,
          p.minStock,
          p.status,
          p.cost,
          p.price,
          p.priceFrequent,
          p.priceWholesale,
          fx(`G${r}*J${r}`, p.costVal),
          fx(`G${r}*K${r}`, p.saleVal),
          fx(`O${r}-N${r}`, p.profitVal),
          fx(`IF(O${r}>0,P${r}/O${r},0)`, p.marginPct),
          p.exp,
        ],
        {
          totals: (f, l) => [
            'TOTAL',
            '',
            `${model.rows.length} productos`,
            '',
            '',
            '',
            fx(`SUBTOTAL(9,G${f}:G${l})`, model.totalUnits),
            '',
            '',
            '',
            '',
            '',
            '',
            fx(`SUBTOTAL(9,N${f}:N${l})`, model.totalCostVal),
            fx(`SUBTOTAL(9,O${f}:O${l})`, model.totalSaleVal),
            fx(`SUBTOTAL(9,P${f}:P${l})`, model.potentialProfit),
            fx(`IF(O${l + 1}>0,P${l + 1}/O${l + 1},0)`, model.avgMargin),
            '',
          ],
        }
      );
      return;
    }

    if (reportId === 'inv_resumen') {
      const ws = addPlainSheet(wb, 'Resumen Categorias');
      const totalRow = 2 + model.catEntries.length;
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Categoría' },
          { header: 'Productos', fmt: 'int' },
          { header: 'Unidades', fmt: 'int' },
          { header: 'Costo Total', fmt: 'money' },
          { header: 'Valor Venta', fmt: 'money' },
          { header: 'Ganancia Estimada', fmt: 'money' },
          { header: 'Margen %', fmt: 'pct' },
          { header: '% del Total', fmt: 'pct' },
        ],
        model.catEntries,
        ([name, info], r) => {
          const prof = round2(info.saleVal - info.costVal);
          const marg = info.saleVal > 0 ? prof / info.saleVal : 0;
          const share = model.totalSaleVal > 0 ? info.saleVal / model.totalSaleVal : 0;
          return [
            name,
            info.products,
            info.units,
            info.costVal,
            info.saleVal,
            fx(`E${r}-D${r}`, prof),
            fx(`IF(E${r}>0,F${r}/E${r},0)`, marg),
            fx(`IF($E$${totalRow}>0,E${r}/$E$${totalRow},0)`, share),
          ];
        },
        {
          totals: (f, l) => [
            'TOTAL',
            fx(`SUM(B${f}:B${l})`, model.rows.length),
            fx(`SUM(C${f}:C${l})`, model.totalUnits),
            fx(`SUM(D${f}:D${l})`, model.totalCostVal),
            fx(`SUM(E${f}:E${l})`, model.totalSaleVal),
            fx(`SUM(F${f}:F${l})`, model.potentialProfit),
            fx(`IF(E${l + 1}>0,F${l + 1}/E${l + 1},0)`, model.avgMargin),
            fx(`IF(E${l + 1}>0,1,0)`, model.totalSaleVal > 0 ? 1 : 0),
          ],
        }
      );
      return;
    }

    if (reportId === 'inv_alertas') {
      const ws = addPlainSheet(wb, 'Alertas Stock');
      const totalMissing = model.alertRows.reduce((s, p) => s + Math.max(0, p.minStock - p.stock), 0);
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Estado' },
          { header: 'Código' },
          { header: 'Nombre' },
          { header: 'Categoría' },
          { header: 'Suplidor' },
          { header: 'Stock', fmt: 'int' },
          { header: 'Stock Mínimo', fmt: 'int' },
          { header: 'Faltante', fmt: 'int' },
          { header: 'Pedido Sugerido', fmt: 'int' },
          { header: 'Costo Unitario', fmt: 'money' },
          { header: 'Inversión Estimada', fmt: 'money' },
          { header: 'Vencimiento', fmt: 'date' },
        ],
        model.alertRows,
        (p, r) => [
          p.status,
          p.code,
          p.name,
          p.category,
          p.supplier,
          p.stock,
          p.minStock,
          fx(`MAX(0,G${r}-F${r})`, Math.max(0, p.minStock - p.stock)),
          p.suggested,
          p.cost,
          fx(`I${r}*J${r}`, round2(p.suggested * p.cost)),
          p.exp,
        ],
        {
          totals: (f, l) => [
            'TOTAL',
            '',
            `${model.alertRows.length} artículos`,
            '',
            '',
            '',
            '',
            fx(`SUM(H${f}:H${l})`, totalMissing),
            fx(`SUM(I${f}:I${l})`, model.purchaseUnits),
            '',
            fx(`SUM(K${f}:K${l})`, model.purchaseCost),
            '',
          ],
        }
      );
      return;
    }

    if (reportId === 'inv_compras') {
      const ws = addPlainSheet(wb, 'Compras Suplidor');
      const flatItems = model.supplierEntries.flatMap((s) =>
        s.items.map((item) => ({ supplierName: s.name, ...item }))
      );
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Suplidor' },
          { header: 'Código' },
          { header: 'Nombre' },
          { header: 'Estado' },
          { header: 'Stock Actual', fmt: 'int' },
          { header: 'Stock Mínimo', fmt: 'int' },
          { header: 'Pedido Sugerido', fmt: 'int' },
          { header: 'Costo Unitario', fmt: 'money' },
          { header: 'Subtotal Estimado', fmt: 'money' },
        ],
        flatItems,
        (p, r) => [
          p.supplierName,
          p.code,
          p.name,
          p.status,
          p.stock,
          p.minStock,
          p.suggested,
          p.cost,
          fx(`G${r}*H${r}`, round2(p.suggested * p.cost)),
        ],
        {
          totals: (f, l) => [
            'TOTAL',
            '',
            `${flatItems.length} artículos`,
            '',
            '',
            '',
            fx(`SUM(G${f}:G${l})`, model.purchaseUnits),
            '',
            fx(`SUM(I${f}:I${l})`, model.purchaseCost),
          ],
        }
      );
      return;
    }
    return;
  }

  if (reportId === 'inv_resumen') {
    const ws = addReportSheet(wb, ctx, 'Resumen Inventario');
    ws.columns = [{ width: 26 }, ...Array.from({ length: 7 }, () => ({ width: 15 }))];
    const costNote = model.missingCostCount > 0 ? ` · ${model.missingCostCount} prod. sin costo registrado` : '';
    writeBanner(
      ws,
      ctx,
      8,
      style === 'ejecutivo' ? 'RESUMEN EJECUTIVO DE INVENTARIO' : 'RESUMEN DE INVENTARIO',
      `Generado: ${ctx.nowStr}${ctx.taxId ? ` · RNC: ${ctx.taxId}` : ''} · ${model.rows.length} productos${costNote}`
    );

    writeKpiCard(ws, 1, 2, 5, 'Total productos', model.rows.length, '#,##0', `${model.catEntries.length} categoría(s)`);
    writeKpiCard(ws, 3, 4, 5, 'Unidades en stock', model.totalUnits, '#,##0', 'Existencia total');
    writeKpiCard(ws, 5, 6, 5, 'Inversión (costo)', model.totalCostVal, curFmt, model.missingCostCount > 0 ? `${model.missingCostCount} sin costo` : 'Costo total verificado');
    writeKpiCard(ws, 7, 8, 5, 'Valor en venta', model.totalSaleVal, curFmt, `Margen ${pctText(model.avgMargin)}`);

    writeKpiCard(ws, 1, 2, 9, 'Ganancia potencial', model.potentialProfit, curFmt, 'Venta menos costo');
    writeKpiCard(ws, 3, 4, 9, 'Agotados', model.outRows.length, '#,##0', `${intText(model.outPurchaseUnits)} uds · ${formatMoneyText(model.outPurchaseCost, currency)}`);
    writeKpiCard(ws, 5, 6, 9, 'Stock bajo', model.lowRows.length, '#,##0', `${model.expRows.length} vencimiento(s)`);
    writeKpiCard(
      ws,
      7,
      8,
      9,
      'Reposición al mínimo',
      model.purchaseCost,
      curFmt,
      `${intText(model.purchaseUnits)} uds (${model.outRows.length} agot., ${model.lowRows.length} bajos)`
    );

    let nextRow = 13;
    if (includeBarChart && model.catEntries.length > 0) {
      const catTop = model.catEntries.slice(0, 8);
      const barPng = renderCleanBarChartBase64({
        title: 'Valor de Inventario por Categoría (Top 8)',
        subtitle: 'Comparativo de Inversión a Costo vs Valor de Venta',
        categories: catTop.map(([n]) => n),
        series: [
          { name: 'Costo', color: HEX.slate400, values: catTop.map(([, i]) => i.costVal) },
          { name: 'Venta', color: HEX.accent, values: catTop.map(([, i]) => i.saleVal) },
        ],
        valueFormatter: (v) => compactMoney(v, currency),
        orientation: 'horizontal',
        width: 1280,
        height: 460,
      });
      placeBarChart(wb, ws, barPng, 0.05, 12.4, 860, 310);
      nextRow = 29;
    }

    const catFirst = nextRow + 2;
    const catTotalRow = catFirst + model.catEntries.length;
    writeTable(
      ws,
      ctx,
      nextRow,
      [
        { header: 'Categoría' },
        { header: 'Productos', fmt: 'int' },
        { header: 'Unidades', fmt: 'int' },
        { header: 'Costo total', fmt: 'money' },
        { header: 'Valor venta', fmt: 'money' },
        { header: 'Ganancia est.', fmt: 'money' },
        { header: 'Margen %', fmt: 'pct' },
        { header: '% del total', fmt: 'pct' },
      ],
      model.catEntries,
      ([name, info], r) => {
        const prof = round2(info.saleVal - info.costVal);
        const marg = info.saleVal > 0 ? prof / info.saleVal : 0;
        const share = model.totalSaleVal > 0 ? info.saleVal / model.totalSaleVal : 0;
        return [
          name,
          info.products,
          info.units,
          info.costVal,
          info.saleVal,
          fx(`E${r}-D${r}`, prof),
          fx(`IF(E${r}>0,F${r}/E${r},0)`, marg),
          fx(`IF($E$${catTotalRow}>0,E${r}/$E$${catTotalRow},0)`, share),
        ];
      },
      {
        title: 'Desglose financiero por categoría',
        totals: (f, l) => [
          'TOTAL GENERAL',
          fx(`SUM(B${f}:B${l})`, model.rows.length),
          fx(`SUM(C${f}:C${l})`, model.totalUnits),
          fx(`SUM(D${f}:D${l})`, model.totalCostVal),
          fx(`SUM(E${f}:E${l})`, model.totalSaleVal),
          fx(`SUM(F${f}:F${l})`, model.potentialProfit),
          fx(`IF(E${l + 1}>0,F${l + 1}/E${l + 1},0)`, model.avgMargin),
          fx(`IF(E${l + 1}>0,1,0)`, model.totalSaleVal > 0 ? 1 : 0),
        ],
      }
    );
    return;
  }

  if (reportId === 'inv_detalle') {
    const isExec = style === 'ejecutivo';
    const ws = addReportSheet(wb, ctx, 'Detalle Inventario', { freezeRow: 5, freezeCol: isExec ? 2 : 3 });
    if (isExec) {
      writeBanner(ws, ctx, 9, 'CATÁLOGO DE INVENTARIO', `Generado: ${ctx.nowStr} · ${model.rows.length} productos`);
      writeTable(
        ws,
        ctx,
        5,
        [
          { header: 'Código' },
          { header: 'Producto' },
          { header: 'Categoría' },
          { header: 'Suplidor' },
          { header: 'Stock', fmt: 'int' },
          { header: 'Costo unit.', fmt: 'money' },
          { header: 'Precio venta', fmt: 'money' },
          { header: 'Valor costo', fmt: 'money' },
          { header: 'Valor venta', fmt: 'money' },
        ],
        model.rows,
        (p, r) => [
          p.code,
          p.name,
          p.category,
          p.supplier || '—',
          p.stock,
          p.cost,
          p.price,
          fx(`E${r}*F${r}`, p.costVal),
          fx(`E${r}*G${r}`, p.saleVal),
        ],
        {
          autoFilter: true,
          totals: (f, l) => [
            'TOTALES',
            `${model.rows.length} productos`,
            '',
            '',
            fx(`SUBTOTAL(9,E${f}:E${l})`, model.totalUnits),
            '',
            '',
            fx(`SUBTOTAL(9,H${f}:H${l})`, model.totalCostVal),
            fx(`SUBTOTAL(9,I${f}:I${l})`, model.totalSaleVal),
          ],
        }
      );
    } else {
      writeBanner(ws, ctx, 17, 'DETALLE DE INVENTARIO', `Catálogo valorizado · ${ctx.nowStr}`);
      writeTable(
        ws,
        ctx,
        5,
        [
          { header: 'Código' },
          { header: 'Ref.' },
          { header: 'Producto' },
          { header: 'Categoría' },
          { header: 'Suplidor' },
          { header: 'Ubicación', fmt: 'center' },
          { header: 'Stock', fmt: 'int' },
          { header: 'Stock mín.', fmt: 'int' },
          { header: 'Estado', fmt: 'center' },
          { header: 'Costo unit.', fmt: 'money' },
          { header: 'Precio venta', fmt: 'money' },
          { header: 'P. frecuente', fmt: 'money' },
          { header: 'P. mayorista', fmt: 'money' },
          { header: 'Valor costo', fmt: 'money' },
          { header: 'Valor venta', fmt: 'money' },
          { header: 'Ganancia pot.', fmt: 'money' },
          { header: 'Margen %', fmt: 'pct' },
        ],
        model.rows,
        (p, r) => [
          p.code,
          p.ref,
          p.name,
          p.category,
          p.supplier || '—',
          p.location || '—',
          p.stock,
          p.minStock,
          p.status,
          p.cost,
          p.price,
          p.priceFrequent,
          p.priceWholesale,
          fx(`G${r}*J${r}`, p.costVal),
          fx(`G${r}*K${r}`, p.saleVal),
          fx(`O${r}-N${r}`, p.profitVal),
          fx(`IF(O${r}>0,P${r}/O${r},0)`, p.marginPct),
        ],
        {
          autoFilter: true,
          totals: (f, l) => [
            'TOTALES',
            '',
            `${model.rows.length} productos`,
            '',
            '',
            '',
            fx(`SUBTOTAL(9,G${f}:G${l})`, model.totalUnits),
            '',
            '',
            '',
            '',
            '',
            '',
            fx(`SUBTOTAL(9,N${f}:N${l})`, model.totalCostVal),
            fx(`SUBTOTAL(9,O${f}:O${l})`, model.totalSaleVal),
            fx(`SUBTOTAL(9,P${f}:P${l})`, model.potentialProfit),
            fx(`IF(O${l + 1}>0,P${l + 1}/O${l + 1},0)`, model.avgMargin),
          ],
        }
      );
    }
    ws.pageSetup.printTitlesRow = '5:5';
    autoFitColumns(ws, { max: 40 });
    return;
  }

  if (reportId === 'inv_alertas') {
    const ws = addReportSheet(wb, ctx, 'Alertas de Stock', { freezeRow: 5 });
    writeBanner(
      ws,
      ctx,
      11,
      'ALERTAS DE INVENTARIO',
      `${model.outRows.length} agotado(s) · ${model.lowRows.length} stock bajo · ${model.expRows.length} vencimiento(s)`
    );
    const totalMissing = model.alertRows.reduce((s, p) => s + Math.max(0, p.minStock - p.stock), 0);
    const alTbl = writeTable(
      ws,
      ctx,
      5,
      [
        { header: 'Estado', fmt: 'center' },
        { header: 'Código' },
        { header: 'Producto' },
        { header: 'Categoría' },
        { header: 'Suplidor' },
        { header: 'Stock', fmt: 'int' },
        { header: 'Stock mín.', fmt: 'int' },
        { header: 'Faltante', fmt: 'int' },
        { header: 'Pedido sugerido', fmt: 'int' },
        { header: 'Costo unit.', fmt: 'money' },
        { header: 'Inversión est.', fmt: 'money' },
      ],
      model.alertRows,
      (p, r) => [
        p.status,
        p.code,
        p.name,
        p.category,
        p.supplier || 'Sin suplidor',
        p.stock,
        p.minStock,
        fx(`MAX(0,G${r}-F${r})`, Math.max(0, p.minStock - p.stock)),
        p.suggested,
        p.cost,
        fx(`I${r}*J${r}`, round2(p.suggested * p.cost)),
      ],
      {
        autoFilter: true,
        emptyText: 'Sin productos agotados ni con stock bajo.',
        totals: (f, l) => [
          'TOTAL',
          '',
          `${model.alertRows.length} artículos`,
          '',
          '',
          '',
          '',
          fx(`SUM(H${f}:H${l})`, totalMissing),
          fx(`SUM(I${f}:I${l})`, model.purchaseUnits),
          '',
          fx(`SUM(K${f}:K${l})`, model.purchaseCost),
        ],
      }
    );

    if (model.expRows.length > 0 || style === 'completo') {
      writeTable(
        ws,
        ctx,
        alTbl.endRow + 3,
        [
          { header: 'Estado', fmt: 'center' },
          { header: 'Código' },
          { header: 'Producto' },
          { header: 'Categoría' },
          { header: 'Stock', fmt: 'int' },
          { header: 'Vencimiento', fmt: 'date' },
          { header: 'Días restantes', fmt: 'int' },
          { header: 'Valor en riesgo', fmt: 'money' },
        ],
        model.expRows,
        (p) => [p.expired ? 'VENCIDO' : 'POR VENCER', p.code, p.name, p.category, p.stock, p.exp, p.daysToExp ?? 0, p.costVal],
        { title: 'Vencimientos (vencidos y próximos 30 días)', emptyText: 'Sin productos vencidos ni próximos a vencer' }
      );
    }
    ws.pageSetup.printTitlesRow = '5:5';
    autoFitColumns(ws, { max: 40 });
    return;
  }

  if (reportId === 'inv_compras') {
    const ws = addReportSheet(wb, ctx, 'Compras por Suplidor');
    writeBanner(
      ws,
      ctx,
      7,
      'COMPRA SUGERIDA POR SUPLIDOR',
      `${model.supplierEntries.length} suplidor(es) · ${intText(model.purchaseUnits)} unidades · ${formatMoneyText(model.purchaseCost, currency)}`
    );
    const totalAlertProds = model.supplierEntries.reduce((s, e) => s + e.items.length, 0);
    const supTbl = writeTable(
      ws,
      ctx,
      5,
      [
        { header: 'Suplidor' },
        { header: 'Productos', fmt: 'int' },
        { header: 'Unidades sugeridas', fmt: 'int' },
        { header: 'Inversión estimada', fmt: 'money' },
        { header: '% de la compra', fmt: 'pct' },
      ],
      model.supplierEntries,
      (s) => [s.name, s.items.length, s.units, s.cost, model.purchaseCost > 0 ? s.cost / model.purchaseCost : 0],
      {
        title: 'Resumen por suplidor',
        emptyText: 'No hay compras sugeridas pendientes.',
        totals: (f, l) => [
          'TOTAL',
          fx(`SUM(B${f}:B${l})`, totalAlertProds),
          fx(`SUM(C${f}:C${l})`, model.purchaseUnits),
          fx(`SUM(D${f}:D${l})`, model.purchaseCost),
          fx(`SUM(E${f}:E${l})`, model.purchaseCost > 0 ? 1 : 0),
        ],
      }
    );

    if (style === 'completo' && model.supplierEntries.length > 0) {
      let pr = supTbl.endRow + 3;
      writeSectionTitle(ws, pr, 1, 7, 'Detalle de pedido por suplidor');
      pr += 1;
      const subtotalCells: string[] = [];
      model.supplierEntries.forEach((s) => {
        ws.mergeCells(pr, 1, pr, 7);
        const band = ws.getCell(pr, 1);
        band.value = `${s.name}  ·  ${s.items.length} producto(s)`;
        band.font = font(10.5, C.white, { bold: true });
        band.fill = solid(C.navy2);
        band.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
        ws.getRow(pr).height = 21;
        pr += 1;
        const t = writeTable(
          ws,
          ctx,
          pr,
          [
            { header: 'Código' },
            { header: 'Producto' },
            { header: 'Estado', fmt: 'center' },
            { header: 'Stock actual', fmt: 'int' },
            { header: 'Pedido sugerido', fmt: 'int' },
            { header: 'Costo unit.', fmt: 'money' },
            { header: 'Subtotal', fmt: 'money' },
          ],
          s.items,
          (p, r) => [p.code, p.name, p.status, p.stock, p.suggested, p.cost, fx(`E${r}*F${r}`, round2(p.suggested * p.cost))],
          {
            totals: (f, l) => ['Subtotal', s.name, '', '', fx(`SUM(E${f}:E${l})`, s.units), '', fx(`SUM(G${f}:G${l})`, s.cost)],
          }
        );
        if (t.totalRow) subtotalCells.push(`G${t.totalRow}`);
        pr = t.endRow + 2;
      });

      ws.mergeCells(pr, 1, pr, 6);
      const gt = ws.getCell(pr, 1);
      gt.value = 'TOTAL GENERAL DE COMPRA SUGERIDA';
      gt.font = font(10.5, C.white, { bold: true });
      gt.fill = solid(C.navy);
      gt.alignment = { vertical: 'middle', horizontal: 'right', indent: 1 };
      const gv = ws.getCell(pr, 7);
      gv.value = fx(subtotalCells.length ? subtotalCells.join('+') : '0', model.purchaseCost);
      gv.numFmt = curFmt;
      gv.font = font(10.5, C.white, { bold: true });
      gv.fill = solid(C.accent);
      gv.alignment = { vertical: 'middle', horizontal: 'right' };
      ws.getRow(pr).height = 23;
    }

    autoFitColumns(ws, { max: 40 });
  }
}

const INV_REPORT_LABELS: Record<InventoryReportId, string> = {
  inv_resumen: 'Resumen_Inventario',
  inv_detalle: 'Detalle_Inventario',
  inv_alertas: 'Alertas_Stock',
  inv_compras: 'Compras_Suplidor',
};

export async function exportInventoryExcelPro(
  inventory: any[],
  meta: ExcelExportCompanyMeta = {},
  options: ExcelExportOptions<InventoryReportId> = {}
): Promise<ExcelBatchExportResult> {
  const style: ExcelStyleMode = options.style || 'ejecutivo';
  const delivery: ExcelDeliveryMode = options.delivery || 'combined';
  const includeBarChart = options.includeBarChart !== false;
  const reports: InventoryReportId[] =
    options.reports && options.reports.length > 0
      ? options.reports
      : style === 'simple'
      ? ['inv_detalle']
      : style === 'ejecutivo'
      ? ['inv_resumen', 'inv_detalle']
      : ['inv_resumen', 'inv_detalle', 'inv_alertas', 'inv_compras'];

  const model = prepareInventoryModel(inventory);
  const ctx = makeCtx(
    meta,
    style === 'simple'
      ? 'Inventario Simple'
      : style === 'ejecutivo'
      ? 'Reporte Ejecutivo de Inventario'
      : 'Reporte Completo de Inventario'
  );
  const styleTag = style === 'simple' ? 'Simple' : style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
  const files: ExcelExportFileResult[] = [];

  if (delivery === 'separate') {
    for (const rep of reports) {
      const wb = createWorkbook();
      appendInventorySheet(wb, ctx, model, rep, style, includeBarChart);
      const fileName = `Schopy_${INV_REPORT_LABELS[rep]}_${styleTag}_${ctx.dateTag}.xlsx`;
      files.push(await persistWorkbook(wb, fileName));
    }
  } else {
    const wb = createWorkbook();
    for (const rep of reports) {
      appendInventorySheet(wb, ctx, model, rep, style, includeBarChart);
    }
    const fileName = `Schopy_Inventario_${styleTag}_${ctx.dateTag}.xlsx`;
    files.push(await persistWorkbook(wb, fileName));
  }

  return {
    fileName: files[0]?.fileName || '',
    savedPath: files[0]?.savedPath || null,
    files,
    count: model.rows.length,
  };
}

// ============================================================================
// 2. EXPORTAR DASHBOARD FINANCIERO (SIN DIBUJOS · CÁLCULOS EXACTOS)
// ============================================================================
function prepareDashboardModel(data: any) {
  const raw = data?.metricsRaw;
  const totalRev = raw ? round2(raw.totalRevenue) : round2(parseMoney(data?.metrics?.totalRevenue));
  const netProfit = raw ? round2(raw.netProfit) : round2(parseMoney(data?.metrics?.netProfit));
  const totalTax = raw ? round2(raw.totalTax) : 0;
  const subtotalNet = raw ? round2(raw.subtotalNet) : round2(totalRev - totalTax);
  const totalCosts = raw ? round2(raw.totalCost) : round2(Math.max(0, subtotalNet - netProfit));
  const invoices = raw ? Number(raw.invoices) || 0 : parseInt(String(data?.metrics?.invoices ?? '0'), 10) || 0;
  const avgTicket = raw ? round2(raw.avgTicket) : invoices > 0 ? round2(totalRev / invoices) : 0;
  const creditPending = raw ? round2(raw.creditPending || 0) : 0;
  const globalMargin = subtotalNet > 0 ? netProfit / subtotalNet : 0;

  const financials: Array<{
    name: string;
    ingresos: number;
    subtotal: number;
    impuesto: number;
    costos: number;
    ganancia: number;
  }> = (Array.isArray(data?.financials) ? data.financials : [])
    .filter(Boolean)
    .map((f: any) => {
      const ingresos = round2(parseMoney(f.ingresos));
      const subtotal = f.subtotal !== undefined ? round2(parseMoney(f.subtotal)) : ingresos;
      const impuesto = f.impuesto !== undefined ? round2(parseMoney(f.impuesto)) : round2(Math.max(0, ingresos - subtotal));
      const costos = round2(parseMoney(f.costos));
      const ganancia = round2(subtotal - costos);
      return { name: String(f.name ?? ''), ingresos, subtotal, impuesto, costos, ganancia };
    });

  const topProds: Array<{ name: string; sold: number; revenue: number }> = (
    Array.isArray(data?.topProducts) ? data.topProducts : []
  ).map((p: any) => ({
    name: String(p?.name || 'Producto'),
    sold: Number(p?.sold) || 0,
    revenue: round2(Number(p?.revenue) || 0),
  }));

  const topCustomers: Array<{ name: string; purchases: number; totalSpent: number }> = (
    Array.isArray(data?.topCustomers) ? data.topCustomers : []
  ).map((c: any) => ({
    name: String(c?.name || 'Cliente'),
    purchases: Number(c?.purchases) || 0,
    totalSpent: round2(Number(c?.totalSpent) || 0),
  }));

  const pmObj: Record<string, unknown> = data?.paymentMethods && typeof data.paymentMethods === 'object' ? data.paymentMethods : {};
  const payments = Object.entries(pmObj)
    .map(([label, v]) => ({ label, value: round2(Number(v) || 0) }))
    .filter((p) => p.value > 0)
    .sort((a, b) => b.value - a.value);

  const pmTotal = round2(payments.reduce((a, s) => a + s.value, 0));
  const topRevSum = round2(topProds.reduce((a, p) => a + p.revenue, 0));
  const topUnitsSum = topProds.reduce((a, p) => a + p.sold, 0);

  return {
    totalRev,
    subtotalNet,
    totalTax,
    totalCosts,
    netProfit,
    invoices,
    avgTicket,
    creditPending,
    globalMargin,
    financials,
    topProds,
    topCustomers,
    payments,
    pmTotal,
    topRevSum,
    topUnitsSum,
  };
}

function appendDashboardSheet(
  wb: ExcelJS.Workbook,
  ctx: ReportCtx,
  model: ReturnType<typeof prepareDashboardModel>,
  periodLabel: string,
  reportId: DashboardReportId,
  style: ExcelStyleMode,
  includeBarChart: boolean
) {
  const { currency, curFmt } = ctx;
  const period = String(periodLabel || 'Período actual');

  // MODO SIMPLE (SOLO TEXTO, SIN COLORES NI GRÁFICOS)
  if (style === 'simple') {
    if (reportId === 'dash_resumen') {
      const ws = addPlainSheet(wb, 'Resumen');
      const rows: Array<{ label: string; value: ExcelJS.CellValue; fmt?: ColFmt; note: string }> = [
        { label: 'Período', value: period, note: ctx.nowStr },
        { label: 'Facturas Emitidas', value: model.invoices, fmt: 'int', note: 'Ventas completadas' },
        { label: 'Ingresos Facturados', value: model.totalRev, fmt: 'money', note: 'Total con ITBIS' },
        { label: 'Subtotal Neto (sin ITBIS)', value: model.subtotalNet, fmt: 'money', note: 'Base real de venta' },
        { label: 'ITBIS / Impuesto', value: model.totalTax, fmt: 'money', note: 'Separado de la ganancia' },
        { label: 'Costo de Mercancía', value: model.totalCosts, fmt: 'money', note: 'Costo directo vendido' },
        { label: 'Ganancia Neta Real', value: model.netProfit, fmt: 'money', note: 'Subtotal neto menos costo' },
        { label: 'Margen Neto %', value: model.globalMargin, fmt: 'pct', note: 'Ganancia / Subtotal neto' },
        { label: 'Ticket Promedio', value: model.avgTicket, fmt: 'money', note: 'Por factura' },
        { label: 'Crédito por Cobrar', value: model.creditPending, fmt: 'money', note: 'Saldo pendiente' },
        ...model.payments.map((p) => ({
          label: `Método de Pago: ${p.label}`,
          value: p.value,
          fmt: 'money' as ColFmt,
          note: model.pmTotal > 0 ? `${pctText(p.value / model.pmTotal)} del total` : '',
        })),
      ];
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Indicador' },
          { header: 'Valor' },
          { header: 'Detalle' },
        ],
        rows,
        (r) => [r.label, r.value, r.note]
      );
      rows.forEach((r, idx) => {
        if (r.fmt) applyFmt(ws.getCell(idx + 2, 2), r.fmt, ctx);
      });
      return;
    }

    if (reportId === 'dash_financiero') {
      const ws = addPlainSheet(wb, 'Estado Financiero');
      const finIng = round2(model.financials.reduce((a, f) => a + f.ingresos, 0));
      const finSub = round2(model.financials.reduce((a, f) => a + f.subtotal, 0));
      const finTax = round2(model.financials.reduce((a, f) => a + f.impuesto, 0));
      const finCost = round2(model.financials.reduce((a, f) => a + f.costos, 0));
      const finProf = round2(finSub - finCost);
      const finMarg = finSub > 0 ? finProf / finSub : 0;

      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Período' },
          { header: 'Ingresos Facturados', fmt: 'money' },
          { header: 'Subtotal Neto', fmt: 'money' },
          { header: 'ITBIS / Impuesto', fmt: 'money' },
          { header: 'Costos', fmt: 'money' },
          { header: 'Ganancia Neta', fmt: 'money' },
          { header: 'Margen %', fmt: 'pct' },
        ],
        model.financials,
        (f, r) => [
          f.name,
          f.ingresos,
          f.subtotal,
          f.impuesto,
          f.costos,
          fx(`C${r}-E${r}`, f.ganancia),
          fx(`IF(C${r}>0,F${r}/C${r},0)`, f.subtotal > 0 ? f.ganancia / f.subtotal : 0),
        ],
        {
          totals: (f, l) => [
            'TOTAL',
            fx(`SUM(B${f}:B${l})`, finIng),
            fx(`SUM(C${f}:C${l})`, finSub),
            fx(`SUM(D${f}:D${l})`, finTax),
            fx(`SUM(E${f}:E${l})`, finCost),
            fx(`SUM(F${f}:F${l})`, finProf),
            fx(`IF(C${l + 1}>0,F${l + 1}/C${l + 1},0)`, finMarg),
          ],
        }
      );
      return;
    }

    if (reportId === 'dash_productos_pagos') {
      const ws = addPlainSheet(wb, 'Top Productos');
      const avgTopPrice = model.topUnitsSum > 0 ? round2(model.topRevSum / model.topUnitsSum) : 0;
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Rank', fmt: 'int' },
          { header: 'Producto' },
          { header: 'Unidades', fmt: 'int' },
          { header: 'Ingresos Netos', fmt: 'money' },
          { header: 'Precio Promedio', fmt: 'money' },
          { header: '% del Top', fmt: 'pct' },
        ],
        model.topProds,
        (p, r, i) => [
          i + 1,
          p.name,
          p.sold,
          p.revenue,
          fx(`IF(C${r}>0,D${r}/C${r},0)`, p.sold > 0 ? round2(p.revenue / p.sold) : 0),
          model.topRevSum > 0 ? p.revenue / model.topRevSum : 0,
        ],
        {
          totals: (f, l) => [
            '',
            'TOTAL',
            fx(`SUM(C${f}:C${l})`, model.topUnitsSum),
            fx(`SUM(D${f}:D${l})`, model.topRevSum),
            fx(`IF(C${l + 1}>0,D${l + 1}/C${l + 1},0)`, avgTopPrice),
            fx(`SUM(F${f}:F${l})`, model.topRevSum > 0 ? 1 : 0),
          ],
        }
      );
      return;
    }
    return;
  }

  if (reportId === 'dash_resumen') {
    const ws = addReportSheet(wb, ctx, 'Resumen Ejecutivo');
    ws.columns = [{ width: 24 }, ...Array.from({ length: 7 }, () => ({ width: 15 }))];
    writeBanner(
      ws,
      ctx,
      8,
      `RESUMEN EJECUTIVO · ${period.toUpperCase()}`,
      `Generado: ${ctx.nowStr}${ctx.taxId ? ` · RNC: ${ctx.taxId}` : ''} · Por ${ctx.generatedBy}`
    );

    writeKpiCard(ws, 1, 2, 5, 'Ingresos facturados', model.totalRev, curFmt, `${model.invoices} factura(s)`);
    writeKpiCard(ws, 3, 4, 5, 'Subtotal neto (sin ITBIS)', model.subtotalNet, curFmt, `ITBIS: ${formatMoneyText(model.totalTax, currency)}`);
    writeKpiCard(ws, 5, 6, 5, 'Costo de mercancía', model.totalCosts, curFmt, 'Costo directo vendido');
    writeKpiCard(ws, 7, 8, 5, 'Ganancia neta real', model.netProfit, curFmt, `Margen ${pctText(model.globalMargin)}`);

    writeKpiCard(ws, 1, 2, 9, 'Ticket promedio', model.avgTicket, curFmt, `Período ${period}`);
    writeKpiCard(ws, 3, 4, 9, 'ITBIS / Impuesto', model.totalTax, curFmt, 'No incluido en ganancia');
    writeKpiCard(ws, 5, 6, 9, 'Crédito por cobrar', model.creditPending, curFmt, model.creditPending > 0 ? 'Saldo pendiente' : 'Sin saldo pendiente');
    writeKpiCard(
      ws,
      7,
      8,
      9,
      'Método predominante',
      model.payments[0]?.label || 'Sin datos',
      undefined,
      model.payments[0] && model.pmTotal > 0 ? `${pctText(model.payments[0].value / model.pmTotal)} del total` : '—'
    );

    let nextRow = 13;
    if (includeBarChart && model.financials.length > 0) {
      const barPng = renderCleanBarChartBase64({
        title: 'Ingresos vs Costos vs Ganancia Neta',
        subtitle: `Evolución por período (${period})`,
        categories: model.financials.map((f) => f.name),
        series: [
          { name: 'Ingresos', color: HEX.navy, values: model.financials.map((f) => f.ingresos) },
          { name: 'Costos', color: HEX.slate400, values: model.financials.map((f) => f.costos) },
          { name: 'Ganancia', color: HEX.accent, values: model.financials.map((f) => Math.max(0, f.ganancia)) },
        ],
        valueFormatter: (v) => compactMoney(v, currency),
        orientation: 'vertical',
        width: 1280,
        height: 460,
      });
      placeBarChart(wb, ws, barPng, 0.05, 12.4, 860, 310);
      nextRow = 29;
    }

    writeTable(
      ws,
      ctx,
      nextRow,
      [
        { header: 'Método de pago' },
        { header: 'Total facturado', fmt: 'money' },
        { header: '% participación', fmt: 'pct' },
      ],
      model.payments,
      (p) => [p.label, p.value, model.pmTotal > 0 ? p.value / model.pmTotal : 0],
      {
        title: 'Resumen por método de pago',
        emptyText: 'Sin cobros registrados',
        totals: (f, l) => ['TOTAL', fx(`SUM(B${f}:B${l})`, model.pmTotal), fx(`SUM(C${f}:C${l})`, model.pmTotal > 0 ? 1 : 0)],
      }
    );
    return;
  }

  if (reportId === 'dash_financiero') {
    const ws = addReportSheet(wb, ctx, 'Estado Financiero', { freezeRow: 5 });
    writeBanner(ws, ctx, 7, `ESTADO FINANCIERO · ${period.toUpperCase()}`, 'Ingresos, Subtotal sin impuesto, ITBIS, Costos y Ganancia Neta Real');
    const finIng = round2(model.financials.reduce((a, f) => a + f.ingresos, 0));
    const finSub = round2(model.financials.reduce((a, f) => a + f.subtotal, 0));
    const finTax = round2(model.financials.reduce((a, f) => a + f.impuesto, 0));
    const finCost = round2(model.financials.reduce((a, f) => a + f.costos, 0));
    const finProf = round2(finSub - finCost);
    const finMarg = finSub > 0 ? finProf / finSub : 0;

    writeTable(
      ws,
      ctx,
      5,
      [
        { header: 'Período' },
        { header: 'Ingresos facturados', fmt: 'money' },
        { header: 'Subtotal neto', fmt: 'money' },
        { header: 'ITBIS / Impuesto', fmt: 'money' },
        { header: 'Costos', fmt: 'money' },
        { header: 'Ganancia neta', fmt: 'money' },
        { header: 'Margen %', fmt: 'pct' },
      ],
      model.financials,
      (f, r) => [
        f.name,
        f.ingresos,
        f.subtotal,
        f.impuesto,
        f.costos,
        fx(`C${r}-E${r}`, f.ganancia),
        fx(`IF(C${r}>0,F${r}/C${r},0)`, f.subtotal > 0 ? f.ganancia / f.subtotal : 0),
      ],
      {
        autoFilter: true,
        emptyText: 'Sin movimientos financieros en este período',
        totals: (f, l) => [
          'TOTAL ACUMULADO',
          fx(`SUM(B${f}:B${l})`, finIng),
          fx(`SUM(C${f}:C${l})`, finSub),
          fx(`SUM(D${f}:D${l})`, finTax),
          fx(`SUM(E${f}:E${l})`, finCost),
          fx(`SUM(F${f}:F${l})`, finProf),
          fx(`IF(C${l + 1}>0,F${l + 1}/C${l + 1},0)`, finMarg),
        ],
      }
    );
    ws.pageSetup.printTitlesRow = '5:5';
    autoFitColumns(ws, { min: 14, max: 30 });
    return;
  }

  if (reportId === 'dash_productos_pagos') {
    const ws = addReportSheet(wb, ctx, 'Productos y Clientes');
    writeBanner(ws, ctx, 6, 'TOP PRODUCTOS Y CLIENTES', `Período: ${period} · ${ctx.nowStr}`);
    const avgTopPrice = model.topUnitsSum > 0 ? round2(model.topRevSum / model.topUnitsSum) : 0;
    const prodTbl = writeTable(
      ws,
      ctx,
      5,
      [
        { header: 'Rank', fmt: 'center' },
        { header: 'Producto' },
        { header: 'Unidades', fmt: 'int' },
        { header: 'Ingresos netos', fmt: 'money' },
        { header: 'Precio promedio', fmt: 'money' },
        { header: '% del top', fmt: 'pct' },
      ],
      model.topProds,
      (p, r, i) => [
        `#${i + 1}`,
        p.name,
        p.sold,
        p.revenue,
        fx(`IF(C${r}>0,D${r}/C${r},0)`, p.sold > 0 ? round2(p.revenue / p.sold) : 0),
        model.topRevSum > 0 ? p.revenue / model.topRevSum : 0,
      ],
      {
        title: 'Top productos vendidos (con descuentos aplicados)',
        emptyText: 'Sin productos vendidos en el período',
        totals: (f, l) => [
          'TOTAL',
          `${model.topProds.length} productos`,
          fx(`SUM(C${f}:C${l})`, model.topUnitsSum),
          fx(`SUM(D${f}:D${l})`, model.topRevSum),
          fx(`IF(C${l + 1}>0,D${l + 1}/C${l + 1},0)`, avgTopPrice),
          fx(`SUM(F${f}:F${l})`, model.topRevSum > 0 ? 1 : 0),
        ],
      }
    );

    if (style === 'completo' || model.topCustomers.length > 0) {
      const custTotal = round2(model.topCustomers.reduce((s, c) => s + c.totalSpent, 0));
      const custPurchases = model.topCustomers.reduce((s, c) => s + c.purchases, 0);
      writeTable(
        ws,
        ctx,
        prodTbl.endRow + 3,
        [
          { header: '#', fmt: 'center' },
          { header: 'Cliente' },
          { header: 'Facturas', fmt: 'int' },
          { header: 'Total facturado', fmt: 'money' },
          { header: 'Ticket promedio', fmt: 'money' },
        ],
        model.topCustomers,
        (c, r, i) => [
          i + 1,
          c.name,
          c.purchases,
          c.totalSpent,
          fx(`IF(C${r}>0,D${r}/C${r},0)`, c.purchases > 0 ? round2(c.totalSpent / c.purchases) : 0),
        ],
        {
          title: 'Mejores clientes del período',
          emptyText: 'Sin clientes identificados en este período',
          totals: (f, l) => [
            '',
            'TOTAL',
            fx(`SUM(C${f}:C${l})`, custPurchases),
            fx(`SUM(D${f}:D${l})`, custTotal),
            fx(`IF(C${l + 1}>0,D${l + 1}/C${l + 1},0)`, custPurchases > 0 ? round2(custTotal / custPurchases) : 0),
          ],
        }
      );
    }
    autoFitColumns(ws, { min: 11, max: 42 });
  }
}

const DASH_REPORT_LABELS: Record<DashboardReportId, string> = {
  dash_resumen: 'Resumen_Ejecutivo',
  dash_financiero: 'Estado_Financiero',
  dash_productos_pagos: 'Productos_y_Clientes',
};

export async function exportDashboardExcelPro(
  data: any,
  periodLabel: string,
  meta: ExcelExportCompanyMeta = {},
  options: ExcelExportOptions<DashboardReportId> = {}
): Promise<ExcelBatchExportResult> {
  const style: ExcelStyleMode = options.style || 'ejecutivo';
  const delivery: ExcelDeliveryMode = options.delivery || 'combined';
  const includeBarChart = options.includeBarChart !== false;
  const reports: DashboardReportId[] =
    options.reports && options.reports.length > 0
      ? options.reports
      : style === 'ejecutivo'
      ? ['dash_resumen', 'dash_financiero']
      : ['dash_resumen', 'dash_financiero', 'dash_productos_pagos'];

  const model = prepareDashboardModel(data);
  const ctx = makeCtx(
    meta,
    style === 'simple'
      ? 'Reporte Simple Financiero'
      : style === 'ejecutivo'
      ? 'Reporte Ejecutivo Financiero'
      : 'Reporte Completo Financiero'
  );
  const styleTag = style === 'simple' ? 'Simple' : style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
  const files: ExcelExportFileResult[] = [];

  if (delivery === 'separate') {
    for (const rep of reports) {
      const wb = createWorkbook();
      appendDashboardSheet(wb, ctx, model, periodLabel, rep, style, includeBarChart);
      const fileName = `Schopy_${DASH_REPORT_LABELS[rep]}_${styleTag}_${ctx.dateTag}.xlsx`;
      files.push(await persistWorkbook(wb, fileName));
    }
  } else {
    const wb = createWorkbook();
    for (const rep of reports) {
      appendDashboardSheet(wb, ctx, model, periodLabel, rep, style, includeBarChart);
    }
    const fileName = `Schopy_Dashboard_${styleTag}_${ctx.dateTag}.xlsx`;
    files.push(await persistWorkbook(wb, fileName));
  }

  return {
    fileName: files[0]?.fileName || '',
    savedPath: files[0]?.savedPath || null,
    files,
    count: model.invoices,
  };
}

// ============================================================================
// 3. EXPORTAR HISTORIAL DE VENTAS (DEVUELTAS SEPARADAS · TOTALES EXACTOS)
// ============================================================================
function prepareSalesModel(sales: any[]) {
  const list: any[] = Array.isArray(sales) ? sales.filter(Boolean) : [];
  const completed = list.filter((s) => s.status !== 'returned');
  const returned = list.filter((s) => s.status === 'returned');
  const totalAmount = round2(completed.reduce((acc, s) => acc + (Number(s.total) || 0), 0));
  const returnedAmount = round2(returned.reduce((acc, s) => acc + (Number(s.total) || 0), 0));
  const avgTicket = completed.length > 0 ? round2(totalAmount / completed.length) : 0;

  let totalCreditPending = 0;
  let totalPaidAmount = 0;

  const byMethod: Record<string, number> = {};
  const byType: Record<string, number> = {};

  completed.forEach((s) => {
    const t = round2(Number(s.total) || 0);
    const m = s.paymentMethod || 'Efectivo';
    byMethod[m] = round2((byMethod[m] || 0) + t);
    const tLabel = s.invoiceType === 'credito' ? 'Crédito Fiscal (B01)' : s.invoiceType === 'consumo' ? 'Consumo (B02)' : 'Ticket Normal';
    byType[tLabel] = round2((byType[tLabel] || 0) + t);

    const isCredit = Boolean(s.isCredit || String(m).toLowerCase() === 'crédito' || String(m).toLowerCase() === 'credito');
    const paid = isCredit ? round2(Number(s.amountPaid) || 0) : t;
    const bal = isCredit ? round2(s.balanceDue !== undefined ? Number(s.balanceDue) : Math.max(0, t - paid)) : 0;
    totalPaidAmount = round2(totalPaidAmount + paid);
    totalCreditPending = round2(totalCreditPending + bal);
  });

  const methodEntries = Object.entries(byMethod).sort((a, b) => b[1] - a[1]);
  const typeEntries = Object.entries(byType).sort((a, b) => b[1] - a[1]);

  const dates = list
    .map((s) => String(s.date || (typeof s.createdAt === 'string' ? s.createdAt.split('T')[0] : '')))
    .filter(Boolean)
    .sort();
  const period = dates.length ? (dates[0] === dates[dates.length - 1] ? dates[0] : `${dates[0]} a ${dates[dates.length - 1]}`) : 'Sin transacciones';

  return {
    list,
    completed,
    returned,
    totalAmount,
    returnedAmount,
    avgTicket,
    totalPaidAmount,
    totalCreditPending,
    methodEntries,
    typeEntries,
    period,
  };
}

function appendSalesSheet(
  wb: ExcelJS.Workbook,
  ctx: ReportCtx,
  model: ReturnType<typeof prepareSalesModel>,
  reportId: SalesReportId,
  style: ExcelStyleMode,
  includeBarChart: boolean
) {
  const { currency, curFmt } = ctx;

  // MODO SIMPLE (SOLO TEXTO, SIN COLORES NI GRÁFICOS, TODAS LAS COLUMNAS COMPLETAS)
  if (style === 'simple') {
    if (reportId === 'sales_detalle') {
      const ws = addPlainSheet(wb, 'Ventas');
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'ID Ticket' },
          { header: 'Fecha' },
          { header: 'Hora' },
          { header: 'Cliente' },
          { header: 'RNC / Cédula' },
          { header: 'NCF' },
          { header: 'Tipo Factura' },
          { header: 'Método Pago' },
          { header: 'Total', fmt: 'money' },
          { header: 'Abonado', fmt: 'money' },
          { header: 'Saldo Pendiente', fmt: 'money' },
          { header: 'Estado' },
          { header: 'Productos' },
        ],
        model.list,
        (sale) => {
          const t = round2(Number(sale.total) || 0);
          const isRet = sale.status === 'returned';
          const isCred = Boolean(
            sale.isCredit ||
              String(sale.paymentMethod || '').toLowerCase().includes('crédito') ||
              String(sale.paymentMethod || '').toLowerCase().includes('credito')
          );
          const paid = isRet ? 0 : isCred ? round2(Number(sale.amountPaid) || 0) : t;
          const bal = isRet ? 0 : isCred ? round2(sale.balanceDue !== undefined ? Number(sale.balanceDue) : Math.max(0, t - paid)) : 0;
          return [
            String(sale.id ?? ''),
            sale.date || (typeof sale.createdAt === 'string' ? sale.createdAt.split('T')[0] : ''),
            sale.time || '',
            sale.client || 'Público en General',
            sale.clientRnc || '',
            sale.ncf || '',
            sale.invoiceType === 'credito' ? 'Crédito Fiscal' : sale.invoiceType === 'consumo' ? 'Consumo' : 'Ticket',
            sale.paymentMethod || 'Efectivo',
            t,
            paid,
            bal,
            isRet ? 'DEVUELTA' : 'COMPLETADA',
            truncate((Array.isArray(sale.items) ? sale.items : []).map((i: any) => `${i?.name ?? ''} x${i?.quantity ?? 0}`).join(', '), 250),
          ];
        },
        {
          maxColWidth: 50,
          totals: (f, l) => [
            'TOTAL NETO',
            '',
            '',
            `${model.completed.length} completadas`,
            '',
            '',
            '',
            '',
            fx(`SUMIF(L${f}:L${l},"COMPLETADA",I${f}:I${l})`, model.totalAmount),
            fx(`SUMIF(L${f}:L${l},"COMPLETADA",J${f}:J${l})`, model.totalPaidAmount),
            fx(`SUMIF(L${f}:L${l},"COMPLETADA",K${f}:K${l})`, model.totalCreditPending),
            'COMPLETADAS',
            '',
          ],
          extraTotalRows:
            model.returned.length > 0
              ? [
                  (f, l) => [
                    'DEVOLUCIONES',
                    '',
                    '',
                    `${model.returned.length} devuelta(s) (excluidas)`,
                    '',
                    '',
                    '',
                    '',
                    fx(`SUMIF(L${f}:L${l},"DEVUELTA",I${f}:I${l})`, model.returnedAmount),
                    0,
                    0,
                    'DEVUELTA',
                    '',
                  ],
                ]
              : undefined,
        }
      );
      return;
    }

    if (reportId === 'sales_resumen') {
      const ws = addPlainSheet(wb, 'Resumen Ventas');
      const rows: Array<{ label: string; amount: ExcelJS.CellValue; fmt: ColFmt; extra: string }> = [
        { label: 'Ventas Completadas', amount: model.completed.length, fmt: 'int', extra: model.period },
        { label: 'Total Facturado Neto', amount: model.totalAmount, fmt: 'money', extra: 'Excluye devoluciones' },
        { label: 'Total Cobrado / Abonado', amount: model.totalPaidAmount, fmt: 'money', extra: 'Efectivo, tarjeta, transf. y abonos' },
        { label: 'Saldo Pendiente a Crédito', amount: model.totalCreditPending, fmt: 'money', extra: 'Por cobrar' },
        { label: 'Ticket Promedio', amount: model.avgTicket, fmt: 'money', extra: 'Por venta completada' },
        { label: 'Ventas Devueltas', amount: model.returned.length, fmt: 'int', extra: formatMoneyText(model.returnedAmount, currency) },
        ...model.methodEntries.map(([m, v]) => ({
          label: `Método: ${m}`,
          amount: v,
          fmt: 'money' as ColFmt,
          extra: model.totalAmount > 0 ? pctText(v / model.totalAmount) : '0.0%',
        })),
        ...model.typeEntries.map(([tLabel, v]) => ({
          label: `Comprobante: ${tLabel}`,
          amount: v,
          fmt: 'money' as ColFmt,
          extra: model.totalAmount > 0 ? pctText(v / model.totalAmount) : '0.0%',
        })),
      ];
      writePlainTable(
        ws,
        ctx,
        [
          { header: 'Concepto' },
          { header: 'Monto / Cantidad' },
          { header: 'Detalle' },
        ],
        rows,
        (r) => [r.label, r.amount, r.extra]
      );
      rows.forEach((r, idx) => applyFmt(ws.getCell(idx + 2, 2), r.fmt, ctx));
      return;
    }
    return;
  }

  if (reportId === 'sales_resumen') {
    const ws = addReportSheet(wb, ctx, 'Resumen Ventas');
    ws.columns = [{ width: 24 }, ...Array.from({ length: 7 }, () => ({ width: 15 }))];
    writeBanner(ws, ctx, 8, 'RESUMEN DE VENTAS', `Generado: ${ctx.nowStr} · ${model.list.length} transacción(es) · ${model.period}`);

    writeKpiCard(ws, 1, 2, 5, 'Ventas completadas', model.completed.length, '#,##0', `${model.list.length} en total`);
    writeKpiCard(ws, 3, 4, 5, 'Total facturado neto', model.totalAmount, curFmt, 'Excluye devoluciones');
    writeKpiCard(ws, 5, 6, 5, 'Ticket promedio', model.avgTicket, curFmt, 'Por venta completada');
    writeKpiCard(
      ws,
      7,
      8,
      5,
      'Devoluciones / Crédito',
      model.returned.length,
      '#,##0',
      model.totalCreditPending > 0
        ? `Pend. crédito: ${formatMoneyText(model.totalCreditPending, currency)}`
        : `Devuelto: ${formatMoneyText(model.returnedAmount, currency)}`
    );

    let nextRow = 9;
    if (includeBarChart && model.methodEntries.length > 0) {
      const barPng = renderCleanBarChartBase64({
        title: 'Facturación por Método de Pago',
        subtitle: `Solo ventas completadas · ${model.period}`,
        categories: model.methodEntries.map(([m]) => m),
        series: [{ name: 'Facturado', color: HEX.accent, values: model.methodEntries.map(([, v]) => v) }],
        valueFormatter: (v) => compactMoney(v, currency),
        orientation: 'horizontal',
        width: 1280,
        height: 420,
      });
      placeBarChart(wb, ws, barPng, 0.05, 8.4, 860, 282);
      nextRow = 24;
    }

    writeTable(
      ws,
      ctx,
      nextRow,
      [
        { header: 'Método de pago' },
        { header: 'Monto', fmt: 'money' },
        { header: '% del total', fmt: 'pct' },
      ],
      model.methodEntries,
      ([l, v]) => [l, v, model.totalAmount > 0 ? v / model.totalAmount : 0],
      {
        title: 'Por método de pago',
        emptyText: 'Sin datos',
        totals: (f, l) => ['TOTAL', fx(`SUM(B${f}:B${l})`, model.totalAmount), fx(`SUM(C${f}:C${l})`, model.totalAmount > 0 ? 1 : 0)],
      }
    );

    writeTable(
      ws,
      ctx,
      nextRow,
      [
        { header: 'Tipo de comprobante' },
        { header: 'Monto', fmt: 'money' },
        { header: '% del total', fmt: 'pct' },
      ],
      model.typeEntries,
      ([l, v]) => [l, v, model.totalAmount > 0 ? v / model.totalAmount : 0],
      {
        title: 'Por tipo de comprobante',
        emptyText: 'Sin datos',
        startCol: 5,
        totals: (f, l) => ['TOTAL', fx(`SUM(F${f}:F${l})`, model.totalAmount), fx(`SUM(G${f}:G${l})`, model.totalAmount > 0 ? 1 : 0)],
      }
    );
    return;
  }

  if (reportId === 'sales_detalle') {
    const isExec = style === 'ejecutivo';
    const ws = addReportSheet(wb, ctx, 'Detalle Ventas', { freezeRow: 5 });

    if (isExec) {
      writeBanner(ws, ctx, 8, 'DETALLE EJECUTIVO DE VENTAS', `Generado: ${ctx.nowStr} · ${model.period}`);
      // Col A: ID, B: Fecha, C: Cliente, D: Método, E: Total, F: Abonado, G: Saldo Pend., H: Estado
      writeTable(
        ws,
        ctx,
        5,
        [
          { header: 'ID Ticket' },
          { header: 'Fecha', fmt: 'center' },
          { header: 'Cliente' },
          { header: 'Método pago', fmt: 'center' },
          { header: 'Total', fmt: 'money' },
          { header: 'Abonado', fmt: 'money' },
          { header: 'Saldo pendiente', fmt: 'money' },
          { header: 'Estado', fmt: 'center' },
        ],
        model.list,
        (sale) => {
          const t = round2(Number(sale.total) || 0);
          const isRet = sale.status === 'returned';
          const isCred = Boolean(sale.isCredit || String(sale.paymentMethod || '').toLowerCase().includes('crédito') || String(sale.paymentMethod || '').toLowerCase().includes('credito'));
          const paid = isRet ? 0 : isCred ? round2(Number(sale.amountPaid) || 0) : t;
          const bal = isRet ? 0 : isCred ? round2(sale.balanceDue !== undefined ? Number(sale.balanceDue) : Math.max(0, t - paid)) : 0;
          return [
            String(sale.id ?? ''),
            sale.date || (typeof sale.createdAt === 'string' ? sale.createdAt.split('T')[0] : ''),
            sale.client || 'Público en General',
            sale.paymentMethod || 'Efectivo',
            t,
            paid,
            bal,
            isRet ? 'DEVUELTA' : 'COMPLETADA',
          ];
        },
        {
          autoFilter: true,
          totals: (f, l) => [
            'TOTAL NETO',
            '',
            `${model.completed.length} completadas`,
            '',
            fx(`SUMIF(H${f}:H${l},"COMPLETADA",E${f}:E${l})`, model.totalAmount),
            fx(`SUMIF(H${f}:H${l},"COMPLETADA",F${f}:F${l})`, model.totalPaidAmount),
            fx(`SUMIF(H${f}:H${l},"COMPLETADA",G${f}:G${l})`, model.totalCreditPending),
            'COMPLETADAS',
          ],
          extraTotalRows:
            model.returned.length > 0
              ? [
                  (f, l) => [
                    'DEVOLUCIONES',
                    '',
                    `${model.returned.length} devuelta(s) (no sumadas)`,
                    '',
                    fx(`SUMIF(H${f}:H${l},"DEVUELTA",E${f}:E${l})`, model.returnedAmount),
                    0,
                    0,
                    'DEVUELTA',
                  ],
                ]
              : undefined,
        }
      );
    } else {
      writeBanner(ws, ctx, 13, 'DETALLE COMPLETO DE TRANSACCIONES', `Generado: ${ctx.nowStr} · ${model.period}`);
      // A:ID, B:Fecha, C:Hora, D:Cliente, E:RNC, F:NCF, G:Tipo, H:Método, I:Total, J:Abonado, K:Saldo Pend., L:Estado, M:Productos
      writeTable(
        ws,
        ctx,
        5,
        [
          { header: 'ID ticket' },
          { header: 'Fecha', fmt: 'center' },
          { header: 'Hora', fmt: 'center' },
          { header: 'Cliente' },
          { header: 'RNC / Cédula' },
          { header: 'NCF' },
          { header: 'Tipo factura', fmt: 'center' },
          { header: 'Método pago', fmt: 'center' },
          { header: 'Total', fmt: 'money' },
          { header: 'Abonado', fmt: 'money' },
          { header: 'Saldo pend.', fmt: 'money' },
          { header: 'Estado', fmt: 'center' },
          { header: 'Productos' },
        ],
        model.list,
        (sale) => {
          const t = round2(Number(sale.total) || 0);
          const isRet = sale.status === 'returned';
          const isCred = Boolean(sale.isCredit || String(sale.paymentMethod || '').toLowerCase().includes('crédito') || String(sale.paymentMethod || '').toLowerCase().includes('credito'));
          const paid = isRet ? 0 : isCred ? round2(Number(sale.amountPaid) || 0) : t;
          const bal = isRet ? 0 : isCred ? round2(sale.balanceDue !== undefined ? Number(sale.balanceDue) : Math.max(0, t - paid)) : 0;
          return [
            String(sale.id ?? ''),
            sale.date || (typeof sale.createdAt === 'string' ? sale.createdAt.split('T')[0] : ''),
            sale.time || '',
            sale.client || 'Público en General',
            sale.clientRnc || '',
            sale.ncf || '',
            sale.invoiceType === 'credito' ? 'Crédito Fiscal' : sale.invoiceType === 'consumo' ? 'Consumo' : 'Ticket',
            sale.paymentMethod || 'Efectivo',
            t,
            paid,
            bal,
            isRet ? 'DEVUELTA' : 'COMPLETADA',
            truncate((Array.isArray(sale.items) ? sale.items : []).map((i: any) => `${i?.name ?? ''} x${i?.quantity ?? 0}`).join(', '), 250),
          ];
        },
        {
          autoFilter: true,
          totals: (f, l) => [
            'TOTAL NETO',
            '',
            '',
            `${model.completed.length} completadas`,
            '',
            '',
            '',
            '',
            fx(`SUMIF(L${f}:L${l},"COMPLETADA",I${f}:I${l})`, model.totalAmount),
            fx(`SUMIF(L${f}:L${l},"COMPLETADA",J${f}:J${l})`, model.totalPaidAmount),
            fx(`SUMIF(L${f}:L${l},"COMPLETADA",K${f}:K${l})`, model.totalCreditPending),
            'COMPLETADAS',
            '',
          ],
          extraTotalRows:
            model.returned.length > 0
              ? [
                  (f, l) => [
                    'DEVOLUCIONES',
                    '',
                    '',
                    `${model.returned.length} devuelta(s) (excluidas)`,
                    '',
                    '',
                    '',
                    '',
                    fx(`SUMIF(L${f}:L${l},"DEVUELTA",I${f}:I${l})`, model.returnedAmount),
                    0,
                    0,
                    'DEVUELTA',
                    '',
                  ],
                ]
              : undefined,
        }
      );
    }

    ws.pageSetup.printTitlesRow = '5:5';
    autoFitColumns(ws, { max: 48 });
  }
}

const SALES_REPORT_LABELS: Record<SalesReportId, string> = {
  sales_resumen: 'Resumen_Ventas',
  sales_detalle: 'Detalle_Ventas',
};

export async function exportSalesHistoryExcelPro(
  sales: any[],
  meta: ExcelExportCompanyMeta = {},
  options: ExcelExportOptions<SalesReportId> = {}
): Promise<ExcelBatchExportResult> {
  const style: ExcelStyleMode = options.style || 'ejecutivo';
  const delivery: ExcelDeliveryMode = options.delivery || 'combined';
  const includeBarChart = options.includeBarChart !== false;
  const reports: SalesReportId[] =
    options.reports && options.reports.length > 0
      ? options.reports
      : style === 'simple'
      ? ['sales_detalle']
      : ['sales_resumen', 'sales_detalle'];

  const model = prepareSalesModel(sales);
  const ctx = makeCtx(
    meta,
    style === 'simple'
      ? 'Historial Simple de Ventas'
      : style === 'ejecutivo'
      ? 'Historial Ejecutivo de Ventas'
      : 'Historial Completo de Ventas'
  );
  const styleTag = style === 'simple' ? 'Simple' : style === 'ejecutivo' ? 'Ejecutivo' : 'Completo';
  const files: ExcelExportFileResult[] = [];

  if (delivery === 'separate') {
    for (const rep of reports) {
      const wb = createWorkbook();
      appendSalesSheet(wb, ctx, model, rep, style, includeBarChart);
      const fileName = `Schopy_${SALES_REPORT_LABELS[rep]}_${styleTag}_${ctx.dateTag}.xlsx`;
      files.push(await persistWorkbook(wb, fileName));
    }
  } else {
    const wb = createWorkbook();
    for (const rep of reports) {
      appendSalesSheet(wb, ctx, model, rep, style, includeBarChart);
    }
    const fileName = `Schopy_Ventas_${styleTag}_${ctx.dateTag}.xlsx`;
    files.push(await persistWorkbook(wb, fileName));
  }

  return {
    fileName: files[0]?.fileName || '',
    savedPath: files[0]?.savedPath || null,
    files,
    count: model.list.length,
  };
}

// ============================================================================
// 4. EXPORTAR ORDEN DE COMPRA PARA UN PROVEEDOR (PLANIFICADOR FASE 4)
// ============================================================================
export async function exportSupplierOrderExcel(
  supplier: { name: string; rnc?: string; contact?: string; phone?: string },
  items: Array<{ code?: string; name: string; stock?: number; minStock?: number; orderQuantity: number; costPrice?: number }>,
  meta: ExcelExportCompanyMeta = {}
): Promise<ExcelExportFileResult> {
  const ctx = makeCtx(meta, `Orden de Compra · ${supplier.name}`);
  const wb = createWorkbook();
  const ws = addReportSheet(wb, ctx, 'Orden de Compra', { freezeRow: 5 });

  writeBanner(
    ws,
    ctx,
    7,
    `ORDEN DE COMPRA · ${supplier.name.toUpperCase()}`,
    `RNC: ${supplier.rnc || 'N/A'} · Contacto: ${supplier.contact || 'N/A'} · Tel: ${supplier.phone || 'N/A'} · ${ctx.nowStr}`
  );

  const totalUnits = items.reduce((s, i) => s + (Number(i.orderQuantity) || 0), 0);
  const totalCost = round2(items.reduce((s, i) => s + (Number(i.orderQuantity) || 0) * (Number(i.costPrice) || 0), 0));

  writeTable(
    ws,
    ctx,
    5,
    [
      { header: 'Código' },
      { header: 'Producto' },
      { header: 'Stock actual', fmt: 'int' },
      { header: 'Stock mín.', fmt: 'int' },
      { header: 'Cantidad a pedir', fmt: 'int' },
      { header: 'Costo unit.', fmt: 'money' },
      { header: 'Subtotal est.', fmt: 'money' },
    ],
    items,
    (it, r) => {
      const qty = Number(it.orderQuantity) || 0;
      const cost = Number(it.costPrice) || 0;
      return [it.code || '', it.name, Number(it.stock) || 0, Number(it.minStock) || 0, qty, cost, fx(`E${r}*F${r}`, round2(qty * cost))];
    },
    {
      autoFilter: true,
      totals: (f, l) => [
        'TOTAL',
        `${items.length} artículo(s)`,
        '',
        '',
        fx(`SUM(E${f}:E${l})`, totalUnits),
        '',
        fx(`SUM(G${f}:G${l})`, totalCost),
      ],
    }
  );

  autoFitColumns(ws, { max: 42 });
  const safeSup = supplier.name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 28) || 'Proveedor';
  const fileName = `Orden_Compra_${safeSup}_${ctx.dateTag}.xlsx`;
  return persistWorkbook(wb, fileName);
}
