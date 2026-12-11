import {
  getSaleBalanceDue,
  getSalePaidAmount,
  type CreditPayment,
} from '../domain/credits';
import { toDayKey } from './dateRanges';
import { addMoney, calcLineTotal, roundMoney } from './money';
import type { TicketStoreInfo } from './ticketPrinter';

export interface CreditStatementCustomerInfo {
  name: string;
  documentId?: string;
  phone?: string;
  address?: string;
}

/** Escapa caracteres HTML especiales para prevenir inyección en documentos térmicos. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildCreditPaymentReceiptHtml(
  sale: any,
  payment: CreditPayment,
  newBalance: number,
  storeInfo: TicketStoreInfo
): string {
  const currency = escapeHtml(storeInfo.currency || '$');
  const companyName = escapeHtml(storeInfo.companyName || 'Mi Negocio');
  const address = storeInfo.address ? escapeHtml(storeInfo.address) : '';
  const phone = storeInfo.phone ? escapeHtml(storeInfo.phone) : '';
  const taxId = storeInfo.taxId ? escapeHtml(storeInfo.taxId) : '';
  const footer = escapeHtml(storeInfo.ticketFooter || '¡Gracias por su pago!');

  const totalSale = roundMoney(Number(sale?.total) || 0);
  const exactNewBalance = Math.max(0, roundMoney(newBalance));
  const previousBalance = addMoney(exactNewBalance, payment.amount);
  const saleId = escapeHtml(sale?.id ?? '');
  const clientName = escapeHtml(sale?.client || 'Cliente');
  const clientRnc = sale?.clientRnc ? escapeHtml(sale.clientRnc) : '';
  const receivedBy = escapeHtml(payment.receivedBy || storeInfo.cashierName || 'Caja');
  const payDate = escapeHtml(payment.date || '');
  const payTime = escapeHtml(payment.time || '');
  const payMethod = escapeHtml(payment.method || 'Efectivo');
  const payNote = payment.note ? escapeHtml(payment.note) : '';

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Recibo de Abono - ${saleId}</title>
      <style>
        @page { margin: 0; size: 80mm auto; }
        body {
          font-family: 'Courier New', Courier, monospace;
          width: 72mm;
          margin: 0 auto;
          padding: 10px 4mm;
          color: #000;
          font-size: 12px;
          line-height: 1.3;
        }
        .center { text-align: center; }
        .bold { font-weight: bold; }
        .row { display: flex; justify-content: space-between; margin-bottom: 4px; }
        .line { border-top: 1px dashed #000; margin: 8px 0; }
        .box { border: 1px solid #000; padding: 5px; margin: 8px 0; text-align: center; font-weight: bold; }
      </style>
    </head>
    <body>
      <div class="center">
        <div class="bold" style="font-size: 15px;">${companyName}</div>
        ${address ? `<div>${address}</div>` : ''}
        ${phone ? `<div>Tel: ${phone}</div>` : ''}
        ${taxId ? `<div>RNC: ${taxId}</div>` : ''}
      </div>
      <div class="box">RECIBO DE ABONO A CRÉDITO</div>
      <div class="row"><span>Fecha:</span><span>${payDate} ${payTime}</span></div>
      <div class="row"><span>Factura:</span><span>#${saleId}</span></div>
      <div class="row"><span>Cliente:</span><span>${clientName}</span></div>
      ${clientRnc ? `<div class="row"><span>RNC/Cédula:</span><span>${clientRnc}</span></div>` : ''}
      <div class="row"><span>Recibido por:</span><span>${receivedBy}</span></div>
      <div class="line"></div>
      <div class="row"><span>Total Factura:</span><span>${currency}${totalSale.toFixed(2)}</span></div>
      <div class="row"><span>Saldo Anterior:</span><span>${currency}${previousBalance.toFixed(2)}</span></div>
      <div class="row bold" style="font-size: 14px;"><span>ABONO RECIBIDO:</span><span>${currency}${roundMoney(payment.amount).toFixed(2)}</span></div>
      <div class="row"><span>Método de Pago:</span><span>${payMethod}</span></div>
      <div class="line"></div>
      <div class="row bold" style="font-size: 14px;">
        <span>SALDO RESTANTE:</span>
        <span>${currency}${exactNewBalance.toFixed(2)}</span>
      </div>
      ${exactNewBalance === 0 ? '<div class="center bold" style="margin-top:6px;">*** CUENTA SALDADA ***</div>' : ''}
      ${payNote ? `<div style="margin-top: 6px; font-size: 11px;">Nota: ${payNote}</div>` : ''}
      <div class="line"></div>
      <div class="center" style="margin-top: 14px; font-size: 11px;">
        <p style="margin: 0 0 4px 0;">${footer}</p>
        <p style="margin: 0;">Schopy POS System</p>
      </div>
    </body>
    </html>
  `;
}

export function buildCustomerAccountStatementHtml(
  customerInfo: CreditStatementCustomerInfo,
  creditSales: readonly any[],
  storeInfo: TicketStoreInfo,
  issuedDateIso: string = toDayKey(new Date())
): string {
  const currency = escapeHtml(storeInfo.currency || '$');
  const companyName = escapeHtml(storeInfo.companyName || 'Mi Negocio');
  const address = storeInfo.address ? escapeHtml(storeInfo.address) : '';
  const phone = storeInfo.phone ? escapeHtml(storeInfo.phone) : '';
  const taxId = storeInfo.taxId ? escapeHtml(storeInfo.taxId) : '';
  const footer = escapeHtml(storeInfo.ticketFooter || '¡Gracias por su preferencia!');
  const custName = escapeHtml(customerInfo.name || 'Cliente');
  const custDoc = customerInfo.documentId ? escapeHtml(customerInfo.documentId) : '';
  const custPhone = customerInfo.phone ? escapeHtml(customerInfo.phone) : '';
  const safeIssued = escapeHtml(issuedDateIso);

  const pendingSales = (creditSales || []).filter((s) => getSaleBalanceDue(s) > 0);
  const totalPending = addMoney(...pendingSales.map((s) => getSaleBalanceDue(s)));
  const totalPaid = addMoney(...(creditSales || []).map((s) => getSalePaidAmount(s)));

  const invoicesHtml =
    pendingSales.length === 0
      ? '<div class="center" style="margin: 10px 0;">Cuenta al día (sin saldo pendiente)</div>'
      : pendingSales
          .map((sale) => {
            const items = Array.isArray(sale.items) ? sale.items : [];
            const itemsRows = items
              .map((it: any) => {
                const qty = Number(it.quantity) || 1;
                const price = Number(it.price) || 0;
                const disc = Number(it.discount) || 0;
                const lineTotal = calcLineTotal(price, qty, disc);
                const itemName = escapeHtml(it.name || 'Artículo');
                return `<div class="row" style="font-size:11px;"><span>${qty}x ${itemName}</span><span>${currency}${lineTotal.toFixed(2)}</span></div>`;
              })
              .join('');
            const bal = getSaleBalanceDue(sale);
            const paid = getSalePaidAmount(sale);
            const totalSale = roundMoney(Number(sale.total) || 0);
            return `
              <div class="line"></div>
              <div class="row bold"><span>Factura #${escapeHtml(sale.id)}</span><span>${escapeHtml(sale.date || '')}</span></div>
              ${sale.dueDate ? `<div class="row" style="font-size:11px;"><span>Fecha de pago:</span><span>${escapeHtml(sale.dueDate)}</span></div>` : ''}
              ${itemsRows}
              <div class="row" style="font-size:11px; margin-top:4px;"><span>Total: ${currency}${totalSale.toFixed(2)}</span><span>Abonado: ${currency}${paid.toFixed(2)}</span></div>
              <div class="row bold"><span>Saldo factura:</span><span>${currency}${bal.toFixed(2)}</span></div>
            `;
          })
          .join('');

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Estado de Cuenta - ${custName}</title>
      <style>
        @page { margin: 0; size: 80mm auto; }
        body {
          font-family: 'Courier New', Courier, monospace;
          width: 72mm;
          margin: 0 auto;
          padding: 10px 4mm;
          color: #000;
          font-size: 12px;
          line-height: 1.3;
        }
        .center { text-align: center; }
        .bold { font-weight: bold; }
        .row { display: flex; justify-content: space-between; margin-bottom: 3px; gap: 6px; }
        .line { border-top: 1px dashed #000; margin: 7px 0; }
        .box { border: 1px solid #000; padding: 5px; margin: 8px 0; text-align: center; font-weight: bold; }
      </style>
    </head>
    <body>
      <div class="center">
        <div class="bold" style="font-size: 15px;">${companyName}</div>
        ${address ? `<div>${address}</div>` : ''}
        ${phone ? `<div>Tel: ${phone}</div>` : ''}
        ${taxId ? `<div>RNC: ${taxId}</div>` : ''}
      </div>
      <div class="box">ESTADO DE CUENTA DE CRÉDITO</div>
      <div class="row"><span>Emitido:</span><span>${safeIssued}</span></div>
      <div class="row"><span>Cliente:</span><span>${custName}</span></div>
      ${custDoc ? `<div class="row"><span>RNC/Cédula:</span><span>${custDoc}</span></div>` : ''}
      ${custPhone ? `<div class="row"><span>Teléfono:</span><span>${custPhone}</span></div>` : ''}
      ${invoicesHtml}
      <div class="line"></div>
      <div class="row"><span>Total Abonado Histórico:</span><span>${currency}${totalPaid.toFixed(2)}</span></div>
      <div class="row bold" style="font-size: 14px;"><span>SALDO TOTAL PENDIENTE:</span><span>${currency}${totalPending.toFixed(2)}</span></div>
      <div class="line"></div>
      <div class="center" style="margin-top: 12px; font-size: 11px;">
        <p style="margin: 0 0 4px 0;">${footer}</p>
        <p style="margin: 0;">Schopy POS</p>
      </div>
    </body>
    </html>
  `;
}

function printHtmlInHiddenIframe(html: string): boolean {
  if (typeof document === 'undefined') return false;
  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.body.appendChild(iframe);

  const printDoc = iframe.contentWindow?.document;
  if (!printDoc) {
    document.body.removeChild(iframe);
    return false;
  }

  printDoc.open();
  printDoc.write(html);
  printDoc.close();

  const win = iframe.contentWindow;
  if (win) {
    setTimeout(() => {
      win.focus();
      win.print();
    }, 80);
  }
  setTimeout(() => {
    if (document.body.contains(iframe)) document.body.removeChild(iframe);
  }, 5000);
  return true;
}

export function printCreditPaymentReceipt(
  sale: any,
  payment: CreditPayment,
  newBalance: number,
  storeInfo: TicketStoreInfo
): boolean {
  if (!sale || !payment) return false;
  return printHtmlInHiddenIframe(
    buildCreditPaymentReceiptHtml(sale, payment, newBalance, storeInfo)
  );
}

export function printCustomerAccountStatement(
  customerInfo: CreditStatementCustomerInfo,
  creditSales: readonly any[],
  storeInfo: TicketStoreInfo
): boolean {
  return printHtmlInHiddenIframe(
    buildCustomerAccountStatementHtml(customerInfo, creditSales, storeInfo)
  );
}

