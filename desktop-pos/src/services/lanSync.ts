import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { waitForPendingWrites } from 'firebase/firestore';
import { db } from '../firebase/config';
import {
  isTauriRuntime,
  writeCollectionToDisk,
  readCollectionFromDisk,
  getDataPaths,
} from './diskStorage';

export type PcNetworkRole = 'standalone' | 'principal' | 'secondary';

export interface LanConfig {
  role: PcNetworkRole;
  principalHost: string;
  port: number;
}

export interface LanServerStatus {
  running: boolean;
  port: number;
  urls: string[];
  hostName: string;
}

export interface SyncRuntimeState {
  role: PcNetworkRole;
  lanStatus: 'off' | 'hosting' | 'connected' | 'disconnected';
  lanUrls: string[];
  principalUrl: string;
  pendingWrites: number;
  lastDiskSaveAt: string | null;
  online: boolean;
  dataDir: string;
}

const LAN_CONFIG_KEY = 'schopy_lan_config_v1';
const DEFAULT_PORT = 17420;

export function getLanConfig(): LanConfig {
  try {
    const raw = localStorage.getItem(LAN_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const role: PcNetworkRole =
        parsed.role === 'principal' || parsed.role === 'secondary' ? parsed.role : 'standalone';
      return {
        role,
        principalHost: String(parsed.principalHost || '').trim(),
        port: Number(parsed.port) || DEFAULT_PORT,
      };
    }
  } catch {
    /* noop */
  }
  return { role: 'standalone', principalHost: '', port: DEFAULT_PORT };
}

export function saveLanConfig(cfg: LanConfig): LanConfig {
  const clean: LanConfig = {
    role: cfg.role,
    principalHost: String(cfg.principalHost || '')
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, ''),
    port: Number(cfg.port) || DEFAULT_PORT,
  };
  try {
    localStorage.setItem(LAN_CONFIG_KEY, JSON.stringify(clean));
  } catch {
    /* noop */
  }
  return clean;
}

let state: SyncRuntimeState = {
  role: getLanConfig().role,
  lanStatus: 'off',
  lanUrls: [],
  principalUrl: '',
  pendingWrites: 0,
  lastDiskSaveAt: null,
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  dataDir: '',
};

type Listener = (next: SyncRuntimeState) => void;
const listeners = new Set<Listener>();

// Bus reactivo en memoria para mantener sincronizadas todas las vistas locales y LAN
// sin depender jamás de snapshots automáticos de Firebase.
type CollectionListener = (items: any[]) => void;
const collectionListeners = new Map<string, Set<CollectionListener>>();
const reloadListeners = new Set<(collection?: string) => void>();

export function subscribeLocalCollection(collection: string, listener: CollectionListener): () => void {
  let set = collectionListeners.get(collection);
  if (!set) {
    set = new Set();
    collectionListeners.set(collection, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function notifyCollectionChanged(collection: string, items: any[]): void {
  const set = collectionListeners.get(collection);
  if (!set) return;
  const copy = [...items];
  set.forEach((fn) => {
    try {
      fn(copy);
    } catch {
      /* noop */
    }
  });
}

export function subscribeReloadSignal(listener: (collection?: string) => void): () => void {
  reloadListeners.add(listener);
  return () => {
    reloadListeners.delete(listener);
  };
}

export function notifyReloadAllCollections(collection?: string): void {
  reloadListeners.forEach((fn) => {
    try {
      fn(collection);
    } catch {
      /* noop */
    }
  });
}

function emit() {
  const snapshot = { ...state };
  listeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      /* noop */
    }
  });
}

export function getSyncRuntimeState(): SyncRuntimeState {
  return { ...state };
}

export function subscribeSyncStatus(listener: Listener): () => void {
  listeners.add(listener);
  listener({ ...state });
  return () => {
    listeners.delete(listener);
  };
}

function buildPrincipalBaseUrl(cfg: LanConfig): string | null {
  const host = cfg.principalHost.trim();
  if (!host) return null;
  if (host.includes(':')) return `http://${host}`;
  return `http://${host}:${cfg.port || DEFAULT_PORT}`;
}

interface LanHttpResponse {
  status: number;
  body: string;
}

async function lanRequest(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  bodyObj?: unknown
): Promise<LanHttpResponse | null> {
  const body = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
  if (isTauriRuntime()) {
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

export async function testLanConnection(
  host: string,
  port: number = DEFAULT_PORT
): Promise<{ ok: boolean; hostName?: string; url: string; error?: string }> {
  const cleanHost = host.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!cleanHost) return { ok: false, url: '', error: 'Ingresa la dirección IP de la PC Principal.' };
  const baseUrl = cleanHost.includes(':') ? `http://${cleanHost}` : `http://${cleanHost}:${port}`;
  const res = await lanRequest('GET', `${baseUrl}/api/ping`);
  if (!res || res.status !== 200) {
    return {
      ok: false,
      url: baseUrl,
      error: `No se pudo conectar a ${baseUrl}. Verifica que la PC Principal esté encendida con el servidor LAN activo y en la misma red.`,
    };
  }
  try {
    const parsed = JSON.parse(res.body);
    return { ok: Boolean(parsed.ok), hostName: parsed.hostName, url: baseUrl };
  } catch {
    return { ok: false, url: baseUrl, error: 'Respuesta inesperada del servidor LAN.' };
  }
}

export async function applyLanRoleConfiguration(cfg?: LanConfig): Promise<SyncRuntimeState> {
  const active = cfg ? saveLanConfig(cfg) : getLanConfig();
  state.role = active.role;

  const paths = await getDataPaths();
  if (paths?.datosDir) {
    state.dataDir = paths.datosDir;
  }

  if (active.role === 'principal') {
    if (isTauriRuntime()) {
      try {
        const status = await invoke<LanServerStatus>('start_lan_server', { port: active.port });
        state.lanStatus = status.running ? 'hosting' : 'off';
        state.lanUrls = status.urls || [];
        state.principalUrl = status.urls?.[0] || '';
      } catch (err) {
        console.error('Error iniciando servidor LAN:', err);
        state.lanStatus = 'disconnected';
      }
    } else {
      state.lanStatus = 'hosting';
      state.lanUrls = [`http://localhost:${active.port}`];
      state.principalUrl = state.lanUrls[0];
    }
  } else if (active.role === 'secondary') {
    if (isTauriRuntime()) {
      void invoke('stop_lan_server').catch(() => {});
    }
    const baseUrl = buildPrincipalBaseUrl(active);
    state.principalUrl = baseUrl || '';
    state.lanUrls = [];
    if (baseUrl) {
      const ping = await testLanConnection(active.principalHost, active.port);
      state.lanStatus = ping.ok ? 'connected' : 'disconnected';
    } else {
      state.lanStatus = 'disconnected';
    }
  } else {
    if (isTauriRuntime()) {
      void invoke('stop_lan_server').catch(() => {});
    }
    state.lanStatus = 'off';
    state.lanUrls = [];
    state.principalUrl = '';
  }

  emit();
  if (cfg) {
    // Al cambiar de rol o conectar a una PC Principal, recargar todas las colecciones desde el origen activo
    notifyReloadAllCollections();
  }
  return getSyncRuntimeState();
}

let initialized = false;
let lanVersionPollId: ReturnType<typeof setInterval> | null = null;
let lastKnownLanVersion: number | null = null;
let tauriUnlistenLanChange: (() => void) | null = null;

/**
 * Inicializa la carpeta visible en disco, el servidor LAN (si es PC Principal),
 * el detector en tiempo real de cambios LAN entre PCs y la protección de cierre.
 */
export function initDataSyncSubsystem(): () => void {
  if (!initialized) {
    initialized = true;
    void applyLanRoleConfiguration();
  }

  const onOnline = () => {
    state.online = true;
    emit();
  };
  const onOffline = () => {
    state.online = false;
    emit();
  };
  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (state.pendingWrites > 0) {
      e.preventDefault();
      e.returnValue = 'Hay respaldos subiéndose a la nube. Espera un segundo antes de cerrar.';
    }
  };

  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('beforeunload', onBeforeUnload);

  // En PC Principal: cuando una PC Secundaria modifica algo por LAN, Rust emite 'lan-data-changed'
  // y la PC Principal refresca esa colección en pantalla al instante.
  if (isTauriRuntime() && !tauriUnlistenLanChange) {
    void listen<string>('lan-data-changed', (event) => {
      const changedCol = typeof event.payload === 'string' ? event.payload : undefined;
      state.lastDiskSaveAt = new Date().toISOString();
      emit();
      notifyReloadAllCollections(changedCol);
    })
      .then((unlisten) => {
        tauriUnlistenLanChange = unlisten;
      })
      .catch(() => {});
  }

  // En PC Secundaria: sondeo liviano a /api/version cada 2.5s (solo 20 bytes) para refrescar al instante cuando cambia algo en la PC Principal.
  if (lanVersionPollId) clearInterval(lanVersionPollId);
  lanVersionPollId = setInterval(async () => {
    const cfg = getLanConfig();
    if (cfg.role !== 'secondary' || !cfg.principalHost) return;
    const baseUrl = buildPrincipalBaseUrl(cfg);
    if (!baseUrl) return;

    const res = await lanRequest('GET', `${baseUrl}/api/version`);
    if (res && res.status === 200) {
      if (state.lanStatus !== 'connected') {
        state.lanStatus = 'connected';
        emit();
      }
      try {
        const parsed = JSON.parse(res.body);
        const ver = Number(parsed?.version);
        if (Number.isFinite(ver) && ver !== lastKnownLanVersion) {
          const hadPrevious = lastKnownLanVersion !== null;
          lastKnownLanVersion = ver;
          if (hadPrevious) {
            notifyReloadAllCollections();
          }
        }
      } catch {
        /* noop */
      }
    } else if (state.lanStatus !== 'disconnected') {
      state.lanStatus = 'disconnected';
      emit();
    }
  }, 2500);

  return () => {
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('beforeunload', onBeforeUnload);
    if (lanVersionPollId) {
      clearInterval(lanVersionPollId);
      lanVersionPollId = null;
    }
    if (tauriUnlistenLanChange) {
      tauriUnlistenLanChange();
      tauriUnlistenLanChange = null;
    }
  };
}

/**
 * Rastrea un envío unidireccional de respaldo hacia Firebase (PC -> Nube).
 */
export function trackCloudWrite(writePromise: Promise<unknown>): void {
  state.pendingWrites += 1;
  emit();

  Promise.allSettled([writePromise, waitForPendingWrites(db)]).finally(() => {
    state.pendingWrites = Math.max(0, state.pendingWrites - 1);
    emit();
  });
}

/**
 * Guarda una colección completa en la carpeta visible Documentos\SchopyPOS\Datos\.
 */
export async function mirrorCollectionToDisk(collection: string, items: any[]): Promise<void> {
  if (!Array.isArray(items)) return;
  const written = await writeCollectionToDisk(collection, items);
  if (written) {
    state.lastDiskSaveAt = new Date().toISOString();
    emit();
  }
}

/**
 * Carga una colección desde la PC Principal (si es secundaria por LAN) o desde el disco local visible.
 * NUNCA descarga ni sobrescribe automáticamente desde Firebase.
 */
export async function loadCollectionFromDiskOrLan<T = any>(collection: string): Promise<T[] | null> {
  const cfg = getLanConfig();
  if (cfg.role === 'secondary') {
    const baseUrl = buildPrincipalBaseUrl(cfg);
    if (baseUrl) {
      const res = await lanRequest('GET', `${baseUrl}/api/collections/${collection}`);
      if (res && res.status === 200) {
        try {
          const parsed = JSON.parse(res.body);
          if (Array.isArray(parsed)) {
            if (state.lanStatus !== 'connected') {
              state.lanStatus = 'connected';
              emit();
            }
            // Copia local en disco solo como caché de lectura de emergencia
            void writeCollectionToDisk(collection, parsed);
            return parsed as T[];
          }
        } catch {
          /* fallback a disco */
        }
      } else if (state.lanStatus !== 'disconnected') {
        state.lanStatus = 'disconnected';
        emit();
      }
    }
  }
  return await readCollectionFromDisk<T>(collection);
}

/**
 * Propaga un alta/edición atómica hacia la PC Principal en LAN (si este equipo es caja secundaria).
 */
export async function pushLanUpsert(collection: string, item: Record<string, any>): Promise<boolean> {
  const cfg = getLanConfig();
  if (cfg.role !== 'secondary') return false;
  const baseUrl = buildPrincipalBaseUrl(cfg);
  if (!baseUrl) return false;
  const res = await lanRequest('POST', `${baseUrl}/api/collections/${collection}/upsert`, item);
  const ok = Boolean(res && res.status === 200);
  state.lanStatus = ok ? 'connected' : 'disconnected';
  emit();
  return ok;
}

export async function pushLanAdjustStock(id: string, delta: number): Promise<boolean> {
  const cfg = getLanConfig();
  if (cfg.role !== 'secondary') return false;
  const baseUrl = buildPrincipalBaseUrl(cfg);
  if (!baseUrl) return false;
  const res = await lanRequest('POST', `${baseUrl}/api/collections/inventory/adjust-stock`, {
    id,
    delta,
  });
  const ok = Boolean(res && res.status === 200);
  state.lanStatus = ok ? 'connected' : 'disconnected';
  emit();
  return ok;
}

export async function pushLanDelete(collection: string, id: string): Promise<boolean> {
  const cfg = getLanConfig();
  if (cfg.role !== 'secondary') return false;
  const baseUrl = buildPrincipalBaseUrl(cfg);
  if (!baseUrl) return false;
  const res = await lanRequest('DELETE', `${baseUrl}/api/collections/${collection}/${encodeURIComponent(id)}`);
  const ok = Boolean(res && res.status === 200);
  state.lanStatus = ok ? 'connected' : 'disconnected';
  emit();
  return ok;
}

/**
 * Solo la PC Principal (o PC Única) envía copias de respaldo unidireccionales hacia Firebase.
 * Las PCs Secundarias trabajan 100% contra la PC Principal por LAN sin tocar Firebase.
 */
export function isMasterCloudBackupNode(): boolean {
  const role = getLanConfig().role;
  return role === 'principal' || role === 'standalone';
}
