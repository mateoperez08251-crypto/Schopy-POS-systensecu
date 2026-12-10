import Decimal from 'decimal.js';

Decimal.set({
  precision: 20,
  rounding: Decimal.ROUND_HALF_UP,
});

export function toDecimal(value: unknown): Decimal {
  if (value instanceof Decimal) return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Decimal(value) : new Decimal(0);
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(',', '.');
    if (!cleaned) return new Decimal(0);
    try {
      const d = new Decimal(cleaned);
      return d.isFinite() ? d : new Decimal(0);
    } catch {
      return new Decimal(0);
    }
  }
  return new Decimal(0);
}

/** Redondeo bancario/comercial exacto a 2 decimales usando Decimal.js (cero errores IEEE-754). */
export function roundMoney(value: unknown): number {
  return toDecimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function roundQty(value: unknown): number {
  return toDecimal(value).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber();
}

export function addMoney(...values: unknown[]): number {
  return values
    .reduce<Decimal>((acc, v) => acc.plus(toDecimal(v)), new Decimal(0))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();
}

export function subMoney(a: unknown, b: unknown): number {
  return toDecimal(a).minus(toDecimal(b)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function mulMoney(a: unknown, b: unknown): number {
  return toDecimal(a).times(toDecimal(b)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function divMoney(a: unknown, b: unknown): number {
  const denom = toDecimal(b);
  if (denom.isZero()) return 0;
  return toDecimal(a).dividedBy(denom).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function calcLineTotal(price: unknown, quantity: unknown, discountPercent: unknown = 0): number {
  const p = toDecimal(price);
  const q = toDecimal(quantity);
  const d = Decimal.min(100, Decimal.max(0, toDecimal(discountPercent)));
  const factor = new Decimal(1).minus(d.dividedBy(100));
  return p.times(q).times(factor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function calcPercent(amount: unknown, percent: unknown): number {
  return toDecimal(amount)
    .times(toDecimal(percent))
    .dividedBy(100)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();
}

