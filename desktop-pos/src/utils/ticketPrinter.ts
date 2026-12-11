import { getSaleBalanceDue, getSalePaidAmount, isCreditSale } from '../domain/credits';

export interface TicketStoreInfo {
  companyName?: string;
  address?: string;
  phone?: string;
  taxId?: string;
  ticketFooter?: string;
  cashierName?: string;
  currency?: string;
  logoUrl?: string;
}

export function printSaleTicket(sale: any, storeInfo: TicketStoreInfo, isCopy = false): boolean {
  if (!sale) return false;

  const currency = storeInfo.currency || '$';
  const companyName = storeInfo.companyName || 'Mi Negocio';
  const address = storeInfo.address || '';
  const phone = storeInfo.phone || '';
  const taxId = storeInfo.taxId || '';
  const footer = storeInfo.ticketFooter || '¡Gracias por su compra!';
  const cashierName = storeInfo.cashierName || 'Caja';

  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.body.appendChild(iframe);

  const printDocument = iframe.contentWindow?.document;
  if (!printDocument) {
    document.body.removeChild(iframe);
    return false;
  }

  let itemsHtml = '';
  (sale.items || []).forEach((item: any) => {
    const qty = Number(item.quantity) || 1;
    const unitTag = item.unitOfMeasure && item.unitOfMeasure !== 'Unidad' ? ` ${item.unitOfMeasure}` : '';
    const price = Number(item.price) || 0;
    const discount = Number(item.discount) || 0;
    const itemTotal = (price * qty * (1 - discount / 100)).toFixed(2);
    const metaParts = [
      item.size ? `Talla ${item.size}` : '',
      item.color || '',
      item.imeiSerial ? `IMEI ${item.imeiSerial}` : '',
    ].filter(Boolean);
    itemsHtml += `
      <tr>
        <td style="padding: 4px 0; font-size: 12px; vertical-align: top; white-space: nowrap;">${qty}${unitTag}</td>
        <td style="padding: 4px 5px; font-size: 12px;">${item.name || 'Artículo'}${metaParts.length ? `<br><small>${metaParts.join(' / ')}</small>` : ''}${discount ? ` <br><small>(-${discount}%)</small>` : ''}</td>
        <td style="padding: 4px 0; text-align: right; font-size: 12px; vertical-align: top;">${currency}${itemTotal}</td>
      </tr>
    `;
  });

  const totalVal = Number(sale.total) || 0;
  const cashReceived = Number(sale.cashReceived) || 0;
  const changeDue = cashReceived > totalVal ? cashReceived - totalVal : 0;
  const credit = isCreditSale(sale);
  const paidVal = credit ? getSalePaidAmount(sale) : totalVal;
  const balanceVal = credit ? getSaleBalanceDue(sale) : 0;

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Factura - ${sale.id}</title>
      <style>
        @page { margin: 0; size: 80mm auto; }
        body {
          font-family: 'Courier New', Courier, monospace;
          width: 72mm;
          margin: 0 auto;
          padding: 10px 4mm;
          color: #000;
          font-size: 12px;
          line-height: 1.25;
        }
        .center { text-align: center; }
        .bold { font-weight: bold; }
        .row { display: flex; justify-content: space-between; margin-bottom: 4px; }
        .line { border-top: 1px dashed #000; margin: 8px 0; }
        .logo { max-width: 52mm; max-height: 22mm; width: auto; height: auto; object-fit: contain; margin: 0 auto 8px; display: block; filter: grayscale(100%) contrast(1.15); }
        table { width: 100%; border-collapse: collapse; }
        .footer { text-align: center; margin-top: 15px; font-size: 11px; }
      </style>
    </head>
    <body>
      <div class="center">
        ${storeInfo.logoUrl ? `<img src="${storeInfo.logoUrl}" class="logo" alt="Logo" />` : ''}
        <div class="center bold" style="font-size: 16px; margin-bottom: 5px;">${companyName}</div>
        ${address ? `<div class="center">${address}</div>` : ''}
        ${phone ? `<div class="center">Tel: ${phone}</div>` : ''}
        ${taxId ? `<div class="center">ID/RNC: ${taxId}</div>` : ''}
      </div>

      ${isCopy ? '<div class="center bold" style="margin: 8px 0; border: 1px solid #000; padding: 3px;">COPIA DE FACTURA</div>' : ''}

      <div class="line"></div>
      <div class="row"><span>Fecha: ${sale.date || ''}</span><span>${sale.time || ''}</span></div>
      <div class="row"><span>Factura: #${sale.id}</span></div>
      <div class="row"><span>Atendido por: ${cashierName}</span></div>
      ${sale.ncf ? `<div class="row"><span class="bold">NCF:</span><span class="bold">${sale.ncf}</span></div>` : ''}
      ${sale.ncf ? `<div class="row"><span>Comprobante:</span><span>${sale.invoiceType === 'credito' ? 'Crédito Fiscal' : 'Consumo'}</span></div>` : ''}
      ${sale.client || sale.clientRnc || sale.clientPhone ? '<div class="line"></div>' : ''}
      ${sale.client ? `<div class="row"><span>Cliente:</span><span>${sale.client}</span></div>` : ''}
      ${sale.clientRnc ? `<div class="row"><span>RNC/Cédula:</span><span>${sale.clientRnc}</span></div>` : ''}
      ${sale.clientPhone ? `<div class="row"><span>Teléfono:</span><span>${sale.clientPhone}</span></div>` : ''}
      ${sale.vehiclePlate ? `<div class="row"><span>Vehículo/Placa:</span><span>${sale.vehiclePlate}</span></div>` : ''}
      ${sale.saleImei ? `<div class="row"><span>IMEI/Serie:</span><span>${sale.saleImei}</span></div>` : ''}
      ${Number(sale.saleWarrantyDays) > 0 ? `<div class="row"><span>Garantía:</span><span>${sale.saleWarrantyDays} días</span></div>` : ''}
      ${sale.prescriptionRef ? `<div class="row"><span>Receta/ARS:</span><span>${sale.prescriptionRef}</span></div>` : ''}
      ${sale.deliveryDriver ? `<div class="row"><span>Delivery:</span><span>${sale.deliveryDriver}</span></div>` : ''}
      <div class="line"></div>

      <table>
        <tr style="border-bottom: 1px dashed #000;">
          <th style="text-align: left; padding-bottom: 4px;">Cant</th>
          <th style="text-align: left; padding-bottom: 4px;">Descripción</th>
          <th style="text-align: right; padding-bottom: 4px;">Importe</th>
        </tr>
        ${itemsHtml}
      </table>

      <div class="line"></div>
      ${Number(sale.deliveryFee) > 0 ? `<div class="row"><span>Cargo Envío / Delivery</span><span>${currency}${Number(sale.deliveryFee).toFixed(2)}</span></div>` : ''}
      <div class="row bold" style="font-size: 14px;">
        <span>TOTAL</span>
        <span>${currency}${totalVal.toFixed(2)}</span>
      </div>
      <div class="row" style="margin-top: 5px;">
        <span>Método de Pago</span>
        <span>${sale.paymentMethod || 'Efectivo'}</span>
      </div>
      ${credit ? `
      <div class="line"></div>
      <div class="center bold" style="margin-bottom: 4px;">*** VENTA A CRÉDITO ***</div>
      <div class="row"><span>Abonado:</span><span>${currency}${paidVal.toFixed(2)}</span></div>
      <div class="row bold" style="font-size: 13px;"><span>SALDO PENDIENTE:</span><span>${currency}${balanceVal.toFixed(2)}</span></div>
      ${sale.dueDate ? `<div class="row"><span>Fecha Límite:</span><span>${sale.dueDate}</span></div>` : ''}
      ${sale.creditReference ? `<div class="row"><span>Referencia:</span><span>${sale.creditReference}</span></div>` : ''}
      <div class="center" style="margin-top: 18px; font-size: 11px;">
        <div>___________________________</div>
        <div>Firma del Cliente</div>
      </div>
      ` : ''}
      ${!credit && cashReceived > 0 ? `
      <div class="row">
        <span>Recibido</span>
        <span>${currency}${cashReceived.toFixed(2)}</span>
      </div>
      <div class="row bold">
        <span>Cambio</span>
        <span>${currency}${changeDue.toFixed(2)}</span>
      </div>
      ` : ''}

      <div class="line"></div>
      <div class="footer">
        <p style="margin: 0 0 5px 0;">${footer}</p>
        <p style="margin: 0; color: #555;">Schopy POS</p>
      </div>
    </body>
    </html>
  `;

  printDocument.write(html);
  printDocument.close();

  const win = iframe.contentWindow;
  if (win) {
    setTimeout(() => {
      win.focus();
      win.print();
    }, storeInfo.logoUrl ? 120 : 0);
  }

  setTimeout(() => {
    if (document.body.contains(iframe)) {
      document.body.removeChild(iframe);
    }
  }, 5000);

  return true;
}

export function printQuoteTicket(
  quote: {
    items: any[];
    subtotal: number;
    tax: number;
    deliveryFee?: number;
    total: number;
    client?: string;
    clientRnc?: string;
    clientPhone?: string;
    address?: string;
    note?: string;
    vehiclePlate?: string;
    validDays?: number;
  },
  storeInfo: TicketStoreInfo
): boolean {
  if (!quote || !Array.isArray(quote.items) || quote.items.length === 0) return false;

  const currency = storeInfo.currency || '$';
  const companyName = storeInfo.companyName || 'Mi Negocio';
  const address = storeInfo.address || '';
  const phone = storeInfo.phone || '';
  const taxId = storeInfo.taxId || '';
  const cashierName = storeInfo.cashierName || 'Caja';
  const todayStr = new Date().toISOString().split('T')[0];
  const validDays = quote.validDays || 15;
  const quoteCode = `COT-${String(Date.now()).slice(-6)}`;

  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.body.appendChild(iframe);

  const printDocument = iframe.contentWindow?.document;
  if (!printDocument) {
    document.body.removeChild(iframe);
    return false;
  }

  const itemsHtml = quote.items
    .map((item: any) => {
      const qty = Number(item.quantity) || 1;
      const unitTag = item.unitOfMeasure && item.unitOfMeasure !== 'Unidad' ? ` ${item.unitOfMeasure}` : '';
      const price = Number(item.price) || 0;
      const disc = Number(item.discount) || 0;
      const itemTotal = (price * qty * (1 - disc / 100)).toFixed(2);
      return `
        <tr>
          <td style="padding: 4px 0; font-size: 12px; vertical-align: top; white-space: nowrap;">${qty}${unitTag}</td>
          <td style="padding: 4px 5px; font-size: 12px;">${item.name || 'Artículo'}${disc ? ` <br><small>(-${disc}%)</small>` : ''}</td>
          <td style="padding: 4px 0; text-align: right; font-size: 12px; vertical-align: top;">${currency}${itemTotal}</td>
        </tr>
      `;
    })
    .join('');

  const html = `
    <!DOCTYPE html>
    <html>
    <head>
      <title>Cotización ${quoteCode}</title>
      <style>
        @page { margin: 0; size: 80mm auto; }
        body {
          font-family: 'Courier New', Courier, monospace;
          width: 72mm;
          margin: 0 auto;
          padding: 10px 4mm;
          color: #000;
          font-size: 12px;
          line-height: 1.25;
        }
        .center { text-align: center; }
        .bold { font-weight: bold; }
        .row { display: flex; justify-content: space-between; margin-bottom: 4px; gap: 6px; }
        .line { border-top: 1px dashed #000; margin: 8px 0; }
        .box { border: 1px solid #000; padding: 4px; margin: 8px 0; text-align: center; font-weight: bold; }
        table { width: 100%; border-collapse: collapse; }
        .footer { text-align: center; margin-top: 14px; font-size: 11px; }
      </style>
    </head>
    <body>
      <div class="center">
        <div class="bold" style="font-size: 16px; margin-bottom: 4px;">${companyName}</div>
        ${address ? `<div>${address}</div>` : ''}
        ${phone ? `<div>Tel: ${phone}</div>` : ''}
        ${taxId ? `<div>RNC: ${taxId}</div>` : ''}
      </div>

      <div class="box">COTIZACIÓN / PRESUPUESTO</div>
      <div class="row"><span>Código:</span><span>${quoteCode}</span></div>
      <div class="row"><span>Fecha:</span><span>${todayStr}</span></div>
      <div class="row"><span>Validez:</span><span>${validDays} días</span></div>
      <div class="row"><span>Preparado por:</span><span>${cashierName}</span></div>
      ${quote.client || quote.clientRnc || quote.clientPhone ? '<div class="line"></div>' : ''}
      ${quote.client ? `<div class="row"><span>Cliente:</span><span>${quote.client}</span></div>` : ''}
      ${quote.clientRnc ? `<div class="row"><span>RNC/Cédula:</span><span>${quote.clientRnc}</span></div>` : ''}
      ${quote.clientPhone ? `<div class="row"><span>Teléfono:</span><span>${quote.clientPhone}</span></div>` : ''}
      ${quote.vehiclePlate ? `<div class="row"><span>Vehículo/Placa:</span><span>${quote.vehiclePlate}</span></div>` : ''}
      <div class="line"></div>

      <table>
        <tr style="border-bottom: 1px dashed #000;">
          <th style="text-align: left; padding-bottom: 4px;">Cant</th>
          <th style="text-align: left; padding-bottom: 4px;">Descripción</th>
          <th style="text-align: right; padding-bottom: 4px;">Importe</th>
        </tr>
        ${itemsHtml}
      </table>

      <div class="line"></div>
      <div class="row"><span>Subtotal</span><span>${currency}${quote.subtotal.toFixed(2)}</span></div>
      <div class="row"><span>ITBIS</span><span>${currency}${quote.tax.toFixed(2)}</span></div>
      ${Number(quote.deliveryFee) > 0 ? `<div class="row"><span>Envío / Flete</span><span>${currency}${Number(quote.deliveryFee).toFixed(2)}</span></div>` : ''}
      <div class="row bold" style="font-size: 14px; margin-top: 4px;">
        <span>TOTAL ESTIMADO</span>
        <span>${currency}${quote.total.toFixed(2)}</span>
      </div>
      ${quote.note ? `<div class="line"></div><div style="font-size: 11px;">Nota: ${quote.note}</div>` : ''}

      <div class="line"></div>
      <div class="footer">
        <p style="margin: 0 0 4px 0;">Este documento no constituye factura fiscal ni reserva inventario.</p>
        <p style="margin: 0; color: #555;">Schopy POS</p>
      </div>
    </body>
    </html>
  `;

  printDocument.write(html);
  printDocument.close();

  const win = iframe.contentWindow;
  if (win) {
    setTimeout(() => {
      win.focus();
      win.print();
    }, 100);
  }

  setTimeout(() => {
    if (document.body.contains(iframe)) {
      document.body.removeChild(iframe);
    }
  }, 5000);

  return true;
}
