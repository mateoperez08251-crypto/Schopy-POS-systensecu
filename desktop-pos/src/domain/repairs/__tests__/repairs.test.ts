import { describe, expect, it } from 'vitest';
import { createRepository } from '../../../services/repository';
import { createMemoryTransport } from '../../../services/storageTransport';
import {
  createRepairsDomain,
  getRepairBalance,
  getRepairTotal,
  isRepairBarcode,
  normalizeRepairBarcode,
} from '../index';

describe('Repairs Domain Module (src/domain/repairs)', () => {
  it('recognizes and normalizes repair barcode scanner variants', () => {
    expect(isRepairBarcode('RP-123456')).toBe(true);
    expect(isRepairBarcode("rp'123456")).toBe(true);
    expect(isRepairBarcode('RP 987654')).toBe(true);
    expect(isRepairBarcode('7501055300013')).toBe(false);

    expect(normalizeRepairBarcode("rp'123456")).toBe('RP-123456');
    expect(normalizeRepairBarcode('rp_654321')).toBe('RP-654321');
  });

  it('computes repair totals and balances accurately', () => {
    expect(getRepairTotal({ estimatedCost: 1500, finalCost: 0 })).toBe(1500);
    expect(getRepairTotal({ estimatedCost: 1500, finalCost: 1850.5 })).toBe(1850.5);

    expect(getRepairBalance({ estimatedCost: 1500, finalCost: 0, deposit: 500, paid: false })).toBe(1000);
    expect(getRepairBalance({ estimatedCost: 1500, finalCost: 1850, deposit: 500, paid: true })).toBe(0);
    expect(getRepairBalance({ estimatedCost: 500, finalCost: 0, deposit: 800, paid: false })).toBe(0);
  });

  it('creates sequential repair orders, protects immutable fields on update, and indexes scanner lookups', async () => {
    const transport = createMemoryTransport();
    const repo = createRepository({ getTransport: () => transport });
    const repairs = createRepairsDomain(() => repo);

    const first = await repairs.create(
      'c1',
      {
        brand: 'Samsung',
        model: 'S23',
        serialImei: '351234567890123',
        devicePhoneNumber: '809-555-0100',
        quantity: 1,
        unlockCode: '1234',
        accessories: ['Cargador'],
        customerName: 'Juan Pérez',
        customerPhone: '809-555-0100',
        reportedIssue: 'Pantalla rota',
        assignedTechnician: 'Mario',
        estimatedCost: 4500,
        deposit: 1000,
      },
      'Admin'
    );

    const second = await repairs.create(
      'c1',
      {
        brand: 'Apple',
        model: 'iPhone 14',
        serialImei: '359999999999999',
        devicePhoneNumber: '',
        quantity: 1,
        unlockCode: '',
        accessories: [],
        customerName: 'María Gómez',
        customerPhone: '809-555-0200',
        reportedIssue: 'Batería',
        assignedTechnician: 'Mario',
        estimatedCost: 3000,
        deposit: 0,
      },
      'Admin'
    );

    expect(first.orderNumber).toBe(1);
    expect(second.orderNumber).toBe(2);
    expect(isRepairBarcode(first.barcode)).toBe(true);
    expect(first.barcode).not.toBe(second.barcode);

    // Suscribirse hidrata el índice síncrono del escáner
    let snapshot: any[] = [];
    const unsub = repairs.subscribe('c1', (items) => {
      snapshot = items;
    });
    await new Promise((r) => setTimeout(r, 15));

    expect(snapshot).toHaveLength(2);
    expect(repairs.findByCode('c1', first.barcode)?.id).toBe(first.id);
    expect(repairs.findByCode('c1', '#0002')?.id).toBe(second.id);
    expect(repairs.findByCode('c1', '351234567890123')?.id).toBe(first.id);

    // Transición a 'listo' estampa completedAt y no permite alterar barcode/orderNumber
    await repairs.update(first.id, {
      status: 'listo',
      technicalDiagnosis: 'Cambio de pantalla completado',
      barcode: 'HACKED',
      orderNumber: 999,
    } as any);

    const updated = (await repo.loadAll<any>('repairs', 'c1')).find((r) => r.id === first.id);
    expect(updated.status).toBe('listo');
    expect(updated.completedAt).toBeTruthy();
    expect(updated.barcode).toBe(first.barcode);
    expect(updated.orderNumber).toBe(1);

    unsub();
  });
});

