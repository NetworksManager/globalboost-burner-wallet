/** Amount, address and time formatting. Amounts are whole numbers of the smallest unit. */
import { CHAINS, UNITS_PER_COIN, type ChainId } from './networks';

/** 150000000 -> "1.5". Trailing zeros are dropped; `min` keeps a minimum number of decimals. */
export function formatCoin(units: number, opts: { min?: number; max?: number; group?: boolean } = {}): string {
  const { min = 0, max = 8, group = true } = opts;
  const neg = units < 0;
  const abs = Math.abs(Math.round(units));
  const whole = Math.floor(abs / UNITS_PER_COIN);
  let frac = String(abs % UNITS_PER_COIN).padStart(8, '0').slice(0, max);
  frac = frac.replace(/0+$/, '');
  if (frac.length < min) frac = frac.padEnd(min, '0');
  const w = group ? whole.toLocaleString('en-US') : String(whole);
  return (neg ? '-' : '') + w + (frac ? '.' + frac : '');
}

/** Fewer decimals for bigger amounts, for places read at a glance: 1,148.75 / 5.0001 / 0.00186592. */
export function glanceDecimals(units: number): number {
  const coins = Math.abs(units) / UNITS_PER_COIN;
  return coins >= 100 ? 2 : coins >= 1 ? 4 : 8;
}

/** "1.5" -> 150000000. Returns null for anything that is not a plain positive amount. */
export function parseCoin(input: string): number | null {
  const t = input.trim().replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') return null;
  const [whole = '0', frac = ''] = t.split('.');
  if (frac.length > 8) return null;
  const units = Number(whole || '0') * UNITS_PER_COIN + Number((frac + '00000000').slice(0, 8));
  return Number.isSafeInteger(units) ? units : null;
}

/** "1,250.5 BSTY" */
export function withTicker(units: number, chain: ChainId, opts?: { min?: number; max?: number }): string {
  return `${formatCoin(units, opts)} ${CHAINS[chain].ticker}`;
}

/** Small amounts read better in the base unit: "330 boosts", "1 sat". */
export function inUnits(units: number, chain: ChainId): string {
  const c = CHAINS[chain];
  return `${Math.round(units).toLocaleString('en-US')} ${Math.abs(units) === 1 ? c.unit : c.units}`;
}

export function feeRateLabel(rate: number, chain: ChainId): string {
  return `${Number(rate.toFixed(2))} ${CHAINS[chain].unit}/vB`;
}

export function shortAddr(a: string, head = 8, tail = 6): string {
  return a.length <= head + tail + 1 ? a : `${a.slice(0, head)}…${a.slice(-tail)}`;
}

export function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id;
}

export function timeAgo(unixSeconds: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor(now / 1000 - unixSeconds));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(unixSeconds * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function dateTime(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function bytesLabel(n: number | null | undefined): string {
  if (n === null || n === undefined) return 'unknown';
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function durationLabel(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
  return `${Math.floor(m / 1440)} d`;
}
