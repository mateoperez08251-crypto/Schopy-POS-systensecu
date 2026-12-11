import { invoke } from '@tauri-apps/api/core';
import Dexie, { type Table } from 'dexie';
import {
  clampStock,
  getRecordId,
  sanitizeRecordForStorage,
  type CollectionName,
} from '../schemas/posSchemas';

export type BatchPrecondition =
  | {
      kind: 'record_field_ne';
      collection: CollectionName;
      id: string;
      field: string;
      value: unknown;
      code: string;
      message?: string;
    }
  | {
      kind: 'record_field_eq';
      collection: CollectionName;
      id: string;
      field: string;
      value: unknown;
      code: string;
      message?: string;
    }
  | {
      kind: 'record_exists';
      collection: CollectionName;
      id: string;
      code: string;
      message?: string;
    };

export type BatchOp =
  | {
      kind: 'upsert';
      collection: CollectionName;
      record: Record<string, any>;
      isPartialUpdate?: boolean;
      skipIfMissing?: boolean;
    }
  | {
      kind: 'delete';
      collection: CollectionName;
      id: string;
    }
  | {
      kind: 'adjust_stock';
      id: string;
      delta: number;
    };

export interface BatchRequest {
  preconditions?: readonly BatchPrecondition[];
  ops: readonly BatchOp[];
}

export type BatchAppliedEffect =
  | {
      kind: 'upsert';
      collection: CollectionName;
      id: string;
      record: Record<string, any>;
    }
  | {
      kind: 'delete';
      collection: CollectionName;
      id: string;
    }
  | {
      kind: 'adjust_stock';
      collection: 'inventory';
      id: string;
      stock: number;
      existed: boolean;
    };

export interface BatchResult {
  version: number;
  affectedCollections: CollectionName[];
  applied: BatchAppliedEffect[];
}

export type StorageErrorKind =
  | 'precondition_failed'
  | 'validation'
  | 'unavailable'
  | 'internal';

export class StorageBatchError extends Error {
  readonly errorKind: StorageErrorKind;
  readonly code: string;
  readonly httpStatus?: number;
  readonly cause?: unknown;

  constructor(
    errorKind: StorageErrorKind,
    code: string,
    message: string,
    options?: { httpStatus?: number; cause?: unknown }
  ) {
    super(message);
    this.name = 'StorageBatchError';
    this.errorKind = errorKind;
    this.code = code;
    this.httpStatus = options?.httpStatus;
    this.cause = options?.cause;
  }
}

export interface StorageTransport {
  readonly kind: 'sqlite-tauri' | 'dexie' | 'lan-http' | 'memory';
  list<T = Record<string, any>>(collection: CollectionName): Promise<T[]>;
  executeBatch(request: BatchRequest): Promise<BatchResult>;
  mergeRecords(
    collection: CollectionName,
    items: Record<string, any>[]
  ): Promise<{ inserted: number; version: number }>;
  replaceCollection(
    collection: CollectionName,
    items: Record<string, any>[]
  ): Promise<{ version: number }>;
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
  readNcfSequences(): Promise<{ credito: number; consumo: number }>;
  updateNcfSequences(patch: {
    credito?: number;
    consumo?: number;
  }): Promise<{ credito: number; consumo: number }>;
  allocateNcfSequence(kind: 'B01' | 'B02'): Promise<{ sequence: number; ncf: string }>;
}

export interface LanHttpResponse {
  status: number;
  body: string;
}

export type LanHttpClient = (
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  bodyObj?: unknown
) => Promise<LanHttpResponse | null>;

export function isTauriEnvironment(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__)
  );
}

export async function defaultLanHttpClient(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  bodyObj?: unknown
): Promise<LanHttpResponse | null> {
  const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
  if (isTauriEnvironment()) {
    try {
      return await invoke<LanHttpResponse>('lan_http_request', { method, url, body });
    } catch {
      return null;
    }
  }
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ?? undefined,
    });
    return { status: res.status, body: await res.text() };
  } catch {
    return null;
  }
}

function deepEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

function mergePartialRecord(
  col: CollectionName,
  existing: Record<string, any> | undefined,
  incoming: Record<string, any>
): Record<string, any> {
  if (!existing) return sanitizeRecordForStorage(col, incoming);
  const next: Record<string, any> = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (col === 'inventory' && k === 'stock') continue;
    next[k] = v;
  }
  return sanitizeRecordForStorage(col, next);
}

function assertPrecondition(
  pre: BatchPrecondition,
  existing: Record<string, any> | undefined
): void {
  if (pre.kind === 'record_field_ne') {
    if (existing && deepEquals(existing[pre.field], pre.value)) {
      throw new StorageBatchError(
        'precondition_failed',
        pre.code,
        pre.message ||
          `Precondición '${pre.code}' rechazada en '${pre.collection}' (${pre.id}).`
      );
    }
  } else if (pre.kind === 'record_field_eq') {
    if (!existing || !deepEquals(existing[pre.field], pre.value)) {
      throw new StorageBatchError(
        'precondition_failed',
        pre.code,
        pre.message ||
          `Precondición '${pre.code}' rechazada en '${pre.collection}' (${pre.id}).`
      );
    }
  } else if (pre.kind === 'record_exists') {
    if (!existing) {
      throw new StorageBatchError(
        'precondition_failed',
        pre.code,
        pre.message ||
          `Precondición '${pre.code}' rechazada: '${pre.id}' no existe en '${pre.collection}'.`
      );
    }
  }
}

function parseWireBatchPayload(
  parsed: any,
  httpStatus?: number
): BatchResult {
  if (parsed && parsed.ok === true) {
    return {
      version: Number(parsed.version) || 1,
      affectedCollections: Array.isArray(parsed.affectedCollections)
        ? (parsed.affectedCollections as CollectionName[])
        : [],
      applied: Array.isArray(parsed.applied) ? (parsed.applied as BatchAppliedEffect[]) : [],
    };
  }
  const errorKind: StorageErrorKind =
    parsed?.errorKind === 'precondition_failed'
      ? 'precondition_failed'
      : parsed?.errorKind === 'validation'
      ? 'validation'
      : 'internal';
  throw new StorageBatchError(
    errorKind,
    String(parsed?.code || (errorKind === 'precondition_failed' ? 'PRECONDITION_FAILED' : 'BATCH_FAILED')),
    String(parsed?.message || parsed?.error || 'Error ejecutando transacción de lote.'),
    { httpStatus }
  );
}

// ============================================================================
// 1. DRIVER TAURI SQLITE WAL (Escritorio Producción)
// ============================================================================

export function createTauriSqliteTransport(): StorageTransport {
  return {
    kind: 'sqlite-tauri',

    async list<T = Record<string, any>>(collection: CollectionName): Promise<T[]> {
      const items = await invoke<T[]>('db_list_records', { collection });
      return Array.isArray(items) ? items : [];
    },

    async executeBatch(request: BatchRequest): Promise<BatchResult> {
      const raw = await invoke<any>('db_execute_batch', {
        request: {
          preconditions: request.preconditions ? [...request.preconditions] : [],
          ops: [...request.ops],
        },
      });
      return parseWireBatchPayload(raw);
    },

    async mergeRecords(collection, items) {
      if (!items.length) return { inserted: 0, version: 0 };
      return await invoke<{ inserted: number; version: number }>('db_merge_records', {
        collection,
        items,
      });
    },

    async replaceCollection(collection, items) {
      const version = await invoke<number>('db_replace_collection', { collection, items });
      return { version };
    },

    async getMeta(key) {
      try {
        return await invoke<string | null>('db_get_meta', { key });
      } catch {
        return null;
      }
    },

    async setMeta(key, value) {
      await invoke('db_set_meta', { key, value });
    },

    async readNcfSequences() {
      return await invoke<{ credito: number; consumo: number }>('db_read_ncf_sequences');
    },

    async updateNcfSequences(patch) {
      return await invoke<{ credito: number; consumo: number }>('db_update_ncf_sequences', {
        credito: patch.credito ?? null,
        consumo: patch.consumo ?? null,
      });
    },

    async allocateNcfSequence(kind) {
      const res = await invoke<{ sequence: number; ncf: string; version: number }>(
        'db_allocate_ncf_sequence',
        { kind }
      );
      return { sequence: res.sequence, ncf: res.ncf };
    },
  };
}

// ============================================================================
// 2. DRIVER DEXIE INDEXEDDB (Web / Dev — inicialización lazy)
// ============================================================================

interface StoredRecordRow {
  pk: string;
  collection: string;
  id: string;
  companyId: string;
  data: any;
  updatedAt: string;
}

interface StoredMetaRow {
  key: string;
  value: string;
}

class SchopyIndexedDb extends Dexie {
  records!: Table<StoredRecordRow, string>;
  meta!: Table<StoredMetaRow, string>;

  constructor() {
    super('SchopyPOS_Database_v1');
    this.version(1).stores({
      records: 'pk, collection, [collection+companyId], id',
      meta: 'key',
    });
  }
}

let lazyDexieInstance: SchopyIndexedDb | null = null;
function getDexieDb(): SchopyIndexedDb {
  if (!lazyDexieInstance) {
    lazyDexieInstance = new SchopyIndexedDb();
  }
  return lazyDexieInstance;
}

export function createDexieTransport(): StorageTransport {
  return {
    kind: 'dexie',

    async list<T = Record<string, any>>(collection: CollectionName): Promise<T[]> {
      const db = getDexieDb();
      const rows = await db.records.where('collection').equals(collection).toArray();
      return rows.map((r) => r.data as T);
    },

    async executeBatch(request: BatchRequest): Promise<BatchResult> {
      const db = getDexieDb();
      const now = new Date().toISOString();
      const affected = new Set<CollectionName>();
      const applied: BatchAppliedEffect[] = [];

      await db.transaction('rw', db.records, async () => {
        for (const pre of request.preconditions || []) {
          const row = await db.records.get(`${pre.collection}::${pre.id}`);
          assertPrecondition(pre, row?.data);
        }

        for (const op of request.ops) {
          if (op.kind === 'upsert') {
            const id = getRecordId(op.collection, op.record);
            if (!id) {
              throw new StorageBatchError(
                'validation',
                'MISSING_RECORD_ID',
                `Registro sin identificador válido en '${op.collection}'.`
              );
            }
            const pk = `${op.collection}::${id}`;
            const existing = await db.records.get(pk);
            if (!existing && op.skipIfMissing) continue;
            const finalVal = op.isPartialUpdate
              ? mergePartialRecord(op.collection, existing?.data, op.record)
              : sanitizeRecordForStorage(op.collection, op.record);
            await db.records.put({
              pk,
              collection: op.collection,
              id,
              companyId: String(finalVal.companyId || ''),
              data: finalVal,
              updatedAt: now,
            });
            affected.add(op.collection);
            applied.push({ kind: 'upsert', collection: op.collection, id, record: finalVal });
          } else if (op.kind === 'delete') {
            if (!op.id) {
              throw new StorageBatchError(
                'validation',
                'MISSING_RECORD_ID',
                `ID vacío al eliminar en '${op.collection}'.`
              );
            }
            await db.records.delete(`${op.collection}::${op.id}`);
            affected.add(op.collection);
            applied.push({ kind: 'delete', collection: op.collection, id: op.id });
          } else if (op.kind === 'adjust_stock') {
            if (!op.id || !Number.isFinite(op.delta)) {
              throw new StorageBatchError(
                'validation',
                'INVALID_STOCK_ADJUSTMENT',
                `Ajuste de stock inválido para '${op.id}'.`
              );
            }
            const pk = `inventory::${op.id}`;
            const row = await db.records.get(pk);
            if (!row) {
              applied.push({
                kind: 'adjust_stock',
                collection: 'inventory',
                id: op.id,
                stock: 0,
                existed: false,
              });
              continue;
            }
            const curr = clampStock(row.data?.stock);
            const nextStock = clampStock(curr + op.delta);
            const updatedData = { ...row.data, stock: nextStock };
            await db.records.put({
              ...row,
              data: updatedData,
              updatedAt: now,
            });
            affected.add('inventory');
            applied.push({
              kind: 'adjust_stock',
              collection: 'inventory',
              id: op.id,
              stock: nextStock,
              existed: true,
            });
          }
        }
      });

      return {
        version: Date.now(),
        affectedCollections: Array.from(affected),
        applied,
      };
    },

    async mergeRecords(collection, items) {
      if (!items.length) return { inserted: 0, version: 0 };
      const db = getDexieDb();
      let inserted = 0;
      const now = new Date().toISOString();
      await db.transaction('rw', db.records, async () => {
        for (const item of items) {
          const clean = sanitizeRecordForStorage(collection, item);
          const id = getRecordId(collection, clean);
          if (!id) continue;
          const pk = `${collection}::${id}`;
          const exists = await db.records.get(pk);
          if (!exists) {
            await db.records.put({
              pk,
              collection,
              id,
              companyId: String(clean.companyId || ''),
              data: clean,
              updatedAt: now,
            });
            inserted += 1;
          }
        }
      });
      return { inserted, version: Date.now() };
    },

    async replaceCollection(collection, items) {
      const db = getDexieDb();
      const now = new Date().toISOString();
      await db.transaction('rw', db.records, async () => {
        await db.records.where('collection').equals(collection).delete();
        const rows: StoredRecordRow[] = [];
        for (const item of items) {
          const clean = sanitizeRecordForStorage(collection, item);
          const id = getRecordId(collection, clean);
          if (!id) continue;
          rows.push({
            pk: `${collection}::${id}`,
            collection,
            id,
            companyId: String(clean.companyId || ''),
            data: clean,
            updatedAt: now,
          });
        }
        if (rows.length > 0) {
          await db.records.bulkPut(rows);
        }
      });
      return { version: Date.now() };
    },

    async getMeta(key) {
      try {
        const row = await getDexieDb().meta.get(key);
        return row ? row.value : null;
      } catch {
        return null;
      }
    },

    async setMeta(key, value) {
      await getDexieDb().meta.put({ key, value });
    },

    async readNcfSequences() {
      const b01 = Math.max(1, Number(await this.getMeta('ncf_credito_seq')) || 1);
      const b02 = Math.max(1, Number(await this.getMeta('ncf_consumo_seq')) || 1);
      return { credito: b01, consumo: b02 };
    },

    async updateNcfSequences(patch) {
      if (patch.credito !== undefined) {
        await this.setMeta('ncf_credito_seq', String(Math.max(1, Math.floor(patch.credito))));
      }
      if (patch.consumo !== undefined) {
        await this.setMeta('ncf_consumo_seq', String(Math.max(1, Math.floor(patch.consumo))));
      }
      return await this.readNcfSequences();
    },

    async allocateNcfSequence(kind) {
      const key = kind === 'B01' ? 'ncf_credito_seq' : 'ncf_consumo_seq';
      const current = Math.max(1, Number(await this.getMeta(key)) || 1);
      await this.setMeta(key, String(current + 1));
      return { sequence: current, ncf: `${kind}${String(current).padStart(8, '0')}` };
    },
  };
}

// ============================================================================
// 3. DRIVER LAN HTTP (PC Secundaria -> PC Principal)
// ============================================================================

export interface LanHttpTransportOptions {
  getBaseUrl: () => string | null;
  httpClient?: LanHttpClient;
  fallbackCache?: StorageTransport;
  onConnectionStatus?: (connected: boolean) => void;
}

export function createLanHttpTransport(options: LanHttpTransportOptions): StorageTransport {
  const http = options.httpClient || defaultLanHttpClient;

  const requireBaseUrl = (): string => {
    const base = options.getBaseUrl();
    if (!base) {
      options.onConnectionStatus?.(false);
      throw new StorageBatchError(
        'unavailable',
        'LAN_UNREACHABLE',
        'No hay una PC Principal configurada para la conexión LAN.'
      );
    }
    return base;
  };

  return {
    kind: 'lan-http',

    async list<T = Record<string, any>>(collection: CollectionName): Promise<T[]> {
      const base = options.getBaseUrl();
      if (base) {
        const res = await http('GET', `${base}/api/collections/${collection}`);
        if (res && res.status === 200) {
          try {
            const parsed = JSON.parse(res.body);
            if (Array.isArray(parsed)) {
              options.onConnectionStatus?.(true);
              // Caché local de solo lectura para emergencias
              if (options.fallbackCache) {
                void options.fallbackCache.replaceCollection(collection, parsed).catch(() => {});
              }
              return parsed as T[];
            }
          } catch {
            /* fallback a caché local */
          }
        } else {
          options.onConnectionStatus?.(false);
        }
      }
      if (options.fallbackCache) {
        return await options.fallbackCache.list<T>(collection);
      }
      return [];
    },

    async executeBatch(request: BatchRequest): Promise<BatchResult> {
      const base = requireBaseUrl();
      const res = await http('POST', `${base}/api/batch`, {
        preconditions: request.preconditions ? [...request.preconditions] : [],
        ops: [...request.ops],
      });
      if (!res) {
        options.onConnectionStatus?.(false);
        throw new StorageBatchError(
          'unavailable',
          'LAN_UNREACHABLE',
          'No se pudo conectar con la PC Principal por LAN para guardar los datos.'
        );
      }
      // Un 409/400 significa que la PC Principal sí respondió pero rechazó la precondición/validación
      options.onConnectionStatus?.(res.status < 500);
      let parsed: any = null;
      try {
        parsed = JSON.parse(res.body);
      } catch {
        throw new StorageBatchError(
          res.status >= 500 ? 'internal' : 'validation',
          'INVALID_LAN_RESPONSE',
          'Respuesta inesperada de la PC Principal por LAN.',
          { httpStatus: res.status }
        );
      }
      return parseWireBatchPayload(parsed, res.status);
    },

    async mergeRecords() {
      // Las PCs secundarias jamás migran datos locales hacia la PC Principal automáticamente
      return { inserted: 0, version: 0 };
    },

    async replaceCollection(collection, items) {
      const base = requireBaseUrl();
      const res = await http('PUT', `${base}/api/collections/${collection}`, items);
      const ok = Boolean(res && res.status === 200);
      options.onConnectionStatus?.(ok);
      if (!ok || !res) {
        throw new StorageBatchError(
          'unavailable',
          'LAN_UNREACHABLE',
          'No se pudo reemplazar la colección en la PC Principal por LAN.'
        );
      }
      try {
        const parsed = JSON.parse(res.body);
        return { version: Number(parsed?.version) || 1 };
      } catch {
        return { version: 1 };
      }
    },

    async getMeta(key) {
      return options.fallbackCache ? await options.fallbackCache.getMeta(key) : null;
    },

    async setMeta(key, value) {
      if (options.fallbackCache) {
        await options.fallbackCache.setMeta(key, value);
      }
    },

    async readNcfSequences() {
      const base = requireBaseUrl();
      const res = await http('GET', `${base}/api/ncf/sequences`);
      const ok = Boolean(res && res.status === 200);
      options.onConnectionStatus?.(ok);
      if (!ok || !res) {
        throw new StorageBatchError(
          'unavailable',
          'LAN_UNREACHABLE',
          'Sin conexión LAN con la PC Principal para consultar secuencias NCF.'
        );
      }
      const parsed = JSON.parse(res.body);
      return {
        credito: Math.max(1, Number(parsed?.credito) || 1),
        consumo: Math.max(1, Number(parsed?.consumo) || 1),
      };
    },

    async updateNcfSequences(patch) {
      const base = requireBaseUrl();
      const res = await http('POST', `${base}/api/ncf/sequences`, patch);
      const ok = Boolean(res && res.status === 200);
      options.onConnectionStatus?.(ok);
      if (!ok || !res) {
        throw new StorageBatchError(
          'unavailable',
          'LAN_UNREACHABLE',
          'No se pudo conectar con la PC Principal por LAN para actualizar secuencias NCF.'
        );
      }
      const parsed = JSON.parse(res.body);
      return {
        credito: Math.max(1, Number(parsed?.credito) || 1),
        consumo: Math.max(1, Number(parsed?.consumo) || 1),
      };
    },

    async allocateNcfSequence(kind) {
      const base = requireBaseUrl();
      const res = await http('POST', `${base}/api/ncf/allocate`, { kind });
      const ok = Boolean(res && res.status === 200);
      options.onConnectionStatus?.(ok);
      if (!ok || !res) {
        throw new StorageBatchError(
          'unavailable',
          'LAN_UNREACHABLE',
          `No hay conexión LAN con la PC Principal para asignar Comprobante Fiscal ${kind}.`
        );
      }
      const parsed = JSON.parse(res.body);
      if (typeof parsed?.ncf !== 'string' || !parsed.ncf) {
        throw new StorageBatchError(
          'internal',
          'INVALID_NCF_RESPONSE',
          'Respuesta NCF inválida desde la PC Principal.'
        );
      }
      return { sequence: Number(parsed.sequence) || 1, ncf: parsed.ncf };
    },
  };
}

// ============================================================================
// 4. DRIVER IN-MEMORY DETERMINISTA CON ROLLBACK ACID (Vitest)
// ============================================================================

export interface MemoryTransportOptions {
  seed?: Partial<Record<CollectionName, Record<string, any>[]>>;
  meta?: Record<string, string>;
  ncf?: { credito?: number; consumo?: number };
}

export function createMemoryTransport(options: MemoryTransportOptions = {}): StorageTransport {
  let tables = new Map<CollectionName, Map<string, Record<string, any>>>();
  const meta = new Map<string, string>(Object.entries(options.meta || {}));
  if (options.ncf?.credito) meta.set('ncf_credito_seq', String(Math.max(1, Math.floor(options.ncf.credito))));
  if (options.ncf?.consumo) meta.set('ncf_consumo_seq', String(Math.max(1, Math.floor(options.ncf.consumo))));
  let version = 1;

  if (options.seed) {
    for (const [col, items] of Object.entries(options.seed)) {
      if (!Array.isArray(items)) continue;
      const colName = col as CollectionName;
      const map = new Map<string, Record<string, any>>();
      for (const raw of items) {
        const clean = sanitizeRecordForStorage(colName, structuredClone(raw));
        const id = getRecordId(colName, clean);
        if (id) map.set(id, clean);
      }
      tables.set(colName, map);
    }
  }

  const cloneTables = () => {
    const copy = new Map<CollectionName, Map<string, Record<string, any>>>();
    for (const [col, map] of tables.entries()) {
      const inner = new Map<string, Record<string, any>>();
      for (const [id, rec] of map.entries()) {
        inner.set(id, structuredClone(rec));
      }
      copy.set(col, inner);
    }
    return copy;
  };

  return {
    kind: 'memory',

    async list<T = Record<string, any>>(collection: CollectionName): Promise<T[]> {
      const map = tables.get(collection);
      if (!map) return [];
      return Array.from(map.values()).map((r) => structuredClone(r) as T);
    },

    async executeBatch(request: BatchRequest): Promise<BatchResult> {
      // Trabaja sobre un snapshot completo; ante cualquier error descarta todo (rollback ACID real)
      const staged = cloneTables();
      const affected = new Set<CollectionName>();
      const applied: BatchAppliedEffect[] = [];

      const getTable = (col: CollectionName) => {
        let m = staged.get(col);
        if (!m) {
          m = new Map<string, Record<string, any>>();
          staged.set(col, m);
        }
        return m;
      };

      for (const pre of request.preconditions || []) {
        const existing = staged.get(pre.collection)?.get(pre.id);
        assertPrecondition(pre, existing);
      }

      for (const op of request.ops) {
        if (op.kind === 'upsert') {
          const id = getRecordId(op.collection, op.record);
          if (!id) {
            throw new StorageBatchError(
              'validation',
              'MISSING_RECORD_ID',
              `Registro sin identificador válido en '${op.collection}'.`
            );
          }
          const table = getTable(op.collection);
          const existing = table.get(id);
          if (!existing && op.skipIfMissing) continue;
          const finalVal = op.isPartialUpdate
            ? mergePartialRecord(op.collection, existing, structuredClone(op.record))
            : sanitizeRecordForStorage(op.collection, structuredClone(op.record));
          table.set(id, finalVal);
          affected.add(op.collection);
          applied.push({
            kind: 'upsert',
            collection: op.collection,
            id,
            record: structuredClone(finalVal),
          });
        } else if (op.kind === 'delete') {
          if (!op.id) {
            throw new StorageBatchError(
              'validation',
              'MISSING_RECORD_ID',
              `ID vacío al eliminar en '${op.collection}'.`
            );
          }
          getTable(op.collection).delete(op.id);
          affected.add(op.collection);
          applied.push({ kind: 'delete', collection: op.collection, id: op.id });
        } else if (op.kind === 'adjust_stock') {
          if (!op.id || !Number.isFinite(op.delta)) {
            throw new StorageBatchError(
              'validation',
              'INVALID_STOCK_ADJUSTMENT',
              `Ajuste de stock inválido para '${op.id}'.`
            );
          }
          const table = getTable('inventory');
          const existing = table.get(op.id);
          if (!existing) {
            applied.push({
              kind: 'adjust_stock',
              collection: 'inventory',
              id: op.id,
              stock: 0,
              existed: false,
            });
            continue;
          }
          const curr = clampStock(existing.stock);
          const nextStock = clampStock(curr + op.delta);
          const updated = { ...existing, stock: nextStock };
          table.set(op.id, updated);
          affected.add('inventory');
          applied.push({
            kind: 'adjust_stock',
            collection: 'inventory',
            id: op.id,
            stock: nextStock,
            existed: true,
          });
        }
      }

      // Commit atómico del snapshot staged
      tables = staged;
      if (applied.length > 0) {
        version += 1;
      }

      return {
        version,
        affectedCollections: Array.from(affected),
        applied,
      };
    },

    async mergeRecords(collection, items) {
      let map = tables.get(collection);
      if (!map) {
        map = new Map();
        tables.set(collection, map);
      }
      let inserted = 0;
      for (const raw of items) {
        const clean = sanitizeRecordForStorage(collection, structuredClone(raw));
        const id = getRecordId(collection, clean);
        if (id && !map.has(id)) {
          map.set(id, clean);
          inserted += 1;
        }
      }
      if (inserted > 0) version += 1;
      return { inserted, version };
    },

    async replaceCollection(collection, items) {
      const map = new Map<string, Record<string, any>>();
      for (const raw of items) {
        const clean = sanitizeRecordForStorage(collection, structuredClone(raw));
        const id = getRecordId(collection, clean);
        if (id) map.set(id, clean);
      }
      tables.set(collection, map);
      version += 1;
      return { version };
    },

    async getMeta(key) {
      return meta.get(key) ?? null;
    },

    async setMeta(key, value) {
      meta.set(key, value);
    },

    async readNcfSequences() {
      const b01 = Math.max(1, Number(meta.get('ncf_credito_seq')) || 1);
      const b02 = Math.max(1, Number(meta.get('ncf_consumo_seq')) || 1);
      return { credito: b01, consumo: b02 };
    },

    async updateNcfSequences(patch) {
      if (patch.credito !== undefined) {
        meta.set('ncf_credito_seq', String(Math.max(1, Math.floor(patch.credito))));
      }
      if (patch.consumo !== undefined) {
        meta.set('ncf_consumo_seq', String(Math.max(1, Math.floor(patch.consumo))));
      }
      version += 1;
      return await this.readNcfSequences();
    },

    async allocateNcfSequence(kind) {
      const key = kind === 'B01' ? 'ncf_credito_seq' : 'ncf_consumo_seq';
      const current = Math.max(1, Number(meta.get(key)) || 1);
      meta.set(key, String(current + 1));
      version += 1;
      return { sequence: current, ncf: `${kind}${String(current).padStart(8, '0')}` };
    },
  };
}

