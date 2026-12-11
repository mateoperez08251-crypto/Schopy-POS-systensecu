import MiniSearch from 'minisearch';

/**
 * Normaliza un texto eliminando acentos/diacríticos, caracteres especiales y convirtiendo a minúsculas.
 */
export function normalizeString(str: string): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Quita tildes y diéresis (á->a, ñ->n, ü->u)
    .replace(/[^a-z0-9\s]/g, ' ') // Convierte símbolos a espacios
    .replace(/\s+/g, ' ') // Colapsa múltiples espacios
    .trim();
}

/**
 * Normalización fonética española suave para tolerar errores comunes de escritura:
 * "aseite" -> "aceite", "vujia" -> "bujia", "pastiya" -> "pastilla", "ierro" -> "hierro", "bateriaa" -> "bateria".
 */
function spanishPhonetic(normText: string): string {
  if (!normText) return '';
  return normText
    .replace(/\bh/g, '') // h muda inicial
    .replace(/ll/g, 'y') // pastilla <-> pastiya
    .replace(/qu(?=[ei])/g, 'k')
    .replace(/c(?=[ei])/g, 's') // aceite <-> aseite
    .replace(/z/g, 's') // abrazadera <-> abrasadera
    .replace(/v/g, 'b') // valvula <-> balbula
    .replace(/k/g, 'c') // karter <-> carter
    .replace(/x/g, 's')
    .replace(/(.)\1+/g, '$1'); // letras duplicadas accidentales (bateriaa -> bateria)
}

/**
 * Determina si una consulta tiene estructura de código de barras / SKU
 * (por ejemplo, una secuencia numérica o alfanumérica compacta con dígitos).
 * En esos casos NO debe usarse coincidencia difusa para no devolver productos equivocados.
 */
export function isBarcodeLikeQuery(rawQuery: string): boolean {
  const q = String(rawQuery || '').trim();
  if (!q || /\s/.test(q)) return false;
  // Código puramente numérico de 4 o más dígitos (EAN-8, EAN-13, UPC, CODE128 numérico, etc.)
  if (/^\d{4,}$/.test(q)) return true;
  // Código/SKU compacto alfanumérico sin espacios con al menos 3 dígitos (ej. SKU-001, OEM-12345, RP-0001)
  if (/^[A-Za-z0-9\-_.]{5,}$/.test(q) && (q.match(/\d/g)?.length ?? 0) >= 3) return true;
  return false;
}

/**
 * Busca coincidencia exacta por código de barras, SKU o código de referencia.
 */
export function findExactBarcodeMatch<T extends Record<string, any>>(
  items: T[],
  rawQuery: string,
  codeKeys: string[] = ['code', 'sku', 'referenceCode']
): T | null {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q || !items || items.length === 0) return null;

  for (const item of items) {
    for (const key of codeKeys) {
      const val = item?.[key];
      if (val !== undefined && val !== null && String(val).trim().toLowerCase() === q) {
        return item;
      }
    }
  }
  return null;
}

/**
 * Distancia Damerau-Levenshtein (cuenta transposiciones adyacentes como "gmoa" -> "goma" como 1 solo error).
 * Usa un buffer plano reutilizable para evitar miles de asignaciones de arreglos durante la búsqueda.
 */
let dlBuffer = new Int32Array(256);

export function levenshtein(a: string, b: string): number {
  const an = a.length;
  const bn = b.length;
  if (an === 0) return bn;
  if (bn === 0) return an;

  const cols = an + 1;
  const needed = (bn + 1) * cols;
  if (dlBuffer.length < needed) {
    dlBuffer = new Int32Array(needed * 2);
  }
  const m = dlBuffer;

  for (let i = 0; i <= an; i++) m[i] = i;
  for (let j = 1; j <= bn; j++) m[j * cols] = j;

  for (let j = 1; j <= bn; j++) {
    const row = j * cols;
    const prevRow = (j - 1) * cols;
    const prevPrevRow = (j - 2) * cols;
    const bj = b.charCodeAt(j - 1);
    const bjPrev = j > 1 ? b.charCodeAt(j - 2) : -1;

    for (let i = 1; i <= an; i++) {
      const ai = a.charCodeAt(i - 1);
      const cost = ai === bj ? 0 : 1;
      let val = m[prevRow + i - 1] + cost;
      const ins = m[row + i - 1] + 1;
      const del = m[prevRow + i] + 1;
      if (ins < val) val = ins;
      if (del < val) val = del;
      if (i > 1 && j > 1 && ai === bjPrev && a.charCodeAt(i - 2) === bj) {
        const trans = m[prevPrevRow + i - 2] + 1;
        if (trans < val) val = trans;
      }
      m[row + i] = val;
    }
  }
  return m[bn * cols + an];
}

export interface SearchOptions<T> {
  keys: (keyof T | string)[];
  threshold?: number;
}

const CODE_FIELD_SET = new Set(['code', 'sku', 'referenceCode', 'id']);
const ES_COLLATOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

interface CachedIndexEntry {
  cacheKey: string;
  primaryField: string;
  textFields: string[];
  codeFields: string[];
  itemsByIndex: any[];
  // Nivel 1 (ligero, ~2 ms para 2,250 artículos): siempre disponible
  codeValuesByIndex: string[][];
  normPrimaryByIndex: string[];
  wordsPrimaryByIndex: string[][];
  normOtherByIndex: string[];
  // Nivel 2 (búsqueda difusa/fonética MiniSearch): construido bajo demanda solo cuando Capa 3 corre
  mini: MiniSearch | null;
  miniPhonetic: MiniSearch | null;
  phoneticWordsByIndex: string[][] | null;
}

// Caché rápido O(1) por referencia de arreglo + anillo de respaldo verificado por identidad de elementos
// para que llamadas como `smartSearch([...inventory], q)` o `.filter(...)` nunca reconstruyan el índice.
const indexCache = new WeakMap<object, Map<string, CachedIndexEntry>>();
const RECENT_INDEX_LIMIT = 6;
const recentIndexEntries: CachedIndexEntry[] = [];

function sameItemReferences(a: any[], b: any[]): boolean {
  const len = a.length;
  if (len !== b.length) return false;
  if (len === 0) return true;
  if (a[0] !== b[0] || a[len - 1] !== b[len - 1]) return false;
  for (let i = 1; i < len - 1; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getOrBuildIndex<T extends Record<string, any>>(
  items: T[],
  textFields: string[],
  codeFields: string[],
  primaryField: string
): CachedIndexEntry {
  const cacheKey = `${primaryField}::${textFields.join('|')}::${codeFields.join('|')}`;
  let perArray = indexCache.get(items);
  if (perArray) {
    const existing = perArray.get(cacheKey);
    if (existing && existing.itemsByIndex.length === items.length) {
      return existing;
    }
  }

  // Respaldo exacto: si el llamador pasó una copia superficial `[...items]` con los mismos objetos, reutilizar el índice
  for (let i = 0; i < recentIndexEntries.length; i++) {
    const candidate = recentIndexEntries[i];
    if (candidate.cacheKey === cacheKey && sameItemReferences(candidate.itemsByIndex, items)) {
      if (!perArray) {
        perArray = new Map<string, CachedIndexEntry>();
        indexCache.set(items, perArray);
      }
      perArray.set(cacheKey, candidate);
      return candidate;
    }
  }

  const safeFields = textFields.length > 0 ? textFields : [primaryField];
  const len = items.length;
  const codeValuesByIndex: string[][] = new Array(len);
  const normPrimaryByIndex: string[] = new Array(len);
  const wordsPrimaryByIndex: string[][] = new Array(len);
  const normOtherByIndex: string[] = new Array(len);

  for (let idx = 0; idx < len; idx++) {
    const item = items[idx];

    const codes: string[] = [];
    for (let c = 0; c < codeFields.length; c++) {
      const val = item?.[codeFields[c]];
      if (val !== undefined && val !== null) {
        const lower = String(val).trim().toLowerCase();
        if (lower) codes.push(lower);
      }
    }
    codeValuesByIndex[idx] = codes;

    const rawPrim = item?.[primaryField];
    const primStr = rawPrim === undefined || rawPrim === null ? '' : String(rawPrim).trim();
    const normPrim = normalizeString(primStr);
    normPrimaryByIndex[idx] = normPrim;
    wordsPrimaryByIndex[idx] = normPrim ? normPrim.split(' ').filter(Boolean) : [];

    let otherJoined = '';
    for (let fIdx = 0; fIdx < safeFields.length; fIdx++) {
      const f = safeFields[fIdx];
      if (f === primaryField) continue;
      const val = item?.[f];
      if (val !== undefined && val !== null) {
        const s = String(val).trim();
        if (s) otherJoined = otherJoined ? `${otherJoined} ${s}` : s;
      }
    }
    normOtherByIndex[idx] = otherJoined ? normalizeString(otherJoined) : '';
  }

  const entry: CachedIndexEntry = {
    cacheKey,
    primaryField,
    textFields: safeFields,
    codeFields,
    itemsByIndex: items,
    codeValuesByIndex,
    normPrimaryByIndex,
    wordsPrimaryByIndex,
    normOtherByIndex,
    mini: null,
    miniPhonetic: null,
    phoneticWordsByIndex: null,
  };

  if (!perArray) {
    perArray = new Map<string, CachedIndexEntry>();
    indexCache.set(items, perArray);
  }
  perArray.set(cacheKey, entry);

  recentIndexEntries.unshift(entry);
  if (recentIndexEntries.length > RECENT_INDEX_LIMIT) {
    recentIndexEntries.pop();
  }

  return entry;
}

/**
 * Construye los índices MiniSearch (normal y fonético) bajo demanda reutilizando textos ya normalizados
 * (cero `normalize('NFD')` repetido -> ~4x más rápido al construir y buscar).
 */
function ensureFuzzyIndex(entry: CachedIndexEntry): {
  mini: MiniSearch;
  miniPhonetic: MiniSearch;
  phoneticWordsByIndex: string[][];
} {
  if (entry.mini && entry.miniPhonetic && entry.phoneticWordsByIndex) {
    return {
      mini: entry.mini,
      miniPhonetic: entry.miniPhonetic,
      phoneticWordsByIndex: entry.phoneticWordsByIndex,
    };
  }

  const len = entry.itemsByIndex.length;

  const mini = new MiniSearch({
    fields: ['__primary', '__other'],
    idField: '__idx',
    tokenize: (text) => (text ? text.split(' ').filter(Boolean) : []),
    processTerm: (term) => term || null,
  });

  const miniPhonetic = new MiniSearch({
    fields: ['__phPrimary', '__phOther'],
    idField: '__idx',
    tokenize: (text) => (text ? spanishPhonetic(text).split(' ').filter(Boolean) : []),
    processTerm: (term) => term || null,
  });

  const phoneticWordsByIndex: string[][] = new Array(len);
  const docs: Record<string, any>[] = new Array(len);
  const phoneticDocs: Record<string, any>[] = new Array(len);

  for (let idx = 0; idx < len; idx++) {
    const primWords = entry.wordsPrimaryByIndex[idx];
    const normPrim = entry.normPrimaryByIndex[idx];
    const normOther = entry.normOtherByIndex[idx];
    phoneticWordsByIndex[idx] = primWords.map(spanishPhonetic);
    docs[idx] = {
      __idx: idx,
      __primary: normPrim,
      __other: normOther,
    };
    phoneticDocs[idx] = {
      __idx: idx,
      __phPrimary: normPrim,
      __phOther: normOther,
    };
  }

  mini.addAll(docs);
  miniPhonetic.addAll(phoneticDocs);

  entry.mini = mini;
  entry.miniPhonetic = miniPhonetic;
  entry.phoneticWordsByIndex = phoneticWordsByIndex;

  return { mini, miniPhonetic, phoneticWordsByIndex };
}

/**
 * Calcula un bono preciso por similitud real palabra-a-palabra (Damerau-Levenshtein + posición inicial)
 * para que "fintro" ponga FILTRO arriba de NITRO y "gmoa" encuentre GOMA primero.
 */
function wordClosenessBonus(
  queryTokens: string[],
  phoneticQueryTokens: string[],
  itemWords: string[],
  itemPhoneticWords?: string[]
): number {
  if (queryTokens.length === 0 || itemWords.length === 0) return 0;
  let total = 0;
  for (let qtIdx = 0; qtIdx < queryTokens.length; qtIdx++) {
    const qt = queryTokens[qtIdx];
    const phQt = phoneticQueryTokens[qtIdx];
    let bestTokenBonus = 0;
    for (let wIdx = 0; wIdx < itemWords.length; wIdx++) {
      const w = itemWords[wIdx];
      const posFactor = wIdx === 0 ? 1.35 : Math.max(0.75, 1.0 - wIdx * 0.06);
      const sameFirst = w[0] === qt[0] ? 450 : 0;

      if (w === qt) {
        bestTokenBonus = Math.max(bestTokenBonus, Math.round((2600 + sameFirst) * posFactor));
        break;
      }
      if (w.startsWith(qt)) {
        bestTokenBonus = Math.max(bestTokenBonus, Math.round((2100 + sameFirst) * posFactor));
        continue;
      }
      const phW = itemPhoneticWords ? itemPhoneticWords[wIdx] : spanishPhonetic(w);
      if (phW === phQt || (phQt.length >= 3 && phW.startsWith(phQt))) {
        bestTokenBonus = Math.max(bestTokenBonus, Math.round((2200 + sameFirst) * posFactor));
        continue;
      }
      if (qt.length >= 3 && Math.abs(w.length - qt.length) <= 2) {
        const d = levenshtein(qt, w);
        if (d === 1) {
          bestTokenBonus = Math.max(bestTokenBonus, Math.round((1650 + sameFirst) * posFactor));
        } else if (d === 2 && qt.length >= 5) {
          bestTokenBonus = Math.max(bestTokenBonus, Math.round((700 + sameFirst * 0.5) * posFactor));
        }
      }
    }
    total += bestTokenBonus;
  }
  return total;
}

function sortAndCollect<T>(
  scores: Map<number, number>,
  normPrimaryByIndex: string[],
  items: T[]
): T[] {
  return [...scores.entries()]
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return ES_COLLATOR.compare(normPrimaryByIndex[a[0]], normPrimaryByIndex[b[0]]);
    })
    .map(([idx]) => items[idx]);
}

/**
 * Motor de búsqueda inteligente con MiniSearch + Damerau-Levenshtein + capa fonética española.
 *
 * Reglas de relevancia:
 * 1. Códigos de barra / SKUs: coincidencia ESTRICTA (si no está registrado devuelve [], jamás otro producto).
 * 2. Al escribir 1 sola letra (ej. "e"): devuelve primero lo que COMIENZA con esa letra ("EJE", "ESPEJO"),
 *    seguido de palabras que comienzan con esa letra ("Filtro Especial"), nunca todo el abecedario.
 * 3. Al escribir palabras o frases (incluso con errores tipográficos como "espjo", "aseite", "fintro",
 *    "gmoa", "bateriaa", "ciguenal"): prioriza coincidencia exacta/prefijo/fonética/1-error y ordena lo más parecido arriba.
 */
export function smartSearch<T extends Record<string, any>>(
  items: T[],
  query: string,
  keys: (keyof T | string)[] = ['name', 'code', 'category', 'referenceCode']
): T[] {
  if (!items || items.length === 0) return [];
  if (!query || query.trim() === '') return items;

  const rawQuery = query.trim();
  const rawLower = rawQuery.toLowerCase();
  const normQuery = normalizeString(rawQuery);
  if (!normQuery) return [];

  const strKeys = keys.map((k) => String(k));
  const codeFields = strKeys.filter((k) => CODE_FIELD_SET.has(k));
  const textFields = strKeys.filter((k) => !CODE_FIELD_SET.has(k));
  const primaryField = textFields.includes('name') ? 'name' : textFields[0] || strKeys[0] || 'name';

  const isCodeQuery = isBarcodeLikeQuery(rawQuery);
  const hasDigit = /\d/.test(rawLower);
  const index = getOrBuildIndex(items, textFields, codeFields, primaryField);
  const scores = new Map<number, number>();

  const bump = (idx: number, score: number) => {
    const prev = scores.get(idx) || 0;
    if (score > prev) scores.set(idx, score);
  };

  // ---------------------------------------------------------------------------
  // CAPA 1: Coincidencia de códigos (exacta / prefijo) y consultas tipo código de barra
  // ---------------------------------------------------------------------------
  if (codeFields.length > 0 || isCodeQuery) {
    const codeValuesByIndex = index.codeValuesByIndex;
    for (let idx = 0; idx < items.length; idx++) {
      const codes = codeValuesByIndex[idx];
      let exactCode = false;
      let prefixCode = false;
      let containsCode = false;

      for (let c = 0; c < codes.length; c++) {
        const lower = codes[c];
        if (lower === rawLower) {
          exactCode = true;
          break;
        } else if (lower.startsWith(rawLower)) {
          prefixCode = true;
        } else if (rawLower.length >= 4 && lower.includes(rawLower)) {
          containsCode = true;
        }
      }

      if (exactCode) {
        bump(idx, 25000);
      } else if (prefixCode) {
        // Si la consulta tiene dígitos o formato de código (ej. "GNE09", "7501"), el prefijo de código manda.
        // Si el usuario escribe solo letras (ej. "g", "gr"), el nombre del producto SIEMPRE va primero:
        // con 1 sola letra ignoramos prefijos de SKU (evita que "BALANCIN" con código "GNE0985" salga arriba al buscar "g").
        if (isCodeQuery || hasDigit) {
          bump(idx, 19000);
        } else if (rawLower.length >= 2) {
          bump(idx, 11000);
        }
      } else if (isCodeQuery) {
        if (containsCode && rawLower.length <= 7) {
          bump(idx, 14000);
        } else if (rawLower.length <= 6) {
          const normPrim = index.normPrimaryByIndex[idx];
          const normOther = index.normOtherByIndex[idx];
          if (normPrim.includes(normQuery)) {
            bump(idx, 11000);
          } else if (normOther.includes(normQuery)) {
            bump(idx, 9000);
          }
        }
      }
    }
  }

  // Para códigos de barra / SKUs: NUNCA usar coincidencia difusa
  if (isCodeQuery) {
    return sortAndCollect(scores, index.normPrimaryByIndex, items);
  }

  // ---------------------------------------------------------------------------
  // CAPA 2: Prioridad exacta / prefijo / multi-palabra literal en el nombre principal
  // ---------------------------------------------------------------------------
  const isSingleChar = normQuery.length === 1;
  const queryTokens = normQuery.split(' ').filter(Boolean);

  for (let idx = 0; idx < items.length; idx++) {
    const normPrim = index.normPrimaryByIndex[idx];
    const words = index.wordsPrimaryByIndex[idx];

    if (normPrim === normQuery) {
      bump(idx, 22000);
      continue;
    }

    if (normPrim.startsWith(normQuery)) {
      // Con 1 sola letra (ej. "g") todos los nombres que inician con "G" empatan en 16000 y se ordenan A-Z limpiamente.
      // Con 2+ caracteres (ej. "gom") se favorece el nombre más cercano/corto arriba.
      const closeness = isSingleChar
        ? 0
        : Math.min(400, Math.round((normQuery.length / Math.max(1, normPrim.length)) * 400));
      bump(idx, 16000 + closeness);
      continue;
    }

    // Alguna palabra del nombre empieza con la consulta completa
    let wordPrefixPos = -1;
    for (let w = 0; w < words.length; w++) {
      if (words[w].startsWith(normQuery)) {
        wordPrefixPos = w;
        break;
      }
    }
    if (wordPrefixPos >= 0) {
      bump(idx, 12500 - Math.min(600, wordPrefixPos * 70));
      continue;
    }

    // Multi-palabra literal en cualquier orden (ej. "cg200 botella" -> #1 "BOTELLA CG200 GRIS GATO")
    if (queryTokens.length > 1) {
      let allMatched = true;
      let exactCount = 0;
      let firstWordHit = false;
      for (const qt of queryTokens) {
        let hitExact = false;
        let hitPrefix = false;
        for (let w = 0; w < words.length; w++) {
          if (words[w] === qt) {
            hitExact = true;
            if (w === 0) firstWordHit = true;
            break;
          }
          if (words[w].startsWith(qt)) {
            hitPrefix = true;
            if (w === 0) firstWordHit = true;
          }
        }
        if (hitExact) exactCount += 1;
        else if (!hitPrefix) {
          allMatched = false;
          break;
        }
      }
      if (allMatched) {
        bump(idx, 13000 + exactCount * 500 + (firstWordHit ? 400 : 0));
        continue;
      }
    }

    if (!isSingleChar) {
      const pos = normPrim.indexOf(normQuery);
      if (pos >= 0) {
        bump(idx, 9000 - Math.min(500, pos * 10));
      } else {
        const normOther = index.normOtherByIndex[idx];
        if (normOther) {
          if (normOther.startsWith(normQuery)) bump(idx, 5200);
          else if (normOther.includes(normQuery)) bump(idx, 4400);
        }
      }
    }
  }

  // Si es 1 sola letra y ya hay resultados que comienzan con esa letra (en nombre o palabra),
  // devolver esos resultados ordenados por prioridad sin mezclar el resto del abecedario.
  if (isSingleChar && scores.size > 0) {
    return sortAndCollect(scores, index.normPrimaryByIndex, items);
  }

  // Si ya hay suficientes coincidencias literales fuertes (exacta / prefijo / palabra / multi-palabra),
  // responder al instante (~1-2 ms) sin invocar el motor difuso/fonético (reservado para errores o pocas coincidencias).
  let strongLiteralHits = 0;
  for (const sc of scores.values()) {
    if (sc >= 12000) {
      strongLiteralHits += 1;
      if (strongLiteralHits >= 8) break;
    }
  }
  if (strongLiteralHits >= 8 || (normQuery.length === 2 && scores.size >= 5)) {
    return sortAndCollect(scores, index.normPrimaryByIndex, items);
  }

  // ---------------------------------------------------------------------------
  // CAPA 3: Motor inteligente MiniSearch (fonético exacto + prefijo + fuzzy Levenshtein + BM25)
  // ---------------------------------------------------------------------------
  const { mini, miniPhonetic, phoneticWordsByIndex } = ensureFuzzyIndex(index);
  const phoneticQueryTokens = queryTokens.map(spanishPhonetic);
  const boost = { __primary: 6, __other: 1.6 };

  const fuzzyRule = (term: string) => {
    if (term.length <= 2) return false;
    if (term.length <= 4) return 0.28;
    return 0.35;
  };

  try {
    // Pasada A: Capa fonética EXACTA/PREFIJO (ej. "aseite" -> "ACEITE", "bateriaa" -> "BATERIA", "pastiya" -> "PASTILLA")
    const phQuery = spanishPhonetic(normQuery);
    if (phQuery.length >= 2) {
      const phExact = miniPhonetic.search(normQuery, {
        boost: { __phPrimary: 6, __phOther: 1.5 },
        prefix: true,
        fuzzy: false,
        combineWith: 'AND',
      });
      for (const hit of phExact) {
        const idx = Number(hit.id);
        const bonus = wordClosenessBonus(
          queryTokens,
          phoneticQueryTokens,
          index.wordsPrimaryByIndex[idx],
          phoneticWordsByIndex[idx]
        );
        bump(idx, 9500 + bonus + Math.min(800, hit.score * 30));
      }
    }

    // Pasada B: MiniSearch difuso (AND) ponderado con bono Damerau-Levenshtein y letra inicial
    const strictFuzzy = mini.search(normQuery, {
      boost,
      prefix: true,
      fuzzy: fuzzyRule,
      combineWith: 'AND',
    });
    for (const hit of strictFuzzy) {
      const idx = Number(hit.id);
      const bonus = wordClosenessBonus(
        queryTokens,
        phoneticQueryTokens,
        index.wordsPrimaryByIndex[idx],
        phoneticWordsByIndex[idx]
      );
      bump(idx, 4200 + bonus + Math.min(900, hit.score * 25));
    }

    // Pasada C: Transposiciones adyacentes cortas (ej. "gmoa" -> "GOMA", "fintro" -> "FILTRO", "espjo" -> "ESPEJO")
    // Damerau-Levenshtein cuenta intercambios de 2 letras contiguas como distancia 1.
    if (queryTokens.length === 1 && normQuery.length >= 3 && normQuery.length <= 9) {
      const qt = normQuery;
      const q0 = qt.charCodeAt(0);
      const q1 = qt.charCodeAt(1);
      const qLen = qt.length;
      for (let idx = 0; idx < items.length; idx++) {
        if ((scores.get(idx) || 0) >= 9500) continue;
        const words = index.wordsPrimaryByIndex[idx];
        for (let w = 0; w < words.length; w++) {
          const word = words[w];
          if (Math.abs(word.length - qLen) > 1) continue;
          // Filtro rápido: si dist === 1, alguna de las primeras 2 letras debe coincidir
          const w0 = word.charCodeAt(0);
          if (w0 !== q0 && w0 !== q1 && (word.length < 2 || word.charCodeAt(1) !== q0)) continue;
          const dist = levenshtein(qt, word);
          if (dist === 1) {
            const firstPosBonus = w === 0 ? 1200 : 0;
            const sameInitialBonus = w0 === q0 ? 700 : 0;
            bump(idx, 7200 + firstPosBonus + sameInitialBonus);
            break;
          }
        }
      }
    }

    // Pasada D: Capa fonética difusa si todavía hay pocos resultados
    if (phQuery.length >= 4 && scores.size < 10) {
      const phFuzzy = miniPhonetic.search(normQuery, {
        boost: { __phPrimary: 5, __phOther: 1.5 },
        prefix: true,
        fuzzy: 0.28,
        combineWith: 'AND',
      });
      for (const hit of phFuzzy.slice(0, 30)) {
        const idx = Number(hit.id);
        const bonus = wordClosenessBonus(
          queryTokens,
          phoneticQueryTokens,
          index.wordsPrimaryByIndex[idx],
          phoneticWordsByIndex[idx]
        );
        bump(idx, 3000 + bonus + Math.min(600, hit.score * 20));
      }
    }

    // Pasada E: Multi-palabra con respaldo OR si AND devolvió pocos resultados
    if (queryTokens.length > 1 && scores.size < 8) {
      const orHits = mini.search(normQuery, {
        boost,
        prefix: true,
        fuzzy: fuzzyRule,
        combineWith: 'OR',
      });
      for (const hit of orHits.slice(0, 30)) {
        const idx = Number(hit.id);
        const bonus = wordClosenessBonus(
          queryTokens,
          phoneticQueryTokens,
          index.wordsPrimaryByIndex[idx],
          phoneticWordsByIndex[idx]
        );
        bump(idx, 1500 + bonus * 0.5 + Math.min(700, hit.score * 20));
      }
    }

    // Pasada F: Respaldo ultra-tolerante si todavía no hubo ningún resultado (typos severos de 4+ letras)
    if (scores.size === 0 && normQuery.length >= 4) {
      const looseHits = mini.search(normQuery, {
        boost,
        prefix: true,
        fuzzy: 0.45,
        combineWith: 'OR',
      });
      for (const hit of looseHits.slice(0, 25)) {
        const idx = Number(hit.id);
        bump(idx, 800 + Math.min(600, hit.score * 25));
      }
    }
  } catch {
    // Fallback silencioso
  }

  // Ordenar estrictamente por relevancia descendente (y A-Z solo como desempate dentro del mismo puntaje)
  return sortAndCollect(scores, index.normPrimaryByIndex, items);
}
