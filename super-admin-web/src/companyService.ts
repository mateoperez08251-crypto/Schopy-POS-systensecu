import { db } from './firebase';
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  setDoc,
  addDoc,
  deleteDoc,
  deleteField,
  onSnapshot,
  orderBy,
  limit,
} from 'firebase/firestore';

export const SUPER_ADMIN_EMAIL = 'mateoperez08251@gmail.com';

export type AccountType = 'owner' | 'client' | 'demo';

export type PremiumFeatureKey =
  | 'voiceAI'
  | 'voucherNCF'
  | 'cloudBackup'
  | 'auditAI'
  | 'multiCashier'
  | 'mobileApp';

export type PremiumFeatureMap = Record<PremiumFeatureKey, boolean>;

export const PREMIUM_FEATURES_CATALOG: { key: PremiumFeatureKey; shortLabel: string; label: string; description: string }[] = [
  { key: 'voiceAI', shortLabel: 'Voz IA + Guía', label: 'Asistente de Voz IA + Guía', description: 'Facturación por micrófono y guía interactiva.' },
  { key: 'voucherNCF', shortLabel: 'Facturación NCF', label: 'Comprobantes NCF (B01/B02)', description: 'Facturación fiscal y búsqueda RNC.' },
  { key: 'cloudBackup', shortLabel: 'Respaldo Cloud', label: 'Respaldo en la Nube', description: 'Copias automáticas y restauración.' },
  { key: 'auditAI', shortLabel: 'Auditoría IA', label: 'Auditoría IA y Cámaras', description: 'Detección de alertas de caja.' },
  { key: 'multiCashier', shortLabel: 'Multi-Cajero', label: 'Múltiples Cajeros', description: 'Gestión de personal y roles.' },
  { key: 'mobileApp', shortLabel: 'App Móvil', label: 'App Móvil Dueño', description: 'Monitoreo remoto desde celular.' },
];

export const ALL_TRUE_FEATURES: PremiumFeatureMap = {
  voiceAI: true,
  voucherNCF: true,
  cloudBackup: true,
  auditAI: true,
  multiCashier: true,
  mobileApp: true,
};

export const ALL_FALSE_FEATURES: PremiumFeatureMap = {
  voiceAI: false,
  voucherNCF: false,
  cloudBackup: false,
  auditAI: false,
  multiCashier: false,
  mobileApp: false,
};

export interface Company {
  id: string;
  companyId: string;
  companyName: string;
  ownerName: string;
  accountType: AccountType;
  notes: string;
  email: string;
  createdAt: string;
  status: 'activa' | 'suspendida';
  blocked: boolean;
  blockReason: string;
  isPremium: boolean;
  premiumFeatures: Partial<PremiumFeatureMap>;
  lastSeenAt?: string;
  appVersion?: string;
  themeOverride: CompanyThemeOverride;
}

/* =====================================================================
   ESTILOS DEL SISTEMA (tema del programa de facturación / POS)
   Contrato leído por el POS:
     global_config/theme = { posTheme, scheduleEnabled, scheduleStart, scheduleEnd, updatedAt }
     users/{id}.themeOverride = 'inherit' | 'standard' | 'christmas'
   ===================================================================== */
export type PosThemeId = 'standard' | 'christmas';
export type CompanyThemeOverride = 'inherit' | PosThemeId;

export interface GlobalThemeConfig {
  posTheme: PosThemeId;
  scheduleEnabled: boolean;
  scheduleStart: string; // 'MM-DD'
  scheduleEnd: string; // 'MM-DD'
  updatedAt: string; // ISO
}

export const DEFAULT_GLOBAL_THEME: GlobalThemeConfig = {
  posTheme: 'standard',
  scheduleEnabled: false,
  scheduleStart: '12-01',
  scheduleEnd: '01-06',
  updatedAt: '',
};

const MMDD_RE = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const isValidMMDD = (v: unknown): v is string => typeof v === 'string' && MMDD_RE.test(v);

const normalizeThemeOverride = (v: unknown): CompanyThemeOverride =>
  v === 'standard' || v === 'christmas' ? v : 'inherit';

const normalizeGlobalTheme = (raw: Record<string, any> | undefined): GlobalThemeConfig => {
  const d = raw || {};
  return {
    posTheme: d.posTheme === 'christmas' ? 'christmas' : 'standard',
    scheduleEnabled: d.scheduleEnabled === true,
    scheduleStart: isValidMMDD(d.scheduleStart) ? d.scheduleStart : DEFAULT_GLOBAL_THEME.scheduleStart,
    scheduleEnd: isValidMMDD(d.scheduleEnd) ? d.scheduleEnd : DEFAULT_GLOBAL_THEME.scheduleEnd,
    updatedAt: typeof d.updatedAt === 'string' ? d.updatedAt : '',
  };
};

export const subscribeGlobalTheme = (
  callback: (config: GlobalThemeConfig) => void,
  onError?: (err: any) => void
) => {
  return onSnapshot(
    doc(db, 'global_config', 'theme'),
    (snap) => {
      callback(normalizeGlobalTheme(snap.exists() ? snap.data() : undefined));
    },
    (err) => {
      console.error('Error escuchando global_config/theme:', err);
      onError?.(err);
    }
  );
};

export const setGlobalTheme = async (partial: Partial<Omit<GlobalThemeConfig, 'updatedAt'>>) => {
  const payload: Record<string, any> = { updatedAt: new Date().toISOString() };
  if (partial.posTheme !== undefined) payload.posTheme = partial.posTheme === 'christmas' ? 'christmas' : 'standard';
  if (partial.scheduleEnabled !== undefined) payload.scheduleEnabled = partial.scheduleEnabled === true;
  if (partial.scheduleStart !== undefined) {
    if (!isValidMMDD(partial.scheduleStart)) throw new Error('Fecha de inicio inválida (formato MM-DD).');
    payload.scheduleStart = partial.scheduleStart;
  }
  if (partial.scheduleEnd !== undefined) {
    if (!isValidMMDD(partial.scheduleEnd)) throw new Error('Fecha de fin inválida (formato MM-DD).');
    payload.scheduleEnd = partial.scheduleEnd;
  }
  await setDoc(doc(db, 'global_config', 'theme'), payload, { merge: true });
};

export const setCompanyThemeOverride = async (
  company: Pick<Company, 'id' | 'companyId'>,
  value: CompanyThemeOverride
) => {
  const themeOverride = normalizeThemeOverride(value);
  const payload = { companyId: company.companyId, themeOverride };
  await setDoc(doc(db, 'users', company.id), { role: 'admin', ...payload }, { merge: true });
  if (company.id !== company.companyId) {
    await setDoc(doc(db, 'users', company.companyId), payload, { merge: true }).catch(() => {});
  }
};

export interface SaasPayment {
  id: string;
  companyId: string;
  companyName: string;
  amount: number;
  type: 'licencia' | 'premium' | 'soporte' | 'otro' | 'suscripcion' | 'renovacion';
  note?: string;
  createdAt: string;
}

export interface ClientErrorLog {
  id: string;
  companyId: string;
  companyName: string;
  userName?: string;
  severity: 'error' | 'critical' | 'warning';
  source: string;
  message: string;
  stack?: string;
  route?: string;
  appVersion?: string;
  resolved: boolean;
  createdAt: string;
}

export interface AdminMessage {
  id: string;
  targetCompanyId: string; // 'ALL' o companyId específico
  targetCompanyName: string;
  title: string;
  body: string;
  category: 'aviso' | 'actualizacion' | 'pago' | 'urgente';
  createdAt: string;
}

export interface FirebaseAuthImportRecord {
  uid: string;
  email: string;
  displayName?: string;
}

const locallyDeletedCids = new Set<string>();

export const deleteCompanyAccount = async (
  company: Pick<Company, 'id' | 'companyId' | 'email' | 'accountType'>
) => {
  if (company.accountType === 'owner' || String(company.email || '').toLowerCase() === SUPER_ADMIN_EMAIL) {
    throw new Error('No se puede eliminar la cuenta principal de Dueño.');
  }
  const cid = company.companyId;
  locallyDeletedCids.add(cid);
  window.setTimeout(() => locallyDeletedCids.delete(cid), 4500);
  await deleteDoc(doc(db, 'users', company.id));
  if (company.id !== cid) {
    await deleteDoc(doc(db, 'users', cid)).catch(() => {});
  }
  const siblingSnap = await getDocs(query(collection(db, 'users'), where('companyId', '==', cid))).catch(() => null);
  if (siblingSnap) {
    await Promise.all(siblingSnap.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
  }
  await deleteDoc(doc(db, 'companies', cid)).catch(() => {});
};

export const subscribeCompanies = (
  callback: (companies: Company[]) => void,
  onExternalDelete?: (info: { companyId: string; email?: string; source: 'users' | 'companies' }) => void
) => {
  let latestUsersDocs: { id: string; data: Record<string, any> }[] = [];
  let latestCompaniesMap: Record<string, Record<string, any>> = {};
  let usersInitialized = false;
  let companiesInitialized = false;
  const cleaningCids = new Set<string>();
  const prevUserEmailByDoc = new Map<string, string>();

  const cascadeCleanupCompany = async (cid: string, source: 'users' | 'companies', removedEmail?: string) => {
    if (!cid || cleaningCids.has(cid) || locallyDeletedCids.has(cid)) return;
    cleaningCids.add(cid);
    try {
      await deleteDoc(doc(db, 'companies', cid)).catch(() => {});
      await deleteDoc(doc(db, 'users', cid)).catch(() => {});
      const siblingSnap = await getDocs(query(collection(db, 'users'), where('companyId', '==', cid))).catch(() => null);
      if (siblingSnap) {
        await Promise.all(siblingSnap.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
      }
      onExternalDelete?.({ companyId: cid, email: removedEmail, source });
    } finally {
      window.setTimeout(() => cleaningCids.delete(cid), 3500);
    }
  };

  const emitMerged = () => {
    // Fuente de verdad: colección `users` (role == 'admin').
    // Si un correo/cuenta se borra desde Firestore (`users`), NO se resucita desde `companies/{uid}`.
    const byCompany = new Map<string, { primaryId: string; primaryData: Record<string, any>; email: string }>();

    for (const u of latestUsersDocs) {
      const data = u.data;
      const cid = String(data.companyId || u.id);
      const docEmail = String(data.email || data.userEmail || data.ownerEmail || '').trim();
      const existing = byCompany.get(cid);

      if (!existing) {
        byCompany.set(cid, { primaryId: u.id, primaryData: data, email: docEmail });
      } else {
        // Preferir el documento cuyo ID coincide exactamente con el UID/companyId de Firebase Auth
        const preferThis = u.id === cid && existing.primaryId !== cid;
        const mergedEmail = existing.email || docEmail;
        if (preferThis) {
          byCompany.set(cid, {
            primaryId: u.id,
            primaryData: { ...existing.primaryData, ...data },
            email: docEmail || mergedEmail,
          });
        } else {
          byCompany.set(cid, {
            ...existing,
            email: mergedEmail,
          });
        }
      }
    }

    const list: Company[] = [];
    byCompany.forEach(({ primaryId, primaryData, email }, cid) => {
      const meta = latestCompaniesMap[cid] || {};
      const emailStr = (email || String(meta.email || '')).trim();
      const isSuperOwnerEmail = emailStr.toLowerCase() === SUPER_ADMIN_EMAIL;

      const rawType = primaryData.accountType || meta.accountType;
      const resolvedAccountType: AccountType =
        rawType === 'owner' || rawType === 'client' || rawType === 'demo'
          ? rawType
          : isSuperOwnerEmail
            ? 'owner'
            : 'client';

      const fallbackName =
        primaryData.companyName ||
        meta.companyName ||
        (isSuperOwnerEmail ? 'Mi Cuenta · Schopy' : emailStr ? emailStr.split('@')[0] : 'Sin Nombre');

      list.push({
        id: primaryId,
        companyId: cid,
        companyName: fallbackName,
        ownerName:
          primaryData.ownerName ||
          meta.ownerName ||
          (primaryData.name && primaryData.name !== 'Administrador Principal' ? primaryData.name : '') ||
          '',
        accountType: resolvedAccountType,
        notes: primaryData.notes || '',
        email: emailStr,
        createdAt: primaryData.createdAt || meta.createdAt || new Date().toISOString(),
        status: primaryData.blocked === true || primaryData.status === 'suspendida' ? 'suspendida' : 'activa',
        blocked: primaryData.blocked === true || primaryData.status === 'suspendida',
        blockReason: primaryData.blockReason || '',
        isPremium: Boolean(primaryData.isPremium),
        premiumFeatures:
          primaryData.premiumFeatures && typeof primaryData.premiumFeatures === 'object'
            ? primaryData.premiumFeatures
            : {},
        lastSeenAt: meta.lastSeenAt,
        appVersion: meta.appVersion,
        themeOverride: normalizeThemeOverride(primaryData.themeOverride),
      });
    });

    const rank = (c: Company) => {
      if (c.accountType === 'owner') return 0;
      if (c.blocked) return 3;
      if (c.accountType === 'client') return 1;
      return 2;
    };
    list.sort((a, b) => rank(a) - rank(b) || a.companyName.localeCompare(b.companyName));

    callback(list);
  };

  const unsubUsers = onSnapshot(
    query(collection(db, 'users'), where('role', '==', 'admin')),
    (snap) => {
      latestUsersDocs = snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));

      if (usersInitialized) {
        for (const change of snap.docChanges()) {
          const data = change.doc.data() || {};
          const cid = String(data.companyId || change.doc.id);
          const docEmail = String(data.email || data.userEmail || data.ownerEmail || '').trim();

          if (change.type === 'removed') {
            prevUserEmailByDoc.delete(change.doc.id);
            const remainingForCid = latestUsersDocs.filter((u) => String(u.data.companyId || u.id) === cid);
            // Si se borró el doc principal users/{uid} o era el último doc admin de esa cuenta en Firestore,
            // limpiar también companies/{uid} y docs hermanos para que desaparezca al instante y no vuelva.
            if (change.doc.id === cid || remainingForCid.length === 0) {
              const isOwner = docEmail.toLowerCase() === SUPER_ADMIN_EMAIL || data.accountType === 'owner';
              if (!isOwner) {
                void cascadeCleanupCompany(cid, 'users', docEmail || String(latestCompaniesMap[cid]?.email || ''));
              }
            }
          } else if (change.type === 'modified') {
            const prevEmail = prevUserEmailByDoc.get(change.doc.id) || '';
            if (prevEmail && !docEmail) {
              // Se borró el campo `email` en Firestore -> limpiarlo también en companies/{cid}
              if (latestCompaniesMap[cid]) {
                latestCompaniesMap[cid] = { ...latestCompaniesMap[cid], email: '' };
              }
              void setDoc(doc(db, 'companies', cid), { email: deleteField() }, { merge: true }).catch(() => {});
            }
          }
        }
      }

      prevUserEmailByDoc.clear();
      for (const u of latestUsersDocs) {
        const docEmail = String(u.data.email || u.data.userEmail || u.data.ownerEmail || '').trim();
        prevUserEmailByDoc.set(u.id, docEmail);
      }
      usersInitialized = true;
      emitMerged();
    },
    () => {}
  );

  const unsubCompanies = onSnapshot(
    collection(db, 'companies'),
    (snap) => {
      const prevMap = latestCompaniesMap;
      const map: Record<string, Record<string, any>> = {};
      snap.forEach((d) => {
        map[d.id] = d.data() || {};
      });
      latestCompaniesMap = map;

      if (companiesInitialized) {
        for (const change of snap.docChanges()) {
          if (change.type === 'removed') {
            const cid = change.doc.id;
            const prevMeta = prevMap[cid] || change.doc.data() || {};
            const hasOwnerUser = latestUsersDocs.some(
              (u) =>
                String(u.data.companyId || u.id) === cid &&
                (String(u.data.email || '').toLowerCase() === SUPER_ADMIN_EMAIL || u.data.accountType === 'owner')
            );
            // Si el super-admin borró companies/{uid} en Firestore, limpiar también sus docs en `users`
            if (!hasOwnerUser) {
              void cascadeCleanupCompany(cid, 'companies', String(prevMeta.email || ''));
            }
          }
        }
      }

      companiesInitialized = true;
      emitMerged();
    },
    () => {}
  );

  return () => {
    unsubUsers();
    unsubCompanies();
  };
};

export const updateCompanyProfile = async (
  company: Pick<Company, 'id' | 'companyId'>,
  updates: {
    companyName: string;
    ownerName: string;
    email: string;
    accountType: AccountType;
    notes: string;
  }
) => {
  const cleanName = updates.companyName.trim() || 'Sin Nombre';
  const cleanOwner = updates.ownerName.trim();
  const cleanEmail = updates.email.trim();
  const cleanNotes = updates.notes.trim();

  await setDoc(
    doc(db, 'users', company.id),
    {
      companyId: company.companyId,
      role: 'admin',
      companyName: cleanName,
      ownerName: cleanOwner,
      email: cleanEmail,
      accountType: updates.accountType,
      notes: cleanNotes,
    },
    { merge: true }
  );

  await setDoc(
    doc(db, 'companies', company.companyId),
    {
      companyName: cleanName,
      ownerName: cleanOwner,
      email: cleanEmail,
      accountType: updates.accountType,
    },
    { merge: true }
  ).catch(() => {});
};

/**
 * Sincroniza correos exportados de Firebase Authentication (`firebase auth:export`)
 * contra los documentos existentes en `users` y `companies` (y opcionalmente crea los faltantes).
 */
export const syncFirebaseAuthUsers = async (
  records: FirebaseAuthImportRecord[],
  existingCompanies: Company[],
  createMissing: boolean,
  removeMissing = false
): Promise<{ updated: number; created: number; deleted: number }> => {
  let updated = 0;
  let created = 0;
  let deleted = 0;
  const existingByCid = new Map(existingCompanies.map((c) => [c.companyId, c]));
  const importedUids = new Set(records.map((r) => String(r.uid || '').trim()).filter(Boolean));

  for (const rec of records) {
    const uid = String(rec.uid || '').trim();
    const email = String(rec.email || '').trim();
    if (!uid || !email) continue;

    const existing = existingByCid.get(uid);
    const isOwner = email.toLowerCase() === SUPER_ADMIN_EMAIL;

    if (existing) {
      await setDoc(
        doc(db, 'users', existing.id),
        {
          companyId: uid,
          role: 'admin',
          email,
          ...(isOwner ? { accountType: 'owner' } : {}),
        },
        { merge: true }
      );
      await setDoc(doc(db, 'companies', uid), { email }, { merge: true }).catch(() => {});
      updated++;
    } else if (createMissing) {
      const defaultName =
        rec.displayName?.trim() || (isOwner ? 'Mi Cuenta · Schopy' : email.split('@')[0] || 'Nueva Cuenta');
      await setDoc(
        doc(db, 'users', uid),
        {
          companyId: uid,
          companyName: defaultName,
          ownerName: rec.displayName?.trim() || '',
          email,
          accountType: isOwner ? 'owner' : 'client',
          role: 'admin',
          name: rec.displayName?.trim() || 'Administrador Principal',
          createdAt: new Date().toISOString(),
          status: 'activa',
          blocked: false,
          blockReason: '',
          isPremium: false,
          premiumFeatures: {},
        },
        { merge: true }
      );
      await setDoc(
        doc(db, 'companies', uid),
        {
          companyName: defaultName,
          email,
          accountType: isOwner ? 'owner' : 'client',
        },
        { merge: true }
      ).catch(() => {});
      created++;
    }
  }

  if (removeMissing && importedUids.size > 0) {
    for (const company of existingCompanies) {
      if (
        !importedUids.has(company.companyId) &&
        company.accountType !== 'owner' &&
        company.email.toLowerCase() !== SUPER_ADMIN_EMAIL
      ) {
        await deleteCompanyAccount(company).catch(() => {});
        deleted++;
      }
    }
  }

  return { updated, created, deleted };
};

export const fetchCompanyUsageStats = async (companyId: string): Promise<{ salesCount: number; inventoryCount: number }> => {
  try {
    const [salesSnap, invSnap] = await Promise.all([
      getDocs(query(collection(db, 'sales'), where('companyId', '==', companyId))),
      getDocs(query(collection(db, 'inventory'), where('companyId', '==', companyId))),
    ]);
    return { salesCount: salesSnap.size, inventoryCount: invSnap.size };
  } catch {
    return { salesCount: 0, inventoryCount: 0 };
  }
};

export const toggleCompanyBlock = async (company: Pick<Company, 'id' | 'companyId'>, block: boolean, reason = '') => {
  await setDoc(
    doc(db, 'users', company.id),
    {
      companyId: company.companyId,
      role: 'admin',
      blocked: block,
      status: block ? 'suspendida' : 'activa',
      blockReason: block ? reason || 'Cuenta bloqueada desde administración.' : '',
    },
    { merge: true }
  );
  // También asegurar users/{companyId} porque el POS escucha doc(db, 'users', companyId)
  if (company.id !== company.companyId) {
    await setDoc(
      doc(db, 'users', company.companyId),
      {
        companyId: company.companyId,
        blocked: block,
        status: block ? 'suspendida' : 'activa',
        blockReason: block ? reason || 'Cuenta bloqueada desde administración.' : '',
      },
      { merge: true }
    ).catch(() => {});
  }
};

export const updateCompanyPremiumFeature = async (
  company: Pick<Company, 'id' | 'companyId'>,
  currentFeatures: Partial<PremiumFeatureMap>,
  feature: PremiumFeatureKey,
  enabled: boolean
) => {
  const updated = { ...currentFeatures, [feature]: enabled };
  const payload = {
    companyId: company.companyId,
    premiumFeatures: updated,
    isPremium: Object.values(updated).some(Boolean),
  };
  await setDoc(doc(db, 'users', company.id), { role: 'admin', ...payload }, { merge: true });
  if (company.id !== company.companyId) {
    await setDoc(doc(db, 'users', company.companyId), payload, { merge: true }).catch(() => {});
  }
};

export const setCompanyAllPremium = async (company: Pick<Company, 'id' | 'companyId'>, enabled: boolean) => {
  const payload = {
    companyId: company.companyId,
    isPremium: enabled,
    premiumFeatures: enabled ? { ...ALL_TRUE_FEATURES } : { ...ALL_FALSE_FEATURES },
  };
  await setDoc(doc(db, 'users', company.id), { role: 'admin', ...payload }, { merge: true });
  if (company.id !== company.companyId) {
    await setDoc(doc(db, 'users', company.companyId), payload, { merge: true }).catch(() => {});
  }
};

export const subscribeGlobalPremiumFeatures = (
  callback: (features: Partial<PremiumFeatureMap>) => void,
  onError?: (err: any) => void
) => {
  return onSnapshot(
    doc(db, 'global_config', 'features'),
    (snap) => {
      callback(snap.exists() ? (snap.data() as Partial<PremiumFeatureMap>) : {});
    },
    (err) => {
      console.error('Error escuchando global_config/features:', err);
      onError?.(err);
    }
  );
};

export const formatFirestoreError = (
  err: any,
  path = 'global_config/features'
): { isPermission: boolean; message: string } => {
  const code = String(err?.code || '').toLowerCase();
  const raw = String(err?.message || '');
  const isPermission =
    code.includes('permission-denied') ||
    raw.toLowerCase().includes('missing or insufficient permissions');
  if (isPermission) {
    return {
      isPermission: true,
      message:
        `Permiso denegado en Firestore para ${path}. Publica las reglas actualizadas de firestore.rules en Firebase Console → Firestore Database → Reglas.`,
    };
  }
  return {
    isPermission: false,
    message: raw || 'Error de conexión con Firestore. Intenta de nuevo.',
  };
};

export const setGlobalPremiumFeature = async (feature: PremiumFeatureKey, enabled: boolean) => {
  await setDoc(doc(db, 'global_config', 'features'), { [feature]: enabled }, { merge: true });
};

export const setGlobalAllPremium = async (enabled: boolean) => {
  await setDoc(
    doc(db, 'global_config', 'features'),
    enabled ? { ...ALL_TRUE_FEATURES } : { ...ALL_FALSE_FEATURES },
    { merge: true }
  );
};

export const subscribeSaasPayments = (callback: (payments: SaasPayment[]) => void) => {
  const q = query(collection(db, 'saas_payments'), orderBy('createdAt', 'desc'), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      const items: SaasPayment[] = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
      callback(items);
    },
    () => callback([])
  );
};

export const recordSaasPayment = async (payment: Omit<SaasPayment, 'id' | 'createdAt'>) => {
  await addDoc(collection(db, 'saas_payments'), {
    ...payment,
    amount: Number(payment.amount) || 0,
    createdAt: new Date().toISOString(),
  });
};

export const deleteSaasPayment = async (id: string) => {
  await deleteDoc(doc(db, 'saas_payments', id));
};

export const subscribeErrorLogs = (callback: (logs: ClientErrorLog[]) => void) => {
  const q = query(collection(db, 'error_logs'), orderBy('createdAt', 'desc'), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const items: ClientErrorLog[] = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
      callback(items);
    },
    () => callback([])
  );
};

export const resolveErrorLog = async (id: string, resolved: boolean) => {
  await setDoc(doc(db, 'error_logs', id), { resolved }, { merge: true });
};

export const deleteErrorLog = async (id: string) => {
  await deleteDoc(doc(db, 'error_logs', id));
};

export const subscribeAdminMessages = (callback: (msgs: AdminMessage[]) => void) => {
  const q = query(collection(db, 'admin_messages'), orderBy('createdAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items: AdminMessage[] = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
      callback(items);
    },
    () => callback([])
  );
};

export const sendAdminMessage = async (msg: Omit<AdminMessage, 'id' | 'createdAt'>) => {
  await addDoc(collection(db, 'admin_messages'), {
    ...msg,
    createdAt: new Date().toISOString(),
  });
};

export const deleteAdminMessage = async (id: string) => {
  await deleteDoc(doc(db, 'admin_messages', id));
};
