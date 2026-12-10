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
 */
export function levenshtein(a: string, b: string): number {
  const an = a.length;
  const bn = b.length;
  if (an === 0) return bn;
  if (bn === 0) return an;

  const matrix = Array.from({ length: bn + 1 }, () => new Array(an + 1).fill(0));
  for (let i = 0; i <= an; i++) matrix[0][i] = i;
  for (let j = 0; j <= bn; j++) matrix[j][0] = j;

  for (let j = 1; j <= bn; j++) {
    for (let i = 1; i <= an; i++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        matrix[j - 1][i - 1] + cost,
        matrix[j][i - 1] + 1,
        matrix[j - 1][i] + 1
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, matrix[j - 2][i - 2] + 1);
      }
      matrix[j][i] = val;
    }
  }
  return matrix[bn][an];
}

export interface SearchOptions<T> {
  keys: (keyof T | string)[];
  threshold?: number;
}

const CODE_FIELD_SET = new Set(['code', 'sku', 'referenceCode', 'id']);

interface CachedIndexEntry {
  mini: MiniSearch;
  miniPhonetic: MiniSearch;
  primaryField: string;
  itemsByIndex: any[];
  normPrimaryByIndex: string[];
  wordsPrimaryByIndex: string[][];
  phoneticWordsByIndex: string[][];
  normOtherByIndex: string[];
}

// Caché por referencia de arreglo y conjunto de campos: búsqueda instantánea incluso con miles de artículos.
const indexCache = new WeakMap<object, Map<string, CachedIndexEntry>>();

function getOrBuildIndex<T extends Record<string, any>>(
  items: T[],
  textFields: string[],
  primaryField: string
): CachedIndexEntry {
  const cacheKey = `${primaryField}::${textFields.join('|')}`;
  let perArray = indexCache.get(items);
  if (!perArray) {
    perArray = new Map<string, CachedIndexEntry>();
    indexCache.set(items, perArray);
  }

  const existing = perArray.get(cacheKey);
  if (existing && existing.itemsByIndex.length === items.length) {
    return existing;
  }

  const safeFields = textFields.length > 0 ? textFields : [primaryField];

  const mini = new MiniSearch({
    fields: safeFields,
    idField: '__idx',
    tokenize: (text) => normalizeString(text).split(' ').filter(Boolean),
    processTerm: (term) => term || null,
  });

  const miniPhonetic = new MiniSearch({
    fields: ['__phPrimary', '__phOther'],
    idField: '__idx',
    tokenize: (text) => spanishPhonetic(normalizeString(text)).split(' ').filter(Boolean),
    processTerm: (term) => term || null,
  });

  const normPrimaryByIndex: string[] = new Array(items.length);
  const wordsPrimaryByIndex: string[][] = new Array(items.length);
  const phoneticWordsByIndex: string[][] = new Array(items.length);
  const normOtherByIndex: string[] = new Array(items.length);

  const docs: Record<string, any>[] = new Array(items.length);
  const phoneticDocs: Record<string, any>[] = new Array(items.length);

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const doc: Record<string, any> = { __idx: idx };
    const otherParts: string[] = [];

    for (const f of safeFields) {
      const val = item?.[f];
      const strVal = val === undefined || val === null ? '' : String(val).trim();
      doc[f] = strVal;
      if (f !== primaryField && strVal) {
        otherParts.push(strVal);
      }
    }

    const normPrim = normalizeString(doc[primaryField] || '');
    const normOther = normalizeString(otherParts.join(' '));
    const primWords = normPrim ? normPrim.split(' ').filter(Boolean) : [];
    normPrimaryByIndex[idx] = normPrim;
    wordsPrimaryByIndex[idx] = primWords;
    phoneticWordsByIndex[idx] = primWords.map(spanishPhonetic);
    normOtherByIndex[idx] = normOther;

    docs[idx] = doc;
    phoneticDocs[idx] = {
      __idx: idx,
      __phPrimary: doc[primaryField] || '',
      __phOther: otherParts.join(' '),
    };
  }

  mini.addAll(docs);
  miniPhonetic.addAll(phoneticDocs);

  const entry: CachedIndexEntry = {
    mini,
    miniPhonetic,
    primaryField,
    itemsByIndex: items,
    normPrimaryByIndex,
    wordsPrimaryByIndex,
    phoneticWordsByIndex,
    normOtherByIndex,
  };
  perArray.set(cacheKey, entry);
  return entry;
}

/**
 * Calcula un bono preciso por similitud real palabra-a-palabra (Damerau-Levenshtein + posición inicial)
 * para que "fintro" ponga FILTRO arriba de NITRO y "gmoa" encuentre GOMA primero.
 */
function wordClosenessBonus(queryTokens: string[], itemWords: string[]): number {
  if (queryTokens.length === 0 || itemWords.length === 0) return 0;
  let total = 0;
  for (let qtIdx = 0; qtIdx < queryTokens.length; qtIdx++) {
    const qt = queryTokens[qtIdx];
    const phQt = spanishPhonetic(qt);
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
      if (spanishPhonetic(w) === phQt || (phQt.length >= 3 && spanishPhonetic(w).startsWith(phQt))) {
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
  const index = getOrBuildIndex(items, textFields, primaryField);
  const scores = new Map<number, number>();

  const bump = (idx: number, score: number) => {
    const prev = scores.get(idx) || 0;
    if (score > prev) scores.set(idx, score);
  };

  // ---------------------------------------------------------------------------
  // CAPA 1: Coincidencia de códigos (exacta / prefijo) y consultas tipo código de barra
  // ---------------------------------------------------------------------------
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    let exactCode = false;
    let prefixCode = false;
    let containsCode = false;

    for (const cf of codeFields) {
      const val = item?.[cf];
      if (val === undefined || val === null) continue;
      const lower = String(val).trim().toLowerCase();
      if (!lower) continue;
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
      bump(idx, 19000);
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

  // Para códigos de barra / SKUs: NUNCA usar coincidencia difusa
  if (isCodeQuery) {
    return [...scores.entries()]
      .sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return index.normPrimaryByIndex[a[0]].localeCompare(index.normPrimaryByIndex[b[0]], 'es', { numeric: true });
      })
      .map(([idx]) => items[idx]);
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
      // Ej. "e" -> "EJE...", "ESPEJO..." SIEMPRE primero; "es" -> "ESPEJOS..." primero
      const closeness = Math.min(400, Math.round((normQuery.length / Math.max(1, normPrim.length)) * 400));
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
    return [...scores.entries()]
      .sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return index.normPrimaryByIndex[a[0]].localeCompare(index.normPrimaryByIndex[b[0]], 'es', { numeric: true });
      })
      .map(([idx]) => items[idx]);
  }

  // ---------------------------------------------------------------------------
  // CAPA 3: Motor inteligente MiniSearch (fonético exacto + prefijo + fuzzy Levenshtein + BM25)
  // ---------------------------------------------------------------------------
  const boost: Record<string, number> = {};
  for (const f of textFields) {
    if (f === primaryField) boost[f] = 6;
    else if (f === 'brand' || f === 'vehicleCompatibility') boost[f] = 2;
    else if (f === 'category' || f === 'supplier') boost[f] = 1.4;
    else boost[f] = 1.2;
  }

  const fuzzyRule = (term: string) => {
    if (term.length <= 2) return false;
    if (term.length <= 4) return 0.28;
    return 0.35;
  };

  try {
    // Pasada A: Capa fonética EXACTA/PREFIJO (ej. "aseite" -> "ACEITE", "bateriaa" -> "BATERIA", "pastiya" -> "PASTILLA")
    const phQuery = spanishPhonetic(normQuery);
    if (phQuery.length >= 2) {
      const phExact = index.miniPhonetic.search(phQuery, {
        boost: { __phPrimary: 6, __phOther: 1.5 },
        prefix: true,
        fuzzy: false,
        combineWith: 'AND',
      });
      for (const hit of phExact) {
        const idx = Number(hit.id);
        const bonus = wordClosenessBonus(queryTokens, index.wordsPrimaryByIndex[idx]);
        bump(idx, 9500 + bonus + Math.min(800, hit.score * 30));
      }
    }

    // Pasada B: MiniSearch difuso (AND) ponderado con bono Damerau-Levenshtein y letra inicial
    const strictFuzzy = index.mini.search(normQuery, {
      boost,
      prefix: true,
      fuzzy: fuzzyRule,
      combineWith: 'AND',
    });
    for (const hit of strictFuzzy) {
      const idx = Number(hit.id);
      const bonus = wordClosenessBonus(queryTokens, index.wordsPrimaryByIndex[idx]);
      bump(idx, 4200 + bonus + Math.min(900, hit.score * 25));
    }

    // Pasada C: Transposiciones adyacentes cortas (ej. "gmoa" -> "GOMA", "fintro" -> "FILTRO", "espjo" -> "ESPEJO")
    // Damerau-Levenshtein cuenta intercambios de 2 letras contiguas como distancia 1.
    if (queryTokens.length === 1 && normQuery.length >= 3 && normQuery.length <= 9) {
      const qt = normQuery;
      for (let idx = 0; idx < items.length; idx++) {
        const words = index.wordsPrimaryByIndex[idx];
        for (let w = 0; w < words.length; w++) {
          const word = words[w];
          if (Math.abs(word.length - qt.length) > 1) continue;
          const dist = levenshtein(qt, word);
          if (dist === 1) {
            const firstPosBonus = w === 0 ? 1200 : 0;
            const sameInitialBonus = word[0] === qt[0] ? 700 : 0;
            bump(idx, 7200 + firstPosBonus + sameInitialBonus);
            break;
          }
        }
      }
    }

    // Pasada D: Capa fonética difusa si todavía hay pocos resultados
    if (phQuery.length >= 4 && scores.size < 10) {
      const phFuzzy = index.miniPhonetic.search(phQuery, {
        boost: { __phPrimary: 5, __phOther: 1.5 },
        prefix: true,
        fuzzy: 0.28,
        combineWith: 'AND',
      });
      for (const hit of phFuzzy.slice(0, 30)) {
        const idx = Number(hit.id);
        const bonus = wordClosenessBonus(queryTokens, index.wordsPrimaryByIndex[idx]);
        bump(idx, 3000 + bonus + Math.min(600, hit.score * 20));
      }
    }

    // Pasada E: Multi-palabra con respaldo OR si AND devolvió pocos resultados
    if (queryTokens.length > 1 && scores.size < 8) {
      const orHits = index.mini.search(normQuery, {
        boost,
        prefix: true,
        fuzzy: fuzzyRule,
        combineWith: 'OR',
      });
      for (const hit of orHits.slice(0, 30)) {
        const idx = Number(hit.id);
        const bonus = wordClosenessBonus(queryTokens, index.wordsPrimaryByIndex[idx]);
        bump(idx, 1500 + bonus * 0.5 + Math.min(700, hit.score * 20));
      }
    }

    // Pasada F: Respaldo ultra-tolerante si todavía no hubo ningún resultado (typos severos de 4+ letras)
    if (scores.size === 0 && normQuery.length >= 4) {
      const looseHits = index.mini.search(normQuery, {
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
  return [...scores.entries()]
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return index.normPrimaryByIndex[a[0]].localeCompare(index.normPrimaryByIndex[b[0]], 'es', { numeric: true });
    })
    .map(([idx]) => items[idx]);
}
