import { describe, expect, it, vi } from 'vitest';
import {
  createBestEffortEffectsAdapter,
  createRepositoryNcfAdapter,
  createRepositorySaleCommitAdapter,
} from '../../domain/sales/productionAdapters';
import { createSaleModule } from '../../domain/sales/saleShell';
import { formatAuditTime, fromCloudDoc } from '../../schemas/posSchemas';
import { coalesceBatchEffectsForCloud } from '../autoBackup';
import {
  createRepository,
  StorageBatchError,
  type BatchAppliedEffect,
  type CloudMirrorPort,
} from '../repository';
import {
  createLanHttpTransport,
  createMemoryTransport,
  type LanHttpClient,
} from '../storageTransport';
import { createPosStore } from '../store';

describe('Consolidated Repository, Typed Store & ACID Batch Seam', () => {
  it('protects inventory stock from partial updates and clamps negative deltas at 0', async () => {
    const transport = createMemoryTransport({
      seed: {
        inventory: [{ id: 'p1', companyId: 'c1', name: 'Aceite 10W30', stock: 5, price: 350 }],
      },
    });
    const repo = createRepository({ getTransport: () => transport });
    const store = createPosStore(() => repo);

    // Intento de colar `stock` en update parcial: debe ser ignorado por runtime
    await store.inventory.update('p1', { name: 'Aceite Sintético', stock: 999 } as any);
    let list = await store.inventory.loadAll('c1');
    expect(list[0].name).toBe('Aceite Sintético');
    expect(list[0].stock).toBe(5);

    // Ajuste negativo superior al stock disponible jamás produce -1 / -2
    const nextStock = await store.inventory.adjustStock('p1', -12);
    expect(nextStock).toBe(0);
    list = await store.inventory.loadAll('c1');
    expect(list[0].stock).toBe(0);
  });

  it('commits NewReceiving batch (inventory metadata + stock + receiving) atomically and coalesces cloud mirror', async () => {
    const mirrored: BatchAppliedEffect[][] = [];
    const cloud: CloudMirrorPort = {
      isEnabled: () => true,
      mirrorBatch: (applied) => mirrored.push([...applied]),
      fetchInitialCloudSeed: async () => null,
    };
    const transport = createMemoryTransport({
      seed: {
        inventory: [{ id: 'p1', companyId: 'c1', name: 'Bujía NGK', stock: 4, costPrice: 80, price: 150 }],
      },
    });
    const repo = createRepository({ getTransport: () => transport, cloud });
    const store = createPosStore(() => repo);

    const tx = store.batch();
    tx.inventory.update('p1', { costPrice: 95, supplier: 'AutoPartes RD', price: 175 });
    tx.inventory.adjustStock('p1', 10);
    const createdReceiving = tx.receivings.create('c1', {
      date: '2026-12-10T18:00:00',
      supplier: 'AutoPartes RD',
      items: 1,
      totalUnits: 10,
      totalCost: 950,
      user: 'Admin',
    });
    const res = await tx.commit();

    expect(res.affectedCollections).toContain('inventory');
    expect(res.affectedCollections).toContain('receivings');

    const [prod] = await store.inventory.loadAll('c1');
    expect(prod.costPrice).toBe(95);
    expect(prod.price).toBe(175);
    expect(prod.stock).toBe(14);

    const receivings = await store.receivings.loadAll('c1');
    expect(receivings).toHaveLength(1);
    expect(receivings[0].id).toBe(createdReceiving.id);

    // Coalescing del espejo PC -> Firebase fusiona metadata + stock del mismo producto en 1 sola escritura
    expect(mirrored).toHaveLength(1);
    const coalesced = coalesceBatchEffectsForCloud(mirrored[0]);
    const prodCloudWrites = coalesced.filter((op) => op.collection === 'inventory' && op.id === 'p1');
    expect(prodCloudWrites).toHaveLength(1);
    expect(prodCloudWrites[0].kind === 'set' ? prodCloudWrites[0].payload.stock : null).toBe(14);
    expect(prodCloudWrites[0].kind === 'set' ? prodCloudWrites[0].payload.costPrice : null).toBe(95);
  });

  it('rolls back entire batch cleanly on precondition conflict or mid-batch validation error', async () => {
    const mirrorSpy = vi.fn();
    const transport = createMemoryTransport({
      seed: {
        inventory: [{ id: 'p1', companyId: 'c1', name: 'Filtro', stock: 10 }],
        sales: [{ id: 'TRX-1', docId: 'TRX-1', companyId: 'c1', status: 'returned', total: 200 }],
      },
    });
    const repo = createRepository({
      getTransport: () => transport,
      cloud: {
        isEnabled: () => true,
        mirrorBatch: mirrorSpy,
        fetchInitialCloudSeed: async () => null,
      },
    });
    const store = createPosStore(() => repo);

    // 1. Precondición rechazada
    const txConflict = store.batch();
    txConflict.expectNotEquals('sales', 'TRX-1', 'status', 'returned', 'CONFLICT_ALREADY_RETURNED');
    txConflict.inventory.adjustStock('p1', 3);
    await expect(txConflict.commit()).rejects.toMatchObject({
      errorKind: 'precondition_failed',
      code: 'CONFLICT_ALREADY_RETURNED',
    });

    // 2. Error de validación a mitad del lote (registro sin ID)
    await expect(
      repo.executeBatch({
        ops: [
          { kind: 'adjust_stock', id: 'p1', delta: 5 },
          { kind: 'upsert', collection: 'sales', record: { total: 500 } },
        ],
      })
    ).rejects.toBeInstanceOf(StorageBatchError);

    const [prod] = await store.inventory.loadAll('c1');
    expect(prod.stock).toBe(10);
    expect(mirrorSpy).not.toHaveBeenCalled();
  });

  it('wires real saleModule production adapters to ACID batch (checkout + atomic anti-double-return + local audit)', async () => {
    const transport = createMemoryTransport({
      seed: {
        inventory: [{ id: 'p1', companyId: 'c1', name: 'Correa', stock: 6, price: 500 }],
        repairs: [{ id: 'rep-1', companyId: 'c1', status: 'listo', paid: false, estimatedCost: 300, deposit: 0 }],
      },
      ncf: { credito: 7, consumo: 1 },
    });
    const repo = createRepository({ getTransport: () => transport });
    const store = createPosStore(() => repo);

    const ncfPort = createRepositoryNcfAdapter(() => repo);
    const saleMod = createSaleModule({
      ncf: ncfPort,
      commit: createRepositorySaleCommitAdapter(ncfPort, () => repo),
      effects: createBestEffortEffectsAdapter(() => repo),
      clock: {
        nextPlanContext: () => ({
          nowIso: '2026-12-10T18:00:00.000Z',
          dateKey: '2026-12-10',
          timeLabel: '18:00',
          saleId: 'TRX-777',
          paymentId: 'ABP-777',
        }),
      },
    });

    const checkout = await saleMod.checkout({
      companyId: 'c1',
      actor: { id: 'u1', name: 'Caja 1' },
      currency: '$',
      items: [
        { id: 'p1', name: 'Correa', quantity: 2, price: 500 },
        { id: 'rep-line', name: 'Reparación iPhone', quantity: 1, price: 300, isRepair: true, repairId: 'rep-1' },
      ],
      knownInventoryIds: new Set(['p1']),
      invoiceType: 'credito',
      paymentMethod: 'Efectivo',
      priceLevel: 'normal',
      client: 'Taller Central',
      clientRnc: '131000001',
      taxEnabled: false,
      taxRatePercent: 18,
      deliveryFee: 0,
      cashReceived: 1300,
    });

    expect(checkout.ok).toBe(true);
    if (!checkout.ok) return;
    expect(checkout.value.sale.ncf).toBe('B0100000007');

    // Stock descontado, reparación entregada y auditoría registrada localmente en audit_logs
    expect((await store.inventory.loadAll('c1'))[0].stock).toBe(4);
    expect((await repo.loadAll('repairs', 'c1'))[0].status).toBe('entregado');
    const logs = await store.auditLogs.loadAll('c1');
    expect(logs.length).toBeGreaterThanOrEqual(1);
    expect(logs[0].action).toBe('Venta Completada');

    // Primera devolución total devuelve stock a 6
    const ret1 = await saleMod.fullReturn(checkout.value.sale, {
      companyId: 'c1',
      actor: { id: 'u1', name: 'Caja 1' },
      currency: '$',
      knownInventoryIds: new Set(['p1']),
    });
    expect(ret1.ok).toBe(true);
    expect((await store.inventory.loadAll('c1'))[0].stock).toBe(6);

    // Segunda devolución sobre la misma venta (simulando otra PC con snapshot viejo) es bloqueada atómicamente
    const ret2 = await saleMod.fullReturn(checkout.value.sale, {
      companyId: 'c1',
      actor: { id: 'u1', name: 'Caja 1' },
      currency: '$',
      knownInventoryIds: new Set(['p1']),
    });
    expect(ret2.ok).toBe(false);
    if (!ret2.ok) {
      expect(ret2.error.code).toBe('CONFLICT_ALREADY_RETURNED');
    }
    expect((await store.inventory.loadAll('c1'))[0].stock).toBe(6);
  });

  it('sorts audit_logs newest-first and formats both ISO-8601 and legacy Firestore timestamps safely', async () => {
    const transport = createMemoryTransport();
    const repo = createRepository({ getTransport: () => transport });
    const store = createPosStore(() => repo);

    // Documento heredado de Firestore con { seconds }
    const legacy = fromCloudDoc('audit_logs', 'aud-legacy', {
      companyId: 'c1',
      userId: 'u1',
      userName: 'Viejo',
      action: 'Evento Heredado',
      details: 'Desde Firestore',
      severity: 'info',
      timestamp: { seconds: 1700000000, nanoseconds: 0 },
    });
    await repo.mergeRecords('audit_logs', [legacy]);
    await store.auditLogs.log({
      companyId: 'c1',
      userId: 'u2',
      userName: 'Nuevo',
      action: 'Evento Local SQLite',
      details: 'ISO-8601',
    });

    const ordered = await store.auditLogs.loadAll('c1');
    expect(ordered).toHaveLength(2);
    expect(ordered[0].action).toBe('Evento Local SQLite');
    expect(ordered[1].action).toBe('Evento Heredado');
    expect(formatAuditTime({ seconds: 1700000000 })).not.toBe('Invalid Date');
    expect(formatAuditTime(ordered[0].timestamp)).not.toBe('Invalid Date');
    expect(formatAuditTime(undefined)).toBe('Ahora');
  });

  it('performs one-time INSERT OR IGNORE migration without overwriting newer local rows and skips cloud mirror on secondary', async () => {
    const transport = createMemoryTransport({
      seed: {
        mechanics: [{ id: 'm1', companyId: 'c1', name: 'Luis Local Editado', commissionRate: 12 }],
      },
    });
    const mirrorSpy = vi.fn();
    const cloud: CloudMirrorPort = {
      isEnabled: () => true,
      mirrorBatch: mirrorSpy,
      fetchInitialCloudSeed: async () => ({
        items: [
          { id: 'm1', companyId: 'c1', name: 'Luis Viejo Nube', commissionRate: 5 },
          { id: 'm2', companyId: 'c1', name: 'Pedro Rescatado Nube', commissionRate: 8 },
        ],
        authoritativeEmpty: false,
      }),
    };

    const masterRepo = createRepository({
      getTransport: () => transport,
      cloud,
      readLegacyLocalStorage: () => [
        { id: 'm3', companyId: 'c1', name: 'Carlos Rescatado LS', commissionRate: 6 },
      ],
    });
    const list = await masterRepo.loadAll('mechanics', 'c1');
    expect(list.map((m: any) => m.name)).toEqual([
      'Luis Local Editado',
      'Carlos Rescatado LS',
      'Pedro Rescatado Nube',
    ]);

    // En PC Secundaria jamás se dispara mirrorBatch hacia Firebase
    const secondaryRepo = createRepository({
      getTransport: () => transport,
      isSecondary: () => true,
      cloud,
    });
    await secondaryRepo.upsertRecord('mechanics', {
      id: 'm4',
      companyId: 'c1',
      name: 'Nuevo Mecánico',
      commissionRate: 5,
    });
    expect(mirrorSpy).not.toHaveBeenCalled();
  });

  it('handles LAN HTTP 409 precondition conflict without marking disconnected and falls back to cache on offline read', async () => {
    const fallbackCache = createMemoryTransport({
      seed: { inventory: [{ id: 'p1', companyId: 'c1', name: 'Caché Local', stock: 3 }] },
    });
    const statusHistory: boolean[] = [];

    const mockHttp: LanHttpClient = async (method, url) => {
      if (method === 'POST' && url.endsWith('/api/batch')) {
        return {
          status: 409,
          body: JSON.stringify({
            ok: false,
            errorKind: 'precondition_failed',
            code: 'CONFLICT_ALREADY_RETURNED',
            message: 'Ya devuelta en Principal',
          }),
        };
      }
      // Simular corte LAN en GET
      return null;
    };

    const lanTransport = createLanHttpTransport({
      getBaseUrl: () => 'http://192.168.1.50:17420',
      httpClient: mockHttp,
      fallbackCache,
      onConnectionStatus: (connected) => statusHistory.push(connected),
    });

    await expect(
      lanTransport.executeBatch({ ops: [{ kind: 'adjust_stock', id: 'p1', delta: 1 }] })
    ).rejects.toMatchObject({
      errorKind: 'precondition_failed',
      code: 'CONFLICT_ALREADY_RETURNED',
      httpStatus: 409,
    });
    // 409 confirma que el servidor LAN respondió (no está desconectado)
    expect(statusHistory[0]).toBe(true);

    // Lectura offline recurre al caché local de emergencia
    const cached = await lanTransport.list('inventory');
    expect(cached).toHaveLength(1);
    expect(cached[0].name).toBe('Caché Local');
    expect(statusHistory[statusHistory.length - 1]).toBe(false);
  });

  it('patches local cache incrementally after executeBatch without re-listing, skips onLocalWrite for audit_logs, and invalidates on notifyReload', async () => {
    const baseTransport = createMemoryTransport({
      seed: {
        inventory: [
          { id: 'p1', companyId: 'c1', name: 'Aceite 20W50', stock: 10, price: 300 },
          { id: 'p2', companyId: 'c1', name: 'Bujía', stock: 5, price: 120 },
        ],
      },
    });
    const listSpy = vi.spyOn(baseTransport, 'list');
    const onLocalWriteSpy = vi.fn();

    const repo = createRepository({
      getTransport: () => baseTransport,
      onLocalWrite: onLocalWriteSpy,
    });
    const store = createPosStore(() => repo);

    const observed: any[][] = [];
    const unsub = store.inventory.subscribe('c1', (items) => {
      observed.push(items);
    });
    // Esperar hidratación inicial
    await vi.waitFor(() => expect(observed.length).toBe(1));
    expect(listSpy).toHaveBeenCalledTimes(1);

    // 1. Escritura pura en audit_logs NO debe disparar onLocalWrite ni re-leer inventario
    await store.auditLogs.log({
      companyId: 'c1',
      userId: 'u1',
      userName: 'Cajero',
      action: 'Prueba',
      details: 'Detalle',
      severity: 'info',
    });
    expect(onLocalWriteSpy).not.toHaveBeenCalled();
    expect(listSpy).toHaveBeenCalledTimes(1);

    // 2. Ajuste de stock + actualización + borrado parchean la caché sin re-llamar transport.list()
    await store.inventory.adjustStock('p1', -3);
    await store.inventory.update('p1', { name: 'Aceite 20W50 Galón' });
    await store.inventory.remove('p2');

    expect(onLocalWriteSpy).toHaveBeenCalledTimes(3);
    expect(listSpy).toHaveBeenCalledTimes(1);

    const latest = observed[observed.length - 1];
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({ id: 'p1', name: 'Aceite 20W50 Galón', stock: 7 });

    // 3. notifyReload invalida la caché y fuerza relectura limpia desde el transporte
    repo.notifyReload('inventory');
    await vi.waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));

    unsub();
  });
});

