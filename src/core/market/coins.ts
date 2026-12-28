/**
 * The coins a purchase needs. The market lines an inscription up with two
 * separate small coins and pays with at least one more, all at one address and
 * all in a block already. A burner that was filled once holds a single coin,
 * so this file says plainly what is missing and builds the one transaction
 * that fixes it: a payment to yourself.
 */
import { defaultAddress } from '../keys';
import { buildSelfSplit, TxError, type KeyPair, type TxPlan, type Utxo } from '../tx';

/** Smallest coin the market can use. */
const USABLE = 546;
/** Small coins made in one go. Each purchase merges two of them into one, so four are good for three purchases. */
export const SPARE_COINS = 4;
export const SPARE_VALUE = 10_000;

export interface PayingAddress {
  address: string;
  coins: Utxo[];
  total: number;
}

/** Plain, confirmed coins on SegWit or Taproot, by address, richest first. */
export function payingAddresses(utxos: Utxo[]): PayingAddress[] {
  const by = new Map<string, PayingAddress>();
  for (const u of utxos) {
    if (u.hold || !u.confirmed || u.type === 'pkh' || u.value < USABLE) continue;
    const a = by.get(u.address) ?? { address: u.address, coins: [], total: 0 };
    a.coins.push(u);
    a.total += u.value;
    by.set(u.address, a);
  }
  return [...by.values()].sort((a, b) => b.total - a.total);
}

/** The explorer's own estimate of a purchase, for as many paying coins as it takes. */
export function purchaseFee(payments: number, feeRate: number): number {
  return Math.ceil((10.5 + 57.75 + 4 * 43 + 57.5 * 2 + 57.5 * payments) * feeRate);
}

export type Readiness =
  | { ok: true; address: string }
  /** 'coins': the money is there, in too few pieces. 'waiting': the pieces are made and wait for a block. 'funds': not enough money. */
  | { ok: false; why: 'coins' | 'waiting' | 'funds'; need: number; have: number };

/** Whether this burner can pay `price` right now, and if not, what is missing. */
export function readyToBuy(utxos: Utxo[], price: number, feeRate: number): Readiness {
  const from = payingAddresses(utxos);
  for (const a of from) {
    if (a.coins.length < 3) continue;
    // The market takes the two smallest to line up and pays with the rest, largest first.
    const rest = [...a.coins].sort((x, y) => x.value - y.value).slice(2).reverse();
    let paid = 0;
    if (rest.some((c, i) => (paid += c.value) >= price + purchaseFee(i + 1, feeRate))) return { ok: true, address: a.address };
  }
  const free = utxos.filter((u) => !u.hold && u.type !== 'pkh');
  const have = free.reduce((n, u) => n + u.value, 0);
  const need = price + purchaseFee(1, feeRate);
  const spares = 2 * SPARE_VALUE;
  if (have < need + spares) return { ok: false, why: 'funds', need: need + spares, have };
  const unconfirmed = free.filter((u) => !u.confirmed);
  if (unconfirmed.length && readyToBuy(free.map((u) => ({ ...u, confirmed: true })), price, feeRate).ok) return { ok: false, why: 'waiting', need, have };
  return { ok: false, why: 'coins', need, have };
}

/** The payment to yourself that makes the pieces: a few small coins, and the rest in one. */
export async function buildSpareCoins(p: { key: KeyPair; utxos: Utxo[]; feeRate: number; getRawTx: (txid: string) => Promise<string> }): Promise<TxPlan> {
  const to = defaultAddress(p.key.pub, 'bsty').address;
  const values = Array.from({ length: SPARE_COINS }, () => SPARE_VALUE);
  const plan = await buildSelfSplit({ chain: 'bsty', key: p.key, utxos: p.utxos, to, values, feeRate: p.feeRate, getRawTx: p.getRawTx });
  if (!plan.outputs.some((o) => o.role === 'change')) throw new TxError('Not enough BSTY to set small coins aside and still pay.', 'funds');
  return plan;
}
