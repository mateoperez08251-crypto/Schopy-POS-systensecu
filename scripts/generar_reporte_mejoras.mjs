import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = 'd:/Schopy(POS)systensecu';
const OUT_DIR = path.join(ROOT, 'docs');
const OUT_PDF = path.join(OUT_DIR, 'Schopy_POS_Reporte_Actualizacion_v2.0.pdf');
const TMP_HTML = path.join(OUT_DIR, '.reporte_render.html');

const posSvg = fs.readFileSync(path.join(ROOT, 'desktop-pos/public/favicon.svg'), 'utf8');
const ctrlSvg = fs.readFileSync(path.join(ROOT, 'super-admin-web/public/favicon.svg'), 'utf8');
const posLogoData = 'data:image/svg+xml;base64,' + Buffer.from(posSvg).toString('base64');
const ctrlLogoData = 'data:image/svg+xml;base64,' + Buffer.from(ctrlSvg).toString('base64');

const today = new Date().toLocaleDateString('es-DO', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});

const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<title>Schopy POS · Reporte Ejecutivo de Mejoras v2.0</title>
<style>
  @page {
    size: A4;
    margin: 14mm 14mm 16mm 14mm;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif;
    color: #0F172A;
    background: #FFFFFF;
    line-height: 1.48;
    font-size: 10pt;
  }

  /* Portada / Cabecera Ejecutiva */
  .hero {
    background: linear-gradient(135deg, #090C10 0%, #111827 65%, #0B2530 100%);
    color: #F8FAFC;
    border-radius: 14px;
    padding: 24px 28px;
    margin-bottom: 18px;
    border: 1px solid #1E293B;
    position: relative;
    overflow: hidden;
  }
  .hero-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 16px;
  }
  .brand-pair {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .brand-pair img {
    width: 44px;
    height: 44px;
    border-radius: 10px;
    border: 1px solid rgba(255,255,255,0.12);
  }
  .brand-text .kicker {
    font-family: Consolas, 'Courier New', monospace;
    font-size: 7.8pt;
    letter-spacing: 0.12em;
    color: #22D3EE;
    text-transform: uppercase;
    font-weight: 700;
  }
  .brand-text h1 {
    font-size: 18pt;
    font-weight: 800;
    letter-spacing: -0.02em;
    margin-top: 2px;
  }
  .version-pill {
    background: rgba(16, 185, 129, 0.16);
    border: 1px solid rgba(16, 185, 129, 0.45);
    color: #34D399;
    font-family: Consolas, monospace;
    font-size: 8.5pt;
    font-weight: 700;
    padding: 5px 11px;
    border-radius: 6px;
  }
  .hero-sub {
    font-size: 9.5pt;
    color: #CBD5E1;
    max-width: 92%;
  }
  .hero-meta {
    display: flex;
    gap: 20px;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid rgba(255,255,255,0.1);
    font-size: 8.2pt;
    color: #94A3B8;
    font-family: Consolas, monospace;
  }
  .hero-meta strong { color: #F8FAFC; }

  /* KPI Strip */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
    margin-bottom: 18px;
  }
  .kpi {
    background: #F8FAFC;
    border: 1px solid #E2E8F0;
    border-top: 3px solid #06B6D4;
    border-radius: 8px;
    padding: 10px 12px;
  }
  .kpi.emerald { border-top-color: #10B981; }
  .kpi.indigo { border-top-color: #6366F1; }
  .kpi.amber { border-top-color: #F59E0B; }
  .kpi .label {
    font-size: 7.3pt;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #64748B;
  }
  .kpi .val {
    font-size: 13.5pt;
    font-weight: 800;
    color: #0F172A;
    margin-top: 2px;
  }
  .kpi .hint {
    font-size: 7.5pt;
    color: #64748B;
    margin-top: 1px;
  }

  /* Secciones */
  .section {
    margin-bottom: 16px;
    page-break-inside: avoid;
  }
  .section-head {
    display: flex;
    align-items: center;
    gap: 8px;
    border-bottom: 2px solid #0F172A;
    padding-bottom: 5px;
    margin-bottom: 10px;
  }
  .section-num {
    background: #0F172A;
    color: #22D3EE;
    font-family: Consolas, monospace;
    font-size: 8pt;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 4px;
  }
  .section-head h2 {
    font-size: 11.5pt;
    font-weight: 800;
    color: #0F172A;
    letter-spacing: -0.01em;
  }

  .card-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .feat-card {
    background: #FFFFFF;
    border: 1px solid #E2E8F0;
    border-radius: 8px;
    padding: 11px 13px;
  }
  .feat-card h3 {
    font-size: 9.5pt;
    font-weight: 700;
    color: #0F172A;
    margin-bottom: 5px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .tag {
    font-family: Consolas, monospace;
    font-size: 6.8pt;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
    background: #ECFEFF;
    color: #0E7490;
    border: 1px solid #A5F3FC;
  }
  .tag.pos { background: #ECFDF5; color: #047857; border-color: #A7F3D0; }
  .tag.fix { background: #FEF3C7; color: #B45309; border-color: #FDE68A; }

  ul.clean {
    list-style: none;
    padding-left: 0;
  }
  ul.clean li {
    position: relative;
    padding-left: 13px;
    margin-bottom: 4px;
    font-size: 8.6pt;
    color: #334155;
  }
  ul.clean li::before {
    content: "▸";
    position: absolute;
    left: 0;
    color: #06B6D4;
    font-weight: 700;
  }
  ul.clean li strong { color: #0F172A; }

  /* Tabla Técnica */
  table.matrix {
    width: 100%;
    border-collapse: collapse;
    font-size: 8.4pt;
    border: 1px solid #E2E8F0;
    border-radius: 8px;
    overflow: hidden;
  }
  table.matrix th {
    background: #0F172A;
    color: #F8FAFC;
    font-family: Consolas, monospace;
    font-size: 7.4pt;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 8px 10px;
    text-align: left;
  }
  table.matrix td {
    padding: 7px 10px;
    border-bottom: 1px solid #E2E8F0;
    color: #334155;
    vertical-align: top;
  }
  table.matrix tr:nth-child(even) td { background: #F8FAFC; }
  .ok-pill {
    display: inline-block;
    background: #DCFCE7;
    color: #15803D;
    font-family: Consolas, monospace;
    font-size: 7pt;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
  }

  .callout {
    background: #F0FDF4;
    border: 1px solid #86EFAC;
    border-left: 4px solid #10B981;
    border-radius: 6px;
    padding: 10px 14px;
    font-size: 8.5pt;
    color: #14532D;
    margin-top: 10px;
  }
  .callout strong { color: #052E16; }

  .footer {
    margin-top: 16px;
    padding-top: 10px;
    border-top: 1px solid #CBD5E1;
    display: flex;
    justify-content: space-between;
    font-size: 7.6pt;
    color: #64748B;
    font-family: Consolas, monospace;
  }
</style>
</head>
<body>
  <div class="hero">
    <div class="hero-top">
      <div class="brand-pair">
        <img src="${posLogoData}" alt="Schopy POS" />
        <img src="${ctrlLogoData}" alt="Schopy Control" />
        <div class="brand-text">
          <div class="kicker">SCHOPY SUITE // INFORME EJECUTIVO DE ACTUALIZACIÓN</div>
          <h1>Schopy POS 2.0 · Registro de Mejoras</h1>
        </div>
      </div>
      <div class="version-pill">RELEASE v2.0.0 · VERSIÓN MAYOR</div>
    </div>
    <p class="hero-sub">
      Nueva versión mayor de <strong>Schopy POS (Escritorio Windows)</strong> y del <strong>Panel Maestro Schopy Control</strong>:
      Servicio Técnico para tiendas de celulares, Punto de Venta rediseñado, Excel ejecutivo, tres idiomas, estilos y tema navideño controlados desde el Panel, y cambio de tipo de negocio protegido con Firebase.
    </p>
    <div class="hero-meta">
      <div>FECHA: <strong>${today}</strong></div>
      <div>SISTEMAS: <strong>desktop-pos 2.0.0 + super-admin-web</strong></div>
      <div>ESTADO BUILD: <strong>COMPILADO (0 ERRORES TS)</strong></div>
    </div>
  </div>

  <div class="kpi-grid">
    <div class="kpi emerald">
      <div class="label">Nuevo Rubro</div>
      <div class="val">Servicio Técnico</div>
      <div class="hint">Celulares · 3 tickets con código de barras</div>
    </div>
    <div class="kpi">
      <div class="label">Idiomas</div>
      <div class="val">ES · EN · DE-CH</div>
      <div class="hint">Cambio al instante desde Ajustes</div>
    </div>
    <div class="kpi indigo">
      <div class="label">Estilos</div>
      <div class="val">Estándar + Navidad</div>
      <div class="hint">Global, por cliente y por fechas</div>
    </div>
    <div class="kpi amber">
      <div class="label">Arranque más ligero</div>
      <div class="val">−26% código inicial</div>
      <div class="hint">3.7 MB → 2.7 MB (carga diferida)</div>
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      <span class="section-num">01</span>
      <h2>Schopy POS · Nuevas Funciones</h2>
    </div>
    <div class="card-grid">
      <div class="feat-card">
        <h3>Servicio Técnico (Tienda de Celulares) <span class="tag pos">NUEVO</span></h3>
        <ul class="clean">
          <li><strong>Nuevo tipo de negocio</strong> "Tienda de Celulares y Servicio Técnico" con categorías propias; el apartado solo aparece en ese rubro.</li>
          <li><strong>Registro de equipos:</strong> cliente y teléfono, marca, modelo, Serial/IMEI (con lector), número del móvil, cantidad, clave/patrón, accesorios, fallo, técnico, precio, abono y saldo.</li>
          <li><strong>3 tickets diferentes (80/58 mm):</strong> Cliente, Orden Técnica con checklist y Etiqueta del Móvil, todos con código de barras <code>RP-XXXXXX</code>.</li>
          <li><strong>Tiempo en taller en vivo</strong> con semáforo (verde, ámbar, rojo), contadores de equipos, filtros, búsqueda y Excel.</li>
          <li><strong>Escaneo y cobro:</strong> al escanear la etiqueta se abre la orden; "Cobrar en POS" carga el saldo y al vender queda <em>Entregado</em> sin tocar el inventario.</li>
        </ul>
      </div>
      <div class="feat-card">
        <h3>Punto de Venta en 2 Columnas <span class="tag pos">REDISEÑO</span></h3>
        <ul class="clean">
          <li><strong>Todo en una pantalla:</strong> escaneo y lista de productos a la izquierda; cliente, nivel de precio, resumen y <strong>Cobrar (Enter)</strong> siempre visibles a la derecha.</li>
          <li><strong>Datos fiscales plegables</strong> (dirección, nota, NCF); se abren solos en Venta con Comprobante.</li>
          <li>Se mantienen atajos, escáner, asistente de voz, ventas en pausa y la guía interactiva.</li>
        </ul>
      </div>
      <div class="feat-card">
        <h3>Excel Ejecutivo <span class="tag pos">MEJORA</span></h3>
        <ul class="clean">
          <li><strong>Portada con resumen automático</strong>, paleta corporativa azul marino + esmeralda y hojas listas para imprimir (horizontal, 1 página de ancho, encabezado y numeración).</li>
          <li><strong>Inventario:</strong> resumen, detalle, Top 10 por valor, alertas de stock y vencimiento, y compras sugeridas por suplidor.</li>
          <li><strong>Dashboard:</strong> comparativo ▲/▼ contra el mes anterior, barras mensuales, gráficas de pastel y formato condicional nativo.</li>
        </ul>
      </div>
      <div class="feat-card">
        <h3>Idiomas, Navidad y Seguridad <span class="tag fix">AJUSTES</span></h3>
        <ul class="clean">
          <li><strong>Idioma del sistema:</strong> Español, Inglés y Alemán de Suiza (menú, títulos, Ajustes y avisos).</li>
          <li><strong>Tema navideño:</strong> nieve, luces, esferas flotantes, logo con gorro de Santa y botón de cobro festivo; automático del 1 dic al 6 ene, con opción de reducir animaciones.</li>
          <li><strong>Cambio de tipo de negocio protegido:</strong> pide correo y contraseña de la cuenta maestra, se verifica en vivo con Firebase y queda en Auditoría. La contraseña no se guarda.</li>
        </ul>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      <span class="section-num">02</span>
      <h2>Schopy Control · Panel Maestro</h2>
    </div>
    <div class="card-grid">
      <div class="feat-card">
        <h3>Pestaña ESTILOS <span class="tag">CONTROL</span></h3>
        <ul class="clean">
          <li><strong>Estilo del programa de facturación</strong> para todos los clientes (Estándar o Navidad) con fechas programadas.</li>
          <li><strong>Estilo por cliente</strong> (usar global, Estándar o Navidad) y estilo propio del Panel (Táctico o Táctico Navideño).</li>
        </ul>
      </div>
      <div class="feat-card">
        <h3>Control Global Corregido <span class="tag fix">FIX</span></h3>
        <ul class="clean">
          <li>Los switches responden al instante y se revierten si Firestore rechaza el cambio.</li>
          <li>Aviso flotante siempre visible (activado, desactivado o error de permisos) y versión de cada cliente resaltada (v2.0 vs pendiente).</li>
        </ul>
      </div>
    </div>
  </div>

  <div class="section">
    <div class="section-head">
      <span class="section-num">03</span>
      <h2>Fallos Corregidos y Revisión Técnica</h2>
    </div>
    <table class="matrix">
      <thead>
        <tr>
          <th style="width:30%">Problema</th>
          <th style="width:56%">Corrección</th>
          <th style="width:14%">Estado</th>
        </tr>
      </thead>
      <tbody>
        <tr><td><strong>Switches del Control Global no se movían</strong></td><td>Escritura con espera y manejo de error, estado inmediato con reversión y aviso de reglas de Firestore.</td><td><span class="ok-pill">CORREGIDO</span></td></tr>
        <tr><td><strong>El programa se cerraba al compilar</strong></td><td>El servidor de desarrollo vigilaba la carpeta <code>dist</code> (error EBUSY); ahora la ignora.</td><td><span class="ok-pill">CORREGIDO</span></td></tr>
        <tr><td><strong>Arranque pesado</strong></td><td>Excel, Servicio Técnico y el tema navideño cargan solo cuando se usan (código inicial −26%).</td><td><span class="ok-pill">MEJORADO</span></td></tr>
        <tr><td><strong>Modal "Salir de la venta" blanco en modo oscuro</strong></td><td>Usa el color de tarjeta del tema activo.</td><td><span class="ok-pill">CORREGIDO</span></td></tr>
        <tr><td><strong>Tipo de negocio editable por cualquiera</strong></td><td>Regla de Firestore: después de la primera elección solo la cuenta maestra puede cambiarlo.</td><td><span class="ok-pill">PROTEGIDO</span></td></tr>
        <tr><td><strong>Reparaciones y estilos en la nube</strong></td><td>Reglas para la colección <code>repairs</code> y el campo <code>themeOverride</code> (solo Super Admin).</td><td><span class="ok-pill">AGREGADO</span></td></tr>
      </tbody>
    </table>

    <div class="callout">
      <strong>Importante:</strong> publica el archivo <code>firestore.rules</code> actualizado en Firebase Console → Firestore Database → Reglas para que funcionen el Control Global, los Estilos, las Reparaciones y el cambio protegido de tipo de negocio.
    </div>
  </div>

  <div class="footer">
    <span>SCHOPY POS TECHNOLOGY · DOCUMENTO GENERADO AUTOMÁTICAMENTE</span>
    <span>desktop-pos v2.0.0 + super-admin-web + firestore.rules</span>
  </div>

</body>
</html>`;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(TMP_HTML, html, 'utf8');

const edgeCandidates = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const browser = edgeCandidates.find((p) => fs.existsSync(p));
if (!browser) {
  throw new Error('No se encontró Microsoft Edge o Chrome para generar el PDF.');
}

const profileDir = path.join(OUT_DIR, '.edge_pdf_profile');
execFileSync(
  browser,
  [
    '--headless=new',
    '--no-first-run',
    '--disable-gpu',
    `--user-data-dir=${profileDir}`,
    '--no-pdf-header-footer',
    `--print-to-pdf=${OUT_PDF}`,
    `file:///${TMP_HTML.replace(/\\/g, '/')}`,
  ],
  { stdio: 'pipe' }
);

try { fs.unlinkSync(TMP_HTML); } catch {}
try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}

const stat = fs.statSync(OUT_PDF);
console.log(`PDF generado correctamente: ${OUT_PDF} (${stat.size} bytes)`);
