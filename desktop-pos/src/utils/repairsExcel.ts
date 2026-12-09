import ExcelJS from 'exceljs';
import { REPAIR_STATUS_META, getRepairBalance, getRepairTotal, type RepairOrder } from '../firebase/repairsService';
import { getRepairTimeInfo } from './repairTime';

function createWorkbook(): ExcelJS.Workbook {
  const Ctor: any =
    (ExcelJS as any)?.Workbook || (ExcelJS as any)?.default?.Workbook || (globalThis as any)?.ExcelJS?.Workbook;
  if (!Ctor) throw new Error('No se pudo inicializar el motor ExcelJS');
  return new Ctor();
}

const fmtDate = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleString('es-DO', { dateStyle: 'short', timeStyle: 'short' });
};

/** Exporta las órdenes de Servicio Técnico a una hoja de Excel con estilo. */
export async function exportRepairsToExcel(
  repairs: RepairOrder[],
  opts: { companyName?: string; currency?: string; logoUrl?: string } = {}
) {
  const wb = createWorkbook();
  wb.creator = 'Schopy POS';
  wb.created = new Date();
  const ws = wb.addWorksheet('Servicio Técnico', { views: [{ state: 'frozen', ySplit: 3 }] });

  const columns = [
    { header: 'Orden', key: 'order', width: 9 },
    { header: 'Código', key: 'barcode', width: 13 },
    { header: 'Recibido', key: 'received', width: 17 },
    { header: 'Cliente', key: 'customer', width: 24 },
    { header: 'Teléfono', key: 'phone', width: 15 },
    { header: 'Marca', key: 'brand', width: 12 },
    { header: 'Modelo', key: 'model', width: 20 },
    { header: 'IMEI / Serial', key: 'imei', width: 20 },
    { header: 'Cant.', key: 'qty', width: 7 },
    { header: 'Fallo', key: 'issue', width: 34 },
    { header: 'Diagnóstico', key: 'diagnosis', width: 30 },
    { header: 'Técnico', key: 'tech', width: 15 },
    { header: 'Estado', key: 'status', width: 18 },
    { header: 'Tiempo en taller', key: 'time', width: 15 },
    { header: 'Total', key: 'total', width: 12 },
    { header: 'Abono', key: 'deposit', width: 12 },
    { header: 'Saldo', key: 'balance', width: 12 },
    { header: 'Entregado', key: 'delivered', width: 17 },
  ];
  ws.columns = columns.map((c) => ({ key: c.key, width: c.width }));

  const hasLogo = Boolean(opts.logoUrl && /^data:image\/(png|jpe?g);base64,/i.test(opts.logoUrl));
  const titleStartCol = hasLogo ? 2 : 1;
  if (hasLogo && opts.logoUrl) {
    try {
      const ext: 'png' | 'jpeg' = /data:image\/jpe?g/i.test(opts.logoUrl) ? 'jpeg' : 'png';
      const imgId = wb.addImage({ base64: opts.logoUrl, extension: ext });
      ws.addImage(imgId, { tl: { col: 0.1, row: 0.1 }, ext: { width: 42, height: 42 } });
      ws.getRow(1).height = 24;
      ws.getRow(2).height = 22;
    } catch {
      /* sin logo */
    }
  }

  const lastCol = columns.length;
  ws.mergeCells(1, titleStartCol, 1, lastCol);
  const title = ws.getCell(1, titleStartCol);
  title.value = `${opts.companyName || 'Mi Negocio'} · Servicio Técnico`;
  title.font = { bold: true, size: 15, color: { argb: 'FF1E293B' } };
  ws.mergeCells(2, titleStartCol, 2, lastCol);
  const sub = ws.getCell(2, titleStartCol);
  sub.value = `Generado: ${new Date().toLocaleString('es-DO')} · ${repairs.length} órdenes`;
  sub.font = { italic: true, size: 10, color: { argb: 'FF64748B' } };

  const header = ws.getRow(3);
  columns.forEach((c, i) => {
    const cell = header.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  header.height = 22;

  const moneyFmt = `"${opts.currency || 'RD$'}"#,##0.00`;
  const now = Date.now();
  repairs.forEach((r, idx) => {
    const meta = REPAIR_STATUS_META[r.status] || REPAIR_STATUS_META.recibido;
    const row = ws.addRow({
      order: `#${String(r.orderNumber).padStart(4, '0')}`,
      barcode: r.barcode,
      received: fmtDate(r.receivedAt),
      customer: r.customerName,
      phone: r.customerPhone,
      brand: r.brand,
      model: r.model,
      imei: r.serialImei,
      qty: Number(r.quantity) || 1,
      issue: r.reportedIssue,
      diagnosis: r.technicalDiagnosis,
      tech: r.assignedTechnician,
      status: meta.label,
      time: getRepairTimeInfo(r, now).label,
      total: getRepairTotal(r),
      deposit: Number(r.deposit) || 0,
      balance: getRepairBalance(r),
      delivered: fmtDate(r.deliveredAt),
    });
    row.eachCell((cell) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
      cell.alignment = { vertical: 'top', wrapText: true };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
    });
    ['total', 'deposit', 'balance'].forEach((k) => (row.getCell(k).numFmt = moneyFmt));
    const statusCell = row.getCell('status');
    statusCell.font = { bold: true, color: { argb: `FF${meta.color.replace('#', '')}` } };
  });

  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: lastCol } };

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Servicio_Tecnico_${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
