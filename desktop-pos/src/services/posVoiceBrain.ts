import { normalizeString, smartSearch } from '../utils/searchEngine';
import { toDayKey } from '../utils/dateRanges';
import { matchInteractiveGuide } from '../config/interactiveGuides';

export type VoicePosAction =
  | { type: 'ADD_ITEM'; query: string; quantity: number; discount?: number }
  | { type: 'REMOVE_ITEM'; query: string }
  | { type: 'UPDATE_QUANTITY'; query: string; quantity: number; mode: 'set' | 'delta' }
  | { type: 'APPLY_DISCOUNT'; query?: string; discount: number }
  | { type: 'CLEAR_CART' }
  | { type: 'PAUSE_SALE' }
  | { type: 'RESUME_SALE' }
  | { type: 'SET_CLIENT'; name?: string; rnc?: string }
  | { type: 'SET_INVOICE_TYPE'; invoiceType: 'ticket' | 'consumo' | 'credito' }
  | { type: 'SET_PRICE_LEVEL'; priceLevel: 'normal' | 'frequent' | 'wholesale' }
  | {
      type: 'CHECKOUT';
      paymentMethod: 'Efectivo' | 'Tarjeta' | 'Transferencia';
      cashReceived?: number;
      printInvoice?: boolean;
    }
  | { type: 'PRINT_LAST_INVOICE'; query?: string }
  | { type: 'OPEN_DRAWER' }
  | { type: 'NAVIGATE'; path: string }
  | { type: 'START_GUIDE'; guideId: string };

export interface LivePosSnapshot {
  cart: any[];
  subtotal: number;
  tax: number;
  total: number;
  currency: string;
  clientName: string;
  clientRnc: string;
  invoiceType: 'ticket' | 'consumo' | 'credito';
  priceLevel: 'normal' | 'frequent' | 'wholesale';
  isVoucherMode: boolean;
  heldCartsCount: number;
}

export interface PosBrainContextInput {
  utterance: string;
  inventory: any[];
  salesHistory: any[];
  customers: any[];
  posSnapshot: LivePosSnapshot;
  companyName?: string;
  ownerName?: string;
  recentMessages?: { role: 'user' | 'assistant'; text: string }[];
}

export interface PosBrainOutput {
  actions: VoicePosAction[];
  reply: string;
  engineUsed: 'qwen2.5-1.5b' | 'instant-core';
  latencyMs: number;
}

const WORD_NUMBERS: Record<string, number> = {
  cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5,
  seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintidos: 22,
  veintitres: 23, veinticuatro: 24, veinticinco: 25, treinta: 30, cuarenta: 40,
  cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, trescientos: 300, cuatrocientos: 400,
  quinientos: 500, seiscientos: 600, setecientos: 700, ochocientos: 800,
  novecientos: 900, mil: 1000,
};

export function normalizeSpokenSpanishNumbers(input: string): string {
  if (!input) return '';
  const text = input
    .replace(/\bmedia\s+docena\s+de\b/gi, '6 ')
    .replace(/\bmedia\s+docena\b/gi, '6')
    .replace(/\buna?\s+docena\s+de\b/gi, '12 ')
    .replace(/\bdocena\s+de\b/gi, '12 ')
    .replace(/\bun\s+par\s+de\b/gi, '2 ')
    .replace(/\bpar\s+de\b/gi, '2 ');

  const tokens = text.split(/(\s+)/);
  const out: string[] = [];
  let i = 0;

  const cleanToken = (t: string) =>
    t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');

  const nonQuantityNouns = new Set([
    'factura', 'recibo', 'ticket', 'comprobante', 'cliente', 'descuento', 'resumen', 'reporte', 'corte', 'momento', 'poco',
  ]);

  while (i < tokens.length) {
    const raw = tokens[i];
    if (/^\s+$/.test(raw)) {
      out.push(raw);
      i++;
      continue;
    }

    const w = cleanToken(raw);
    if (w in WORD_NUMBERS) {
      const nextW = cleanToken(tokens[i + 2] || '');
      if ((w === 'un' || w === 'una') && nonQuantityNouns.has(nextW)) {
        out.push(raw);
        i++;
        continue;
      }

      let current = WORD_NUMBERS[w];
      let total = 0;
      let j = i + 2;

      while (j < tokens.length) {
        const nw = cleanToken(tokens[j]);
        if (nw === 'y' && j + 2 < tokens.length && cleanToken(tokens[j + 2]) in WORD_NUMBERS) {
          const afterY = WORD_NUMBERS[cleanToken(tokens[j + 2])];
          if (afterY < 10 && current >= 20 && current < 100) {
            current += afterY;
            j += 4;
            continue;
          }
        }
        if (nw in WORD_NUMBERS) {
          const val = WORD_NUMBERS[nw];
          if (val === 1000) {
            total += (current || 1) * 1000;
            current = 0;
            j += 2;
            continue;
          } else if (val < current || current === 0) {
            current += val;
            j += 2;
            continue;
          }
        }
        break;
      }

      const punctuationSuffix = raw.match(/[.,;!?]+$/)?.[0] || '';
      out.push(`${total + current}${punctuationSuffix}`);
      i = Math.max(i + 1, j - 1);
      continue;
    }

    out.push(raw);
    i++;
  }

  return out.join('');
}

const STOPWORDS_ES = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'de', 'del', 'al', 'a', 'en', 'con', 'por', 'para', 'que',
  'me', 'se', 'lo', 'le', 'mi', 'tu', 'su', 'como', 'vende', 'vendeme', 'agrega', 'pon', 'ponme',
  'dame', 'quiero', 'factura', 'cobra', 'cuanto', 'cuantos', 'cuantas', 'queda', 'quedan', 'hay',
  'stock', 'inventario', 'precio', 'cuesta', 'unidades', 'producto', 'carrito', 'efectivo', 'tarjeta',
  'transferencia', 'pesos', 'oye', 'hola', 'favor', 'porfa', 'gracias',
]);

export function extractRelevantInventory(inventory: any[], utterance: string, limit = 8): any[] {
  if (!inventory || inventory.length === 0) return [];
  const norm = normalizeString(normalizeSpokenSpanishNumbers(utterance));
  const keywords = norm.split(' ').filter((w) => w.length >= 2 && !STOPWORDS_ES.has(w) && !/^\d+$/.test(w));

  if (keywords.length === 0) return inventory.slice(0, Math.min(limit, 6));

  const seen = new Set<string>();
  const results: any[] = [];

  for (const item of smartSearch(inventory, keywords.join(' '), ['name', 'code', 'referenceCode', 'category']).slice(0, 5)) {
    if (!seen.has(String(item.id))) {
      seen.add(String(item.id));
      results.push(item);
    }
  }
  for (const kw of keywords) {
    if (results.length >= limit) break;
    for (const item of smartSearch(inventory, kw, ['name', 'code', 'referenceCode', 'category']).slice(0, 3)) {
      if (!seen.has(String(item.id))) {
        seen.add(String(item.id));
        results.push(item);
        if (results.length >= limit) break;
      }
    }
  }

  return results;
}

export function computeStoreAnalytics(inventory: any[], salesHistory: any[]) {
  const todayKey = toDayKey(new Date());
  const activeSales = (salesHistory || []).filter((s) => s.status !== 'returned');
  const todaySales = activeSales.filter((s) => {
    const sDate = s.date || (s.createdAt ? String(s.createdAt).split('T')[0] : '');
    return sDate === todayKey;
  });

  let todayTotal = 0;
  let todayCash = 0;
  let todayCard = 0;
  let todayTransfer = 0;
  const productCounts: Record<string, { name: string; qty: number }> = {};

  for (const sale of todaySales) {
    const amt = Number(sale.total) || 0;
    todayTotal += amt;
    const method = (sale.paymentMethod || 'Efectivo').toLowerCase();
    if (method.includes('tarjeta')) todayCard += amt;
    else if (method.includes('transfer')) todayTransfer += amt;
    else todayCash += amt;

    for (const it of sale.items || []) {
      const key = String(it.id || it.name);
      if (!productCounts[key]) productCounts[key] = { name: it.name || 'Producto', qty: 0 };
      productCounts[key].qty += Number(it.quantity) || 1;
    }
  }

  const topProductsToday = Object.values(productCounts).sort((a, b) => b.qty - a.qty).slice(0, 4);
  const outOfStock = (inventory || []).filter((i) => (Number(i.stock) || 0) <= 0);
  const lowStock = (inventory || []).filter((i) => {
    const st = Number(i.stock) || 0;
    return st > 0 && st <= 5;
  });

  const now = new Date();
  const in7Days = new Date();
  in7Days.setDate(now.getDate() + 7);
  const expiringSoon = (inventory || []).filter((i) => i.expirationDate && new Date(i.expirationDate) <= in7Days);

  const totalInventoryUnits = (inventory || []).reduce((acc, i) => acc + Math.max(0, Number(i.stock) || 0), 0);
  const totalInventoryValue = (inventory || []).reduce(
    (acc, i) => acc + Math.max(0, Number(i.stock) || 0) * (Number(i.price) || 0),
    0
  );

  return {
    todaySalesCount: todaySales.length,
    todayTotal: Math.round(todayTotal * 100) / 100,
    todayCash: Math.round(todayCash * 100) / 100,
    todayCard: Math.round(todayCard * 100) / 100,
    todayTransfer: Math.round(todayTransfer * 100) / 100,
    topProductsToday,
    outOfStock,
    lowStock,
    expiringSoon,
    totalProductsCount: (inventory || []).length,
    totalInventoryUnits,
    totalInventoryValue: Math.round(totalInventoryValue * 100) / 100,
    lastSales: activeSales.slice(0, 5),
  };
}

function buildCompactPrompt(ctx: PosBrainContextInput): { system: string; user: string } {
  const stats = computeStoreAnalytics(ctx.inventory, ctx.salesHistory);
  const matched = extractRelevantInventory(ctx.inventory, ctx.utterance, 8);
  const cur = ctx.posSnapshot.currency || '$';

  const invLines = matched.length
    ? matched.map((p) => `- "${p.name}" | Precio:${cur}${Number(p.price || 0).toFixed(2)} | Stock:${p.stock ?? 0} | Ubic:${p.location || 'N/A'}`).join('\n')
    : `(Total en tienda: ${stats.totalProductsCount} productos)`;

  const cartLines = ctx.posSnapshot.cart.length
    ? ctx.posSnapshot.cart.map((c) => `${c.quantity}x ${c.name}`).join(', ')
    : 'Vacío';

  const system = `Eres el asistente de voz de "${ctx.companyName || 'Schopy POS'}", amable, claro y con un tono natural dominicano profesional.
Responde ÚNICAMENTE en JSON válido:
{"actions":[...],"reply":"respuesta breve hablada en español natural (máximo 32 palabras, sin asteriscos ni listas)"}

Acciones permitidas:
- {"type":"ADD_ITEM","query":"nombre","quantity":1}
- {"type":"REMOVE_ITEM","query":"nombre"}
- {"type":"APPLY_DISCOUNT","query":"opcional","discount":10}
- {"type":"CLEAR_CART"} | {"type":"PAUSE_SALE"} | {"type":"RESUME_SALE"}
- {"type":"SET_CLIENT","name":"Nombre","rnc":"123456789"}
- {"type":"SET_INVOICE_TYPE","invoiceType":"ticket"|"consumo"|"credito"}
- {"type":"SET_PRICE_LEVEL","priceLevel":"normal"|"frequent"|"wholesale"}
- {"type":"CHECKOUT","paymentMethod":"Efectivo"|"Tarjeta"|"Transferencia","cashReceived":500,"printInvoice":true}
- {"type":"PRINT_LAST_INVOICE","query":"opcional cliente o id"}
- {"type":"OPEN_DRAWER"}
- {"type":"START_GUIDE","guideId":"cash-close"|"make-sale"|"voucher-ncf"|"add-product"|"sales-history"|"settings-guide"}
- {"type":"NAVIGATE","path":"/pos"|"/inventory"|"/sales-history"|"/cash-register"|"/settings"}

DATOS REALES EN VIVO:
- Ventas hoy: ${stats.todaySalesCount} por ${cur}${stats.todayTotal.toFixed(2)} (Efectivo:${cur}${stats.todayCash.toFixed(2)}, Tarjeta:${cur}${stats.todayCard.toFixed(2)})
- Carrito actual: ${cartLines} | Total: ${cur}${ctx.posSnapshot.total.toFixed(2)}
- Stock agotado: ${stats.outOfStock.length}, stock bajo: ${stats.lowStock.length}
- Productos relevantes:
${invLines}`;

  return {
    system,
    user: `Petición por micrófono: "${normalizeSpokenSpanishNumbers(ctx.utterance)}"`,
  };
}

function cleanProductPhrase(raw: string): string {
  return raw
    .replace(
      /\b(unidades?\s+de|unidad\s+de|piezas?\s+de|cajas?\s+de|botellas?\s+de|latas?\s+de|fundas?\s+de|paquetes?\s+de|litros?\s+de|libras?\s+de|al\s+carrito|a\s+la\s+cuenta|por\s+favor|porfa|gracias)\b/gi,
      ' '
    )
    .replace(/^(de|del|el|la|los|las|un|una|unos|unas)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parsePosIntentFast(ctx: PosBrainContextInput): {
  actions: VoicePosAction[];
  reply: string;
  confident: boolean;
} {
  const normalizedText = normalizeSpokenSpanishNumbers(ctx.utterance.trim());
  const lower = normalizeString(normalizedText);
  const cur = ctx.posSnapshot.currency || '$';
  const actions: VoicePosAction[] = [];

  if (!lower) {
    return { actions: [], reply: 'No te escuché bien, ¿me lo repites?', confident: true };
  }

  // 0. Guía Interactiva Visual (Spotlight paso a paso)
  const matchedGuide = matchInteractiveGuide(ctx.utterance);
  if (matchedGuide) {
    return {
      actions: [{ type: 'START_GUIDE', guideId: matchedGuide.id }],
      reply: matchedGuide.steps[0].spoken,
      confident: true,
    };
  }

  // 1. Abrir caja / gaveta
  if (/\b(abre|abrir)\s+(la\s+)?(caja|gaveta)\b/.test(lower)) {
    return { actions: [{ type: 'OPEN_DRAWER' }], reply: '¡Listo! Abriendo la caja registradora.', confident: true };
  }

  // 2. Vaciar carrito
  if (/\b(vacia|vaciar|limpia|limpiar|borra\s+todo|cancela\s+la\s+venta|cancelar\s+venta)\b/.test(lower)) {
    return { actions: [{ type: 'CLEAR_CART' }], reply: 'Listo, ya vacié el carrito.', confident: true };
  }

  // 3. Pausar / Retomar venta
  if (/\b(pausa|pausar|pon\s+en\s+espera)\b/.test(lower)) {
    return { actions: [{ type: 'PAUSE_SALE' }], reply: 'De acuerdo, puse esa venta en espera.', confident: true };
  }
  if (/\b(retoma|retomar|recupera|reanuda)\s+(la\s+)?(venta|cuenta)\b/.test(lower)) {
    return { actions: [{ type: 'RESUME_SALE' }], reply: 'Retomando la venta que tenías en espera.', confident: true };
  }

  // 4. Nivel de precios
  if (/\b(precio\s+)?(mayorista|al\s+por\s+mayor|por\s+mayor)\b/.test(lower)) {
    actions.push({ type: 'SET_PRICE_LEVEL', priceLevel: 'wholesale' });
  } else if (/\bprecio\s+frecuente|cliente\s+frecuente\b/.test(lower)) {
    actions.push({ type: 'SET_PRICE_LEVEL', priceLevel: 'frequent' });
  } else if (/\bprecio\s+normal|precio\s+regular\b/.test(lower)) {
    actions.push({ type: 'SET_PRICE_LEVEL', priceLevel: 'normal' });
  }

  // 5. Tipo de comprobante fiscal / NCF
  if (/\bcredito\s+fiscal|comprobante\s+fiscal|b01\b/.test(lower)) {
    actions.push({ type: 'SET_INVOICE_TYPE', invoiceType: 'credito' });
  } else if (/\bcomprobante\s+de\s+consumo|consumo\s+b02|b02\b/.test(lower)) {
    actions.push({ type: 'SET_INVOICE_TYPE', invoiceType: 'consumo' });
  } else if (/\bticket\s+normal|sin\s+comprobante\b/.test(lower)) {
    actions.push({ type: 'SET_INVOICE_TYPE', invoiceType: 'ticket' });
  }

  // 6. Cliente / RNC
  const rncMatch = normalizedText.match(/\b(?:rnc|cedula|cédula|documento)\s*[:#-]?\s*([0-9-]{9,13})\b/i);
  const clientMatch = normalizedText.match(
    /\b(?:a\s+nombre\s+de|cliente)\s+([a-zA-ZáéíóúÁÉÍÓÚñÑ0-9\s.]{2,35}?)(?=\s+(?:con\s+rnc|rnc|cedula|cédula|y\s+cobra|en\s+efectivo|con\s+tarjeta|por\s+transferencia|y\s+dame|$))/i
  );
  if (rncMatch || clientMatch) {
    actions.push({
      type: 'SET_CLIENT',
      name: clientMatch ? clientMatch[1].trim() : undefined,
      rnc: rncMatch ? rncMatch[1].replace(/[^0-9]/g, '') : undefined,
    });
  }

  // 7. Descuento
  const dMatch =
    lower.match(/\b(\d{1,2})\s*(?:%|por\s*ciento)\s*(?:de\s+)?descuento(?:\s+(?:a|al|en)\s+([a-z0-9\s]+))?/) ||
    lower.match(/\bdescuento\s+(?:de\s+|del\s+)?(\d{1,2})\s*(?:%|por\s*ciento)?(?:\s+(?:a|al|en)\s+([a-z0-9\s]+))?/);
  if (dMatch) {
    actions.push({
      type: 'APPLY_DISCOUNT',
      discount: Math.min(100, Math.max(0, parseInt(dMatch[1], 10))),
      query: dMatch[2] ? cleanProductPhrase(dMatch[2]) : undefined,
    });
  }

  // 8. Quitar producto
  const removeMatch = lower.match(/\b(?:quita|quitar|elimina|eliminar|saca|sacar|borra|borrar)\s+(?:el|la|los|las|del\s+carrito\s+)?([a-z0-9\s]{2,40}?)(?:\s+del\s+carrito|\s+de\s+la\s+cuenta|$)/);
  if (removeMatch && !/\btodo\b/.test(removeMatch[1])) {
    const q = cleanProductPhrase(removeMatch[1]);
    if (q) return { actions: [...actions, { type: 'REMOVE_ITEM', query: q }], reply: `Listo, quité ${q} del carrito.`, confident: true };
  }

  // 9. Consultas de negocio e inventario
  const isQuery =
    /\b(cuanto|cuantos|cuantas|como\s+van|que\s+productos|cuales\s+productos|hay\s+en|queda|quedan|agotado|agotados|stock\s+bajo|poco\s+stock|vencido|vencidos|por\s+vencer|precio\s+de|a\s+como\s+esta|a\s+como\s+sale|donde\s+esta|ubicacion\s+de|vendimos|vendido\s+hoy|facturado\s+hoy|ventas\s+de\s+hoy|resumen\s+de\s+hoy|ultima\s+venta|que\s+tiene\s+el\s+carrito|cuanto\s+va)\b/.test(
      lower
    ) && !/\b(vende|vendeme|agrega|agregame|facturame|ponme\s+\d+)\b/.test(lower);

  if (isQuery) {
    const stats = computeStoreAnalytics(ctx.inventory, ctx.salesHistory);

    if (/\b(carrito|la\s+cuenta|cuanto\s+va|cuanto\s+es\s+el\s+total)\b/.test(lower)) {
      if (ctx.posSnapshot.cart.length === 0) {
        return { actions, reply: 'El carrito está vacío ahora mismo. Dime qué quieres agregar.', confident: true };
      }
      const count = ctx.posSnapshot.cart.reduce((s, i) => s + (Number(i.quantity) || 1), 0);
      return {
        actions,
        reply: `Llevas ${count} unidades en el carrito por un total de ${cur}${ctx.posSnapshot.total.toFixed(2)}.`,
        confident: true,
      };
    }

    if (/\b(vendimos|vendido\s+hoy|facturado\s+hoy|ventas\s+de\s+hoy|ventas\s+del\s+dia|como\s+van\s+las\s+ventas|resumen\s+de\s+hoy)\b/.test(lower)) {
      if (stats.todaySalesCount === 0) {
        return { actions, reply: 'Todavía no se han hecho ventas hoy en la caja.', confident: true };
      }
      const top = stats.topProductsToday[0];
      return {
        actions,
        reply: `Hoy van ${stats.todaySalesCount} facturas por ${cur}${stats.todayTotal.toFixed(2)}. En efectivo ${cur}${stats.todayCash.toFixed(2)} y en tarjeta o transferencia ${cur}${(stats.todayCard + stats.todayTransfer).toFixed(2)}.${top ? ` Lo que más se ha movido es ${top.name}.` : ''}`,
        confident: true,
      };
    }

    if (/\b(agotado|agotados|stock\s+bajo|poco\s+stock|acabando|reabastecer)\b/.test(lower)) {
      if (stats.outOfStock.length === 0 && stats.lowStock.length === 0) {
        return { actions, reply: 'Todo está bien surtido, no tienes productos con stock bajo.', confident: true };
      }
      let msg = '';
      if (stats.outOfStock.length > 0) msg += `Tienes ${stats.outOfStock.length} agotados, como ${stats.outOfStock.slice(0, 3).map((p) => p.name).join(', ')}. `;
      if (stats.lowStock.length > 0) msg += `Y ${stats.lowStock.length} bajitos en stock, como ${stats.lowStock.slice(0, 3).map((p) => `${p.name} con ${p.stock}`).join(', ')}.`;
      return { actions, reply: msg.trim(), confident: true };
    }

    if (/\b(vencido|vencidos|por\s+vencer|caducado)\b/.test(lower)) {
      if (stats.expiringSoon.length === 0) {
        return { actions, reply: 'No hay productos vencidos ni próximos a vencer esta semana.', confident: true };
      }
      return {
        actions,
        reply: `Ojo: hay ${stats.expiringSoon.length} productos vencidos o por vencer pronto, incluyendo ${stats.expiringSoon.slice(0, 3).map((p) => p.name).join(', ')}.`,
        confident: true,
      };
    }

    if (/\b(valor\s+del\s+inventario|vale\s+mi\s+inventario|cuantos\s+productos\s+tengo)\b/.test(lower)) {
      return {
        actions,
        reply: `Tienes ${stats.totalProductsCount} productos registrados con ${stats.totalInventoryUnits} unidades, valorados en ${cur}${stats.totalInventoryValue.toFixed(2)}.`,
        confident: true,
      };
    }

    const cleanedQuery = lower
      .replace(/\b(cuanto|cuantos|cuantas|queda|quedan|hay|tienes|tenemos|en\s+inventario|en\s+stock|stock|unidades|precio|cuesta|vale|a\s+como\s+esta|a\s+como\s+sale|donde\s+esta|ubicacion|de|del|el|la|los|las|un|una)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanedQuery.length >= 2) {
      const top = smartSearch(ctx.inventory, cleanedQuery, ['name', 'code', 'referenceCode', 'category'])[0];
      if (top) {
        return {
          actions,
          reply: `De ${top.name} te quedan ${top.stock ?? 0} unidades, a ${cur}${Number(top.price || 0).toFixed(2)}.${top.location ? ` Está en ${top.location}.` : ''}`,
          confident: true,
        };
      }
      return { actions, reply: `No encontré "${cleanedQuery}" en el inventario.`, confident: true };
    }
  }

  // 10. Vender / Agregar productos al carrito
  const sellMatch = normalizedText.match(
    /\b(?:vende|véndeme|vendeme|vender|agrega|agrégame|agregame|agregar|pon|ponme|mete|méteme|factúrame|facturame|despacha|dame)\s+(.+)/i
  );

  const wantsCheckoutNow =
    /\b(cobra|cobralo|cobrame|procesa\s+el\s+pago|cierra\s+la\s+venta|facturalo|paga\s+con|pago\s+en|con\s+\d+\s*(?:pesos|dolares)?\s*(?:en\s+efectivo)?)\b/.test(lower);

  const wantsInvoicePhrase =
    /\b(dame\s+la\s+factura|imprime\s+la\s+factura|imprime\s+el\s+recibo|imprime\s+el\s+ticket|sacame\s+la\s+factura|copia\s+de\s+factura|ultima\s+factura)\b/.test(lower);

  if (sellMatch) {
    let itemsSegment = sellMatch[1].normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    itemsSegment = itemsSegment
      .replace(
        /\s*(?:,\s*)?(?:\by\s+)?\b(?:cobralo|cobra|cobrame|facturalo|paga\s+con|dame\s+la\s+factura|imprime\s+la\s+factura|imprime\s+el\s+recibo|imprime\s+el\s+ticket|en\s+efectivo|con\s+tarjeta|por\s+transferencia|a\s+nombre\s+de|con\s+comprobante|con\s+credito\s+fiscal)\b.*$/i,
        ''
      )
      .trim();

    const normSeg = normalizeString(itemsSegment);
    const isJustInvoice = !normSeg || /^(la\s+)?(factura|copia|recibo|ticket|cuenta|ultima\s+factura)(\s+de\s+.+)?$/.test(normSeg);

    if (!isJustInvoice) {
      const parts = itemsSegment.split(/\s*(?:,|;|\by\b|\btambien\b|\bmas\b)\s*/i).map((p) => p.trim()).filter(Boolean);
      for (const part of parts) {
        const normPart = normalizeString(part);
        if (/^(cobralo|cobra|cobrame|paga|facturalo|dame\s+la\s+factura|imprime|en\s+efectivo|con\s+tarjeta|por\s+transferencia|con\s+\d+)/.test(normPart)) {
          continue;
        }
        const qtyLead = part.match(/^(\d+)\s+(.+)$/);
        const qtyTrail = part.match(/^(.+?)\s+x\s*(\d+)$/i);
        const qty = qtyLead ? Math.max(1, parseInt(qtyLead[1], 10)) : qtyTrail ? Math.max(1, parseInt(qtyTrail[2], 10)) : 1;
        const cleaned = cleanProductPhrase(qtyLead ? qtyLead[2] : qtyTrail ? qtyTrail[1] : part);
        if (cleaned && cleaned.length >= 2) {
          actions.push({ type: 'ADD_ITEM', query: cleaned, quantity: qty });
        }
      }
    }
  }

  // 11. Cobrar / "Dame la factura"
  if (wantsCheckoutNow || wantsInvoicePhrase) {
    let method: 'Efectivo' | 'Tarjeta' | 'Transferencia' = 'Efectivo';
    if (/\btarjeta\b/.test(lower)) method = 'Tarjeta';
    else if (/\btransferencia\b/.test(lower)) method = 'Transferencia';

    const cashMatch = lower.match(/\b(?:con|recibo|recibido|paga\s+con|dio|entrega)\s+(\d+(?:\.\d+)?)\b/);
    const cashReceived = cashMatch && method === 'Efectivo' ? parseFloat(cashMatch[1]) : undefined;

    if (actions.some((a) => a.type === 'ADD_ITEM') || ctx.posSnapshot.cart.length > 0 || wantsCheckoutNow) {
      actions.push({
        type: 'CHECKOUT',
        paymentMethod: method,
        cashReceived,
        printInvoice: wantsInvoicePhrase || /\bimprime|imprimir\b/.test(lower),
      });
      return { actions, reply: 'Procesando tu factura ahora mismo.', confident: true };
    } else {
      const invOf = normalizedText.match(/\bfactura\s+de\s+([a-zA-ZáéíóúÁÉÍÓÚñÑ0-9\s#-]{2,30})/i);
      actions.push({ type: 'PRINT_LAST_INVOICE', query: invOf ? invOf[1].trim() : undefined });
      return { actions, reply: 'Enviando esa factura a imprimir.', confident: true };
    }
  }

  // 12. Navegación directa
  if (/\b(ve\s+a|ir\s+a|abre|llevame\s+a)\s+(el\s+|la\s+)?inventario\b/.test(lower)) {
    return { actions: [{ type: 'NAVIGATE', path: '/inventory' }], reply: 'Abriendo inventario.', confident: true };
  }
  if (/\b(ve\s+a|ir\s+a|abre|llevame\s+a)\s+(el\s+|la\s+)?historial\b/.test(lower)) {
    return { actions: [{ type: 'NAVIGATE', path: '/sales-history' }], reply: 'Abriendo historial de ventas.', confident: true };
  }
  if (/\b(ve\s+a|ir\s+a|abre|llevame\s+a)\s+(el\s+)?(cierre\s+de\s+caja|cortes?\s+de\s+caja)\b/.test(lower)) {
    return { actions: [{ type: 'NAVIGATE', path: '/cash-register' }], reply: 'Abriendo Caja y Cortes.', confident: true };
  }

  if (actions.length > 0) {
    return { actions, reply: '¡Listo!', confident: true };
  }

  if (/^(hola|buenos\s+dias|buenas\s+tardes|buenas\s+noches|que\s+tal|saludos)\b/.test(lower)) {
    return {
      actions: [],
      reply: '¡Hola! Estoy listo para facturar, revisar tu inventario o guiarte paso a paso por el sistema. ¿Qué hacemos?',
      confident: true,
    };
  }

  return { actions: [], reply: '', confident: false };
}

function tryExtractJson(raw: string): { actions?: VoicePosAction[]; reply?: string } | null {
  if (!raw) return null;
  const s = raw.indexOf('{');
  const e = raw.lastIndexOf('}');
  if (s === -1 || e === -1 || e <= s) return null;
  try {
    return JSON.parse(raw.slice(s, e + 1));
  } catch {
    return null;
  }
}

/**
 * Llama al único motor local optimizado (Qwen2.5-1.5B-Instruct Q4_K_M en 127.0.0.1:11435)
 */
async function callLocalQwenEngine(ctx: PosBrainContextInput): Promise<{ actions: VoicePosAction[]; reply: string } | null> {
  const { system, user } = buildCompactPrompt(ctx);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetch('http://127.0.0.1:11435/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: 'qwen2.5-1.5b-instruct',
        temperature: 0.15,
        max_tokens: 200,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || '';
    const parsed = tryExtractJson(content);
    if (!parsed) return null;
    return {
      actions: Array.isArray(parsed.actions) ? parsed.actions : [],
      reply: typeof parsed.reply === 'string' ? parsed.reply : '',
    };
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export async function processPosVoiceTurn(ctx: PosBrainContextInput): Promise<PosBrainOutput> {
  const start = performance.now();
  const fast = parsePosIntentFast(ctx);

  // Si es una guía interactiva visual o comando directo inequívoco de caja, priorizar rapidez + precisión
  if (fast.confident && (fast.actions.some((a) => a.type === 'START_GUIDE') || fast.actions.length > 0)) {
    return {
      actions: fast.actions,
      reply: fast.reply,
      engineUsed: 'instant-core',
      latencyMs: Math.round(performance.now() - start),
    };
  }

  // Consultar al único modelo local Qwen 2.5 1.5B (si está iniciado)
  const llm = await callLocalQwenEngine(ctx);
  if (llm) {
    return {
      actions: llm.actions.length > 0 ? llm.actions : fast.actions,
      reply: llm.reply || fast.reply || '¡Listo!',
      engineUsed: 'qwen2.5-1.5b',
      latencyMs: Math.round(performance.now() - start),
    };
  }

  if (fast.confident) {
    return {
      actions: fast.actions,
      reply: fast.reply,
      engineUsed: 'instant-core',
      latencyMs: Math.round(performance.now() - start),
    };
  }

  return {
    actions: [],
    reply: 'Te escucho. Puedes decirme qué vender, preguntar por el inventario, pedir tu factura o preguntarme dónde está cualquier función.',
    engineUsed: 'instant-core',
    latencyMs: Math.round(performance.now() - start),
  };
}

export function formatTextForSpeech(text: string, currencySymbol = '$'): string {
  if (!text) return '';
  const currencyWord = currencySymbol === '€' ? 'euros' : currencySymbol === 'Bs' ? 'bolívares' : 'pesos';
  return text
    .replace(/[*_#`~>]/g, '')
    .replace(/(?:\$|RD\$|€|Bs|S\/)\s*(\d[\d,]*)(?:\.(\d{1,2}))?/g, (_m, intPart, decPart) => {
      const cleanInt = String(intPart).replace(/,/g, '');
      const cents = decPart ? parseInt(decPart.padEnd(2, '0'), 10) : 0;
      return cents > 0 ? `${cleanInt} ${currencyWord} con ${cents}` : `${cleanInt} ${currencyWord}`;
    })
    .replace(/\bNCF\b/g, 'comprobante fiscal')
    .replace(/\bRNC\b/g, 'R N C')
    .replace(/\bITBIS\b/g, 'itbis')
    .replace(/\s+/g, ' ')
    .trim();
}
