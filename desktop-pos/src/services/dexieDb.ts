import Dexie, { type Table } from 'dexie';

export interface StoredRecordRow {
  pk: string; // `${collection}::${id}`
  collection: string;
  id: string;
  companyId: string;
  data: any;
  updatedAt: string;
}

export interface StoredMetaRow {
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

export const dexieDb = new SchopyIndexedDb();

export function extractRecordId(collection: string, item: any): string | null {
  const raw = collection === 'sales' ? item?.docId ?? item?.id : item?.id ?? item?.docId;
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  return str.length > 0 ? str : null;
}

export async function dexieListCollection<T = any>(collection: string): Promise<T[]> {
  const rows = await dexieDb.records.where('collection').equals(collection).toArray();
  return rows.map((r) => r.data as T);
}

function sanitizeRecordForCollection(collection: string, item: Record<string, any>): Record<string, any> {
  if (collection !== 'inventory' || !item) return item;
  const next = { ...item };
  if (next.stock !== undefined) {
    const n = Number(next.stock);
    next.stock = Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : 0;
  }
  if (next.minStock !== undefined) {
    const m = Number(next.minStock);
    next.minStock = Number.isFinite(m) && m > 0 ? Math.round(m * 10000) / 10000 : 0;
  }
  return next;
}

export async function dexieUpsertRecord(collection: string, item: Record<string, any>): Promise<string> {
  const id = extractRecordId(collection, item);
  if (!id) throw new Error(`Registro sin ID en colección ${collection}`);
  const pk = `${collection}::${id}`;
  const existing = await dexieDb.records.get(pk);
  const merged = sanitizeRecordForCollection(collection, existing ? { ...existing.data, ...item } : item);
  await dexieDb.records.put({
    pk,
    collection,
    id,
    companyId: String(merged.companyId || ''),
    data: merged,
    updatedAt: new Date().toISOString(),
  });
  return id;
}

export async function dexieMergeRecords(collection: string, items: any[]): Promise<number> {
  if (!items.length) return 0;
  let inserted = 0;
  const now = new Date().toISOString();
  await dexieDb.transaction('rw', dexieDb.records, async () => {
    for (const item of items) {
      const id = extractRecordId(collection, item);
      if (!id) continue;
      const pk = `${collection}::${id}`;
      const exists = await dexieDb.records.get(pk);
      if (!exists) {
        const cleanItem = sanitizeRecordForCollection(collection, item);
        await dexieDb.records.put({
          pk,
          collection,
          id,
          companyId: String(cleanItem.companyId || ''),
          data: cleanItem,
          updatedAt: now,
        });
        inserted += 1;
      }
    }
  });
  return inserted;
}

export async function dexieReplaceCollection(collection: string, items: any[]): Promise<void> {
  const now = new Date().toISOString();
  await dexieDb.transaction('rw', dexieDb.records, async () => {
    await dexieDb.records.where('collection').equals(collection).delete();
    const rows: StoredRecordRow[] = [];
    for (const item of items) {
      const cleanItem = sanitizeRecordForCollection(collection, item);
      const id = extractRecordId(collection, cleanItem);
      if (!id) continue;
      rows.push({
        pk: `${collection}::${id}`,
        collection,
        id,
        companyId: String(cleanItem.companyId || ''),
        data: cleanItem,
        updatedAt: now,
      });
    }
    if (rows.length > 0) {
      await dexieDb.records.bulkPut(rows);
    }
  });
}

export async function dexieDeleteRecord(collection: string, id: string): Promise<void> {
  await dexieDb.records.delete(`${collection}::${id}`);
}

export async function dexieAdjustStock(id: string, delta: number): Promise<number> {
  return await dexieDb.transaction('rw', dexieDb.records, async () => {
    const pk = `inventory::${id}`;
    const row = await dexieDb.records.get(pk);
    if (!row) return 0;
    const curr = Math.max(0, Number(row.data?.stock) || 0);
    const nextStock = Math.max(0, Math.round((curr + delta) * 10000) / 10000);
    await dexieDb.records.put({
      ...row,
      data: { ...row.data, stock: nextStock },
      updatedAt: new Date().toISOString(),
    });
    return nextStock;
  });
}

export async function dexieGetMeta(key: string): Promise<string | null> {
  const row = await dexieDb.meta.get(key);
  return row ? row.value : null;
}

export async function dexieSetMeta(key: string, value: string): Promise<void> {
  await dexieDb.meta.put({ key, value });
}

