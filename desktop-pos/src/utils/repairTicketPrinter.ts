import { renderBarcodeSvgMarkup } from './barcodeUtils';
import { getRepairBalance, getRepairTotal, type RepairOrder } from '../firebase/repairsService';

/**
 * Impresión térmica aislada (iframe) de las órdenes de Servicio Técnico:
 * ticket del cliente, orden técnica para el taller y etiqueta para pegar al móvil.
 */

export type RepairPaperWidth = 80 | 58;

export interface RepairStoreInfo {
  companyName?: string;
  logoUrl?: string;
  taxId?: string;
  address?: string;
  phone?: string;
  currency?: string;
  ticketFooter?: string;
}

export interface RepairPrintInclude {
  client?: boolean;
  tech?: boolean;
  label?: boolean;
}

export interface RepairPrintOptions {
  paperWidth?: RepairPaperWidth;
  include?: RepairPrintInclude;
}

const CHECKLIST = ['Enciende', 'Carga', 'Pantalla', 'Táctil', 'Señal', 'Audio', 'Cámaras', 'Botones'];

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const nl2br = (value: unknown) => escapeHtml(value).replace(/\r?\n/g, '<br>');

export const formatOrderNumber = (n: number | string | undefined) => `#${String(Number(n) || 0).padStart(4, '0')}`;

const fmtMoney = (value: number, currency: string) =>
  `${currency}${(Number(value) || 0).toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fmtDate = (iso?: string, withTime = true) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString('es-DO', { day: '2-digit', month: '2-digit', year: 'numeric' });
  if (!withTime) return date;
  const time = d.toLocaleTimeString('es-DO', { hour: '2-digit', minute: '2-digit' });
  return `${date} ${time}`;
};

const barcodeSvg = (code: string, big: boolean, paperWidth: RepairPaperWidth) => {
  const narrow = paperWidth === 58;
  const svg = renderBarcodeSvgMarkup(code, 'CODE128', {
    barWidth: big ? (narrow ? 1.6 : 2.2) : narrow ? 1.3 : 1.7,
    barHeight: big ? (narrow ? 48 : 60) : narrow ? 30 : 36,
    fontSize: big ? 15 : 12,
    displayValue: true,
  });
  return svg
    ? `<div class="barcode">${svg}</div>`
    : `<div class="center bold" style="font-size:16px;">${escapeHtml(code)}</div>`;
};

const row = (label: string, value: string, bold = false) =>
  `<div class="row${bold ? ' bold' : ''}"><span>${label}</span><span class="val">${value}</span></div>`;

const storeHeader = (store: RepairStoreInfo) => `
  ${store.logoUrl ? `<img src="${store.logoUrl}" class="store-logo" alt="Logo" />` : ''}
  <div class="center bold" style="font-size:15px;margin-bottom:3px;">${escapeHtml(store.companyName || 'Mi Negocio')}</div>
  ${store.taxId ? `<div class="center">RNC: ${escapeHtml(store.taxId)}</div>` : ''}
  ${store.address ? `<div class="center">${escapeHtml(store.address)}</div>` : ''}
  ${store.phone ? `<div class="center">Tel: ${escapeHtml(store.phone)}</div>` : ''}
`;

const deviceName = (o: RepairOrder) => escapeHtml([o.brand, o.model].filter(Boolean).join(' ') || 'Equipo');

const accessoriesText = (o: RepairOrder) =>
  Array.isArray(o.accessories) && o.accessories.length ? escapeHtml(o.accessories.join(', ')) : 'Ninguno';

export function buildClientTicketHtml(
  order: RepairOrder,
  store: RepairStoreInfo,
  paperWidth: RepairPaperWidth = 80
): string {
  const currency = store.currency || '$';
  const total = getRepairTotal(order);
  const balance = getRepairBalance(order);
  return `
  <section class="ticket">
    ${storeHeader(store)}
    <div class="tag">COPIA CLIENTE · SERVICIO TÉCNICO</div>
    ${row('Orden:', `<b style="font-size:14px;">${formatOrderNumber(order.orderNumber)}</b>`)}
    ${row('Fecha:', escapeHtml(fmtDate(order.receivedAt)))}
    ${order.estimatedDeliveryAt ? row('Entrega est.:', escapeHtml(fmtDate(order.estimatedDeliveryAt, false))) : ''}
    <div class="line"></div>
    ${row('Cliente:', escapeHtml(order.customerName))}
    ${order.customerPhone ? row('Teléfono:', escapeHtml(order.customerPhone)) : ''}
    <div class="line"></div>
    ${row('Equipo:', deviceName(order), true)}
    ${order.serialImei ? row('IMEI/Serial:', escapeHtml(order.serialImei)) : ''}
    ${row('Cantidad:', String(order.quantity || 1))}
    ${row('Accesorios:', accessoriesText(order))}
    <div class="block"><b>Falla reportada:</b><br>${nl2br(order.reportedIssue)}</div>
    <div class="line"></div>
    ${row(Number(order.finalCost) > 0 ? 'Precio final:' : 'Precio estimado:', escapeHtml(fmtMoney(total, currency)))}
    ${row('Abono:', escapeHtml(fmtMoney(order.deposit, currency)))}
    ${row('SALDO PENDIENTE:', escapeHtml(fmtMoney(balance, currency)), true)}
    <div class="line"></div>
    <div class="small">
      • Presente este ticket para retirar su equipo.<br>
      • Equipos no retirados en 60 días se consideran abandonados y el negocio no se hace responsable por ellos.<br>
      • La garantía cubre solo la reparación realizada; no cubre golpes, humedad ni manipulación por terceros.<br>
      • No nos hacemos responsables por la información contenida en el equipo.
    </div>
    <div class="sign">Firma del cliente</div>
    ${barcodeSvg(order.barcode, false, paperWidth)}
    ${store.ticketFooter ? `<div class="center small" style="margin-top:6px;">${escapeHtml(store.ticketFooter)}</div>` : ''}
  </section>`;
}

export function buildTechTicketHtml(
  order: RepairOrder,
  store: RepairStoreInfo,
  paperWidth: RepairPaperWidth = 80
): string {
  const checklist = CHECKLIST.map((c) => `<div class="check"><span class="box"></span>${c}</div>`).join('');
  return `
  <section class="ticket">
    ${store.logoUrl ? `<img src="${store.logoUrl}" class="store-logo store-logo-sm" alt="Logo" />` : ''}
    ${store.companyName ? `<div class="center bold small" style="margin-bottom:2px;">${escapeHtml(store.companyName)}</div>` : ''}
    <div class="tag">ORDEN TÉCNICA · TALLER</div>
    ${barcodeSvg(order.barcode, true, paperWidth)}
    <div class="center bold" style="font-size:20px;margin:4px 0;">${formatOrderNumber(order.orderNumber)}</div>
    ${row('Entrada:', escapeHtml(fmtDate(order.receivedAt)))}
    ${row('Entrega est.:', escapeHtml(fmtDate(order.estimatedDeliveryAt, false) || '—'))}
    ${order.assignedTechnician ? row('Técnico:', escapeHtml(order.assignedTechnician)) : ''}
    <div class="line"></div>
    ${row('Equipo:', deviceName(order), true)}
    ${row('IMEI/Serial:', escapeHtml(order.serialImei || '—'))}
    ${row('Nº móvil:', escapeHtml(order.devicePhoneNumber || '—'))}
    ${row('Cantidad:', String(order.quantity || 1))}
    <div class="unlock">CLAVE/PATRÓN: ${escapeHtml(order.unlockCode || 'Sin clave')}</div>
    ${row('Accesorios:', accessoriesText(order))}
    ${row('Cliente:', `${escapeHtml(order.customerName)}${order.customerPhone ? ` · ${escapeHtml(order.customerPhone)}` : ''}`)}
    <div class="block"><b>FALLA DETALLADA:</b><br>${nl2br(order.reportedIssue)}</div>
    ${order.technicalDiagnosis ? `<div class="block"><b>Diagnóstico:</b><br>${nl2br(order.technicalDiagnosis)}</div>` : ''}
    <div class="line"></div>
    <div class="bold" style="margin-bottom:4px;">Revisión al recibir:</div>
    <div class="checks">${checklist}</div>
    <div class="line"></div>
    <div class="bold">Notas / Repuestos:</div>
    <div class="wline"></div><div class="wline"></div><div class="wline"></div><div class="wline"></div>
    <div class="sign">Firma del técnico</div>
  </section>`;
}

export function buildDeviceLabelHtml(
  order: RepairOrder,
  _store: RepairStoreInfo,
  paperWidth: RepairPaperWidth = 80
): string {
  const qty = Math.max(1, Math.min(50, Math.floor(Number(order.quantity) || 1)));
  const issue = String(order.reportedIssue || '').replace(/\s+/g, ' ').trim();
  const shortIssue = issue.length > 60 ? `${issue.slice(0, 57)}...` : issue;
  const one = (i: number) => `
    <div class="label">
      ${barcodeSvg(order.barcode, false, paperWidth)}
      <div class="row bold" style="font-size:13px;"><span>${formatOrderNumber(order.orderNumber)}</span><span>${qty > 1 ? `${i + 1}/${qty}` : escapeHtml(fmtDate(order.receivedAt, false))}</span></div>
      <div class="bold">${deviceName(order)}</div>
      <div>${escapeHtml(order.customerName)}${order.customerPhone ? ` · ${escapeHtml(order.customerPhone)}` : ''}</div>
      ${order.serialImei ? `<div>IMEI: ${escapeHtml(order.serialImei)}</div>` : ''}
      <div class="small">Falla: ${escapeHtml(shortIssue)}</div>
      ${qty > 1 ? `<div class="small">${escapeHtml(fmtDate(order.receivedAt, false))}</div>` : ''}
    </div>`;
  return `
  <section class="ticket">
    <div class="tag">ETIQUETA MÓVIL</div>
    ${Array.from({ length: qty }, (_, i) => one(i)).join('<div class="minicut"></div>')}
  </section>`;
}

export function buildRepairStyles(paperWidth: RepairPaperWidth = 80): string {
  const bodyWidth = paperWidth === 58 ? '50mm' : '72mm';
  const fontSize = paperWidth === 58 ? '10.5px' : '12px';
  return `
    @page { margin: 0; size: ${paperWidth}mm auto; }
    * { box-sizing: border-box; }
    html, body { background: #fff; }
    body { font-family: 'Courier New', Courier, monospace; width: ${bodyWidth}; margin: 0 auto; padding: 8px 0;
      color: #000; font-size: ${fontSize}; line-height: 1.25; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .center { text-align: center; }
    .bold { font-weight: bold; }
    .small { font-size: 0.85em; }
    .row { display: flex; justify-content: space-between; gap: 6px; margin-bottom: 2px; }
    .row .val { text-align: right; word-break: break-word; }
    .line { border-top: 1px dashed #000; margin: 6px 0; }
    .tag { text-align: center; font-weight: bold; border: 1.5px solid #000; padding: 3px; margin: 6px 0; letter-spacing: 0.5px; }
    .block { margin: 5px 0; word-break: break-word; }
    .unlock { border: 2px solid #000; padding: 4px; margin: 5px 0; font-weight: bold; font-size: 1.15em; text-align: center; word-break: break-all; }
    .checks { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 8px; }
    .check { display: flex; align-items: center; gap: 4px; }
    .box { display: inline-block; width: 11px; height: 11px; border: 1.5px solid #000; flex-shrink: 0; }
    .wline { border-bottom: 1px solid #000; height: 16px; }
    .sign { margin-top: 28px; border-top: 1px solid #000; text-align: center; padding-top: 2px; font-size: 0.9em; }
    .barcode { margin: 6px 0 2px; text-align: center; }
    .barcode svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
    .store-logo { max-width: ${paperWidth === 58 ? '38mm' : '48mm'}; max-height: ${paperWidth === 58 ? '16mm' : '20mm'}; width: auto; height: auto; object-fit: contain; display: block; margin: 0 auto 5px; filter: grayscale(100%) contrast(1.15); }
    .store-logo-sm { max-width: ${paperWidth === 58 ? '28mm' : '34mm'}; max-height: 12mm; margin-bottom: 3px; }
    .label { border: 1px solid #000; padding: 4px; margin: 4px 0; page-break-inside: avoid; }
    .minicut { border-top: 1px dotted #000; margin: 4px 0; }
    .cut { text-align: center; border-top: 2px dashed #000; margin: 14px 0 10px; padding-top: 2px; font-size: 10px; }
    .ticket { page-break-inside: avoid; }
  `;
}

/** Documento HTML completo (sirve para la vista previa y para imprimir). */
export function buildRepairPrintDocument(
  order: RepairOrder,
  store: RepairStoreInfo,
  options: RepairPrintOptions = {}
): string {
  const paperWidth: RepairPaperWidth = options.paperWidth === 58 ? 58 : 80;
  const include = options.include || { client: true, tech: true, label: true };
  const sections: string[] = [];
  if (include.client) sections.push(buildClientTicketHtml(order, store, paperWidth));
  if (include.tech) sections.push(buildTechTicketHtml(order, store, paperWidth));
  if (include.label) sections.push(buildDeviceLabelHtml(order, store, paperWidth));
  const body = sections.join('<div class="cut">✂ - - - - cortar aquí - - - -</div>');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Orden ${escapeHtml(
    formatOrderNumber(order.orderNumber)
  )}</title><style>${buildRepairStyles(paperWidth)}</style></head><body>${body}</body></html>`;
}

/** Imprime las secciones elegidas en UN solo trabajo de impresión, separadas por líneas de corte. */
export function printRepairTickets(order: RepairOrder, store: RepairStoreInfo, options: RepairPrintOptions = {}): boolean {
  if (!order) return false;
  const include = options.include || { client: true, tech: true, label: true };
  if (!include.client && !include.tech && !include.label) return false;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';
  document.body.appendChild(iframe);

  const printDocument = iframe.contentWindow?.document;
  if (!printDocument) {
    document.body.removeChild(iframe);
    return false;
  }

  printDocument.open();
  printDocument.write(buildRepairPrintDocument(order, store, { ...options, include }));
  printDocument.close();

  const doPrint = () => {
    const win = iframe.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }
    setTimeout(() => {
      if (document.body.contains(iframe)) document.body.removeChild(iframe);
    }, 5000);
  };
  // Pequeña espera para que el SVG quede maquetado antes de imprimir
  setTimeout(doPrint, 150);
  return true;
}
