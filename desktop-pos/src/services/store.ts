import { buildMarkDeliveredPatch } from '../domain/repairs/rules';
import {
  clampStock,
  formatAuditTime,
  generateRecordId,
  parseAuditTimestampMs,
  stripUndefinedDeep,
  type AuditEvent,
  type AuditSeverity,
  type CollectionName,
  type Receiving,
  type SavedQuote,
} from '../schemas/posSchemas';
import {
  getActiveRepository,
  type BatchOp,
  type BatchPrecondition,
  type BatchResult,
  type PosRepository,
} from './repository';

export {
  formatAuditTime,
  parseAuditTimestampMs,
  type AuditEvent,
  type AuditSeverity,
  type CollectionName,
  type Receiving,
  type SavedQuote,
};

/**
 * Guard en tiempo de compilación: `inventory.update` jamás acepta `stock`
 * (el inventario solo modifica stock vía `adjustStock`).
 */
export type InventoryUpdatePatch = Record<string, any> & {
  stock?: never;
};

export interface AuditLogInput {
  companyId: string;
  userId: string;
  userName: string;
  action: string;
  details: string;
  severity?: AuditSeverity;
}

export interface TypedBatch {
  expectNotEquals(
    collection: CollectionName,
    id: string,
    field: string,
    forbiddenValue: unknown,
    code: string,
    message?: string
  ): void;
  expectEquals(
    collection: CollectionName,
    id: string,
    field: string,
    expectedValue: unknown,
    code: string,
    message?: string
  ): void;
  expectExists(collection: CollectionName, id: string, code: string, message?: string): void;

  inventory: {
    create(companyId: string, itemData: Record<string, any>): Record<string, any>;
    update(id: string, patch: InventoryUpdatePatch): void;
    adjustStock(id: string, delta: number): void;
  };
  sales: {
    create(companyId: string, saleData: Record<string, any>): Record<string, any>;
    update(id: string, patch: Record<string, any>): void;
  };
  receivings: {
    create(companyId: string, receiving: Omit<Receiving, 'id'>): Receiving;
  };
  returns: {
    create(companyId: string, returnData: Record<string, any>): Record<string, any>;
  };
  repairs: {
    markDelivered(repairId: string, saleId?: string): void;
  };
  remove(collection: CollectionName, id: string): void;
  commit(errorLabel?: string): Promise<BatchResult>;
}

// ============================================================================
// CONSTRUCTORES PUROS POR COLECCIÓN (compartidos por escrituras simples y lotes)
// ============================================================================

function buildInventoryCreate(companyId: string, itemData: Record<string, any>): Record<string, any> {
  const sanitized = stripUndefinedDeep({ ...itemData });
  delete sanitized.id;
  if (sanitized.code !== undefined && sanitized.code !== null) {
    sanitized.code = String(sanitized.code).trim();
  }
  const id = generateRecordId();
  return {
    ...sanitized,
    id,
    stock: clampStock(sanitized.stock),
    minStock:
      sanitized.minStock === '' || sanitized.minStock === undefined
        ? 1
        : clampStock(sanitized.minStock),
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
}

function buildSaleCreate(companyId: string, saleData: Record<string, any>): Record<string, any> {
  const sanitized = stripUndefinedDeep({ ...saleData });
  const id = saleData.id ? String(saleData.id) : generateRecordId();
  return {
    ...sanitized,
    id,
    docId: id,
    companyId: companyId || 'local',
    createdAt: saleData.createdAt || new Date().toISOString(),
  };
}

function buildMechanicCreate(companyId: string, mechanicData: Record<string, any>): Record<string, any> {
  const rate = Number(mechanicData.commissionRate);
  return {
    ...stripUndefinedDeep({ ...mechanicData }),
    id: generateRecordId(),
    companyId: companyId || 'local',
    commissionRate: Number.isFinite(rate) && rate >= 0 ? rate : 5,
    status: mechanicData.status || 'Activo',
    commissionPayouts: Array.isArray(mechanicData.commissionPayouts)
      ? mechanicData.commissionPayouts
      : [],
    createdAt: new Date().toISOString(),
  };
}

function buildQuoteCreate(
  companyId: string,
  quoteData: Omit<SavedQuote, 'id' | 'createdAt'> & { id?: string }
): SavedQuote {
  const id = quoteData.id || `COT-${String(Date.now()).slice(-6)}`;
  return {
    ...stripUndefinedDeep({ ...quoteData }),
    id,
    companyId: companyId || 'local',
    status: quoteData.status || 'pending',
    createdAt: new Date().toISOString(),
  } as SavedQuote;
}

function buildReceivingCreate(companyId: string, receiving: Omit<Receiving, 'id'>): Receiving {
  return {
    ...stripUndefinedDeep({ ...receiving }),
    id: generateRecordId(),
    companyId: companyId || 'local',
  } as Receiving;
}

function buildGenericCreate(companyId: string, data: Record<string, any>): Record<string, any> {
  return {
    ...stripUndefinedDeep({ ...data }),
    id: generateRecordId(),
    companyId: companyId || 'local',
    createdAt: new Date().toISOString(),
  };
}

function sortAuditEventsDesc(logs: AuditEvent[]): AuditEvent[] {
  return [...logs].sort((a, b) => {
    const msB = parseAuditTimestampMs(b.timestamp) ?? 0;
    const msA = parseAuditTimestampMs(a.timestamp) ?? 0;
    return msB - msA;
  });
}

// ============================================================================
// FÁBRICA DE FACHADA TIPADA (`createPosStore`)
// ============================================================================

export function createPosStore(getRepo: () => PosRepository = getActiveRepository) {
  return {
    inventory: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('inventory', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('inventory', companyId),
      create: async (companyId: string, itemData: Record<string, any>) => {
        const record = buildInventoryCreate(companyId, itemData);
        return await getRepo().upsertRecord('inventory', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el producto.',
        });
      },
      update: async (id: string, patch: InventoryUpdatePatch) => {
        const clean = stripUndefinedDeep({ ...patch });
        delete clean.id;
        delete clean.companyId;
        delete clean.createdAt;
        delete (clean as any).stock;
        if (clean.code !== undefined && clean.code !== null) clean.code = String(clean.code).trim();
        if (Object.keys(clean).length === 0) return;
        await getRepo().upsertRecord(
          'inventory',
          { id, ...clean },
          {
            isPartialUpdate: true,
            errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el producto.',
          }
        );
      },
      adjustStock: (id: string, delta: number) => getRepo().adjustStock(id, delta),
      remove: (id: string) =>
        getRepo().deleteRecord(
          'inventory',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar el producto.'
        ),
    },

    sales: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('sales', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('sales', companyId),
      create: async (companyId: string, saleData: Record<string, any>) => {
        const record = buildSaleCreate(companyId, saleData);
        return await getRepo().upsertRecord('sales', record, {
          errorLabel: 'No se pudo enviar la venta a la PC Principal por LAN.',
        });
      },
      update: async (id: string, patch: Record<string, any>) => {
        const clean = stripUndefinedDeep({ ...patch });
        await getRepo().upsertRecord(
          'sales',
          { id, docId: id, ...clean },
          {
            isPartialUpdate: true,
            errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar la venta.',
          }
        );
      },
      remove: (id: string) =>
        getRepo().deleteRecord(
          'sales',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar la venta.'
        ),
    },

    customers: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('customers', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('customers', companyId),
      create: async (companyId: string, customerData: Record<string, any>) => {
        const record = buildGenericCreate(companyId, customerData);
        return await getRepo().upsertRecord('customers', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el cliente.',
        });
      },
      update: async (id: string, customerData: Record<string, any>) => {
        const { id: _id, companyId: _cid, createdAt: _ca, ...patch } = customerData;
        await getRepo().upsertRecord(
          'customers',
          { id, ...patch },
          {
            isPartialUpdate: true,
            errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el cliente.',
          }
        );
      },
      remove: (id: string) =>
        getRepo().deleteRecord(
          'customers',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar el cliente.'
        ),
    },

    suppliers: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('suppliers', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('suppliers', companyId),
      create: async (companyId: string, supplierData: Record<string, any>) => {
        const record = buildGenericCreate(companyId, supplierData);
        return await getRepo().upsertRecord('suppliers', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el proveedor.',
        });
      },
      update: async (id: string, supplierData: Record<string, any>) => {
        const { id: _id, companyId: _cid, createdAt: _ca, ...patch } = supplierData;
        await getRepo().upsertRecord(
          'suppliers',
          { id, ...patch },
          {
            isPartialUpdate: true,
            errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el proveedor.',
          }
        );
      },
      remove: (id: string) =>
        getRepo().deleteRecord(
          'suppliers',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar el proveedor.'
        ),
    },

    mechanics: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('mechanics', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('mechanics', companyId),
      create: async (companyId: string, mechanicData: Record<string, any>) => {
        const record = buildMechanicCreate(companyId, mechanicData);
        return await getRepo().upsertRecord('mechanics', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el mecánico.',
        });
      },
      update: async (id: string, mechanicData: Record<string, any>) => {
        const { id: _id, companyId: _cid, createdAt: _ca, ...patch } = mechanicData;
        await getRepo().upsertRecord(
          'mechanics',
          { id, ...patch },
          {
            isPartialUpdate: true,
            errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el mecánico.',
          }
        );
      },
      remove: (id: string) =>
        getRepo().deleteRecord(
          'mechanics',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar el mecánico.'
        ),
    },

    staff: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('staff', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('staff', companyId),
      create: async (companyId: string, staffData: Record<string, any>) => {
        const record = buildGenericCreate(companyId, staffData);
        return await getRepo().upsertRecord('staff', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el usuario.',
        });
      },
      update: async (id: string, staffData: Record<string, any>) => {
        const { id: _id, companyId: _cid, createdAt: _ca, ...patch } = staffData;
        await getRepo().upsertRecord(
          'staff',
          { id, ...patch },
          {
            isPartialUpdate: true,
            errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar el usuario.',
          }
        );
      },
      remove: (id: string) =>
        getRepo().deleteRecord(
          'staff',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar el usuario.'
        ),
    },

    quotes: {
      subscribe: (companyId: string, cb: (items: SavedQuote[]) => void) =>
        getRepo().subscribe<SavedQuote>('quotes', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<SavedQuote>('quotes', companyId),
      create: async (
        companyId: string,
        quoteData: Omit<SavedQuote, 'id' | 'createdAt'> & { id?: string }
      ): Promise<SavedQuote> => {
        const record = buildQuoteCreate(companyId, quoteData);
        return await getRepo().upsertRecord<SavedQuote>('quotes', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar la cotización.',
        });
      },
      update: async (id: string, updates: Partial<SavedQuote>) => {
        await getRepo().upsertRecord(
          'quotes',
          { id, ...updates },
          {
            isPartialUpdate: true,
            errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar la cotización.',
          }
        );
      },
      remove: (id: string) =>
        getRepo().deleteRecord(
          'quotes',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar la cotización.'
        ),
    },

    returns: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('returns', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('returns', companyId),
      create: async (companyId: string, returnData: Record<string, any>) => {
        const record = buildGenericCreate(companyId, returnData);
        return await getRepo().upsertRecord('returns', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para registrar la devolución.',
        });
      },
      remove: (id: string) =>
        getRepo().deleteRecord(
          'returns',
          id,
          'No se pudo conectar con la PC Principal por LAN para eliminar la devolución.'
        ),
    },

    receivings: {
      subscribe: (companyId: string, cb: (items: Receiving[]) => void) =>
        getRepo().subscribe<Receiving>('receivings', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<Receiving>('receivings', companyId),
      create: async (companyId: string, receiving: Omit<Receiving, 'id'>): Promise<Receiving> => {
        const record = buildReceivingCreate(companyId, receiving);
        return await getRepo().upsertRecord<Receiving>('receivings', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar la recepción.',
        });
      },
    },

    cashRegisters: {
      subscribe: (companyId: string, cb: (items: any[]) => void) =>
        getRepo().subscribe<any>('cash_registers', companyId, cb),
      loadAll: (companyId?: string) => getRepo().loadAll<any>('cash_registers', companyId),
      create: async (companyId: string, cutData: Record<string, any>) => {
        const record = buildGenericCreate(companyId, cutData);
        return await getRepo().upsertRecord('cash_registers', record, {
          errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar el corte de caja.',
        });
      },
    },

    auditLogs: {
      subscribe: (companyId: string, cb: (logs: AuditEvent[]) => void) => {
        if (!companyId) return () => {};
        return getRepo().subscribe<AuditEvent>('audit_logs', companyId, (items) => {
          cb(sortAuditEventsDesc(items));
        });
      },
      loadAll: async (companyId?: string): Promise<AuditEvent[]> => {
        const items = await getRepo().loadAll<AuditEvent>('audit_logs', companyId);
        return sortAuditEventsDesc(items);
      },
      /** Registra un evento de auditoría en SQLite WAL / LAN + espejo PC->Nube (nunca lanza error hacia la UI). */
      log: async (input: AuditLogInput): Promise<void> => {
        if (!input.companyId) return;
        try {
          const event: AuditEvent & { id: string } = {
            id: generateRecordId('aud'),
            companyId: input.companyId,
            userId: input.userId || '',
            userName: input.userName || 'Sistema',
            action: input.action,
            details: input.details,
            severity: input.severity || 'info',
            timestamp: new Date().toISOString(),
          };
          await getRepo().upsertRecord('audit_logs', event);
        } catch (err) {
          console.warn('No se pudo registrar el evento de auditoría:', err);
        }
      },
    },

    /** Constructor imperativo de transacciones ACID multi-registro (SQLite BEGIN IMMEDIATE / LAN POST /api/batch / Dexie rw). */
    batch(): TypedBatch {
      const preconditions: BatchPrecondition[] = [];
      const ops: BatchOp[] = [];

      return {
        expectNotEquals(collection, id, field, forbiddenValue, code, message) {
          preconditions.push({
            kind: 'record_field_ne',
            collection,
            id,
            field,
            value: forbiddenValue,
            code,
            message,
          });
        },
        expectEquals(collection, id, field, expectedValue, code, message) {
          preconditions.push({
            kind: 'record_field_eq',
            collection,
            id,
            field,
            value: expectedValue,
            code,
            message,
          });
        },
        expectExists(collection, id, code, message) {
          preconditions.push({
            kind: 'record_exists',
            collection,
            id,
            code,
            message,
          });
        },

        inventory: {
          create(companyId, itemData) {
            const record = buildInventoryCreate(companyId, itemData);
            ops.push({ kind: 'upsert', collection: 'inventory', record, isPartialUpdate: false });
            return record;
          },
          update(id, patch) {
            const clean = stripUndefinedDeep({ ...patch });
            delete clean.id;
            delete clean.companyId;
            delete clean.createdAt;
            delete (clean as any).stock;
            if (clean.code !== undefined && clean.code !== null) {
              clean.code = String(clean.code).trim();
            }
            if (Object.keys(clean).length === 0) return;
            ops.push({
              kind: 'upsert',
              collection: 'inventory',
              record: { id, ...clean },
              isPartialUpdate: true,
            });
          },
          adjustStock(id, delta) {
            const units = Number(delta);
            if (!id || !Number.isFinite(units) || units === 0) return;
            ops.push({ kind: 'adjust_stock', id, delta: units });
          },
        },

        sales: {
          create(companyId, saleData) {
            const record = buildSaleCreate(companyId, saleData);
            ops.push({ kind: 'upsert', collection: 'sales', record, isPartialUpdate: false });
            return record;
          },
          update(id, patch) {
            const clean = stripUndefinedDeep({ ...patch });
            ops.push({
              kind: 'upsert',
              collection: 'sales',
              record: { id, docId: id, ...clean },
              isPartialUpdate: true,
            });
          },
        },

        receivings: {
          create(companyId, receiving) {
            const record = buildReceivingCreate(companyId, receiving);
            ops.push({ kind: 'upsert', collection: 'receivings', record, isPartialUpdate: false });
            return record;
          },
        },

        returns: {
          create(companyId, returnData) {
            const record = buildGenericCreate(companyId, returnData);
            ops.push({ kind: 'upsert', collection: 'returns', record, isPartialUpdate: false });
            return record;
          },
        },

        repairs: {
          markDelivered(repairId, saleId) {
            const record = buildMarkDeliveredPatch(repairId, saleId);
            ops.push({
              kind: 'upsert',
              collection: 'repairs',
              record,
              isPartialUpdate: true,
              skipIfMissing: true,
            });
          },
        },

        remove(collection, id) {
          if (!id) return;
          ops.push({ kind: 'delete', collection, id });
        },

        commit(errorLabel) {
          return getRepo().executeBatch({ preconditions, ops }, { errorLabel });
        },
      };
    },
  };
}

export type PosStore = ReturnType<typeof createPosStore>;

export const store: PosStore = createPosStore();

