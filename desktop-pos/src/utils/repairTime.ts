/**
 * Cálculo del tiempo que un equipo lleva en el taller.
 */
export type RepairSla = 'ok' | 'warn' | 'late';

export interface RepairTimeInfo {
  ms: number;
  label: string;
  frozen: boolean;
  sla: RepairSla;
}

export function formatDuration(ms: number): string {
  const safe = Math.max(0, ms);
  const totalMin = Math.floor(safe / 60000);
  if (totalMin < 1) return 'Menos de 1 min';
  if (totalMin < 60) return `${totalMin} min`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) return mins ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}

/**
 * Tiempo en taller. Se congela cuando la orden queda lista o entregada.
 * Semáforo: verde < 24h, ámbar 24-72h, rojo > 72h (solo si sigue pendiente).
 */
export function getRepairTimeInfo(
  r: { receivedAt?: string; completedAt?: string; deliveredAt?: string; status?: string },
  now: number = Date.now()
): RepairTimeInfo {
  const start = r.receivedAt ? new Date(r.receivedAt).getTime() : now;
  const endIso = r.completedAt || (r.status === 'entregado' ? r.deliveredAt : undefined);
  const frozen = Boolean(endIso) || r.status === 'entregado';
  const end = endIso ? new Date(endIso).getTime() : now;
  const ms = Math.max(0, (isNaN(end) ? now : end) - (isNaN(start) ? now : start));
  const hours = ms / 3600000;
  const sla: RepairSla = frozen ? 'ok' : hours > 72 ? 'late' : hours >= 24 ? 'warn' : 'ok';
  return { ms, label: formatDuration(ms), frozen, sla };
}

export const SLA_COLORS: Record<RepairSla, string> = {
  ok: '#10B981',
  warn: '#F59E0B',
  late: '#EF4444',
};
