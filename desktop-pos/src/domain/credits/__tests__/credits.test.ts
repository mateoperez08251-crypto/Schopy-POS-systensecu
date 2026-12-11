import { describe, expect, it } from 'vitest';
import { createRepository } from '../../../services/repository';
import { createMemoryTransport } from '../../../services/storageTransport';
import { createPosStore } from '../../../services/store';
import {
  buildCreditPaymentReceiptHtml,
  buildCustomerAccountStatementHtml,
  escapeHtml,
} from '../../../utils/creditPrinter';
import {
  addDaysToIsoDate,
  applyCreditPlan,
  buildCustomerCreditAccount,
  buildPaymentHistory,
  computePortfolioStats,
  countPendingDebtors,
  filterAndSortDebtorAccounts,
  getCreditStatus,
  getSaleBalanceDue,
  getSalePaidAmount,
  groupDebtorAccounts,
  isCreditOverdue,
  isCreditSale,
  planDueDateUpdate,
  planFifoAccountPayment,
  planSingleInvoicePayment,
} from '../index';

const ACTOR = {
  companyId: 'c1',
  userId: 'u1',
  userName: 'Caja 1',
  currency: '$',
};

const CTX = {
  date: '2026-12-10',
  time: '15:30',
  idSeed: '1765395000000',
};

describe('Credit Ledger & Deterministic FIFO Planners (in-process)', () => {
  it('enforces exact Decimal.js 2-decimal precision ($0.01 stays pending/partial, strictly rejects overpayment)', () => {
    const oneCentLeft = {
      id: 'TRX-1',
      docId: 'TRX-1',
      companyId: 'c1',
      isCredit: true,
      total: 100.0,
      creditPayments: [{ id: 'p1', date: '2026-12-01', time: '10:00', amount: 99.99, method: 'Efectivo' }],
      dueDate: '2026-12-05',
    };

    expect(isCreditSale(oneCentLeft)).toBe(true);
    expect(isCreditSale({ paymentMethod: 'Tarjeta de Crédito' })).toBe(false);
    expect(getSalePaidAmount(oneCentLeft)).toBe(99.99);
    expect(getSaleBalanceDue(oneCentLeft)).toBe(0.01);
    expect(getCreditStatus(oneCentLeft)).toBe('partial');
    expect(isCreditOverdue(oneCentLeft, '2026-12-10')).toBe(true);

    // Sobrepago incluso de $0.01 o $0.004 es rechazado estrictamente
    const over1 = planSingleInvoicePayment({
      sale: oneCentLeft,
      customerName: 'Ana',
      rawAmount: '0.02',
      method: 'Efectivo',
      actor: ACTOR,
      ctx: CTX,
    });
    expect(over1.ok).toBe(false);
    if (!over1.ok) expect(over1.error.code).toBe('OVERPAYMENT');

    const overFrac = planSingleInvoicePayment({
      sale: oneCentLeft,
      customerName: 'Ana',
      rawAmount: '0.014',
      method: 'Efectivo',
      actor: ACTOR,
      ctx: CTX,
    });
    expect(overFrac.ok).toBe(false);
    if (!overFrac.ok) expect(overFrac.error.code).toBe('OVERPAYMENT');

    // Pagar exactamente $0.01 salda la factura a 0.00 exacto
    const exact = planSingleInvoicePayment({
      sale: oneCentLeft,
      customerName: 'Ana',
      rawAmount: '0.01',
      method: 'Efectivo',
      actor: ACTOR,
      ctx: CTX,
    });
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(exact.value.remainingBalance).toBe(0);
    expect(exact.value.updates[0].patch.balanceDue).toBe(0);
    expect(exact.value.updates[0].patch.creditStatus).toBe('paid');
  });

  it('groups registered and walk-in POS credit sales canonically so sidebar badge matches CreditAccounts', () => {
    const customers = [
      { id: 'cust-1', name: 'José Martínez', documentId: '001-1234567-8', phone: '809-555-0001' },
    ];
    const sales = [
      // Vinculada por customerId
      { id: 'S1', docId: 'S1', isCredit: true, customerId: 'cust-1', client: 'José Martínez', total: 500, amountPaid: 0, balanceDue: 500, date: '2026-12-01' },
      // Escrita a mano sin customerId pero con mismo RNC (con guiones distintos)
      { id: 'S2', docId: 'S2', isCredit: true, client: 'Jose Martinez', clientRnc: '00112345678', total: 300, amountPaid: 100, balanceDue: 200, date: '2026-12-05' },
      // Venta devuelta (nunca suma deuda ni cuenta deudor)
      { id: 'S3', docId: 'S3', isCredit: true, client: 'Fantasma', total: 900, status: 'returned', date: '2026-12-06' },
      // Cliente directo de caja distinto
      { id: 'S4', docId: 'S4', isCredit: true, client: 'Taller Sur', total: 150, amountPaid: 0, balanceDue: 150, date: '2026-12-09' },
    ];

    const accounts = groupDebtorAccounts(sales, customers, '2026-12-10');
    expect(accounts).toHaveLength(2);
    expect(countPendingDebtors(sales, customers, '2026-12-10')).toBe(2);

    const jose = accounts.find((a) => a.customer.id === 'cust-1')!;
    expect(jose.totalBilled).toBe(800);
    expect(jose.totalPaid).toBe(100);
    expect(jose.totalBalance).toBe(700);
    expect(jose.pendingCount).toBe(2);
    expect(jose.oldestPendingDate).toBe('2026-12-01');
    expect(jose.debtDays).toBe(9);

    const stats = computePortfolioStats(accounts);
    expect(stats).toEqual({
      totalPending: 850,
      debtorsCount: 2,
      pendingInvoices: 3,
      maxDays: 9,
    });

    const over7 = filterAndSortDebtorAccounts(accounts, { statusFilter: 'gt7' }, '2026-12-10');
    expect(over7.map((a) => a.customer.name)).toEqual(['José Martínez']);
  });

  it('preserves legacy amountPaid when creditPayments was empty and allocates FIFO chronologically in Decimal.js', () => {
    const sales = [
      // Factura más antigua con $50 de abono inicial legado (sin array creditPayments)
      { id: 'S-OLD', docId: 'S-OLD', isCredit: true, client: 'Carlos', total: 100, amountPaid: 50, balanceDue: 50, date: '2026-11-20', createdAt: '2026-11-20T09:00:00Z' },
      // Factura intermedia con centavos difíciles para IEEE-754
      { id: 'S-MID', docId: 'S-MID', isCredit: true, client: 'Carlos', total: 100.3, amountPaid: 0, balanceDue: 100.3, date: '2026-12-01', createdAt: '2026-12-01T09:00:00Z' },
      // Factura más nueva
      { id: 'S-NEW', docId: 'S-NEW', isCredit: true, client: 'Carlos', total: 200, amountPaid: 0, balanceDue: 200, date: '2026-12-08', createdAt: '2026-12-08T09:00:00Z' },
    ];
    const account = buildCustomerCreditAccount({
      customer: { name: 'Carlos' },
      salesHistory: sales,
      todayIso: '2026-12-10',
    })!;
    expect(account.totalBalance).toBe(350.3);

    // Abono FIFO de $120.20: salda S-OLD ($50) + aplica $70.20 a S-MID (deja $30.10) + no toca S-NEW
    const planRes = planFifoAccountPayment({
      account,
      rawAmount: '120.20',
      method: 'Transferencia',
      note: 'Abono quincena',
      actor: ACTOR,
      ctx: CTX,
    });
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;

    const plan = planRes.value;
    expect(plan.touchedSaleIds).toEqual(['S-OLD', 'S-MID']);
    expect(plan.closedCount).toBe(1);
    expect(plan.appliedAmount).toBe(120.2);
    expect(plan.remainingBalance).toBe(230.1);

    // S-OLD preservó el pago legado de $50 + $50 nuevos = $100 pagado, 0 balance
    const oldPatch = plan.updates[0].patch;
    expect(oldPatch.creditPayments).toHaveLength(2);
    expect(oldPatch.creditPayments[0]).toMatchObject({ amount: 50, isDownPayment: true });
    expect(oldPatch.creditPayments[1]).toMatchObject({ amount: 50, method: 'Transferencia' });
    expect(oldPatch.amountPaid).toBe(100);
    expect(oldPatch.balanceDue).toBe(0);
    expect(oldPatch.creditStatus).toBe('paid');

    // S-MID quedó exactamente en $30.10 (cero 30.099999999999994)
    const midPatch = plan.updates[1].patch;
    expect(midPatch.amountPaid).toBe(70.2);
    expect(midPatch.balanceDue).toBe(30.1);
    expect(midPatch.creditStatus).toBe('partial');

    // Saldo corrido en historial con Decimal.js exacto
    const history = buildPaymentHistory([
      { ...sales[0], ...oldPatch },
      { ...sales[1], ...midPatch },
    ]);
    expect(history.find((h) => h.sale.id === 'S-MID')?.remainingAfter).toBe(30.1);
    expect(history.find((h) => h.sale.id === 'S-OLD' && !h.payment.isDownPayment)?.remainingAfter).toBe(0);
  });

  it('commits FIFO payment & due-date update atomically via PosStore.batch(), logs audit, and rejects stale/returned conflicts', async () => {
    const transport = createMemoryTransport({
      seed: {
        sales: [
          { id: 'F1', docId: 'F1', companyId: 'c1', isCredit: true, client: 'Luis', total: 100, amountPaid: 0, balanceDue: 100, status: 'completed', date: '2026-12-01' },
          { id: 'F2', docId: 'F2', companyId: 'c1', isCredit: true, client: 'Luis', total: 200, amountPaid: 0, balanceDue: 200, status: 'completed', date: '2026-12-05' },
        ],
      },
    });
    const repo = createRepository({ getTransport: () => transport });
    const testStore = createPosStore(() => repo);

    const initialSales = await testStore.sales.loadAll('c1');
    const account = groupDebtorAccounts(initialSales, [], '2026-12-10')[0];

    // 1. Cambio atómico de fecha límite + auditoría unificada
    const duePlan = planDueDateUpdate({
      targets: account.pendingSales,
      dueDate: addDaysToIsoDate('2026-12-10', 15),
      customerName: 'Luis',
      scope: 'all',
      actor: ACTOR,
    });
    expect(duePlan.ok).toBe(true);
    if (!duePlan.ok) return;
    const dueApplied = await applyCreditPlan(duePlan.value, testStore);
    expect(dueApplied.ok).toBe(true);

    const afterDue = await testStore.sales.loadAll('c1');
    expect(afterDue.every((s: any) => s.dueDate === '2026-12-25')).toBe(true);

    // 2. Pago FIFO atómico por $150 (salda F1, deja F2 en $150)
    const fifoPlan = planFifoAccountPayment({
      account: groupDebtorAccounts(afterDue, [], '2026-12-10')[0],
      rawAmount: 150,
      method: 'Efectivo',
      actor: ACTOR,
      ctx: CTX,
    });
    expect(fifoPlan.ok).toBe(true);
    if (!fifoPlan.ok) return;
    const fifoApplied = await applyCreditPlan(fifoPlan.value, testStore);
    expect(fifoApplied.ok).toBe(true);

    // 3. Reintentar el MISMO plan obsoleto (simulando otra caja LAN con snapshot viejo) debe fallar con CONFLICT_STALE sin alterar nada
    const staleRetry = await applyCreditPlan(fifoPlan.value, testStore);
    expect(staleRetry.ok).toBe(false);
    if (!staleRetry.ok) expect(staleRetry.error.code).toBe('CONFLICT_STALE');

    // 4. Si una factura fue devuelta en paralelo, el lote rechaza con CONFLICT_RETURNED
    await testStore.sales.update('F2', { status: 'returned', balanceDue: 0 });
    const returnedPlan = planSingleInvoicePayment({
      sale: { ...afterDue[1], balanceDue: 150, amountPaid: 50 },
      customerName: 'Luis',
      rawAmount: 50,
      method: 'Efectivo',
      actor: ACTOR,
      ctx: CTX,
    });
    expect(returnedPlan.ok).toBe(true);
    if (!returnedPlan.ok) return;
    const returnedRes = await applyCreditPlan(returnedPlan.value, testStore);
    expect(returnedRes.ok).toBe(false);
    if (!returnedRes.ok) expect(returnedRes.error.code).toBe('CONFLICT_RETURNED');

    // Auditoría registró tanto el cambio de fecha como el abono FIFO
    await new Promise((r) => setTimeout(r, 20));
    const logs = await testStore.auditLogs.loadAll('c1');
    expect(logs.map((l) => l.action)).toContain('Fecha de Pago Actualizada');
    expect(logs.map((l) => l.action)).toContain('Abono Global a Crédito');
  });

  it('escapes HTML safely in credit receipt and statement builders and respects exact $0.00 settled badge', () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'ok'`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;ok&#39;'
    );

    const xssSale = {
      id: 'TRX-<1>',
      client: '<img src=x onerror=alert(1)>',
      clientRnc: '131&000',
      total: 100,
      date: '2026-12-10',
      isCredit: true,
      amountPaid: 99.99,
      balanceDue: 0.01,
      items: [{ name: '<b>Filtro</b>', quantity: 1, price: 100 }],
    };

    const receiptOneCent = buildCreditPaymentReceiptHtml(
      xssSale,
      { id: 'P1', date: '2026-12-10', time: '10:00', amount: 99.99, method: 'Efectivo', note: '<script>bad</script>' },
      0.01,
      { companyName: 'Tienda & Co <RD>', currency: '$' }
    );
    expect(receiptOneCent).not.toContain('<script>');
    expect(receiptOneCent).not.toContain('<img src=x');
    expect(receiptOneCent).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(receiptOneCent).toContain('Tienda &amp; Co &lt;RD&gt;');
    expect(receiptOneCent).toContain('$0.01');
    // $0.01 NO está saldada
    expect(receiptOneCent).not.toContain('CUENTA SALDADA');

    const receiptZero = buildCreditPaymentReceiptHtml(
      xssSale,
      { id: 'P2', date: '2026-12-10', time: '10:05', amount: 0.01, method: 'Efectivo' },
      0,
      { companyName: 'Tienda', currency: '$' }
    );
    expect(receiptZero).toContain('*** CUENTA SALDADA ***');

    const statement = buildCustomerAccountStatementHtml(
      { name: '<script>xss</script>' },
      [xssSale],
      { companyName: 'Mi Negocio', currency: '$' },
      '2026-12-10'
    );
    expect(statement).not.toContain('<script>xss</script>');
    expect(statement).not.toContain('<b>Filtro</b>');
    expect(statement).toContain('&lt;b&gt;Filtro&lt;/b&gt;');
    // Incluye la factura de $0.01 pendiente
    expect(statement).toContain('Factura #TRX-&lt;1&gt;');
    expect(statement).toContain('$0.01');
  });
});

