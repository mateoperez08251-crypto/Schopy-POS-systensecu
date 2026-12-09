import type jsPDF from 'jspdf';

const STORE_SETTINGS_KEY = 'schopy_store_settings';
const MAX_LOGO_DIMENSION = 320;
const MAX_INPUT_BYTES = 5 * 1024 * 1024; // 5 MB

/** Lee el logo guardado en Configuración Global (localStorage). */
export function getStoredLogoUrl(): string {
  try {
    const raw = localStorage.getItem(STORE_SETTINGS_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    return typeof parsed?.logoUrl === 'string' ? parsed.logoUrl : '';
  } catch {
    return '';
  }
}

/**
 * Convierte y optimiza una imagen seleccionada (PNG, JPG, WEBP, SVG) a un PNG base64 compacto
 * (máx. 320px por lado, conservando proporción y transparencia) apto para tickets térmicos,
 * PDFs, Excel, respaldo automático y sincronización entre PCs en Firestore.
 */
export async function processStoreLogoFile(file: File): Promise<string> {
  if (!file) throw new Error('No se seleccionó ningún archivo.');
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecciona una imagen válida (PNG, JPG, WEBP o SVG).');
  }
  if (file.size > MAX_INPUT_BYTES) {
    throw new Error('La imagen pesa más de 5 MB. Usa un archivo más liviano.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('No se pudo leer la imagen.'));
    reader.onerror = () => reject(new Error('Error leyendo el archivo de imagen.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('No se pudo decodificar la imagen seleccionada.'));
    el.src = rawDataUrl;
  });

  const srcW = img.naturalWidth || img.width || MAX_LOGO_DIMENSION;
  const srcH = img.naturalHeight || img.height || MAX_LOGO_DIMENSION;
  const scale = Math.min(1, MAX_LOGO_DIMENSION / Math.max(srcW, srcH));
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return rawDataUrl;

  ctx.clearRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, targetW, targetH);

  return canvas.toDataURL('image/png');
}

export interface PdfLogoAsset {
  img: HTMLImageElement;
  format: 'PNG' | 'JPEG';
  drawW: number;
  drawH: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Precarga el logo de la tienda (o `/app-icon.png`) y calcula sus dimensiones exactas
 * respetando la proporción para poder dibujarlo síncronamente en cabeceras `didDrawPage` de jsPDF.
 */
export async function loadPdfLogoAsset(
  logoUrl: string | undefined,
  maxW = 18,
  maxH = 18
): Promise<PdfLogoAsset | null> {
  const candidates = [logoUrl, '/app-icon.png'].filter((v): v is string => Boolean(v && v.trim()));

  for (const src of candidates) {
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('load failed'));
        el.src = src;
      });
      const nw = img.naturalWidth || img.width || 1;
      const nh = img.naturalHeight || img.height || 1;
      const ratio = Math.min(maxW / nw, maxH / nh);
      const drawW = Math.max(1, nw * ratio);
      const drawH = Math.max(1, nh * ratio);
      const offsetX = (maxW - drawW) / 2;
      const offsetY = (maxH - drawH) / 2;
      const format: 'PNG' | 'JPEG' = /^data:image\/jpe?g/i.test(src) ? 'JPEG' : 'PNG';
      return { img, format, drawW, drawH, offsetX, offsetY };
    } catch {
      /* intentar siguiente fallback */
    }
  }
  return null;
}

/**
 * Carga el logo de la tienda (o el ícono por defecto `/app-icon.png`) y lo inserta en un PDF
 * respetando su relación de aspecto sin deformarlo.
 */
export async function addPdfHeaderLogo(
  doc: jsPDF,
  logoUrl: string | undefined,
  x: number,
  y: number,
  maxW = 18,
  maxH = 18
): Promise<boolean> {
  const asset = await loadPdfLogoAsset(logoUrl, maxW, maxH);
  if (!asset) return false;
  try {
    doc.addImage(asset.img, asset.format, x + asset.offsetX, y + asset.offsetY, asset.drawW, asset.drawH);
    return true;
  } catch {
    return false;
  }
}
