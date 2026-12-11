import {
  getActiveRepository,
  type PosRepository,
} from '../../services/repository';
import {
  buildMarkDeliveredPatch,
  findRepairInList,
  generateRepairBarcode,
  getRepairBalance,
  getRepairTotal,
  isRepairBarcode,
  normalizeRepairBarcode,
  prepareNewRepair,
  prepareRepairPatch,
  sortRepairs,
} from './rules';
import {
  REPAIR_STATUS_META,
  REPAIR_STATUS_ORDER,
  type NewRepairInput,
  type RepairOrder,
  type RepairPatch,
  type RepairStatus,
} from './types';

export {
  REPAIR_STATUS_META,
  REPAIR_STATUS_ORDER,
  buildMarkDeliveredPatch,
  findRepairInList,
  generateRepairBarcode,
  getRepairBalance,
  getRepairTotal,
  isRepairBarcode,
  normalizeRepairBarcode,
  prepareNewRepair,
  prepareRepairPatch,
  sortRepairs,
  type NewRepairInput,
  type RepairOrder,
  type RepairPatch,
  type RepairStatus,
};

export function createRepairsDomain(getRepo: () => PosRepository = getActiveRepository) {
  // Espejo en memoria solo de lectura rápida para el escáner síncrono del POS (hidratado desde SQLite/LAN)
  let scannerCache: RepairOrder[] = [];

  return {
    subscribe(companyId: string, callback: (data: RepairOrder[]) => void): () => void {
      return getRepo().subscribe<RepairOrder>('repairs', companyId, (items) => {
        const sorted = sortRepairs(items);
        scannerCache = sorted;
        callback(sorted);
      });
    },

    hydrateScannerIndex(companyId: string): () => void {
      return this.subscribe(companyId, () => {});
    },

    getCached(companyId?: string): RepairOrder[] {
      const list = companyId
        ? scannerCache.filter((r) => !r.companyId || r.companyId === companyId)
        : scannerCache;
      return sortRepairs(list);
    },

    findByCode(companyId: string, rawCode: string): RepairOrder | undefined {
      return findRepairInList(scannerCache, rawCode, companyId);
    },

    async create(
      companyId: string,
      input: NewRepairInput,
      createdBy?: string
    ): Promise<RepairOrder> {
      const cid = companyId || 'local';
      const existing = await getRepo().loadAll<RepairOrder>('repairs', cid);
      scannerCache = sortRepairs(existing);
      const order = prepareNewRepair(cid, input, existing, createdBy);
      const saved = await getRepo().upsertRecord<RepairOrder>('repairs', order, {
        errorLabel: 'No se pudo conectar con la PC Principal por LAN para guardar la reparación.',
      });
      return saved;
    },

    async update(id: string, updates: RepairPatch): Promise<void> {
      const patch = prepareRepairPatch(id, updates);
      await getRepo().upsertRecord('repairs', patch, {
        isPartialUpdate: true,
        errorLabel: 'No se pudo conectar con la PC Principal por LAN para actualizar la reparación.',
      });
    },

    async markDelivered(id: string, saleId?: string): Promise<void> {
      const patch = buildMarkDeliveredPatch(id, saleId);
      await getRepo().upsertRecord('repairs', patch, {
        isPartialUpdate: true,
        errorLabel: 'No se pudo conectar con la PC Principal por LAN para entregar la reparación.',
      });
    },

    async remove(id: string): Promise<void> {
      await getRepo().deleteRecord(
        'repairs',
        id,
        'No se pudo conectar con la PC Principal por LAN para eliminar la reparación.'
      );
    },
  };
}

export const repairsDomain = createRepairsDomain();

