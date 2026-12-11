import {
  clampStock,
  getRecordId,
  sanitizePartialPatch,
  validateRecordForCollection,
  type CollectionName,
} from '../schemas/posSchemas';
import {
  createDexieTransport,
  createTauriSqliteTransport,
  isTauriEnvironment,
  StorageBatchError,
  type BatchAppliedEffect,
  type BatchOp,
  type BatchPrecondition,
  type BatchRequest,
  type BatchResult,
  type StorageTransport,
} from './storageTransport';

export {
  StorageBatchError,
  type BatchAppliedEffect,
  type BatchOp,
  type BatchPrecondition,
  type BatchRequest,
  type BatchResult,
  type StorageTransport,
};

/**
 * Puerto opcional de espejo unidireccional PC Principal -> Nube (Firebase).
 * Nunca sobrescribe datos locales automáticamente; en PCs secundarias o tests se omite.
 */
export interface CloudMirrorPort {
  isEnabled(): boolean;
  mirrorBatch(applied: readonly BatchAppliedEffect[]): void;
  fetchInitialCloudSeed(
    collection: CollectionName,
    companyId: string
  ): Promise<{ items: Record<string, any>[]; authoritativeEmpty: boolean } | null>;
}

export interface RepositoryDeps {
  getTransport: () => StorageTransport;
  isSecondary?: () => boolean;
  cloud?: CloudMirrorPort;
  onLocalWrite?: () => void;
  readLegacyLocalStorage?: (col: CollectionName) => Record<string, any>[];
  readLegacyNcfLocalStorage?: () => { credito: number; consumo: number };
}

export interface ExecuteBatchOptions {
  errorLabel?: string;
}

export interface PosRepository {
  getTransport(): StorageTransport;
  loadAll<T = Record<string, any>>(col: CollectionName, companyId?: string): Promise<T[]>;
  subscribe<T extends Record<string, any>>(
    col: CollectionName,
    companyId: string,
    callback: (items: T[]) => void
  ): () => void;
  executeBatch(request: BatchRequest, options?: ExecuteBatchOptions): Promise<BatchResult>;
  upsertRecord<T extends Record<string, any>>(
    col: CollectionName,
    rawRecord: T,
    options?: { isPartialUpdate?: boolean; errorLabel?: string }
  ): Promise<T>;
  deleteRecord(col: CollectionName, id: string, errorLabel?: string): Promise<void>;
  adjustStock(id: string, delta: number): Promise<number>;
  replaceCollection(col: CollectionName, items: Record<string, any>[]): Promise<{ version: number }>;
  mergeRecords(col: CollectionName, items: Record<string, any>[]): Promise<{ inserted: number; version: number }>;
  notifyReload(collection?: CollectionName | string): void;
  subscribeReload(listener: (collection?: string) => void): () => void;
  ncf: {
    readSequences(): Promise<{ credito: number; consumo: number }>;
    updateSequences(patch: { credito?: number; consumo?: number }): Promise<{ credito: number; consumo: number }>;
    allocateNext(kind: 'B01' | 'B02'): Promise<{ sequence: number; ncf: string }>;
  };
}

function filterByCompany<T extends Record<string, any>>(items: T[], companyId?: string): T[] {
  if (!companyId) return items;
  return items.filter((item) => !item?.companyId || item.companyId === companyId);
}

function normalizeCollectionView<T extends Record<string, any>>(col: CollectionName, items: T[]): T[] {
  if (col !== 'inventory') return items;
  return items.map((item: any) =>
    Number(item?.stock) < 0 ? { ...item, stock: clampStock(item.stock) } : item
  );
}

function defaultReadLegacyLocalStorage(col: CollectionName): Record<string, any>[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(`schopy_${col}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function defaultReadLegacyNcfLocalStorage(): { credito: number; consumo: number } {
  try {
    if (typeof localStorage === 'undefined') return { credito: 1, consumo: 1 };
    const raw = localStorage.getItem('schopy_store_settings');
    if (!raw) return { credito: 1, consumo: 1 };
    const parsed = JSON.parse(raw);
    return {
      credito: Math.max(1, Math.floor(Number(parsed?.ncfCreditoSequence) || 1)),
      consumo: Math.max(1, Math.floor(Number(parsed?.ncfConsumoSequence) || 1)),
    };
  } catch {
    return { credito: 1, consumo: 1 };
  }
}

const NCF_LS_MIGRATION_FLAG = 'ncf_migrated_ls_v1';

/**
 * Núcleo consolidado del Repositorio ACID de Schopy POS.
 * - Cola FIFO única para todas las escrituras (evita deadlocks en lotes multi-colección)
 * - Un solo camino transaccional (`executeBatch`) para 1 o N operaciones
 * - Bus reactivo integrado (cero dependencia de snapshots de Firebase)
 * - Cero importaciones de Firebase: el espejo unidireccional se inyecta vía `CloudMirrorPort`
 */
export function createRepository(deps: RepositoryDeps): PosRepository {
  const readLegacyLS = deps.readLegacyLocalStorage || defaultReadLegacyLocalStorage;
  const readLegacyNcfLS = deps.readLegacyNcfLocalStorage || defaultReadLegacyNcfLocalStorage;
  const isSecondaryNode = () =>
    deps.isSecondary ? deps.isSecondary() : deps.getTransport().kind === 'lan-http';

  let writeChain: Promise<unknown> = Promise.resolve();
  const migrationInFlight = new Map<string, Promise<void>>();
  const migrationDoneKeys = new Set<string>();
  let ncfMigrationPromise: Promise<void> | null = null;

  // Caché incremental en memoria para nodos locales (SQLite/Dexie/Memory): evita re-leer miles de filas por IPC tras cada escritura.
  let cachedTransportRef: StorageTransport | null = null;
  const collectionCache = new Map<CollectionName, Map<string, any>>();

  type CollectionListener = (items: any[]) => void;
  const collectionListeners = new Map<CollectionName, Set<CollectionListener>>();
  const reloadListeners = new Set<(collection?: string) => void>();

  function canUseLocalCache(transport: StorageTransport): boolean {
    if (isSecondaryNode() || transport.kind === 'lan-http') return false;
    if (cachedTransportRef !== transport) {
      collectionCache.clear();
      cachedTransportRef = transport;
    }
    return true;
  }

  function hydrateCache(col: CollectionName, transport: StorageTransport, items: any[]): void {
    if (!canUseLocalCache(transport)) return;
    const map = new Map<string, any>();
    for (const item of items) {
      const id = getRecordId(col, item);
      if (id) map.set(id, item);
    }
    collectionCache.set(col, map);
  }

  function applyEffectsToCache(
    transport: StorageTransport,
    applied: readonly BatchAppliedEffect[]
  ): void {
    if (!canUseLocalCache(transport)) return;
    for (const eff of applied) {
      const map = collectionCache.get(eff.collection);
      if (!map) continue;
      if (eff.kind === 'upsert') {
        map.set(eff.id, eff.record);
      } else if (eff.kind === 'delete') {
        map.delete(eff.id);
      } else if (eff.kind === 'adjust_stock') {
        if (!eff.existed) continue;
        const prev = map.get(eff.id);
        if (prev) {
          map.set(eff.id, { ...prev, stock: clampStock(eff.stock) });
        } else {
          collectionCache.delete('inventory');
        }
      }
    }
  }

  function hasListeners(col: CollectionName): boolean {
    const set = collectionListeners.get(col);
    return Boolean(set && set.size > 0);
  }

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const next = writeChain.catch(() => undefined).then(task);
    writeChain = next.catch(() => undefined);
    return next;
  }

  function emitCollection(col: CollectionName, items: any[]): void {
    const set = collectionListeners.get(col);
    if (!set || set.size === 0) return;
    const snapshot = [...items];
    set.forEach((fn) => {
      try {
        fn(snapshot);
      } catch {
        /* noop */
      }
    });
  }

  function notifyReload(collection?: CollectionName | string): void {
    if (collection) {
      collectionCache.delete(collection as CollectionName);
    } else {
      collectionCache.clear();
    }
    reloadListeners.forEach((fn) => {
      try {
        fn(collection);
      } catch {
        /* noop */
      }
    });
  }

  async function readCollectionRaw<T = Record<string, any>>(
    col: CollectionName,
    forceFresh = false
  ): Promise<T[]> {
    const transport = deps.getTransport();
    if (!forceFresh && canUseLocalCache(transport)) {
      const cached = collectionCache.get(col);
      if (cached) {
        return Array.from(cached.values()) as T[];
      }
    }
    const raw = await transport.list<T>(col);
    const list = Array.isArray(raw) ? raw : [];
    hydrateCache(col, transport, list);
    return list;
  }

  async function ensureOneTimeMigration(col: CollectionName, companyId?: string): Promise<void> {
    if (isSecondaryNode()) return;
    const key = `${col}::${companyId || 'local'}`;
    if (migrationDoneKeys.has(key)) return;
    const existing = migrationInFlight.get(key);
    if (existing) return existing;

    const runner = (async () => {
      const transport = deps.getTransport();

      // 1. Rescate único no destructivo desde localStorage legado -> SQLite/Dexie
      const lsFlag = `migrated_ls_v1_${col}`;
      const lsDone = await transport.getMeta(lsFlag);
      if (lsDone !== '1') {
        const legacyItems = readLegacyLS(col);
        if (legacyItems.length > 0) {
          const cleaned = legacyItems
            .filter((item) => Boolean(getRecordId(col, item)))
            .map((item) => validateRecordForCollection(col, item));
          if (cleaned.length > 0) {
            await transport.mergeRecords(col, cleaned);
            collectionCache.delete(col);
          }
        }
        await transport.setMeta(lsFlag, '1');
      }

      // 2. Recuperación única no destructiva desde Firestore (INSERT OR IGNORE)
      if (!companyId || companyId === 'local' || !deps.cloud) {
        migrationDoneKeys.add(key);
        return;
      }
      const cloudFlag = `migrated_cloud_v1_${col}_${companyId}`;
      const cloudDone = await transport.getMeta(cloudFlag);
      if (cloudDone === '1') {
        migrationDoneKeys.add(key);
        return;
      }

      try {
        const seed = await deps.cloud.fetchInitialCloudSeed(col, companyId);
        if (!seed) return;
        if (seed.items.length > 0) {
          await transport.mergeRecords(col, seed.items);
          collectionCache.delete(col);
          await transport.setMeta(cloudFlag, '1');
          migrationDoneKeys.add(key);
        } else if (seed.authoritativeEmpty) {
          await transport.setMeta(cloudFlag, '1');
          migrationDoneKeys.add(key);
        }
      } catch (err) {
        console.warn(`Migración inicial de '${col}' desde nube pospuesta:`, err);
      }
    })();

    migrationInFlight.set(key, runner);
    try {
      await runner;
    } finally {
      migrationInFlight.delete(key);
    }
  }

  async function ensureLocalNcfMigrated(): Promise<void> {
    if (isSecondaryNode()) return;
    if (ncfMigrationPromise) return ncfMigrationPromise;

    ncfMigrationPromise = (async () => {
      try {
        const transport = deps.getTransport();
        const done = await transport.getMeta(NCF_LS_MIGRATION_FLAG);
        if (done === '1') return;

        const disk = await transport.readNcfSequences();
        const ls = readLegacyNcfLS();
        const patch: { credito?: number; consumo?: number } = {};
        if (ls.credito > disk.credito) patch.credito = ls.credito;
        if (ls.consumo > disk.consumo) patch.consumo = ls.consumo;
        if (patch.credito !== undefined || patch.consumo !== undefined) {
          await transport.updateNcfSequences(patch);
        }
        await transport.setMeta(NCF_LS_MIGRATION_FLAG, '1');
      } catch {
        ncfMigrationPromise = null;
      }
    })();

    return ncfMigrationPromise;
  }

  function sanitizeBatchOps(ops: readonly BatchOp[]): BatchOp[] {
    const out: BatchOp[] = [];
    for (const op of ops) {
      if (op.kind === 'upsert') {
        const id = getRecordId(op.collection, op.record);
        if (!id) {
          throw new StorageBatchError(
            'validation',
            'MISSING_RECORD_ID',
            `No se puede guardar un registro sin identificador en '${op.collection}'.`
          );
        }
        if (op.isPartialUpdate) {
          const sanitized = sanitizePartialPatch(op.collection, id, op.record);
          // Si solo quedaron id/docId después de limpiar campos protegidos, omitir op vacía
          const nonKeyFields = Object.keys(sanitized).filter((k) => k !== 'id' && k !== 'docId');
          if (nonKeyFields.length === 0) continue;
          out.push({
            kind: 'upsert',
            collection: op.collection,
            record: sanitized,
            isPartialUpdate: true,
            skipIfMissing: op.skipIfMissing,
          });
        } else {
          const validated = validateRecordForCollection(op.collection, op.record);
          out.push({
            kind: 'upsert',
            collection: op.collection,
            record: validated,
            isPartialUpdate: false,
            skipIfMissing: op.skipIfMissing,
          });
        }
      } else if (op.kind === 'delete') {
        if (!op.id) continue;
        out.push({ kind: 'delete', collection: op.collection, id: op.id });
      } else if (op.kind === 'adjust_stock') {
        const delta = Number(op.delta);
        if (!op.id || !Number.isFinite(delta) || delta === 0) continue;
        out.push({ kind: 'adjust_stock', id: op.id, delta });
      }
    }
    return out;
  }

  async function executeBatchInternal(
    request: BatchRequest,
    options?: ExecuteBatchOptions
  ): Promise<BatchResult> {
    return enqueueWrite(async () => {
      const sanitizedOps = sanitizeBatchOps(request.ops);
      const preconditions = request.preconditions ? [...request.preconditions] : [];
      if (sanitizedOps.length === 0 && preconditions.length === 0) {
        return { version: 0, affectedCollections: [], applied: [] };
      }

      const transport = deps.getTransport();
      let result: BatchResult;
      try {
        result = await transport.executeBatch({ preconditions, ops: sanitizedOps });
      } catch (err: any) {
        if (err instanceof StorageBatchError) {
          if (err.errorKind === 'unavailable' && options?.errorLabel) {
            throw new StorageBatchError(err.errorKind, err.code, options.errorLabel, {
              httpStatus: err.httpStatus,
              cause: err,
            });
          }
          throw err;
        }
        throw new StorageBatchError(
          'internal',
          'BATCH_FAILED',
          options?.errorLabel || err?.message || 'Error ejecutando operación en base de datos.',
          { cause: err }
        );
      }

      // Parchear caché incrementalmente en RAM (< 0.1 ms) y solo re-leer por IPC si no hay caché o si es nodo secundario
      applyEffectsToCache(transport, result.applied);

      for (const col of result.affectedCollections) {
        if (!hasListeners(col)) continue;
        try {
          if (canUseLocalCache(transport)) {
            const cached = collectionCache.get(col);
            if (cached) {
              emitCollection(col, Array.from(cached.values()));
              continue;
            }
          }
          const fresh = await readCollectionRaw(col, true);
          emitCollection(col, fresh);
        } catch {
          /* noop */
        }
      }

      // Espejo unidireccional PC Principal -> Firebase (nunca en PCs secundarias ni tests sin cloud)
      if (!isSecondaryNode() && result.applied.length > 0) {
        if (deps.cloud?.isEnabled()) {
          deps.cloud.mirrorBatch(result.applied);
        }
        // Solo programar respaldo completo de disco cuando cambian datos de negocio (no por eventos de auditoría puros)
        if (result.affectedCollections.some((c) => c !== 'audit_logs')) {
          deps.onLocalWrite?.();
        }
      }

      return result;
    });
  }

  return {
    getTransport: () => deps.getTransport(),

    async loadAll<T = Record<string, any>>(col: CollectionName, companyId?: string): Promise<T[]> {
      if (companyId) {
        await ensureOneTimeMigration(col, companyId);
      }
      const list = await readCollectionRaw<T>(col, false);
      const filtered = companyId ? (filterByCompany(list as any[], companyId) as T[]) : list;
      return normalizeCollectionView(col, filtered as any[]) as T[];
    },

    subscribe<T extends Record<string, any>>(
      col: CollectionName,
      companyId: string,
      callback: (items: T[]) => void
    ): () => void {
      let unsubscribed = false;

      const refresh = async (forceFresh = false) => {
        await ensureOneTimeMigration(col, companyId);
        if (unsubscribed) return;
        const raw = await readCollectionRaw<T>(col, forceFresh);
        if (unsubscribed) return;
        const list = normalizeCollectionView(col, filterByCompany(raw, companyId));
        callback(list as T[]);
      };

      void refresh(false);

      let set = collectionListeners.get(col);
      if (!set) {
        set = new Set();
        collectionListeners.set(col, set);
      }
      const onColChange: CollectionListener = (items) => {
        if (!unsubscribed) {
          const filtered = normalizeCollectionView(col, filterByCompany(items as T[], companyId));
          callback(filtered as T[]);
        }
      };
      set.add(onColChange);

      const onReload = (changedCol?: string) => {
        if (!unsubscribed && (!changedCol || changedCol === col)) {
          void refresh(true);
        }
      };
      reloadListeners.add(onReload);

      return () => {
        unsubscribed = true;
        set?.delete(onColChange);
        reloadListeners.delete(onReload);
      };
    },

    executeBatch: executeBatchInternal,

    async upsertRecord<T extends Record<string, any>>(
      col: CollectionName,
      rawRecord: T,
      options?: { isPartialUpdate?: boolean; errorLabel?: string }
    ): Promise<T> {
      const id = getRecordId(col, rawRecord);
      if (!id) {
        throw new StorageBatchError(
          'validation',
          'MISSING_RECORD_ID',
          `No se puede guardar un registro sin identificador en '${col}'.`
        );
      }

      const result = await executeBatchInternal(
        {
          ops: [
            {
              kind: 'upsert',
              collection: col,
              record: rawRecord,
              isPartialUpdate: Boolean(options?.isPartialUpdate),
            },
          ],
        },
        { errorLabel: options?.errorLabel }
      );

      const applied = result.applied.find(
        (e): e is Extract<BatchAppliedEffect, { kind: 'upsert' }> =>
          e.kind === 'upsert' && e.collection === col && e.id === id
      );
      return (applied?.record as T) || rawRecord;
    },

    async deleteRecord(col: CollectionName, id: string, errorLabel?: string): Promise<void> {
      if (!id) return;
      await executeBatchInternal(
        { ops: [{ kind: 'delete', collection: col, id }] },
        { errorLabel }
      );
    },

    async adjustStock(id: string, delta: number): Promise<number> {
      const units = Number(delta);
      if (!id || !Number.isFinite(units) || units === 0) return 0;
      const result = await executeBatchInternal(
        { ops: [{ kind: 'adjust_stock', id, delta: units }] },
        { errorLabel: 'No se pudo actualizar el stock en la PC Principal por LAN.' }
      );
      const applied = result.applied.find(
        (e): e is Extract<BatchAppliedEffect, { kind: 'adjust_stock' }> =>
          e.kind === 'adjust_stock' && e.id === id
      );
      return applied ? clampStock(applied.stock) : 0;
    },

    async replaceCollection(col: CollectionName, items: Record<string, any>[]) {
      return enqueueWrite(async () => {
        const cleaned = items
          .filter((item) => Boolean(getRecordId(col, item)))
          .map((item) => validateRecordForCollection(col, item));
        const res = await deps.getTransport().replaceCollection(col, cleaned);
        collectionCache.delete(col);
        const fresh = await readCollectionRaw(col, true);
        emitCollection(col, fresh);
        return res;
      });
    },

    async mergeRecords(col: CollectionName, items: Record<string, any>[]) {
      return enqueueWrite(async () => {
        const cleaned = items
          .filter((item) => Boolean(getRecordId(col, item)))
          .map((item) => validateRecordForCollection(col, item));
        const res = await deps.getTransport().mergeRecords(col, cleaned);
        if (res.inserted > 0) {
          collectionCache.delete(col);
          const fresh = await readCollectionRaw(col, true);
          emitCollection(col, fresh);
        }
        return res;
      });
    },

    notifyReload,

    subscribeReload(listener: (collection?: string) => void): () => void {
      reloadListeners.add(listener);
      return () => {
        reloadListeners.delete(listener);
      };
    },

    ncf: {
      async readSequences() {
        await ensureLocalNcfMigrated();
        return await deps.getTransport().readNcfSequences();
      },
      async updateSequences(patch) {
        await ensureLocalNcfMigrated();
        return await deps.getTransport().updateNcfSequences(patch);
      },
      async allocateNext(kind) {
        await ensureLocalNcfMigrated();
        return await deps.getTransport().allocateNcfSequence(kind);
      },
    },
  };
}

// ============================================================================
// SINGLETON ACTIVO (configurado en main.tsx vía bootstrapPersistence)
// ============================================================================

let defaultLocalTransport: StorageTransport | null = null;
function getDefaultLocalTransport(): StorageTransport {
  if (!defaultLocalTransport) {
    defaultLocalTransport = isTauriEnvironment()
      ? createTauriSqliteTransport()
      : createDexieTransport();
  }
  return defaultLocalTransport;
}

let activeRepository: PosRepository = createRepository({
  getTransport: () => getDefaultLocalTransport(),
});

export function getActiveRepository(): PosRepository {
  return activeRepository;
}

export function configureActiveRepository(repo: PosRepository): void {
  activeRepository = repo;
}

export function loadAllRecords<T = any>(col: CollectionName, companyId?: string): Promise<T[]> {
  return activeRepository.loadAll<T>(col, companyId);
}

export function subscribeToCollection<T extends Record<string, any>>(
  col: CollectionName,
  companyId: string,
  callback: (items: T[]) => void
): () => void {
  return activeRepository.subscribe<T>(col, companyId, callback);
}

export function executeRepositoryBatch(
  request: BatchRequest,
  options?: ExecuteBatchOptions
): Promise<BatchResult> {
  return activeRepository.executeBatch(request, options);
}

export function upsertCollectionRecord<T extends Record<string, any>>(
  col: CollectionName,
  rawRecord: T,
  options?: { isPartialUpdate?: boolean; errorLabel?: string }
): Promise<T> {
  return activeRepository.upsertRecord<T>(col, rawRecord, options);
}

export function deleteCollectionRecord(
  col: CollectionName,
  id: string,
  errorLabel?: string
): Promise<void> {
  return activeRepository.deleteRecord(col, id, errorLabel);
}

export function adjustInventoryRecordStock(id: string, delta: number): Promise<number> {
  return activeRepository.adjustStock(id, delta);
}

export function replaceRepositoryCollection(
  col: CollectionName,
  items: Record<string, any>[]
): Promise<{ version: number }> {
  return activeRepository.replaceCollection(col, items);
}

export function notifyRepositoryReload(collection?: CollectionName | string): void {
  activeRepository.notifyReload(collection);
}
