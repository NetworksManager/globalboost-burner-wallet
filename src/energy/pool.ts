/**
 * Energy pools: many people fund one goal, and nobody holds the money.
 *
 * Bitcoin has had the tool for this since the start, and hardly anyone uses it.
 * A signature can be made with the flags ALL | ANYONECANPAY: it fixes every
 * output but only its own input. So each person signs a coin of theirs into a
 * transaction that has exactly one output, the goal, paid to the beneficiary.
 * Alone, such a transaction is invalid, because it pays out more than comes in.
 * Once enough pledges are gathered it balances, and anyone may put the pieces
 * together and send it. Until that moment every coin is still in its owner's
 * wallet, and spending it takes the pledge back.
 *
 * All or nothing, no steward to trust, no contract, no server. Pledges are a
 * few hundred bytes, so they travel over a Bluetooth mesh and can be collected
 * with no internet at all. It works on GlobalBoost and Bitcoin as they are.
 */
import * as btc from '@scure/btc-signer';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taprootTweakPrivKey } from '@scure/btc-signer/utils.js';
import { concat, text, wipe } from '../core/crypto';
import { bytesToHex, hexToBytes, parseAddress, taprootOutputKey } from '../core/keys';
import { CHAIN_IDS, CHAINS, dustLimit, type ChainId } from '../core/networks';
import type { KeyPair } from '../core/tx';
import { decodeTlv, encodeTlv } from '../mesh/tlv';

const ALL_ANYONECANPAY = 0x81;
const SEQUENCE = 0xfffffffd;
const TAG = 'GlobalBoost Burner/pool v1';

/** Virtual bytes of one pledge input: outpoint, sequence and a 65-byte Taproot signature. */
export const INPUT_VSIZE = 57.75;
const BASE_VSIZE = 10.5;
export const MAX_PLEDGES = 200;

export interface Pool {
  /** Hash of everything below: change anything and it is another pool. */
  id: string;
  chain: ChainId;
  title: string;
  /** Who receives the goal. */
  to: string;
  goal: number;
  /** Units per virtual byte the finished transaction pays. */
  feeRate: number;
  /** Unix seconds. After this, wallets stop gathering. */
  deadline: number;
  createdAt: number;
  /** Taproot output key of the burner that started it. */
  steward: string;
  sig: Uint8Array;
}

export interface Pledge {
  /** Hash of pool and coin: one coin, one pledge. */
  id: string;
  poolId: string;
  txid: string;
  vout: number;
  value: number;
  /** Taproot output key that owns the coin. */
  key: string;
  sig: Uint8Array;
  /** The transaction that made the coin, when it may not be on the network yet. */
  parent?: Uint8Array;
}

const u = (n: number, bytes: number): Uint8Array => {
  const out = new Uint8Array(bytes);
  for (let i = bytes - 1; i >= 0; i--, n = Math.floor(n / 256)) out[i] = n % 256;
  return out;
};
const n = (d: Uint8Array): number => d.reduce((a, b) => a * 256 + b, 0);

/* ---------------- the numbers ---------------- */

function scriptOf(p: Pick<Pool, 'to' | 'chain'>): Uint8Array {
  const a = parseAddress(p.to, p.chain);
  if (!a) throw new Error('The pool pays to an address that is not valid.');
  return a.script;
}
/** What one more pledge adds to the fee. Every pledger covers their own. */
export function inputFee(p: Pick<Pool, 'feeRate'>): number {
  return Math.ceil(INPUT_VSIZE * p.feeRate);
}
/** Fee for the rest of the transaction, shared by the pool. */
export function baseFee(p: Pick<Pool, 'feeRate' | 'to' | 'chain'>): number {
  return Math.ceil((BASE_VSIZE + 9 + scriptOf(p).length) * p.feeRate);
}
/** What must come together: the goal and the shared part of the fee. */
export function target(p: Pool): number {
  return p.goal + baseFee(p);
}
/** What a pledge counts for: its coin less the fee for including it. */
export function weight(p: Pool, pledge: Pick<Pledge, 'value'>): number {
  return Math.max(0, pledge.value - inputFee(p));
}
export function gathered(p: Pool, pledges: Pledge[]): number {
  return pledges.reduce((sum, x) => sum + weight(p, x), 0);
}
export function remaining(p: Pool, pledges: Pledge[]): number {
  return Math.max(0, target(p) - gathered(p, pledges));
}
/** Size of the coin that has to exist to pledge `amount`. */
export function coinFor(p: Pool, amount: number): number {
  return amount + inputFee(p);
}
/** Smallest pledge worth making: its coin has to be above the dust limit. */
export function minPledge(p: Pool): number {
  return Math.max(1, dustLimit('tr') - inputFee(p));
}

/* ---------------- the pool itself ---------------- */

type PoolTerms = Omit<Pool, 'id' | 'sig'>;

function encodeTerms(t: PoolTerms): Uint8Array {
  return encodeTlv(
    [[1, u(CHAIN_IDS.indexOf(t.chain), 1)], [2, text.enc(t.title)], [3, text.enc(t.to)], [4, u(t.goal, 8)], [5, u(t.feeRate, 2)], [6, u(t.deadline, 4)], [7, u(t.createdAt, 4)], [8, hexToBytes(t.steward)]],
    1,
  );
}

export function createPool(key: KeyPair, t: Omit<PoolTerms, 'steward' | 'createdAt'>, now = Math.floor(Date.now() / 1000)): Pool {
  const terms: PoolTerms = { ...t, title: cleanTitle(t.title), feeRate: Math.max(1, Math.ceil(t.feeRate)), createdAt: now, steward: bytesToHex(taprootOutputKey(key.pub)) };
  const problem = poolProblem(terms, now);
  if (problem) throw new Error(problem);
  const id = schnorr.utils.taggedHash(TAG, encodeTerms(terms));
  const tweaked = taprootTweakPrivKey(key.priv);
  try {
    return { ...terms, id: bytesToHex(id), sig: schnorr.sign(id, tweaked) };
  } finally {
    wipe(tweaked);
  }
}

const cleanTitle = (s: string): string => {
  const t = [...s.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, 60).join('');
  return t || 'Pool';
};

function poolProblem(t: PoolTerms, now: number): string | null {
  const dest = parseAddress(t.to, t.chain);
  if (!dest || dest.type === 'unknown') return `That is not a ${CHAINS[t.chain].name} address.`;
  if (!Number.isSafeInteger(t.goal) || t.goal < 1000 || t.goal > 21e14) return 'Enter a goal.';
  if (t.feeRate < 1 || t.feeRate > 2000) return 'The fee rate is out of range.';
  if (t.deadline <= t.createdAt || t.deadline > now + 60 * 86400) return 'A pool can run for up to 60 days.';
  return null;
}

export function encodePool(p: Pool): Uint8Array {
  return concat(p.sig, encodeTerms(p));
}

export function decodePool(d: Uint8Array, now = Math.floor(Date.now() / 1000)): Pool | null {
  try {
    const r = new Map(decodeTlv(d.subarray(64), 1) ?? []);
    const chain = CHAIN_IDS[n(r.get(1)!)];
    const steward = r.get(8)!;
    const terms: PoolTerms = { chain, title: cleanTitle(text.dec(r.get(2)!)), to: text.dec(r.get(3)!), goal: n(r.get(4)!), feeRate: n(r.get(5)!), deadline: n(r.get(6)!), createdAt: n(r.get(7)!), steward: bytesToHex(steward) };
    if (!chain || steward.length !== 32 || poolProblem(terms, now)) return null;
    const id = schnorr.utils.taggedHash(TAG, encodeTerms(terms));
    const sig = d.slice(0, 64);
    return schnorr.verify(sig, id, steward) ? { ...terms, id: bytesToHex(id), sig } : null;
  } catch {
    return null;
  }
}

/* ---------------- pledges ---------------- */

export function pledgeId(poolId: string, txid: string, vout: number): string {
  return bytesToHex(schnorr.utils.taggedHash(TAG + '/pledge', concat(hexToBytes(poolId), hexToBytes(txid), u(vout, 4))));
}

/** The message a pledge signs: this one coin in, the whole goal out. */
function pledgeHash(p: Pool, coin: { txid: string; vout: number; value: number }, outputKey: Uint8Array): Uint8Array {
  const script = concat(new Uint8Array([0x51, 0x20]), outputKey);
  const tx = new btc.Transaction({ version: 2, lockTime: 0 });
  tx.addInput({ txid: coin.txid, index: coin.vout, sequence: SEQUENCE, witnessUtxo: { script, amount: BigInt(coin.value) } });
  tx.addOutput({ script: scriptOf(p), amount: BigInt(p.goal) });
  return tx.preimageWitnessV1(0, [script], ALL_ANYONECANPAY, [BigInt(coin.value)]);
}

export function makePledge(key: KeyPair, p: Pool, coin: { txid: string; vout: number; value: number }, parent?: Uint8Array): Pledge {
  const outputKey = taprootOutputKey(key.pub);
  const tweaked = taprootTweakPrivKey(key.priv);
  try {
    const sig = concat(schnorr.sign(pledgeHash(p, coin, outputKey), tweaked), new Uint8Array([ALL_ANYONECANPAY]));
    return { id: pledgeId(p.id, coin.txid, coin.vout), poolId: p.id, txid: coin.txid, vout: coin.vout, value: coin.value, key: bytesToHex(outputKey), sig, ...(parent ? { parent } : {}) };
  } finally {
    wipe(tweaked);
  }
}

/** Checks everything that can be checked without a network: the signature really commits this coin to this goal. */
export function checkPledge(p: Pool, x: Pledge): boolean {
  try {
    if (x.poolId !== p.id || x.id !== pledgeId(p.id, x.txid, x.vout) || x.sig.length !== 65 || x.sig[64] !== ALL_ANYONECANPAY || weight(p, x) < 1) return false;
    const outputKey = hexToBytes(x.key);
    if (x.parent) {
      const made = btc.Transaction.fromRaw(x.parent, { allowUnknownOutputs: true });
      const o = made.id === x.txid && x.vout < made.outputsLength ? made.getOutput(x.vout) : null;
      if (!o || Number(o.amount) !== x.value || bytesToHex(o.script!) !== '5120' + x.key) return false;
    }
    return schnorr.verify(x.sig.slice(0, 64), pledgeHash(p, x, outputKey), outputKey);
  } catch {
    return false;
  }
}

export function encodePledge(x: Pledge): Uint8Array {
  return encodeTlv([[1, hexToBytes(x.poolId)], [2, hexToBytes(x.txid)], [3, u(x.vout, 4)], [4, u(x.value, 8)], [5, hexToBytes(x.key)], [6, x.sig], ...(x.parent ? ([[7, x.parent]] as [number, Uint8Array][]) : [])], 2);
}

export function decodePledge(d: Uint8Array): Pledge | null {
  try {
    const r = new Map(decodeTlv(d, 2) ?? []);
    const [poolId, txid, vout, value, key, sig] = [1, 2, 3, 4, 5, 6].map((t) => r.get(t)!);
    if (poolId.length !== 32 || txid.length !== 32 || key.length !== 32 || sig.length !== 65 || !Number.isSafeInteger(n(value))) return null;
    const p = { poolId: bytesToHex(poolId), txid: bytesToHex(txid), vout: n(vout), value: n(value), key: bytesToHex(key), sig, ...(r.get(7) ? { parent: r.get(7)! } : {}) };
    return { ...p, id: pledgeId(p.poolId, p.txid, p.vout) };
  } catch {
    return null;
  }
}

/* ---------------- putting it together ---------------- */

export interface FilledPool {
  txid: string;
  hex: string;
  fee: number;
  used: Pledge[];
}

/**
 * Joins pledges into the finished transaction, or returns null while they do
 * not reach the goal. The largest go first and the rest stay out once the goal
 * is met, so as little as possible is overpaid. Whatever is over goes to the
 * miners: the outputs are fixed, so there is no change.
 */
export function assemble(p: Pool, pledges: Pledge[]): FilledPool | null {
  const used: Pledge[] = [];
  let sum = 0;
  const goal = target(p);
  // The order is fixed by value and ID, so everyone with the same pledges makes the same transaction.
  for (const x of [...pledges].sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1))) {
    if (sum >= goal) break;
    if (used.length >= MAX_PLEDGES) return null;
    used.push(x);
    sum += weight(p, x);
  }
  if (sum < goal) return null;
  // Drop anything that turned out not to be needed.
  for (const x of [...used].reverse()) {
    if (sum - weight(p, x) >= goal) {
      used.splice(used.indexOf(x), 1);
      sum -= weight(p, x);
    }
  }
  const raw = btc.RawTx.encode({
    version: 2,
    segwitFlag: true,
    inputs: used.map((x) => ({ txid: hexToBytes(x.txid), index: x.vout, finalScriptSig: new Uint8Array(), sequence: SEQUENCE })),
    outputs: [{ amount: BigInt(p.goal), script: scriptOf(p) }],
    witnesses: used.map((x) => [x.sig]),
    lockTime: 0,
  });
  const tx = btc.Transaction.fromRaw(raw, { allowUnknownOutputs: true });
  return { txid: tx.id, hex: bytesToHex(raw), fee: used.reduce((s, x) => s + x.value, 0) - p.goal, used };
}

/** Whether `raw` is this pool's finished transaction: the one output, and only pledges we have checked. Returns its id. */
export function completes(p: Pool, pledges: Pledge[], raw: Uint8Array): string | null {
  try {
    const tx = btc.Transaction.fromRaw(raw, { allowUnknownOutputs: true });
    const o = tx.getOutput(0);
    if (tx.outputsLength !== 1 || Number(o.amount) !== p.goal || bytesToHex(o.script!) !== bytesToHex(scriptOf(p))) return null;
    for (let i = 0; i < tx.inputsLength; i++) {
      const inp = tx.getInput(i);
      const x = pledges.find((y) => y.txid === bytesToHex(inp.txid!) && y.vout === inp.index);
      if (!x || bytesToHex(inp.finalScriptWitness?.[0] ?? new Uint8Array()) !== bytesToHex(x.sig)) return null;
    }
    return tx.id;
  } catch {
    return null;
  }
}
