import { normalizeString } from './searchEngine';
import type { TicketStoreInfo } from './ticketPrinter';
import { addMoney, calcLineTotal, roundMoney as exactRoundMoney, subMoney } from './money';

export type PaymentChannel = 'Efectivo' | 'Tarjeta' | 'Transferencia';

export interface CreditPayment {
  id: string;
  date: string;
  time: string;
  amount: number;
  method: PaymentChannel;
  note?: string;
  receivedBy?: string;
  isDownPayment?: boolean;
}

export const roundMoney = (value: number): number => exactRoundMoney(value);

export function isCreditSale(sale: any): boolean {
  if (!sale) return false;
  if (sale.isCredit === true) return true;
  const method = String(sale.paymentMethod || '').trim().toLowerCase();
  return method === 'crédito' || method === 'credito';
}

export function getCreditPayments(sale: any): CreditPayment[] {
  if (!sale || !Array.isArray(sale.creditPayments)) return [];
  return sale.creditPayments
    .filter((p: any) => p && Number(p.amount) > 0)
    .map((p: any, idx: number) => ({
      id: String(p.id || `ABP-${sale.id || 'S'}-${idx}`),
      date: String(p.date || sale.date || ''),
      time: String(p.time || ''),
      amount: roundMoney(Number(p.amount) || 0),
      method: (p.method === 'Tarjeta' || p.method === 'Transferencia' ? p.method : 'Efectivo') as PaymentChannel,
      note: p.note ? String(p.note) : '',
      receivedBy: p.receivedBy ? String(p.receivedBy) : '',
      isDownPayment: Boolean(p.isDownPayment),
    }));
}

export function getSalePaidAmount(sale: any): number {
  if (!sale || sale.status === 'returned') return 0;
  const total = roundMoney(Number(sale.total) || 0);
  if (!isCreditSale(sale)) return total;

  const payments = getCreditPayments(sale);
  if (payments.length > 0) {
    const sum = addMoney(...payments.map((p) => p.amount));
    return Math.min(total, Math.max(0, sum));
  }
  if (sale.amountPaid !== undefined && sale.amountPaid !== null) {
    return Math.min(total, Math.max(0, roundMoney(Number(sale.amountPaid) || 0)));
  }
  return 0;
}

export function getSaleBalanceDue(sale: any): number {
  if (!sale || sale.status === 'returned') return 0;
  if (!isCreditSale(sale)) return 0;
  const total = roundMoney(Number(sale.total) || 0);
  const paid = getSalePaidAmount(sale);
  const computed = Math.max(0, subMoney(total, paid));
  return computed <= 0.01 ? 0 : computed;
}

export function getCreditStatus(sale: any): 'paid' | 'partial' | 'pending' {
  const balance = getSaleBalanceDue(sale);
  if (balance <= 0.01) return 'paid';
  const paid = getSalePaidAmount(sale);
  return paid > 0.01 ? 'partial' : 'pending';
}

export function isCreditOverdue(sale: any, todayIso?: string): boolean {
  if (!isCreditSale(sale) || sale.status === 'returned') return false;
  if (getSaleBalanceDue(sale) <= 0.01) return false;
  const due = String(sale.dueDate || '').trim();
  if (!due) return false;
  const today = todayIso || new Date().toISOString().split('T')[0];
  return due < today;
}

export function getDaysBetweenIso(fromIso: string, toIso?: string): number | null {
  const fromStr = String(fromIso || '').trim().slice(0, 10);
  if (!fromStr) return null;
  const toStr = String(toIso || new Date().toISOString().split('T')[0]).trim().slice(0, 10);
  const fromDate = new Date(`${fromStr}T12:00:00`);
  const toDate = new Date(`${toStr}T12:00:00`);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return null;
  return Math.round((toDate.getTime() - fromDate.getTime()) / (1000 * 60 * 60 * 24));
}

export function addDaysToIsoDate(baseIso: string, days: number): string {
  const parsed = baseIso ? new Date(`${baseIso}T12:00:00`) : new Date();
  if (Number.isNaN(parsed.getTime())) {
    const now = new Date();
    now.setDate(now.getDate() + days);
    return now.toISOString().split('T')[0];
  }
  parsed.setDate(parsed.getDate() + days);
  return parsed.toISOString().split('T')[0];
}

export function saleBelongsToCustomer(sale: any, customer: any): boolean {
  if (!sale || !customer) return false;
  if (customer.id && (sale.creditCustomerId === customer.id || sale.customerId === customer.id)) {
    return true;
  }
  const custDoc = String(customer.documentId || '').replace(/[^0-9a-zA-Z]/g, '').toLowerCase();
  const saleDoc = String(sale.clientRnc || '').replace(/[^0-9a-zA-Z]/g, '').toLowerCase();
  if (custDoc && saleDoc && custDoc === saleDoc) {
    return true;
  }
  const custName = normalizeString(String(customer.name || ''));
  const saleName = normalizeString(String(sale.client || ''));
  if (custName && saleName && custName === saleName) {
    return true;
  }
  return false;
}

export function printCreditPaymentReceipt(
  sale: any,
  payment: CreditPayment,
  newBalance: number,
  storeInfo: TicketStoreInfo
): boolean {
  if (!sale || !payment) return false;

  const currency = storeInfo.currency || '$';
  const companyName = storeInfo.companyName || 'Mi Negocio';
  const address = storeInfo.address || '';
  const phone = storeInfo.phone || '';
  const taxId = storeInfo.taxId || '';
  const footer = storeInfo.ticketFooter || '¡Gracias por su pago!';

  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.body.appendChild(iframe);

  const printDoc = iframe.contentWindow?.document;
  if (!printDoc) {
    document.body.removeChild(iframe);
    return false;
  }

  const totalSale = roundMoney(Number(sale.total) || 0);
  const previousBalance = roundMoney(newBalance + payment.amount);

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Recibo de Abono - ${sale.id}</title>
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
      <div class="row"><span>Fecha:</span><span>${payment.date} ${payment.time}</span></div>
      <div class="row"><span>Factura:</span><span>#${sale.id}</span></div>
      <div class="row"><span>Cliente:</span><span>${sale.client || 'Cliente'}</span></div>
      ${sale.clientRnc ? `<div class="row"><span>RNC/Cédula:</span><span>${sale.clientRnc}</span></div>` : ''}
      <div class="row"><span>Recibido por:</span><span>${payment.receivedBy || storeInfo.cashierName || 'Caja'}</span></div>
      <div class="line"></div>
      <div class="row"><span>Total Factura:</span><span>${currency}${totalSale.toFixed(2)}</span></div>
      <div class="row"><span>Saldo Anterior:</span><span>${currency}${previousBalance.toFixed(2)}</span></div>
      <div class="row bold" style="font-size: 14px;"><span>ABONO RECIBIDO:</span><span>${currency}${payment.amount.toFixed(2)}</span></div>
      <div class="row"><span>Método de Pago:</span><span>${payment.method}</span></div>
      <div class="line"></div>
      <div class="row bold" style="font-size: 14px;">
        <span>SALDO RESTANTE:</span>
        <span>${currency}${Math.max(0, newBalance).toFixed(2)}</span>
      </div>
      ${newBalance <= 0.01 ? '<div class="center bold" style="margin-top:6px;">*** CUENTA SALDADA ***</div>' : ''}
      ${payment.note ? `<div style="margin-top: 6px; font-size: 11px;">Nota: ${payment.note}</div>` : ''}
      <div class="line"></div>
      <div class="center" style="margin-top: 14px; font-size: 11px;">
        <p style="margin: 0 0 4px 0;">${footer}</p>
        <p style="margin: 0;">Schopy POS System</p>
      </div>
    </body>
    </html>
  `;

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

export function printCustomerAccountStatement(
  customerInfo: { name: string; documentId?: string; phone?: string; address?: string },
  creditSales: any[],
  storeInfo: TicketStoreInfo
): boolean {
  const currency = storeInfo.currency || '$';
  const companyName = storeInfo.companyName || 'Mi Negocio';
  const address = storeInfo.address || '';
  const phone = storeInfo.phone || '';
  const taxId = storeInfo.taxId || '';
  const footer = storeInfo.ticketFooter || '¡Gracias por su preferencia!';

  const pendingSales = creditSales.filter((s) => getSaleBalanceDue(s) > 0.01);
  const totalPending = roundMoney(pendingSales.reduce((acc, s) => acc + getSaleBalanceDue(s), 0));
  const totalPaid = roundMoney(creditSales.reduce((acc, s) => acc + getSalePaidAmount(s), 0));
  const todayStr = new Date().toISOString().split('T')[0];

  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.body.appendChild(iframe);

  const printDoc = iframe.contentWindow?.document;
  if (!printDoc) {
    document.body.removeChild(iframe);
    return false;
  }

  const invoicesHtml = pendingSales.length === 0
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
              return `<div class="row" style="font-size:11px;"><span>${qty}x ${it.name || 'Artículo'}</span><span>${currency}${lineTotal.toFixed(2)}</span></div>`;
            })
            .join('');
          const bal = getSaleBalanceDue(sale);
          const paid = getSalePaidAmount(sale);
          return `
            <div class="line"></div>
            <div class="row bold"><span>Factura #${sale.id}</span><span>${sale.date || ''}</span></div>
            ${sale.dueDate ? `<div class="row" style="font-size:11px;"><span>Fecha de pago:</span><span>${sale.dueDate}</span></div>` : ''}
            ${itemsRows}
            <div class="row" style="font-size:11px; margin-top:4px;"><span>Total: ${currency}${(Number(sale.total) || 0).toFixed(2)}</span><span>Abonado: ${currency}${paid.toFixed(2)}</span></div>
            <div class="row bold"><span>Saldo factura:</span><span>${currency}${bal.toFixed(2)}</span></div>
          `;
        })
        .join('');

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Estado de Cuenta - ${customerInfo.name}</title>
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
      <div class="row"><span>Emitido:</span><span>${todayStr}</span></div>
      <div class="row"><span>Cliente:</span><span>${customerInfo.name}</span></div>
      ${customerInfo.documentId ? `<div class="row"><span>RNC/Cédula:</span><span>${customerInfo.documentId}</span></div>` : ''}
      ${customerInfo.phone ? `<div class="row"><span>Teléfono:</span><span>${customerInfo.phone}</span></div>` : ''}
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

