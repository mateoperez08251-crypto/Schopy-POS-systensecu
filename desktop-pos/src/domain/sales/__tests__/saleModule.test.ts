import { describe, expect, it } from 'vitest';
import { createSaleModule } from '../saleShell';
import type { CheckoutCommand, SaleRecord } from '../types';
import { createInMemorySalesHarness } from './inMemoryAdapters';

const actor = { id: 'u1', name: 'Yorgenis' };

function makeBaseCheckout(overrides: Partial<CheckoutCommand> = {}): CheckoutCommand {
  return {
    companyId: 'comp-1',
    actor,
    currency: 'RD$',
    items: [
      { id: 'p1', name: 'Aceite 20W-50', price: 450, quantity: 2, discount: 10 }, // 810.00
      { id: 'p2', name: 'Filtro OEM', price: 190.15, quantity: 1, discount: 0 }, // 190.15
    ],
    knownInventoryIds: new Set(['p1', 'p2']),
    taxEnabled: true,
    taxRatePercent: 18,
    deliveryFee: 0,
    invoiceType: 'ticket',
    paymentMethod: 'Efectivo',
    client: 'Público General',
    ...overrides,
  };
}

describe('Módulo profundo de Venta — precios, cumplimiento y valoración (in-process)', () => {
  it('resuelve tarifa normal, frecuente, mayorista y prioriza customPrices del cliente', () => {
    const h = createInMemorySalesHarness();
    const mod = createSaleModule(h.ports);
    const product = { id: 'p1', price: 500, priceFrequent: 450, priceWholesale: 400 };

    expect(mod.resolvePrice(product, { priceLevel: 'normal' })).toEqual({
      price: 500,
      regularPrice: 500,
      isCustomPrice: false,
    });
    expect(mod.resolvePrice(product, { priceLevel: 'frequent' })).toEqual({
      price: 450,
      regularPrice: 450,
      isCustomPrice: false,
    });
    expect(mod.resolvePrice(product, { priceLevel: 'wholesale' })).toEqual({
      price: 400,
      regularPrice: 400,
      isCustomPrice: false,
    });
    expect(mod.resolvePrice(product, { priceLevel: 'wholesale', customPrices: { p1: 375.5 } })).toEqual({
      price: 375.5,
      regularPrice: 400,
      isCustomPrice: true,
    });
  });

  it('recalcula carrito con repriceCart sin alterar líneas de reparación', () => {
    const h = createInMemorySalesHarness();
    const mod = createSaleModule(h.ports);
    const catalog = [{ id: 'p1', name: 'Bujía', price: 200, priceFrequent: 180, priceWholesale: 150 }];
    const cart = [
      { id: 'p1', name: 'Bujía', price: 200, quantity: 2 },
      { id: 'rep-1', name: 'Reparación pantalla', price: 2500, quantity: 1, isRepair: true, repairId: 'r-1' },
    ];

    const repriced = mod.repriceCart(cart, catalog, { priceLevel: 'wholesale', customPrices: { p1: 140 } });
    expect(repriced[0].price).toBe(140);
    expect(repriced[0].regularPrice).toBe(150);
    expect(repriced[0].isCustomPrice).toBe(true);
    expect(repriced[1].price).toBe(2500);
  });

  it('calcula subtotal, ITBIS, delivery y saldo crédito con Decimal.js sin deriva IEEE-754', () => {
    const h = createInMemorySalesHarness();
    const mod = createSaleModule(h.ports);
    const pricing = mod.previewCheckout(
      [
        { id: 'p1', name: 'Artículo A', price: 0.1, quantity: 3, discount: 0 },
        { id: 'p2', name: 'Artículo B', price: 19.99, quantity: 2, discount: 10 },
      ],
      { taxEnabled: true, taxRatePercent: 18, deliveryFee: '100.50', creditDownPayment: '50' }
    );

    // 0.30 + (39.98 * 0.9 = 35.98) = 36.28; tax 18% = 6.53; + delivery 100.50 = 143.31
    expect(pricing.subtotal).toBe(36.28);
    expect(pricing.taxRate).toBe(18);
    expect(pricing.tax).toBe(6.53);
    expect(pricing.deliveryFee).toBe(100.5);
    expect(pricing.total).toBe(143.31);
    expect(pricing.creditDownPayment).toBe(50);
    expect(pricing.creditBalancePreview).toBe(93.31);
  });

  it('bloquea artículos vencidos y advierte próximos a vencer o con receta', () => {
    const h = createInMemorySalesHarness({ todayIso: '2026-12-10' });
    const mod = createSaleModule(h.ports);

    const expired = mod.checkCompliance(
      { id: 'm1', name: 'Amoxicilina', expirationDate: '2026-12-10' },
      { features: { expirationBatch: true }, todayIso: '2026-12-10' }
    );
    expect(expired.allowed).toBe(false);

    const soonRx = mod.checkCompliance(
      { id: 'm2', name: 'Ibuprofeno', expirationDate: '2026-12-25', requiresPrescription: true },
      { features: { expirationBatch: true, pharmacyRx: true }, todayIso: '2026-12-10' }
    );
    expect(soonRx.allowed).toBe(true);
    expect(soonRx.warnings.map((w) => w.code)).toEqual(['PRODUCT_EXPIRING_SOON', 'PRESCRIPTION_REQUIRED']);
  });
});

describe('Módulo profundo de Venta — cobro, paridad POS/Voz, NCF autoritativo y fallos', () => {
  it('mantiene 100% paridad entre POS manual y Voz IA (solo cambia etiqueta de auditoría) y persiste taxRate/subtotal/tax', async () => {
    const h = createInMemorySalesHarness({
      initialNcf: { credito: 10, consumo: 20 },
      initialStock: { p1: 10, p2: 5 },
    });
    const mod = createSaleModule(h.ports);

    const items = [
      { id: 'p1', name: 'Aceite', price: 100, quantity: 2, discount: 0 },
      { id: 'rep-1', name: 'Servicio técnico', price: 500, quantity: 1, isRepair: true, repairId: 'rep-99' },
    ];

    const posRes = await mod.checkout(
      makeBaseCheckout({
        items,
        invoiceType: 'consumo',
        deliveryFee: 50,
        cashReceived: 1000,
        drawerConfig: { autoOpen: true, printerName: 'EPSON-TM' },
      })
    );
    expect(posRes.ok).toBe(true);
    if (!posRes.ok) return;

    // 700 + 18% (126) + 50 delivery = 876.00; change = 124.00
    expect(posRes.value.sale.subtotal).toBe(700);
    expect(posRes.value.sale.taxRate).toBe(18);
    expect(posRes.value.sale.tax).toBe(126);
    expect(posRes.value.sale.total).toBe(876);
    expect(posRes.value.sale.ncf).toBe('B0200000020');
    expect(posRes.value.changeDue).toBe(124);
    expect(h.stock.p1).toBe(8);
    expect(h.deliveredRepairs).toEqual([{ repairId: 'rep-99', saleId: posRes.value.sale.id }]);
    expect(h.drawerCalls).toEqual(['EPSON-TM']);

    const voiceRes = await mod.checkout(
      makeBaseCheckout({
        items,
        invoiceType: 'consumo',
        deliveryFee: 50,
        cashReceived: 1000,
        auditActionLabel: 'Venta por Voz IA',
      })
    );
    expect(voiceRes.ok).toBe(true);
    if (!voiceRes.ok) return;

    expect(voiceRes.value.sale.total).toBe(posRes.value.sale.total);
    expect(voiceRes.value.sale.taxRate).toBe(18);
    expect(voiceRes.value.sale.ncf).toBe('B0200000021');
    expect(h.stock.p1).toBe(6);
    expect(h.auditLogs[0].action).toBe('Venta Completada');
    expect(h.auditLogs[1].action).toBe('Venta por Voz IA');
  });

  it('no consume secuencia NCF ante errores de validación y bloquea B01/B02 en secundaria sin LAN permitiendo Recibo Simple (ADR-0001)', async () => {
    const h = createInMemorySalesHarness({
      initialNcf: { credito: 7, consumo: 15 },
      secondaryOffline: true,
      initialStock: { p1: 5, p2: 5 },
    });
    const mod = createSaleModule(h.ports);

    // 1. B01 sin RNC falla antes de tocar NCF
    const noRnc = await mod.checkout(makeBaseCheckout({ invoiceType: 'credito', clientRnc: '' }));
    expect(noRnc.ok).toBe(false);
    if (!noRnc.ok) expect(noRnc.error.code).toBe('B01_REQUIRES_RNC');

    // 2. B01 con RNC en caja secundaria offline -> bloqueado por ADR-0001
    const offlineB01 = await mod.checkout(makeBaseCheckout({ invoiceType: 'credito', clientRnc: '131-12345-6' }));
    expect(offlineB01.ok).toBe(false);
    if (!offlineB01.ok) expect(offlineB01.error.code).toBe('NCF_PRIMARY_UNREACHABLE');

    // 3. B02 en caja secundaria offline -> bloqueado
    const offlineB02 = await mod.checkout(makeBaseCheckout({ invoiceType: 'consumo' }));
    expect(offlineB02.ok).toBe(false);
    if (!offlineB02.ok) expect(offlineB02.error.code).toBe('NCF_PRIMARY_UNREACHABLE');

    // 4. Recibo Simple sigue operando aunque no haya LAN con PC Principal
    const ticket = await mod.checkout(makeBaseCheckout({ invoiceType: 'ticket' }));
    expect(ticket.ok).toBe(true);
    if (ticket.ok) expect(ticket.value.sale.ncf).toBe('');
    expect(h.ncfState).toEqual({ credito: 7, consumo: 15 });
  });

  it('si falla guardar la Venta no descuenta stock ni marca reparaciones; fallos de gaveta/auditoría no abortan el cobro', async () => {
    const h = createInMemorySalesHarness({
      initialStock: { p1: 10, p2: 4 },
      failOnSaveSale: true,
    });
    const mod = createSaleModule(h.ports);

    const failed = await mod.checkout(makeBaseCheckout());
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('COMMIT_FAILED');
    expect(h.stock.p1).toBe(10);
    expect(h.stock.p2).toBe(4);
    expect(h.sales.size).toBe(0);

    // Ahora guardar funciona pero gaveta y auditoría fallan -> cobro exitoso con warnings
    h.flags.failOnSaveSale = false;
    h.flags.failOnDrawer = true;
    h.flags.failOnAudit = true;

    const okWithWarnings = await mod.checkout(
      makeBaseCheckout({ drawerConfig: { autoOpen: true, printerName: 'POS-80' } })
    );
    expect(okWithWarnings.ok).toBe(true);
    if (okWithWarnings.ok) {
      expect(okWithWarnings.value.warnings.map((w) => w.code)).toEqual(['DRAWER_FAILED', 'AUDIT_FAILED']);
    }
    expect(h.stock.p1).toBe(8);
    expect(h.stock.p2).toBe(3);
  });
});

describe('Módulo profundo de Venta — ediciones, devoluciones en Venta a Crédito y Settings NCF', () => {
  it('deduce ITBIS legado con deliveryFee y recalcula balanceDue/creditStatus al devolver parcialmente', async () => {
    const legacyCreditSale: SaleRecord = {
      id: 'TRX-500001',
      docId: 'TRX-500001',
      companyId: 'comp-1',
      items: [
        { id: 'p1', name: 'Filtro', price: 100, quantity: 2, discount: 0 },
        { id: 'p2', name: 'Aceite', price: 100, quantity: 1, discount: 0 },
      ],
      deliveryFee: 50,
      total: 404, // subtotal 300 + 18% ITBIS (54) + delivery 50 (sin taxRate persistido)
      invoiceType: 'consumo',
      ncf: 'B0200000009',
      paymentMethod: 'Crédito',
      isCredit: true,
      creditCustomerId: 'cli-1',
      amountPaid: 200,
      balanceDue: 204,
      creditStatus: 'partial',
      creditPayments: [{ id: 'ABP-1', date: '2026-12-01', time: '10:00', amount: 200, method: 'Efectivo' }],
      status: 'completed',
      client: 'Taller El Progreso',
      customerId: 'cli-1',
      clientRnc: '',
      date: '2026-12-01',
      time: '10:00',
    };

    const h = createInMemorySalesHarness({
      initialSales: [legacyCreditSale],
      initialStock: { p1: 3, p2: 5 },
    });
    const mod = createSaleModule(h.ports);

    const res = await mod.partialReturn(legacyCreditSale, {
      companyId: 'comp-1',
      actor,
      currency: 'RD$',
      itemId: 'p1',
      returnQuantity: 1,
      knownInventoryIds: new Set(['p1', 'p2']),
      supplierByProductId: new Map([['p1', 'Suplidor Norte']]),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // 200 subtotal + 18% (36) + 50 delivery = 286; abonado 200 -> saldo 86
    expect(res.value.sale.taxRate).toBe(18);
    expect(res.value.sale.subtotal).toBe(200);
    expect(res.value.sale.tax).toBe(36);
    expect(res.value.sale.total).toBe(286);
    expect(res.value.sale.amountPaid).toBe(200);
    expect(res.value.sale.balanceDue).toBe(86);
    expect(res.value.sale.creditStatus).toBe('partial');
    expect(h.stock.p1).toBe(4);
    expect(h.recordedReturns).toHaveLength(1);
    expect(h.recordedReturns[0].supplier).toBe('Suplidor Norte');
  });

  it('devolución total lleva balanceDue a 0, marca returned, repone stock y bloquea doble devolución', async () => {
    const h = createInMemorySalesHarness({ initialStock: { p1: 10, p2: 10 } });
    const mod = createSaleModule(h.ports);

    const created = await mod.checkout(
      makeBaseCheckout({
        paymentMethod: 'Crédito',
        client: 'Taller Central',
        creditDownPayment: 200,
      })
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(h.stock.p1).toBe(8);
    expect(created.value.sale.balanceDue).toBeGreaterThan(0);

    const first = await mod.fullReturn(created.value.sale, {
      companyId: 'comp-1',
      actor,
      currency: 'RD$',
      knownInventoryIds: new Set(['p1', 'p2']),
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.sale.status).toBe('returned');
    expect(first.value.sale.balanceDue).toBe(0);
    expect(first.value.sale.creditStatus).toBe('paid');
    expect(h.stock.p1).toBe(10);
    expect(h.stock.p2).toBe(10);

    // Segundo intento incluso con el objeto viejo (status='completed' en memoria) es bloqueado por verificación autoritativa
    const second = await mod.fullReturn(created.value.sale, {
      companyId: 'comp-1',
      actor,
      currency: 'RD$',
      knownInventoryIds: new Set(['p1', 'p2']),
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe('CONFLICT_ALREADY_RETURNED');
    expect(h.stock.p1).toBe(10);
  });

  it('ncf.saveIfChanged es no-op si el usuario no tocó los contadores y solo actualiza el campo modificado', async () => {
    const h = createInMemorySalesHarness({ initialNcf: { credito: 12, consumo: 30 } });
    const mod = createSaleModule(h.ports);

    const loaded = await mod.ncf.readSequences();
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const baseline = { credito: loaded.value.credito, consumo: loaded.value.consumo };

    // Mientras Settings está abierto, otra caja emite un B01 (pasa a 13)
    await h.ports.ncf.allocateNext('B01');
    expect(h.ncfState.credito).toBe(13);

    // Usuario guarda solo el logo sin tocar NCF -> no-op, NO pisa B01=13 con 12
    const noop = await mod.ncf.saveIfChanged(baseline, { credito: 12, consumo: 30 });
    expect(noop.ok).toBe(true);
    if (noop.ok) expect(noop.value.updated).toEqual([]);
    expect(h.ncfState.credito).toBe(13);

    // Usuario cambia explícitamente solo B02 a 100 -> B01 sigue en 13!
    const onlyB02 = await mod.ncf.saveIfChanged(baseline, { credito: 12, consumo: 100 });
    expect(onlyB02.ok).toBe(true);
    if (onlyB02.ok) {
      expect(onlyB02.value.updated).toEqual(['B02']);
      expect(onlyB02.value.snapshot.credito).toBe(13);
      expect(onlyB02.value.snapshot.consumo).toBe(100);
    }
  });
});

