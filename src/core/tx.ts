/**
 * Building and signing transactions, entirely in the browser.
 *
 * Every builder returns a TxPlan: the fully signed transaction together with a
 * plain description of what it does (inputs, outputs, fee, which inscriptions
 * move where). The interface shows the plan as the preview, and the hex in the
 * plan is exactly what gets broadcast when the person confirms. Nothing is
 * re-built between preview and send.
 *
 * Ordinals safety: coins are split into money ("cardinal") and held coins.
 * A coin is held when the indexer says it carries an inscription or runes, or
 * when that could not be checked and the coin is small enough to be postage.
 * Held coins are never spent as money. They only move through
 * buildInscriptionTransfer or buildSweep, which put each one into an output
 * of exactly the same value at the same position, so the inscribed unit lands
 * with the recipient (ord's first-in-first-out rule).
 */
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { defaultAddress, parseAddress, watchList } from './keys';
import { CHAINS, dustLimit, type AddrType, type ChainId, type UtxoChainId } from './networks';
import { formatCoin } from './format';

export interface UtxoInscription {
  id: string;
  number?: number | null;
  offset?: number;
  kind?: string;
}

/**
 * 'pledged': promised to an energy pool (see energy/pool.ts). Spending it takes the pledge back.
 * 'small' and 'unchecked': nobody could say whether the coin carries an inscription ('small' when it is also the size of postage).
 */
export type HoldReason = 'inscription' | 'runes' | 'small' | 'unchecked' | 'immature' | 'unconfirmed' | 'pledged';

/** Coins held back because they carry something, or may. A sweep forwards them whole, one output each. */
export const carriesOrMay = (u: Pick<Utxo, 'hold'>): boolean => u.hold === 'inscription' || u.hold === 'runes' || u.hold === 'small' || u.hold === 'unchecked';

export interface Utxo {
  txid: string;
  vout: number;
  value: number;
  address: string;
  type: AddrType;
  confirmed: boolean;
  height?: number | null;
  inscriptions: UtxoInscription[];
  /** Why this coin is not spent as money. Undefined: free to spend. */
  hold?: HoldReason;
}

export interface KeyPair {
  priv: Uint8Array;
  pub: Uint8Array;
}

export type OutputRole = 'recipient' | 'change' | 'inscription' | 'note';

export interface PlanInput {
  txid: string;
  vout: number;
  value: number;
  address: string;
  type: AddrType;
  inscriptions: string[];
  /** What the coin is for, where that is not obvious. */
  note?: string;
  /**
   * Not one of the coins this burner's balance counts: the seller's side of a purchase, signed by them
   * (see market/purchase.ts), or money set aside at a one-time address (see mint/mint.ts).
   */
  foreign?: boolean;
}

export interface PlanOutput {
  /** Null for a data output. */
  address: string | null;
  value: number;
  role: OutputRole;
  /** True when the output pays back to this burner. */
  mine: boolean;
  inscriptions: string[];
  /** Hex of the bytes in a data output (an encrypted note). */
  data?: string;
  /** What the output is for, where that is not obvious. */
  note?: string;
}

export interface TxPlan<C extends UtxoChainId = ChainId> {
  chain: C;
  /**
   * 'lock': the first half of a swap. It pays into a hash-timelock (see swap/htlc-utxo.ts).
   * 'purchase': buys an inscription from a seller who has signed already (see market/purchase.ts).
   * 'split': a payment to oneself that cuts a coin into pieces.
   * 'commit' and 'reveal': the two halves of creating an inscription (see mint/mint.ts). 'refund': takes the first half back.
   */
  kind: 'payment' | 'inscription' | 'sweep' | 'lock' | 'purchase' | 'split' | 'commit' | 'reveal' | 'refund';
  inputs: PlanInput[];
  outputs: PlanOutput[];
  fee: number;
  feeRate: number;
  vsize: number;
  txid: string;
  hex: string;
  /** Value that leaves the burner to other addresses, without the fee. */
  sent: number;
  /** Plain-language notes shown in the preview. */
  warnings: string[];
}

export class TxError extends Error {
  constructor(
    message: string,
    public code: 'funds' | 'address' | 'amount' | 'fee' | 'state' = 'state',
  ) {
    super(message);
  }
}

type RawTxFetcher = (txid: string) => Promise<string>;

interface DraftOutput {
  address?: string;
  script?: Uint8Array;
  /** Payload of a data output, kept so the plan can show and store it. */
  data?: Uint8Array;
  value: number;
  role: OutputRole;
  inscriptions?: string[];
}

const RBF_SEQUENCE = 0xfffffffd;
/** Largest payload of a standard data output (GlobalBoost Core 25 and Bitcoin Core before 30). */
export const MAX_NOTE_BYTES = 80;

/** Coins that can pay for things. */
export function moneyCoins(utxos: Utxo[]): Utxo[] {
  return utxos.filter((u) => !u.hold).sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.value - a.value);
}

export function spendableTotal(utxos: Utxo[]): number {
  return moneyCoins(utxos).reduce((n, u) => n + u.value, 0);
}

/* ---------------- low level: assemble and sign ---------------- */

function signTx(chain: UtxoChainId, key: KeyPair, inputs: Utxo[], outputs: DraftOutput[], raw: Map<string, string>): btc.Transaction {
  const net = CHAINS[chain].net;
  const xonly = key.pub.slice(1);
  const scripts = {
    tr: btc.p2tr(xonly, undefined, net).script,
    wpkh: btc.p2wpkh(key.pub, net).script,
    pkh: btc.p2pkh(key.pub, net).script,
  };
  const tx = new btc.Transaction({ allowUnknownOutputs: true });
  for (const u of inputs) {
    const base = { txid: u.txid, index: u.vout, sequence: RBF_SEQUENCE };
    if (u.type === 'tr') {
      tx.addInput({ ...base, witnessUtxo: { script: scripts.tr, amount: BigInt(u.value) }, tapInternalKey: xonly });
    } else if (u.type === 'wpkh') {
      tx.addInput({ ...base, witnessUtxo: { script: scripts.wpkh, amount: BigInt(u.value) } });
    } else {
      // Legacy inputs are signed over the whole previous transaction.
      const prev = raw.get(u.txid);
      if (!prev) throw new TxError('A previous transaction could not be loaded. Try again.');
      tx.addInput({ ...base, nonWitnessUtxo: hex.decode(prev) });
    }
  }
  for (const o of outputs) {
    if (o.script) tx.addOutput({ script: o.script, amount: BigInt(o.value) });
    else tx.addOutputAddress(o.address!, BigInt(o.value), net);
  }
  tx.sign(key.priv);
  tx.finalize();
  return tx;
}

const sum = (xs: { value: number }[]) => xs.reduce((n, x) => n + x.value, 0);

/**
 * ECDSA signatures vary by a byte. Counting that byte for every such input (a
 * whole virtual byte when legacy, a quarter in a witness) keeps the rate at or
 * above target on every chain, also where a byte costs a thousand units.
 */
const cushion = (inputs: Utxo[]) => inputs.reduce((n, u) => n + (u.type === 'pkh' ? 1 : u.type === 'wpkh' ? 0.25 : 0), 0);

function feeFor(tx: btc.Transaction, feeRate: number, inputs: Utxo[]): number {
  return Math.ceil((tx.vsize + cushion(inputs)) * feeRate);
}

/**
 * Signs `inputs` into `fixed` outputs plus change. Returns null when the
 * inputs cannot cover the outputs and the fee.
 */
function settle(
  chain: UtxoChainId,
  key: KeyPair,
  inputs: Utxo[],
  fixed: DraftOutput[],
  changeAddress: string,
  feeRate: number,
  raw: Map<string, string>,
): { tx: btc.Transaction; outputs: DraftOutput[]; fee: number } | null {
  const available = sum(inputs) - sum(fixed);
  if (available < 0) return null;
  const changeDust = dustLimit(CHAINS[chain].types[0], chain);

  // With change.
  const probe: DraftOutput[] = [...fixed, { address: changeAddress, value: changeDust, role: 'change' }];
  if (available >= changeDust) {
    const fee = feeFor(signTx(chain, key, inputs, probe, raw), feeRate, inputs);
    const change = available - fee;
    if (change >= changeDust) {
      const outputs: DraftOutput[] = [...fixed, { address: changeAddress, value: change, role: 'change' }];
      return { tx: signTx(chain, key, inputs, outputs, raw), outputs, fee };
    }
  }
  // Without change: what is left over (less than a dust output) goes to the fee.
  if (fixed.length === 0) return null;
  const bare = signTx(chain, key, inputs, fixed, raw);
  if (available < feeFor(bare, feeRate, inputs)) return null;
  return { tx: bare, outputs: fixed, fee: available };
}

function toPlan<C extends UtxoChainId>(
  chain: C,
  kind: TxPlan['kind'],
  key: KeyPair,
  inputs: Utxo[],
  outputs: DraftOutput[],
  tx: btc.Transaction,
  feeRate: number,
  warnings: string[],
): TxPlan<C> {
  const mine = ownAddresses(key.pub, chain);
  const fee = Number(tx.fee);
  if (fee !== sum(inputs) - sum(outputs)) throw new TxError('Internal check failed: the fee does not add up. Nothing was sent.');
  const planOutputs: PlanOutput[] = outputs.map((o) => ({
    address: o.address ?? null,
    value: o.value,
    role: o.role,
    mine: !!o.address && mine.has(o.address),
    inscriptions: o.inscriptions ?? [],
    ...(o.data ? { data: hex.encode(o.data) } : {}),
  }));
  const vsize = tx.vsize;
  if (fee > 0 && fee / vsize > Math.max(2000, feeRate * 20)) throw new TxError('Internal check failed: the fee is far too high. Nothing was sent.', 'fee');
  return {
    chain,
    kind,
    inputs: inputs.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value, address: u.address, type: u.type, inscriptions: u.inscriptions.map((i) => i.id) })),
    outputs: planOutputs,
    fee,
    feeRate: fee / vsize,
    vsize,
    txid: tx.id,
    hex: tx.hex,
    sent: sum(planOutputs.filter((o) => !o.mine)),
    warnings,
  };
}

async function loadRaw(inputs: Utxo[], getRawTx: RawTxFetcher): Promise<Map<string, string>> {
  const raw = new Map<string, string>();
  for (const txid of new Set(inputs.filter((u) => u.type === 'pkh').map((u) => u.txid))) raw.set(txid, await getRawTx(txid));
  return raw;
}

/** Every address this key has on the chain. */
function ownAddresses(pub: Uint8Array, chain: UtxoChainId): Set<string> {
  return new Set(watchList(pub, chain).map((w) => w.address));
}

function requireAddress(address: string, chain: UtxoChainId) {
  const parsed = parseAddress(address, chain);
  if (!parsed) throw new TxError(`That is not a ${CHAINS[chain].name} address.`, 'address');
  return parsed;
}

function checkRate(feeRate: number, chain: UtxoChainId) {
  if (!Number.isFinite(feeRate) || feeRate < CHAINS[chain].minFeeRate) {
    throw new TxError(`The fee rate must be at least ${CHAINS[chain].minFeeRate} ${CHAINS[chain].unit}/vB.`, 'fee');
  }
  if (feeRate > Math.max(5000, CHAINS[chain].minFeeRate * 50)) throw new TxError('That fee rate is far too high.', 'fee');
}

/** A data output carrying `payload` (an encrypted note). */
export function noteScript(payload: Uint8Array): Uint8Array {
  if (payload.length > MAX_NOTE_BYTES) throw new TxError('The note is too long to send with a payment.');
  return btc.Script.encode(['RETURN', payload]);
}

/* ---------------- payments ---------------- */

export interface PaymentRequest<C extends UtxoChainId = ChainId> {
  chain: C;
  key: KeyPair;
  utxos: Utxo[];
  to: string;
  /** Units to send, or 'max' to empty the money coins. */
  amount: number | 'max';
  feeRate: number;
  /** Bytes for a data output (an encrypted note), at most 80. */
  note?: Uint8Array;
  getRawTx: RawTxFetcher;
}

export async function buildPayment<C extends UtxoChainId = ChainId>(p: PaymentRequest<C>): Promise<TxPlan<C>> {
  checkRate(p.feeRate, p.chain);
  const dest = requireAddress(p.to, p.chain);
  const coins = moneyCoins(p.utxos);
  const total = sum(coins);
  const change = defaultAddress(p.key.pub, p.chain).address;
  const mine = ownAddresses(p.key.pub, p.chain);
  const noteOut: DraftOutput[] = p.note ? [{ script: noteScript(p.note), data: p.note, value: 0, role: 'note' }] : [];
  const warnings: string[] = [];
  const ticker = CHAINS[p.chain].ticker;
  if (mine.has(p.to)) warnings.push('This address belongs to this burner. You are sending to yourself.');
  const waiting = sum(p.utxos.filter((u) => u.hold === 'unchecked'));
  // Money that is there but not cleared yet: say so, or the balance on screen and the error contradict each other.
  const why = waiting > 0 ? ` Another ${formatCoin(waiting)} ${ticker} is held back until the Ordinals server says it carries no inscription. Refresh to ask again.` : '';
  if (total === 0) throw new TxError(`This burner has no ${ticker} it can spend yet.${why}`, 'funds');

  if (p.amount === 'max') {
    const raw = await loadRaw(coins, p.getRawTx);
    const probe = signTx(p.chain, p.key, coins, [{ address: p.to, value: total, role: 'recipient' }, ...noteOut], raw);
    const fee = feeFor(probe, p.feeRate, coins);
    const value = total - fee;
    if (value < dustLimit(dest.type, p.chain)) throw new TxError('The balance is too small to cover the network fee.', 'funds');
    const outputs: DraftOutput[] = [{ address: p.to, value, role: 'recipient' }, ...noteOut];
    const tx = signTx(p.chain, p.key, coins, outputs, raw);
    return toPlan(p.chain, 'payment', p.key, coins, outputs, tx, p.feeRate, warnings);
  }

  if (!Number.isSafeInteger(p.amount) || p.amount <= 0) throw new TxError('Enter an amount.', 'amount');
  if (p.amount < dustLimit(dest.type, p.chain)) {
    throw new TxError(`The smallest amount the network accepts for this address is ${dustLimit(dest.type, p.chain)} ${CHAINS[p.chain].units}.`, 'amount');
  }
  const fixed: DraftOutput[] = [{ address: p.to, value: p.amount, role: 'recipient' }, ...noteOut];
  // Add coins, largest first, until the payment and its fee are covered.
  for (let n = 1; n <= coins.length; n++) {
    const inputs = coins.slice(0, n);
    if (sum(inputs) < p.amount) continue;
    const raw = await loadRaw(inputs, p.getRawTx);
    const done = settle(p.chain, p.key, inputs, fixed, change, p.feeRate, raw);
    if (done) {
      if (inputs.some((u) => !u.confirmed)) warnings.push('This spends change from a payment that is still confirming.');
      if (done.fee > p.amount * 0.2 && done.fee > 2000) warnings.push('The fee is more than a fifth of the amount.');
      return toPlan(p.chain, 'payment', p.key, inputs, done.outputs, done.tx, p.feeRate, warnings);
    }
  }
  if (total <= p.amount) {
    throw new TxError(`Not enough ${ticker}. This burner can spend ${formatCoin(total)} ${ticker}, and the network fee comes out of that.${why}`, 'funds');
  }
  throw new TxError(`Not enough ${ticker} to cover the amount and the network fee. Try a smaller amount or send the maximum.`, 'funds');
}

/* ---------------- cutting a coin into pieces ---------------- */

export interface SelfSplitRequest<C extends UtxoChainId = ChainId> {
  chain: C;
  key: KeyPair;
  utxos: Utxo[];
  /** An address of this burner. */
  to: string;
  /** Size of each piece. What is left comes back as change. */
  values: number[];
  feeRate: number;
  getRawTx: RawTxFetcher;
}

/** Pays this burner itself in several pieces, from money coins only. */
export async function buildSelfSplit<C extends UtxoChainId = ChainId>(p: SelfSplitRequest<C>): Promise<TxPlan<C>> {
  checkRate(p.feeRate, p.chain);
  const dest = requireAddress(p.to, p.chain);
  if (!ownAddresses(p.key.pub, p.chain).has(p.to)) throw new TxError('That address is not one of this burner.', 'address');
  if (!p.values.length || p.values.some((v) => !Number.isSafeInteger(v) || v < dustLimit(dest.type, p.chain))) throw new TxError('Those pieces are too small.', 'amount');
  const fixed: DraftOutput[] = p.values.map((value) => ({ address: p.to, value, role: 'recipient' }));
  const change = defaultAddress(p.key.pub, p.chain).address;
  const coins = moneyCoins(p.utxos);
  for (let n = 1; n <= coins.length; n++) {
    const inputs = coins.slice(0, n);
    if (sum(inputs) < sum(fixed)) continue;
    const raw = await loadRaw(inputs, p.getRawTx);
    const done = settle(p.chain, p.key, inputs, fixed, change, p.feeRate, raw);
    if (done) return toPlan(p.chain, 'split', p.key, inputs, done.outputs, done.tx, p.feeRate, []);
  }
  throw new TxError(`Not enough ${CHAINS[p.chain].ticker} for that and the network fee.`, 'funds');
}

/* ---------------- setting money aside for an inscription ---------------- */

export interface CommitRequest<C extends UtxoChainId = ChainId> {
  chain: C;
  key: KeyPair;
  utxos: Utxo[];
  /** Exactly these outputs, in this order, before the change. Worked out by mint/mint.ts. */
  outputs: { address: string; value: number; note: string }[];
  feeRate: number;
  getRawTx: RawTxFetcher;
}

/**
 * The first half of creating an inscription: pays money coins, and only those,
 * into a one-time address. The largest coin always goes first, because the
 * one-time keys are named after it.
 */
export async function buildCommit<C extends UtxoChainId = ChainId>(p: CommitRequest<C>): Promise<TxPlan<C>> {
  checkRate(p.feeRate, p.chain);
  const fixed: DraftOutput[] = p.outputs.map((o) => ({ address: o.address, value: o.value, role: 'recipient' }));
  const change = defaultAddress(p.key.pub, p.chain).address;
  const coins = moneyCoins(p.utxos);
  for (let n = 1; n <= coins.length; n++) {
    const inputs = coins.slice(0, n);
    if (sum(inputs) < sum(fixed)) continue;
    const raw = await loadRaw(inputs, p.getRawTx);
    const done = settle(p.chain, p.key, inputs, fixed, change, p.feeRate, raw);
    if (!done) continue;
    const plan = toPlan(p.chain, 'commit', p.key, inputs, done.outputs, done.tx, p.feeRate, inputs.some((u) => !u.confirmed) ? ['This spends change from a payment that is still confirming.'] : []);
    p.outputs.forEach((o, i) => (plan.outputs[i].note = o.note));
    return plan;
  }
  const { ticker } = CHAINS[p.chain];
  throw new TxError(`Not enough ${ticker}. This takes a little over ${formatCoin(sum(fixed))} ${ticker}, and this burner can spend ${formatCoin(sum(coins))}.`, 'funds');
}

/* ---------------- sending one inscription ---------------- */

export interface InscriptionTransferRequest<C extends UtxoChainId = ChainId> {
  chain: C;
  key: KeyPair;
  utxos: Utxo[];
  /** The coin that carries the inscription. */
  coin: Utxo;
  to: string;
  feeRate: number;
  getRawTx: RawTxFetcher;
}

export async function buildInscriptionTransfer<C extends UtxoChainId = ChainId>(p: InscriptionTransferRequest<C>): Promise<TxPlan<C>> {
  checkRate(p.feeRate, p.chain);
  const dest = requireAddress(p.to, p.chain);
  const change = defaultAddress(p.key.pub, p.chain).address;
  const ids = p.coin.inscriptions.map((i) => i.id);
  const warnings: string[] = [];
  if (ids.length > 1) warnings.push(`This coin carries ${ids.length} inscriptions. They all move together.`);
  if (dest.type !== 'tr') warnings.push('The recipient address is not Taproot. Some wallets only show inscriptions on Taproot addresses.');

  // The inscription coin goes first and is paid out whole as the first output,
  // so the inscribed unit keeps its exact position. Money coins pay the fee.
  const fixed: DraftOutput[] = [{ address: p.to, value: p.coin.value, role: 'inscription', inscriptions: ids }];
  const coins = moneyCoins(p.utxos).filter((u) => !(u.txid === p.coin.txid && u.vout === p.coin.vout));
  for (let n = 1; n <= coins.length; n++) {
    const inputs = [p.coin, ...coins.slice(0, n)];
    const raw = await loadRaw(inputs, p.getRawTx);
    const done = settle(p.chain, p.key, inputs, fixed, change, p.feeRate, raw);
    if (done) return toPlan(p.chain, 'inscription', p.key, inputs, done.outputs, done.tx, p.feeRate, warnings);
  }

  // No money coins: pay the fee out of the postage, which is only safe when
  // every inscription sits on the very first unit of the coin.
  const atStart = p.coin.inscriptions.every((i) => (i.offset ?? 0) === 0);
  if (atStart) {
    const raw = await loadRaw([p.coin], p.getRawTx);
    const probe = signTx(p.chain, p.key, [p.coin], fixed, raw);
    const fee = feeFor(probe, p.feeRate, [p.coin]);
    const value = p.coin.value - fee;
    if (value >= Math.max(dustLimit(dest.type, p.chain), 330)) {
      const outputs: DraftOutput[] = [{ address: p.to, value, role: 'inscription', inscriptions: ids }];
      warnings.push('This burner has no other coins, so the fee is taken from the value that travels with the inscription.');
      return toPlan(p.chain, 'inscription', p.key, [p.coin], outputs, signTx(p.chain, p.key, [p.coin], outputs, raw), p.feeRate, warnings);
    }
  }
  throw new TxError(`Add a little ${CHAINS[p.chain].ticker} to this burner to pay the network fee for sending the inscription.`, 'funds');
}

/* ---------------- sweep (before burning) ---------------- */

export interface SweepRequest<C extends UtxoChainId = ChainId> {
  chain: C;
  key: KeyPair;
  utxos: Utxo[];
  /** Where the money goes. */
  to: string;
  /** Where inscriptions and other held coins go. Defaults to `to`. */
  ordinalsTo?: string;
  includeHeld: boolean;
  feeRate: number;
  getRawTx: RawTxFetcher;
}

/**
 * Empties the burner in one transaction. Held coins come first and each gets
 * an output of exactly its own value, in the same order, so inscriptions
 * arrive intact. All money coins follow and become one output, minus the fee.
 */
export async function buildSweep<C extends UtxoChainId = ChainId>(p: SweepRequest<C>): Promise<TxPlan<C>> {
  checkRate(p.feeRate, p.chain);
  const dest = requireAddress(p.to, p.chain);
  const ordTo = p.ordinalsTo || p.to;
  requireAddress(ordTo, p.chain);
  const ticker = CHAINS[p.chain].ticker;
  const held = p.includeHeld ? p.utxos.filter(carriesOrMay) : [];
  const unchecked = held.some((u) => u.hold === 'unchecked');
  const coins = moneyCoins(p.utxos);
  const inputs = [...held, ...coins];
  if (inputs.length === 0) throw new TxError(`There is nothing to sweep on ${CHAINS[p.chain].name}.`, 'funds');
  const raw = await loadRaw(inputs, p.getRawTx);
  const heldOut: DraftOutput[] = held.map((u) => ({ address: ordTo, value: u.value, role: 'inscription', inscriptions: u.inscriptions.map((i) => i.id) }));
  const money = sum(coins);
  const warnings: string[] = [];
  if (unchecked || held.some((u) => u.hold === 'small')) {
    warnings.push(`${unchecked ? 'Coins' : 'Small coins'} that could not be checked for inscriptions are forwarded untouched, one output each.`);
  }

  // With a money output.
  if (money > 0) {
    const probe = signTx(p.chain, p.key, inputs, [...heldOut, { address: p.to, value: money, role: 'recipient' }], raw);
    const fee = feeFor(probe, p.feeRate, inputs);
    if (money - fee >= dustLimit(dest.type, p.chain)) {
      const outputs: DraftOutput[] = [...heldOut, { address: p.to, value: money - fee, role: 'recipient' }];
      return toPlan(p.chain, 'sweep', p.key, inputs, outputs, signTx(p.chain, p.key, inputs, outputs, raw), p.feeRate, warnings);
    }
  }
  // Money only covers the fee (or less): move the held coins and spend the rest on the fee.
  if (heldOut.length > 0) {
    const bare = signTx(p.chain, p.key, inputs, heldOut, raw);
    if (money >= feeFor(bare, p.feeRate, inputs)) {
      warnings.push(`The remaining ${ticker} is smaller than the fee to move it, so it pays the fee.`);
      return toPlan(p.chain, 'sweep', p.key, inputs, heldOut, bare, p.feeRate, warnings);
    }
    if (unchecked) throw new TxError(`The Ordinals server has not said yet what is on your coins, so none of them can pay the fee. Refresh and try again in a moment.`, 'funds');
    throw new TxError(`Not enough ${ticker} to pay the fee for moving ${held.length} held coin${held.length === 1 ? '' : 's'}. Add a little ${ticker}, or sweep without them.`, 'funds');
  }
  throw new TxError(`The ${ticker} left in this burner is smaller than the network fee to move it.`, 'funds');
}

/* ---------------- locking for a swap ---------------- */

export interface LockRequest<C extends UtxoChainId = ChainId> {
  chain: C;
  key: KeyPair;
  utxos: Utxo[];
  /** Address of the hash-timelock, made by swap/htlc-utxo.ts from terms both sides agreed on. */
  to: string;
  /** Units the lock holds. With `carry`, this is the reserve behind the carried coin that later pays to move it out. */
  amount: number;
  /** A held coin that goes in first and out first, so what it carries lands in the lock at the same position. */
  carry?: Utxo;
  feeRate: number;
  getRawTx: RawTxFetcher;
}

/**
 * Pays into a hash-timelock. For coins this is a payment to the lock's address.
 * For an inscription the carried coin is the first input and the lock is the
 * first output, worth the whole coin plus a reserve: first in, first out, so
 * every inscribed unit keeps its exact position, and the reserve sits behind
 * them where the redeem or refund can spend it on the fee without touching one.
 */
export async function buildLock<C extends UtxoChainId = ChainId>(p: LockRequest<C>): Promise<TxPlan<C>> {
  checkRate(p.feeRate, p.chain);
  const dest = requireAddress(p.to, p.chain);
  if (dest.type !== 'wsh' && dest.type !== 'sh') throw new TxError('A swap can only lock into a script address.', 'address');
  if (!Number.isSafeInteger(p.amount) || p.amount <= 0) throw new TxError('Enter an amount.', 'amount');
  const change = defaultAddress(p.key.pub, p.chain).address;
  const ticker = CHAINS[p.chain].ticker;
  const ids = p.carry ? p.carry.inscriptions.map((i) => i.id) : [];
  const value = (p.carry?.value ?? 0) + p.amount;
  if (value < dustLimit(dest.type, p.chain)) throw new TxError(`The smallest amount a lock can hold is ${dustLimit(dest.type, p.chain)} ${CHAINS[p.chain].units}.`, 'amount');
  const fixed: DraftOutput[] = [{ address: p.to, value, role: p.carry ? 'inscription' : 'recipient', inscriptions: ids }];
  const warnings = ['This locks into a swap. It comes back to you after the refund time if the other side does not complete.'];
  if (ids.length > 1) warnings.push(`This coin carries ${ids.length} inscriptions. They all go into the lock together.`);
  const coins = moneyCoins(p.utxos).filter((u) => !(p.carry && u.txid === p.carry.txid && u.vout === p.carry.vout));
  for (let n = 1; n <= coins.length; n++) {
    const inputs = [...(p.carry ? [p.carry] : []), ...coins.slice(0, n)];
    if (sum(inputs) < value) continue;
    const raw = await loadRaw(inputs, p.getRawTx);
    const done = settle(p.chain, p.key, inputs, fixed, change, p.feeRate, raw);
    if (done) return toPlan(p.chain, 'lock', p.key, inputs, done.outputs, done.tx, p.feeRate, warnings);
  }
  throw new TxError(`Not enough ${ticker} to fund the lock and its network fee.`, 'funds');
}
