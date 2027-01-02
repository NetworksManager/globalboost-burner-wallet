/**
 * Coins set aside on chain for one offer, before anybody has taken it.
 *
 *   <offer hash> OP_DROP <maker key> OP_CHECKSIG
 *
 * Why this is not the lock itself: a swap lock (htlc-utxo.ts) pays a named
 * recipient, and until somebody takes the offer there is no name to put in. A
 * lock made without one opens with the secret alone, and the maker is the one
 * who knows the secret. Such a maker could collect the taker's coins and their
 * own back again. tests/swap-listing.test.ts plays that theft through. So an
 * offer can show that its coins are there, and the lock is still made for one
 * taker, after they answered.
 *
 * What a set-aside coin does show, to anybody, from the offer and the chain:
 *
 *   - the coins exist, in the amount the offer gives, and are unspent
 *   - they belong to the key that made the offer
 *   - they stand behind this offer and no other: the address is made from the
 *     offer's hash, so one coin cannot be shown for two offers
 *
 * What it does not show: that they will stay. The maker can take them back at
 * any moment. Nobody may treat this as a lock, and the swap engine never does:
 * a taker locks only after the real lock is on the chain (engine.ts, rule 1).
 *
 * For the maker it is the one decision: the coins are ready, apart from the
 * rest of the burner, and go from here straight into the lock of whoever takes
 * the offer. A maker's lock can only ever be made from this coin, so there can
 * never be two.
 */
import * as btc from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex, utf8 } from '@scure/base';
import { defaultAddress, parseAddress } from '../keys';
import { CHAINS, dustLimit, type UtxoChainId } from '../networks';
import { TxError, type KeyPair, type PlanOutput, type TxPlan } from '../tx';
import type { HtlcCoin } from './htlc-utxo';
import type { SwapOffer } from './terms';

export interface SetAside {
  chain: UtxoChainId;
  /** The offer's hash, 32 bytes. */
  hash: Uint8Array;
  /** The maker's compressed public key. */
  owner: Uint8Array;
}

const SIGHASH_ALL = 1;
const segwit = (chain: UtxoChainId) => CHAINS[chain].types.includes('wpkh');
const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** What an offer's coins are set aside under. Everything in it is in the offer, so anybody can work out the address. */
export function setAsideOf(o: Pick<SwapOffer, 'hash' | 'give' | 'maker'>): SetAside {
  const chain = o.give.net;
  if (o.give.kind !== 'coin' || (chain !== 'bsty' && chain !== 'btc' && chain !== 'ltc' && chain !== 'doge')) throw new TxError('Only coins on GlobalBoost, Bitcoin, Litecoin and Dogecoin can be set aside for an offer.');
  return { chain, hash: hex.decode(o.hash), owner: hex.decode(o.maker.give) };
}

export function setAsideScript(s: SetAside): Uint8Array {
  if (s.hash.length !== 32) throw new TxError('The offer hash must be 32 bytes.');
  if (s.owner.length !== 33 || (s.owner[0] !== 2 && s.owner[0] !== 3)) throw new TxError('The key of the offer is not a compressed public key.');
  secp256k1.Point.fromBytes(s.owner); // throws when it is not on the curve
  return btc.Script.encode([s.hash, 'DROP', s.owner, 'CHECKSIG']);
}

function payment(s: SetAside) {
  const inner = { type: 'unknown', script: setAsideScript(s) } as unknown as Parameters<typeof btc.p2wsh>[0];
  return segwit(s.chain) ? btc.p2wsh(inner, CHAINS[s.chain].net) : btc.p2sh(inner, CHAINS[s.chain].net);
}
export const setAsideAddress = (s: SetAside): string => payment(s).address!;
export const setAsideOutputScript = (s: SetAside): Uint8Array => payment(s).script;

/**
 * The nonce behind such an offer's secret (derive.ts, deriveSwapSecret), named
 * after the first coin that pays for it. A coin is spent once, so no two
 * offers on a chain share one, and the burner's key and the chain alone are
 * enough to find the coins again when this browser has forgotten the offer.
 * `attempt` counts offers whose transaction never reached a block, so the next
 * one from the same coin gets a name of its own.
 */
export function setAsideNonce(first: { txid: string; vout: number }, attempt = 0): Uint8Array {
  return sha256(utf8.decode(`GlobalBoost Burner/set aside v1/${first.txid}:${first.vout}${attempt ? `/${attempt}` : ''}`)).slice(0, 16);
}
/** How many of those there can be. */
export const SET_ASIDE_ATTEMPTS = 5;

const parse = (rawHex: string) => btc.Transaction.fromRaw(hex.decode(rawHex), { allowUnknownOutputs: true, allowUnknownInputs: true, allowLegacyWitnessUtxo: true, disableScriptCheck: true });

/** What one output of a transaction holds for this offer, read from the raw bytes. Null when it is not this offer's coin. */
export function findSetAside(rawTxHex: string, s: SetAside, vout = 0): HtlcCoin | null {
  const tx = parse(rawTxHex);
  if (vout >= tx.outputsLength) return null;
  const o = tx.getOutput(vout);
  return o.script && eq(o.script, setAsideOutputScript(s)) ? { txid: tx.id, vout, value: Number(o.amount) } : null;
}

/** The coin a transaction spends first. Together with setAsideNonce, the way back to a forgotten offer. */
export function firstCoinOf(rawTxHex: string): { txid: string; vout: number } | null {
  const i = parse(rawTxHex).getInput(0);
  return i.txid && i.index !== undefined ? { txid: hex.encode(i.txid), vout: i.index } : null;
}

/** True when a transaction really spends the coin, whatever a server says about it. */
export function spendsCoin(rawTxHex: string, coin: { txid: string; vout: number }): boolean {
  const tx = parse(rawTxHex);
  return Array.from({ length: tx.inputsLength }, (_, i) => tx.getInput(i)).some((i) => !!i.txid && hex.encode(i.txid) === coin.txid && i.index === coin.vout);
}

/* ---------------- what it costs ---------------- */

/** One set-aside coin into a lock and change: about 190 virtual bytes with SegWit, about 300 bytes without. */
const spendSize = (chain: UtxoChainId) => (segwit(chain) ? 190 : 300);
/** The fee rate the reserve is at least good for. An offer can hang for a week, and fees move. What is not used comes back. */
const RESERVE_RATE: Record<UtxoChainId, number> = { bsty: 10, btc: 25, ltc: 10, doge: 5000 };

/** What is set aside on top of the amount, for the fee of the lock: three times today's fee, and never less than the floor above. */
export const setAsideReserve = (chain: UtxoChainId, feeRate: number): number => Math.ceil(spendSize(chain) * Math.max(feeRate * 3, RESERVE_RATE[chain]));

/* ---------------- spending it ---------------- */

export interface SetAsideSpend {
  from: SetAside;
  coin: HtlcCoin;
  key: KeyPair;
  /** Units per virtual byte. When the reserve cannot pay it, what it can pay is used, as long as the network relays that. */
  feeRate: number;
  /** The swap lock it goes into, and exactly how much that must hold. Left out: everything goes back to the burner. */
  lock?: { to: string; amount: number };
}

/**
 * Moves a set-aside coin: into the lock for a taker, which is always the first
 * output, or back to this burner. There is no third place it can go.
 */
export function buildSetAsideSpend(p: SetAsideSpend): TxPlan<UtxoChainId> {
  const { from, coin, key, lock } = p;
  const { chain } = from;
  const def = CHAINS[chain];
  if (!eq(key.pub, from.owner)) throw new TxError('These coins were set aside by another key.');
  if (!Number.isFinite(p.feeRate) || p.feeRate < def.minFeeRate) throw new TxError('The fee rate is too low for the network to relay.', 'fee');
  const home = defaultAddress(key.pub, chain);
  const dust = dustLimit(home.type, chain);
  if (lock) {
    const dest = parseAddress(lock.to, chain);
    if (!dest || (dest.type !== 'wsh' && dest.type !== 'sh')) throw new TxError('A swap can only lock into a script address.', 'address');
    if (!Number.isSafeInteger(lock.amount) || lock.amount < dustLimit(dest.type, chain)) throw new TxError('That amount cannot be locked.', 'amount');
    if (lock.amount >= coin.value) throw new TxError('Less is set aside than the lock has to hold.', 'funds');
  }
  const script = setAsideScript(from);
  const sw = segwit(chain);

  const build = (outputs: [string, number][]) => {
    const tx = new btc.Transaction({ version: 2, allowUnknownInputs: true, allowUnknownOutputs: true, allowLegacyWitnessUtxo: true });
    const base = { txid: coin.txid, index: coin.vout, sequence: 0xfffffffd, witnessUtxo: { script: setAsideOutputScript(from), amount: BigInt(coin.value) } };
    tx.addInput(sw ? { ...base, witnessScript: script } : { ...base, redeemScript: script });
    for (const [to, value] of outputs) tx.addOutputAddress(to, BigInt(value), def.net);
    const digest = sw
      ? tx.preimageWitnessV0(0, script, SIGHASH_ALL, BigInt(coin.value))
      : (tx as unknown as { preimageLegacy(i: number, s: Uint8Array, h: number): Uint8Array }).preimageLegacy(0, script, SIGHASH_ALL);
    const sig = new Uint8Array([...secp256k1.sign(digest, key.priv, { prehash: false, format: 'der' }), SIGHASH_ALL]);
    if (sw) tx.updateInput(0, { finalScriptWitness: [sig, script] }, true);
    else tx.updateInput(0, { finalScriptSig: btc.Script.encode([sig, script]) }, true);
    return tx;
  };
  // A signature can come out a byte or two longer the second time, so those bytes are paid for up front.
  const cost = (outputs: [string, number][], rate: number) => Math.ceil((build(outputs).vsize + (sw ? 1 : 2)) * rate);

  const spare = coin.value - (lock?.amount ?? 0);
  const fixed: [string, number][] = lock ? [[lock.to, lock.amount]] : [];
  const shape: [string, number][] = [...fixed, [home.address, dust]];
  let fee = cost(shape, p.feeRate);
  let capped = false;
  let outputs: [string, number][];
  if (spare - fee >= dust) outputs = [...fixed, [home.address, spare - fee]];
  else if (lock) {
    // No change worth having: the whole reserve is the fee, whether that is a little more than asked or less.
    capped = spare < cost(fixed, p.feeRate);
    if (spare < cost(fixed, def.minFeeRate)) throw new TxError('What is set aside for the fee does not cover even the lowest one the network relays.', 'fee');
    fee = spare;
    outputs = fixed;
  } else {
    // Going home: pay what is left above the smallest coin the network accepts.
    fee = spare - dust;
    capped = true;
    if (fee < cost(shape, def.minFeeRate)) throw new TxError('What is set aside is smaller than the fee to move it.', 'funds');
    outputs = shape;
  }

  const tx = build(outputs);
  const plan: PlanOutput[] = outputs.map(([address, value], i) => ({ address, value, role: lock && i === 0 ? 'recipient' : 'change', mine: !(lock && i === 0), inscriptions: [] }));
  if (fee !== coin.value - plan.reduce((n, o) => n + o.value, 0) || fee <= 0) throw new TxError('Internal check failed: the fee does not add up. Nothing was sent.');
  return {
    chain, kind: lock ? 'lock' : 'refund',
    inputs: [{ txid: coin.txid, vout: coin.vout, value: coin.value, address: setAsideAddress(from), type: def.types[0], inscriptions: [], note: 'Set aside', foreign: true }],
    outputs: plan, fee, feeRate: fee / tx.vsize, vsize: tx.vsize, txid: tx.id, hex: tx.hex, sent: lock?.amount ?? 0,
    warnings: [
      ...(lock ? ['This locks into a swap. It comes back to you after the refund time if the other side does not complete.'] : []),
      ...(capped ? ['Fees are high right now, and what was set aside only pays for a slower one, so this can take a while.'] : []),
    ],
  };
}
