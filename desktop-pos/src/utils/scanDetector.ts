const MAX_KEY_GAP_MS = 65;
const MIN_CODE_LENGTH = 4;

export interface ScanResult {
  isFirstKey: boolean;
  code: string | null;
}

export type ScannedPayloadKind = 'barcode' | 'qr-text';

/**
 * Clasifica una lectura del escáner:
 * - 'barcode': código 1D compacto sin espacios (EAN, UPC, CODE128, SKU corto).
 * - 'qr-text': QR con nombre/descripción de producto, varias palabras, acentos, URL o campos estructurados.
 */
export function classifyScannedPayload(raw: string): ScannedPayloadKind {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 'barcode';

  // Si tiene espacios o saltos de línea, es texto/nombre de un QR (los códigos 1D comerciales no llevan espacios)
  if (/\s/.test(trimmed)) return 'qr-text';
  // URLs o pares clave:valor / delimitadores típicos de QR
  if (/^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed)) return 'qr-text';
  if (/[:;,|=]/.test(trimmed)) return 'qr-text';
  // Caracteres acentuados o ñ (nombres en español)
  if (/[áéíóúüñÁÉÍÓÚÜÑ]/.test(trimmed)) return 'qr-text';
  // Cadena larga predominantemente alfabética (> 22 caracteres y casi sin dígitos)
  const digitCount = (trimmed.match(/\d/g) || []).length;
  if (trimmed.length > 22 && digitCount < 4) return 'qr-text';

  return 'barcode';
}

/**
 * Extrae un nombre limpio de producto a partir de un código QR de texto.
 */
export function extractProductNameFromQr(raw: string): string {
  const cleaned = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  // Si el QR viene etiquetado tipo "Nombre: Pastilla Freno | Ref: 123", tomar el valor del nombre
  const labeled = /(?:nombre|producto|desc(?:ripci[oó]n)?|name|item)\s*[:=]\s*([^|;]+)/i.exec(cleaned);
  if (labeled && labeled[1]?.trim()) {
    return labeled[1].trim();
  }

  return cleaned;
}

/**
 * Distingue un lector de códigos (1D o QR) de una persona: el lector teclea cada carácter
 * en pocos milisegundos y termina con Enter o Tab.
 */
export const createScanDetector = () => {
  let buffer = '';
  let lastKeyAt = 0;

  return {
    push(key: string, now: number): ScanResult {
      const isFast = lastKeyAt > 0 && now - lastKeyAt <= MAX_KEY_GAP_MS;

      if (key === 'Enter' || key === 'Tab') {
        const code = isFast && buffer.length >= MIN_CODE_LENGTH ? buffer.trim() : null;
        buffer = '';
        lastKeyAt = 0;
        return { isFirstKey: false, code };
      }

      // Shift y similares no son caracteres, pero el lector los usa para las mayúsculas.
      if (key.length !== 1) return { isFirstKey: false, code: null };

      if (!isFast) buffer = '';
      buffer += key;
      lastKeyAt = now;
      return { isFirstKey: buffer.length === 1, code: null };
    },
    reset() {
      buffer = '';
      lastKeyAt = 0;
    },
  };
};
