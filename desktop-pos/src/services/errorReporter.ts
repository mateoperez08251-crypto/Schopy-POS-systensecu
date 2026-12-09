import { collection, addDoc } from 'firebase/firestore';
import { db } from '../firebase/config';
import { version as appVersion } from '../../package.json';

let lastReportedSignature = '';
let lastReportedAt = 0;

export interface ClientErrorReport {
  companyId: string;
  companyName: string;
  userName?: string;
  severity?: 'error' | 'critical' | 'warning';
  source: string;
  message: string;
  stack?: string;
  route?: string;
}

export async function reportClientError(report: ClientErrorReport): Promise<void> {
  try {
    if (!report.companyId || !navigator.onLine) return;

    const sig = `${report.source}:${report.message}`;
    const now = Date.now();
    // Evitar ráfagas duplicadas del mismo error en menos de 15 segundos
    if (sig === lastReportedSignature && now - lastReportedAt < 15000) return;
    lastReportedSignature = sig;
    lastReportedAt = now;

    await addDoc(collection(db, 'error_logs'), {
      companyId: report.companyId,
      companyName: report.companyName || 'Tienda sin nombre',
      userName: report.userName || 'Sistema',
      severity: report.severity || 'error',
      source: report.source,
      message: String(report.message || 'Error desconocido').slice(0, 500),
      stack: String(report.stack || '').slice(0, 2000),
      route: report.route || (typeof window !== 'undefined' ? window.location.pathname : '/'),
      appVersion,
      platform: 'desktop-pos',
      resolved: false,
      createdAt: new Date().toISOString(),
    });
  } catch {
    // Nunca romper el POS por un fallo de telemetría
  }
}

export function installGlobalErrorHandlers(getContext: () => { companyId: string; companyName: string; userName?: string }) {
  const onError = (event: ErrorEvent) => {
    const ctx = getContext();
    if (!ctx.companyId) return;
    reportClientError({
      ...ctx,
      severity: 'error',
      source: 'window.onerror',
      message: event.message || 'Error de ejecución',
      stack: event.error?.stack || `${event.filename || ''}:${event.lineno || 0}`,
    });
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const ctx = getContext();
    if (!ctx.companyId) return;
    const reason = event.reason;
    const msg = typeof reason === 'string' ? reason : reason?.message || 'Promesa rechazada sin manejar';
    reportClientError({
      ...ctx,
      severity: 'warning',
      source: 'unhandledrejection',
      message: msg,
      stack: reason?.stack || '',
    });
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
