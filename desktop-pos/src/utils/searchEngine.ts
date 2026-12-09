import Fuse from 'fuse.js';

/**
 * Normaliza un texto eliminando acentos, caracteres especiales y convirtiendo a minúsculas
 */
export function normalizeString(str: string): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Quita tildes (á->a, é->e, etc.)
    .replace(/[^a-z0-9\s]/g, ' ')   // Convierte símbolos a espacios
    .replace(/\s+/g, ' ')           // Colapsa múltiples espacios
    .trim();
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
 * Calcula la distancia de Levenshtein entre dos cadenas para tolerancia a fallos ortográficos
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
      if (a[i - 1] === b[j - 1]) {
        matrix[j][i] = matrix[j - 1][i - 1];
      } else {
        matrix[j][i] = Math.min(
          matrix[j - 1][i - 1] + 1, // sustitución
          matrix[j][i - 1] + 1,     // inserción
          matrix[j - 1][i] + 1      // eliminación
        );
      }
    }
  }

  return matrix[bn][an];
}

/**
 * Determina el máximo de errores (typos) permitidos según la longitud de la palabra
 */
function maxAllowedTypos(length: number): number {
  if (length <= 3) return 0;
  if (length <= 5) return 1;
  return 2;
}

export interface SearchOptions<T> {
  keys: (keyof T | string)[];
  threshold?: number;
}

const CODE_FIELD_SET = new Set(['code', 'sku', 'referenceCode', 'id']);

/**
 * Motor de búsqueda inteligente para POS e Inventario.
 * Reglas clave:
 * 1. Para códigos de barra / SKUs: coincidencia ESTRICTA (exacta o prefijo exacto de código).
 *    Si el código no existe, devuelve [] y JAMÁS devuelve otro producto parecido.
 * 2. Para búsquedas por texto (nombre, categoría, suplidor): insensible a tildes/mayúsculas,
 *    multi-palabra en cualquier orden y tolerancia controlada a errores tipográficos.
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

  const isCodeQuery = isBarcodeLikeQuery(rawQuery);
  const queryTokens = normQuery.split(' ').filter(Boolean);

  // Mapa para puntajes calculados
  const scoredItems: { item: T; score: number }[] = [];
  const matchedItemSet = new Set<T>();

  for (const item of items) {
    let bestScore = 0;

    const textFieldValues: string[] = [];
    let exactCodeMatch = false;
    let codeStartsWith = false;
    let codeContainsStrict = false;

    for (const key of keys) {
      const strKey = String(key);
      const val = item[strKey];
      if (val === undefined || val === null) continue;
      const strVal = String(val).trim();
      if (!strVal) continue;

      if (CODE_FIELD_SET.has(strKey)) {
        const lowerVal = strVal.toLowerCase();
        if (lowerVal === rawLower) {
          exactCodeMatch = true;
        } else if (lowerVal.startsWith(rawLower)) {
          codeStartsWith = true;
        } else if (rawLower.length >= 4 && lowerVal.includes(rawLower)) {
          codeContainsStrict = true;
        }
      } else {
        textFieldValues.push(normalizeString(strVal));
      }
    }

    const combinedText = textFieldValues.join(' ');
    const itemWords = combinedText.split(' ').filter(Boolean);

    // 1. Coincidencia exacta de código (Máxima prioridad en POS para lectores)
    if (exactCodeMatch) {
      bestScore = 2000;
    } else if (codeStartsWith) {
      bestScore = 1500;
    } else if (isCodeQuery) {
      // Para códigos de barras / SKUs: NUNCA usar búsqueda difusa (Levenshtein ni Fuse).
      // Solo aceptar coincidencia literal en el código o aparición literal en el nombre (ej. año "2019").
      if (codeContainsStrict && rawLower.length <= 7) {
        bestScore = 1100;
      } else if (rawLower.length <= 6 && combinedText.includes(normQuery)) {
        bestScore = 900;
      }
    } else if (combinedText.startsWith(normQuery)) {
      // 2. Comienza con la frase exacta
      bestScore = 1200;
    } else if (combinedText.includes(normQuery)) {
      // 3. Contiene la subcadena completa exacta
      bestScore = 1000 - combinedText.indexOf(normQuery) * 2;
    } else {
      // 4. Búsqueda por tokens (palabras individuales) solo sobre campos de texto
      let allTokensMatched = true;
      let tokenScoreSum = 0;

      for (const token of queryTokens) {
        let tokenMatched = false;
        let tokenScore = 0;
        const tokenIsNumeric = /^\d+$/.test(token);

        for (const word of itemWords) {
          if (word === token) {
            tokenMatched = true;
            tokenScore = Math.max(tokenScore, 100);
            break;
          }
          if (word.startsWith(token)) {
            tokenMatched = true;
            tokenScore = Math.max(tokenScore, 80 + (token.length / word.length) * 10);
            continue;
          }
          if (!tokenIsNumeric && word.includes(token)) {
            tokenMatched = true;
            tokenScore = Math.max(tokenScore, 60);
            continue;
          }
          // Tolerancia a typos (Levenshtein) SOLO para palabras alfabéticas (jamás para números/códigos)
          if (!tokenIsNumeric && token.length >= 4 && !/^\d+$/.test(word)) {
            const allowedDist = maxAllowedTypos(token.length);
            const dist = levenshtein(token, word);
            if (dist <= allowedDist) {
              tokenMatched = true;
              tokenScore = Math.max(tokenScore, 50 - dist * 10);
              continue;
            }
            if (word.length >= token.length) {
              const wordPrefix = word.slice(0, token.length);
              const prefixDist = levenshtein(token, wordPrefix);
              if (prefixDist <= allowedDist) {
                tokenMatched = true;
                tokenScore = Math.max(tokenScore, 45 - prefixDist * 10);
                continue;
              }
            }
          }
        }

        if (!tokenMatched) {
          allTokensMatched = false;
          break;
        }

        tokenScoreSum += tokenScore;
      }

      if (allTokensMatched) {
        bestScore = 500 + tokenScoreSum;
      }
    }

    if (bestScore > 0) {
      scoredItems.push({ item, score: bestScore });
      matchedItemSet.add(item);
    }
  }

  // 5. Capa de respaldo con Fuse.js SOLO para búsquedas de texto (NUNCA para códigos de barras)
  if (!isCodeQuery && normQuery.length >= 3) {
    try {
      const textOnlyKeys = keys
        .map((k) => String(k))
        .filter((strK) => !CODE_FIELD_SET.has(strK))
        .map((strK) => ({
          name: strK,
          weight: strK === 'name' ? 0.75 : 0.25,
        }));

      if (textOnlyKeys.length > 0) {
        const fuse = new Fuse(items, {
          keys: textOnlyKeys,
          threshold: 0.32, // Preciso: tolera typos leves en nombres sin traer artículos ajenos
          ignoreLocation: true,
          distance: 80,
          findAllMatches: false,
          minMatchCharLength: 2,
          includeScore: true,
        });

        const fuseResults = fuse.search(normQuery);
        for (const res of fuseResults) {
          if (!matchedItemSet.has(res.item)) {
            const fuseScore = Math.max(10, Math.round((1 - (res.score || 0)) * 400));
            scoredItems.push({ item: res.item, score: fuseScore });
            matchedItemSet.add(res.item);
          }
        }
      }
    } catch {
      // Fuse fallback silencioso
    }
  }

  // Ordenar por puntuación descendente
  scoredItems.sort((a, b) => b.score - a.score);

  return scoredItems.map((s) => s.item);
}
