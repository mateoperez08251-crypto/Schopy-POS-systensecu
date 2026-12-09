export interface GuideStep {
  targetGuideId: string;
  route?: string;
  title: string;
  instruction: string;
  spoken: string;
}

export interface InteractiveGuide {
  id: string;
  name: string;
  keywords: RegExp;
  steps: GuideStep[];
}

export const INTERACTIVE_GUIDES: InteractiveGuide[] = [
  {
    id: 'cash-close',
    name: 'Cierre de Caja',
    keywords: /\b(cierre\s+de\s+caja|cerrar\s+caja|corte\s+de\s+caja|cuadrar\s+la?\s+caja|arqueo)\b/i,
    steps: [
      {
        targetGuideId: 'nav-cash-register',
        title: 'Abrir Caja & Cortes',
        instruction: 'Haz clic aquí en "Caja & Cortes" en el menú izquierdo (o presiona Enter para ir directo).',
        spoken: 'Aquí mismo a la izquierda en Caja y Cortes. Haz clic ahí o presiona Enter para abrir el cierre de caja.',
      },
      {
        targetGuideId: 'cash-counted-input',
        route: '/cash-register',
        title: 'Efectivo Físico Contado',
        instruction: 'Escribe cuánto dinero en efectivo contaste físicamente en la gaveta.',
        spoken: 'Ahora escribe aquí cuánto efectivo contaste en la caja. El sistema te dirá si cuadra o si hay diferencia.',
      },
      {
        targetGuideId: 'cash-close-btn',
        route: '/cash-register',
        title: 'Ejecutar Cierre Z',
        instruction: 'Haz clic en "Ejecutar Cierre Z" o presiona Enter para guardar el corte y generar el reporte.',
        spoken: 'Y listo: presiona Enter o haz clic en Ejecutar Cierre Z para cerrar tu turno.',
      },
    ],
  },
  {
    id: 'make-sale',
    name: 'Realizar una Venta',
    keywords: /\b(como\s+(?:vendo|vender|hago\s+una\s+venta|facturo|facturar|cobro|cobrar)|donde\s+(?:vendo|facturo|cobro))\b/i,
    steps: [
      {
        targetGuideId: 'nav-pos',
        title: 'Entrar al Punto de Venta',
        instruction: 'Haz clic aquí en "Punto de Venta" para abrir la caja registradora.',
        spoken: 'Vamos al Punto de Venta aquí en el menú izquierdo. Haz clic o presiona Enter.',
      },
      {
        targetGuideId: 'pos-search',
        route: '/pos',
        title: 'Buscar o Escanear Producto',
        instruction: 'Escanea el código de barras o escribe el nombre del producto y presiona Enter.',
        spoken: 'Aquí escribes el nombre o escaneas el código del producto, y le das a Enter para agregarlo.',
      },
      {
        targetGuideId: 'pos-checkout-btn',
        route: '/pos',
        title: 'Procesar Pago y Factura',
        instruction: 'Cuando tengas los productos en el carrito, pulsa "Procesar Pago" o presiona Enter.',
        spoken: 'Cuando termines de agregar productos, le das a Procesar Pago o presionas Enter para cobrar e imprimir la factura.',
      },
    ],
  },
  {
    id: 'voucher-ncf',
    name: 'Factura con Comprobante Fiscal',
    keywords: /\b(comprobante\s+fiscal|credito\s+fiscal|ncf|b01|b02|factura\s+con\s+comprobante)\b/i,
    steps: [
      {
        targetGuideId: 'nav-voucher-pos',
        title: 'Venta con Comprobante',
        instruction: 'Haz clic aquí en "Venta con Comprobante" para emitir facturas B01 o B02.',
        spoken: 'Las facturas con comprobante fiscal se hacen aquí mismo en Venta con Comprobante. Haz clic o presiona Enter.',
      },
      {
        targetGuideId: 'pos-search',
        route: '/voucher-pos',
        title: 'Agregar Productos',
        instruction: 'Llena el RNC/Cliente arriba, selecciona el tipo de comprobante (B01/B02) y busca tus productos aquí.',
        spoken: 'Arriba pones el R N C del cliente y el tipo de comprobante, y aquí agregas los productos para facturar.',
      },
    ],
  },
  {
    id: 'add-product',
    name: 'Agregar Producto al Inventario',
    keywords: /\b(agregar\s+producto|nuevo\s+producto|crear\s+producto|donde\s+(?:esta\s+el\s+)?inventario|ver\s+(?:el\s+)?inventario)\b/i,
    steps: [
      {
        targetGuideId: 'nav-inventory',
        title: 'Abrir Inventario',
        instruction: 'Haz clic aquí en "Inventario" para ver, editar o agregar nuevos productos.',
        spoken: 'Aquí a la izquierda está Inventario. Haz clic o presiona Enter para abrir tu catálogo de productos.',
      },
      {
        targetGuideId: 'inv-add-btn',
        route: '/inventory',
        title: 'Crear Nuevo Producto',
        instruction: 'Usa este botón para registrar un producto con su precio, costo, stock y código de barras.',
        spoken: 'Y con este botón puedes agregar productos nuevos con su precio, cantidad y código de barras.',
      },
    ],
  },
  {
    id: 'sales-history',
    name: 'Ver Facturas Anteriores',
    keywords: /\b(donde\s+(?:veo|estan|busco)\s+(?:las\s+)?(?:facturas|ventas)|historial\s+de\s+ventas|reimprimir\s+factura)\b/i,
    steps: [
      {
        targetGuideId: 'nav-sales-history',
        title: 'Historial de Ventas',
        instruction: 'Haz clic en "Historial" para buscar, editar, devolver o reimprimir cualquier factura.',
        spoken: 'Aquí en Historial tienes todas tus facturas anteriores para buscarlas, editarlas o reimprimirlas.',
      },
    ],
  },
  {
    id: 'settings-guide',
    name: 'Configuración del Negocio',
    keywords: /\b(donde\s+(?:cambio|configuro|ajusto)|configuracion|impresora|cambiar\s+pin|omitir\s+pin|itbis)\b/i,
    steps: [
      {
        targetGuideId: 'nav-settings',
        title: 'Configuración del Sistema',
        instruction: 'Haz clic aquí abajo en "Configuración" para ajustar tu impresora, ITBIS, PIN y el Asistente de Voz.',
        spoken: 'Aquí abajo a la izquierda está Configuración. Ahí puedes ajustar tu tienda, la impresora, el PIN y el Asistente de Voz.',
      },
    ],
  },
];

export function matchInteractiveGuide(utterance: string): InteractiveGuide | null {
  const norm = utterance
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const isAskingHowOrWhere =
    /\b(donde|como|ensename|guiame|muestrame\s+donde|ayudame\s+a|cual\s+es\s+el\s+boton|paso\s+a\s+paso)\b/.test(norm);

  if (!isAskingHowOrWhere) return null;

  for (const guide of INTERACTIVE_GUIDES) {
    if (guide.keywords.test(norm)) {
      return guide;
    }
  }
  return null;
}
