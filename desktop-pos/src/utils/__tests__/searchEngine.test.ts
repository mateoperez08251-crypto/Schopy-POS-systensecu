import { describe, expect, it } from 'vitest';
import { smartSearch } from '../searchEngine';

const SAMPLE_CATALOG = [
  { id: '1', name: 'BALANCIN CG200 JGO X1000', code: 'GNE0985', referenceCode: '' },
  { id: '2', name: 'BANDA FRENO DEL 250 TRIAL', code: 'GNE0877', referenceCode: 'GR-100' },
  { id: '3', name: 'BOMBA LUB AX100 X1000', code: 'GNE0512', referenceCode: '' },
  { id: '4', name: 'GUAYA ACELERADOR CG200', code: 'MOT1120', referenceCode: '' },
  { id: '5', name: 'GATO HIDRAULICO 2T', code: 'HER0010', referenceCode: '' },
  { id: '6', name: 'GOMA 300-18 TRASERA', code: 'GOM3018', referenceCode: '' },
  { id: '7', name: 'GRASA LITIO 1LB', code: 'LUB0022', referenceCode: '' },
  { id: '8', name: 'ACEITE 20W50 GALON', code: 'LUB0099', referenceCode: '' },
  { id: '9', name: 'FILTRO DE AIRE CG150', code: 'FIL0150', referenceCode: '' },
  { id: '10', name: 'ESPEJO RETROVISOR PAR', code: 'ESP0001', referenceCode: '' },
];

describe('smartSearch ranking & barcode safety', () => {
  it('ranks product names starting with "g" cleanly A-Z above products whose SKU code starts with "GNE"', () => {
    const res = smartSearch(SAMPLE_CATALOG, 'g', ['name', 'code', 'referenceCode']);
    const topNames = res.slice(0, 4).map((p) => p.name);

    // Todos los productos que empiezan con G aparecen primero en orden alfabético limpio
    expect(topNames).toEqual([
      'GATO HIDRAULICO 2T',
      'GOMA 300-18 TRASERA',
      'GRASA LITIO 1LB',
      'GUAYA ACELERADOR CG200',
    ]);
    // Ningún producto que empiece con B solo por código GNE debe colarse antes
    expect(res[0].name.startsWith('G')).toBe(true);
    expect(res.find((p) => p.code === 'GNE0985')).toBeUndefined();
  });

  it('still ranks name prefix above alphabetic SKU prefix for 2+ letters, while finding SKU prefixes like "gne" or "GNE09"', () => {
    const grHits = smartSearch(SAMPLE_CATALOG, 'gr', ['name', 'code', 'referenceCode']);
    expect(grHits[0].name).toBe('GRASA LITIO 1LB');

    const gneHits = smartSearch(SAMPLE_CATALOG, 'gne', ['name', 'code', 'referenceCode']);
    expect(gneHits.map((p) => p.code)).toContain('GNE0985');

    const skuDigitHits = smartSearch(SAMPLE_CATALOG, 'GNE09', ['name', 'code', 'referenceCode']);
    expect(skuDigitHits[0].code).toBe('GNE0985');

    const exactSkuHits = smartSearch(SAMPLE_CATALOG, 'GNE0985', ['name', 'code', 'referenceCode']);
    expect(exactSkuHits).toHaveLength(1);
    expect(exactSkuHits[0].name).toBe('BALANCIN CG200 JGO X1000');
  });

  it('keeps strict unregistered barcode behavior and Spanish typo tolerance', () => {
    expect(smartSearch(SAMPLE_CATALOG, '9999999999', ['name', 'code', 'referenceCode'])).toEqual([]);
    expect(smartSearch(SAMPLE_CATALOG, 'aseite', ['name', 'code', 'referenceCode'])[0]?.name).toBe(
      'ACEITE 20W50 GALON'
    );
    expect(smartSearch(SAMPLE_CATALOG, 'fintro', ['name', 'code', 'referenceCode'])[0]?.name).toBe(
      'FILTRO DE AIRE CG150'
    );
    expect(smartSearch(SAMPLE_CATALOG, 'gmoa', ['name', 'code', 'referenceCode'])[0]?.name).toBe(
      'GOMA 300-18 TRASERA'
    );
    expect(smartSearch(SAMPLE_CATALOG, 'espjo', ['name', 'code', 'referenceCode'])[0]?.name).toBe(
      'ESPEJO RETROVISOR PAR'
    );
  });

  it('reuses cached index cleanly across shallow copies and detects modified elements accurately', () => {
    const first = smartSearch([...SAMPLE_CATALOG], 'fintro', ['name', 'code', 'referenceCode']);
    const second = smartSearch([...SAMPLE_CATALOG], 'gmoa', ['name', 'code', 'referenceCode']);
    expect(first[0]?.name).toBe('FILTRO DE AIRE CG150');
    expect(second[0]?.name).toBe('GOMA 300-18 TRASERA');

    // Si un producto en el medio cambia de referencia/nombre, el caché debe detectar el cambio y reflejarlo
    const mutated = SAMPLE_CATALOG.map((item) =>
      item.id === '5' ? { ...item, name: 'QUEMADOR INDUSTRIAL PRO' } : item
    );
    const updatedHits = smartSearch(mutated, 'quemador', ['name', 'code', 'referenceCode']);
    expect(updatedHits[0]?.name).toBe('QUEMADOR INDUSTRIAL PRO');
  });
});

