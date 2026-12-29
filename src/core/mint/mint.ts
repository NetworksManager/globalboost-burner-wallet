/**
 * Creating an inscription, from content to two finished transactions. No
 * network, no React.
 *
 * An inscription comes into being when a coin is spent that was locked to it
 * beforehand. So there are two transactions, and both are built and signed
 * before anybody is asked to agree:
 *
 *   1. "set aside"       in   money coins of the burner
 *      (commit)          out  [one-time address: postage + fee of 2] [change]
 *   2. "put on chain"    in   [one-time address]
 *      (reveal)          out  [the owner: postage]
 *
 * With a parent, the child stays in front and the parent keeps its exact
 * place. The fee comes from a small coin behind it:
 *
 *   1.  out  [one-time address: postage] [carrier: fee of 2] [change]
 *   2.  in   [one-time address] [the parent's coin: V] [carrier]
 *       out  [the owner: postage] [the parent, back home: V]
 *
 * These are the layouts of the GlobalBoost desktop wallet (docs/INSCRIBING.md
 * there). The new inscription is always in the first input at its first boost
 * and without a pointer, so ord-globalboost gives it an ordinary number.
 *
 * Keys. The one-time address can be opened in two ways: by a key that can only
 * publish exactly this inscription, or by a key that takes the money back.
 * Both are derived from the burner's own key and the coin that pays (see
 * derive.ts), so there is nothing extra to keep or to lose. The burner's own
 * public key is not used, although that would be simpler: publishing the
 * inscription shows the address's inner key to everybody, and with the
 * burner's own key anybody could work out all its other addresses, those on
 * Litecoin and Dogecoin included. (Its Taproot addresses on GlobalBoost and
 * Bitcoin can be matched anyway: they hold the same 32 bytes.)
 */
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { schnorr } from '@noble/curves/secp256k1.js';
import { concat, wipe } from '../crypto';
import { deriveSecp } from '../derive';
import { bytesLabel, formatCoin } from '../format';
import { addressesFor, parseAddress, watchList } from '../keys';
import { CHAINS, dustLimit } from '../networks';
import { buildCommit, moneyCoins, TxError, type KeyPair, type PlanInput, type PlanOutput, type TxPlan, type Utxo } from '../tx';
import { LARGE_CONTENT, whyNotMintable } from './content';
import { readEnvelopes, scriptOfWitness, writeEnvelope, type Inscription } from './envelope';

/** Boosts that travel with an inscription: the amount Ordpool and the desktop wallet use. */
export const POSTAGE = 10_000;
/** Heaviest transaction the network passes on. */
const MAX_WEIGHT = 400_000;
/** Below this, an output is not worth its own fee and is not passed on. */
const CARRIER_MIN = 546;
const LEAF_VERSION = 0xc0;
const SEQUENCE = 0xfffffffd;

export interface MintParent {
  id: string;
  /** The coin it sits on. */
  coin: Utxo;
}

export interface MintRequest {
  key: KeyPair;
  utxos: Utxo[];
  /** Without parents: those come from `parent`. */
  inscription: Omit<Inscription, 'parents'>;
  /** Who gets it. */
  to: string;
  feeRate: number;
  /** What the network asks for the next block, to tell when `feeRate` is far above it. */
  goingRate?: number;
  postage?: number;
  parent?: MintParent;
  getRawTx: (txid: string) => Promise<string>;
}

/** What it takes to get the money back when the second transaction never makes it. Nothing secret. */
export interface MintLock {
  /** The coin that paid, which the one-time keys are named after: "txid:vout". */
  payer: string;
  /** Hash of the script that holds the inscription, hex. */
  leaf: string;
  /** The one-time coin. */
  txid: string;
  vout: number;
  value: number;
}

export interface MintPlan {
  /** The id the inscription will have. Certain from the moment both transactions are signed. */
  id: string;
  commit: TxPlan<'bsty'>;
  reveal: TxPlan<'bsty'>;
  lock: MintLock;
  to: string;
  mine: boolean;
  /** Bytes of content. */
  size: number;
  contentType: string | null;
  /** Both network fees. */
  fee: number;
  /** Boosts that stay with the inscription. */
  postage: number;
  feeRate: number;
  parent: string | null;
  warnings: string[];
}

/* ---------------- one-time keys ---------------- */

interface MintKeys {
  /** Opens the script: publishes the inscription. */
  open: Uint8Array;
  /** Takes the money back. */
  back: Uint8Array;
}
const keysFor = (root: Uint8Array, payer: string): MintKeys => ({ open: deriveSecp(root, `mint/${payer}/open`), back: deriveSecp(root, `mint/${payer}/back`) });
const xonly = (priv: Uint8Array) => schnorr.getPublicKey(priv);

/** The one-time address: `back` is its inner key, `script` its only leaf. */
function lockTo(back: Uint8Array, script: Uint8Array) {
  const p = btc.p2tr(xonly(back), { script }, CHAINS.bsty.net, true);
  return { address: p.address!, script: p.script, control: btc.TaprootControlBlock.encode(p.tapLeafScript![0][0]), leaf: p.tapMerkleRoot! };
}

/* ---------------- what it will cost ---------------- */

const varint = (n: number) => (n < 0xfd ? 1 : n <= 0xffff ? 3 : 5);
/** Weight of the plain second transaction: known to the byte before anything is signed. */
export const revealWeight = (script: number, dest: number): number => 4 * (4 + 1 + 41 + 1 + 9 + dest + 4) + 2 + 1 + 65 + varint(script) + script + 34;
/** Virtual size of a coin going in, by address type, signature included. */
const IN: Record<Utxo['type'], number> = { tr: 57.5, wpkh: 68, pkh: 148 };
const OUT = 43;

export interface MintEstimate {
  /** Both network fees, in boosts. */
  fee: number;
  postage: number;
  /** What this burner needs to have ready. */
  need: number;
  have: number;
  enough: boolean;
  /** Virtual size of both transactions. */
  vsize: number;
}

/** What creating an inscription costs, without touching a key. The review shows the exact numbers. */
export function estimateMint(o: { utxos: Utxo[]; inscription: Omit<Inscription, 'parents'>; to?: string; feeRate: number; postage?: number; parent?: MintParent }): MintEstimate {
  const postage = o.postage ?? POSTAGE;
  const script = writeEnvelope(new Uint8Array(32).fill(2), { ...o.inscription, parents: o.parent ? [o.parent.id] : [] }).length;
  const dest = (o.to && parseAddress(o.to, 'bsty')?.script.length) || 34;
  const reveal = Math.ceil(revealWeight(script, dest) / 4 + (o.parent ? IN[o.parent.coin.type] + IN.tr + OUT : 0));
  const coins = moneyCoins(o.utxos);
  const have = coins.reduce((n, u) => n + u.value, 0);
  const revealFee = Math.ceil(reveal * o.feeRate);
  const aside = postage + (o.parent ? Math.max(revealFee, CARRIER_MIN) : revealFee);
  let commit = 10.5 + OUT * (o.parent ? 3 : 2);
  let paid = 0;
  let enough = false;
  for (const u of coins) {
    commit += IN[u.type];
    paid += u.value;
    if ((enough = paid >= aside + Math.ceil(commit * o.feeRate))) break;
  }
  if (!coins.length) commit += IN.tr;
  const fee = aside - postage + Math.ceil(commit * o.feeRate);
  return { fee, postage, need: postage + fee, have, enough, vsize: Math.ceil(commit) + reveal };
}

/* ---------------- building ---------------- */

const sum = (xs: { value: number }[]) => xs.reduce((n, x) => n + x.value, 0);
const broken = (what: string) => new TxError(`Internal check failed: ${what}. Nothing was sent.`);

/** Builds and signs both transactions. Nothing in here is sent, and nothing is built again after the review. */
export async function buildMint(p: MintRequest): Promise<MintPlan> {
  const net = CHAINS.bsty.net;
  const postage = p.postage ?? POSTAGE;
  const { body, contentType } = p.inscription;
  if (body) {
    const why = whyNotMintable({ bytes: body, type: contentType ?? '' });
    if (why) throw new TxError(why);
  }
  const dest = parseAddress(p.to, 'bsty');
  if (!dest) throw new TxError('That is not a GlobalBoost address.', 'address');
  if (!Number.isSafeInteger(postage) || postage < Math.max(CARRIER_MIN, dustLimit(dest.type, 'bsty'))) throw new TxError('That is too little to travel with an inscription.', 'amount');
  const payer = moneyCoins(p.utxos)[0];
  if (!payer) throw new TxError('This burner has no BSTY it can spend yet. Creating an inscription takes a little.', 'funds');
  const parent = p.parent;
  if (parent && !parent.coin.inscriptions.some((i) => i.id === parent.id)) throw new TxError('The parent inscription is not on that coin any more. Refresh and try again.');

  const home = addressesFor(p.key.pub, 'bsty');
  const own = new Set(watchList(p.key.pub, 'bsty').map((w) => w.address));
  const paidBy = `${payer.txid}:${payer.vout}`;
  const keys = keysFor(p.key.priv, paidBy);
  try {
    const wanted: Inscription = { ...p.inscription, parents: parent ? [parent.id] : [] };
    const script = writeEnvelope(xonly(keys.open), wanted);
    const lock = lockTo(keys.back, script);
    const parentRaw = parent?.coin.type === 'pkh' ? await p.getRawTx(parent.coin.txid) : null;
    const mineTr = btc.p2tr(p.key.pub.slice(1), undefined, net).script;
    const mineWpkh = btc.p2wpkh(p.key.pub, net).script;

    /** The second transaction, signed, on top of a first one with this id. */
    const reveal = (txid: string, aside: number, carrier: number): btc.Transaction => {
      const tx = new btc.Transaction({ allowUnknownOutputs: true });
      tx.addInput({ txid, index: 0, sequence: SEQUENCE, witnessUtxo: { script: lock.script, amount: BigInt(aside) } }, true);
      const scripts = [lock.script];
      const amounts = [BigInt(aside)];
      if (parent) {
        const c = parent.coin;
        const base = { txid: c.txid, index: c.vout, sequence: SEQUENCE };
        const amount = BigInt(c.value);
        if (c.type === 'tr') tx.addInput({ ...base, witnessUtxo: { script: mineTr, amount }, tapInternalKey: p.key.pub.slice(1) }, true);
        else if (c.type === 'wpkh') tx.addInput({ ...base, witnessUtxo: { script: mineWpkh, amount } }, true);
        else tx.addInput({ ...base, nonWitnessUtxo: hex.decode(parentRaw!) }, true);
        tx.addInput({ txid, index: 1, sequence: SEQUENCE, witnessUtxo: { script: mineTr, amount: BigInt(carrier) }, tapInternalKey: p.key.pub.slice(1) }, true);
        scripts.push(c.type === 'tr' ? mineTr : c.type === 'wpkh' ? mineWpkh : btc.p2pkh(p.key.pub, net).script, mineTr);
        amounts.push(amount, BigInt(carrier));
      }
      tx.addOutput({ script: dest.script, amount: BigInt(postage) }, true);
      if (parent) tx.addOutputAddress(home.tr, BigInt(parent.coin.value), net);
      const digest = tx.preimageWitnessV1(0, scripts, 0, amounts, undefined, script, LEAF_VERSION);
      const sig = schnorr.sign(digest, keys.open);
      if (!schnorr.verify(sig, digest, xonly(keys.open))) throw broken('a signature does not hold');
      for (let i = 1; i < tx.inputsLength; i++) {
        tx.signIdx(p.key.priv, i);
        tx.finalizeIdx(i);
      }
      tx.updateInput(0, { finalScriptWitness: [sig, script, lock.control] }, true);
      return tx;
    };

    // The size does not depend on what the first transaction is called, so the fee can be set before there is one.
    const probe = reveal('11'.repeat(32), postage + (parent ? 0 : 1), CARRIER_MIN);
    if (probe.weight > MAX_WEIGHT) throw new TxError(`This is too large for one inscription (${bytesLabel(body?.length ?? 0)}).`);
    // A parent on an older address is signed with a signature that can come out a byte or two longer the second time.
    const fee2 = Math.ceil(Math.ceil(probe.weight / 4 + (parent?.coin.type === 'pkh' ? 2 : parent?.coin.type === 'wpkh' ? 0.5 : 0)) * p.feeRate);
    const carrier = Math.max(fee2, CARRIER_MIN);
    const aside = parent ? postage : postage + fee2;
    const commit = await buildCommit({
      chain: 'bsty', key: p.key, utxos: p.utxos, feeRate: p.feeRate, getRawTx: p.getRawTx,
      outputs: [{ address: lock.address, value: aside, note: 'Set aside for it' }, ...(parent ? [{ address: home.tr, value: carrier, note: 'Pays the second fee' }] : [])],
    });
    if (`${commit.inputs[0].txid}:${commit.inputs[0].vout}` !== paidBy) throw broken('another coin would pay');
    const tx = reveal(commit.txid, aside, carrier);

    const input = (i: Omit<PlanInput, 'type' | 'inscriptions'> & Partial<PlanInput>): PlanInput => ({ type: 'tr', inscriptions: [], ...i });
    const inputs: PlanInput[] = [
      // Not in the burner's balance: that was debited by the first transaction.
      input({ txid: commit.txid, vout: 0, value: aside, address: lock.address, note: 'Set aside for it', foreign: true }),
      ...(parent ? [input({ txid: parent.coin.txid, vout: parent.coin.vout, value: parent.coin.value, address: parent.coin.address, type: parent.coin.type, inscriptions: parent.coin.inscriptions.map((i) => i.id), note: 'Its parent' }), input({ txid: commit.txid, vout: 1, value: carrier, address: home.tr, note: 'Pays the fee' })] : []),
    ];
    const id = `${tx.id}i0`;
    const mine = own.has(p.to);
    const outputs: PlanOutput[] = [
      { address: p.to, value: postage, role: 'inscription', mine, inscriptions: [id], note: 'Your inscription' },
      ...(parent ? [{ address: home.tr, value: parent.coin.value, role: 'inscription' as const, mine: true, inscriptions: parent.coin.inscriptions.map((i) => i.id), note: 'The parent, back to you' }] : []),
    ];
    const fee = sum(inputs) - sum(outputs);
    const plan: TxPlan<'bsty'> = { chain: 'bsty', kind: 'reveal', inputs, outputs, fee, feeRate: fee / tx.vsize, vsize: tx.vsize, txid: tx.id, hex: tx.hex, sent: mine ? 0 : postage, warnings: [] };
    checkReveal(plan, wanted, p.feeRate, parent);

    return {
      id, commit, reveal: plan, to: p.to, mine, postage, feeRate: p.feeRate, parent: parent?.id ?? null,
      lock: { payer: paidBy, leaf: hex.encode(lock.leaf), txid: commit.txid, vout: 0, value: aside },
      size: body?.length ?? 0, contentType, fee: commit.fee + fee,
      warnings: [...warningsFor({ size: body?.length ?? 0, fee: commit.fee + fee, feeRate: p.feeRate, goingRate: p.goingRate, have: sum(moneyCoins(p.utxos)), dest: dest.type, mine }), ...(parent && parent.coin.inscriptions.length > 1 ? ['Other inscriptions share a coin with the parent. They move with it, and stay yours.'] : []), ...commit.warnings],
    };
  } finally {
    wipe(keys.open);
    wipe(keys.back);
  }
}

/** Reads the finished transaction back. It must hold exactly what was asked for, and put everything where it was meant to go. */
function checkReveal(plan: TxPlan<'bsty'>, wanted: Inscription, feeRate: number, parent?: MintParent): void {
  const tx = btc.Transaction.fromRaw(hex.decode(plan.hex), { allowUnknownOutputs: true });
  const script = scriptOfWitness(tx.getInput(0).finalScriptWitness);
  const found = script ? readEnvelopes(script) : [];
  const same = (a?: Uint8Array | null, b?: Uint8Array | null) => (!a || !b ? !a === !b : a.length === b.length && a.every((x, i) => x === b[i]));
  const it = found[0];
  if (found.length !== 1 || !same(it.body, wanted.body) || !same(it.metadata, wanted.metadata) || it.contentType !== (wanted.contentType ?? null) || it.metaprotocol !== (wanted.metaprotocol || null) || it.delegate !== (wanted.delegate || null) || it.parents!.join() !== wanted.parents!.join()) throw broken('the inscription reads differently');
  // First in, first out: where the new inscription and the parent's boosts end up.
  const outs = Array.from({ length: tx.outputsLength }, (_, i) => Number(tx.getOutput(i).amount));
  if (outs.length !== plan.outputs.length || outs.some((v, i) => v !== plan.outputs[i].value)) throw broken('the amounts differ');
  if (parent && (plan.inputs[0].value !== outs[0] || plan.inputs[1].value !== outs[1])) throw broken('the parent would move');
  if (plan.inputs[0].value < outs[0] || plan.fee < Math.max(plan.vsize, (plan.vsize - 1) * feeRate) || plan.fee > Math.max(CARRIER_MIN, (plan.vsize + 4) * feeRate + 1)) throw broken('the fee is not right');
}

export function warningsFor(o: { size: number; fee: number; feeRate: number; goingRate?: number; have: number; dest: string; mine: boolean }): string[] {
  const out: string[] = [];
  if (!o.mine) out.push('It goes to an address outside this burner. Check it: an inscription sent to a wrong address cannot be taken back.');
  if (!o.mine && o.dest !== 'tr') out.push('That is not a Taproot address (gb1p…). Some wallets only show inscriptions there, and one that does not know about them may spend it by accident.');
  if (o.size > LARGE_CONTENT) out.push(`This is large: ${bytesLabel(o.size)}. Everybody who runs the network stores it for good, and you pay for every byte.`);
  const times = o.goingRate ? o.feeRate / o.goingRate : 1;
  if (times >= 3) out.push(`You pay ${times >= 10 ? Math.round(times) : Number(times.toFixed(1))} times what the network asks right now.`);
  if (o.fee > o.have * 0.25) out.push(`The network fee, ${formatCoin(o.fee)} BSTY, is more than a quarter of what this burner can spend.`);
  return out;
}

/* ---------------- taking the money back ---------------- */

/**
 * Spends the one-time coin with the key that was kept for this, back to the
 * burner. The inscription is not created, and its content never shows up
 * anywhere. Works from the burner's key and the public facts in `lock`.
 */
export function buildMintRefund(key: KeyPair, lock: MintLock, feeRate: number): TxPlan<'bsty'> {
  const net = CHAINS.bsty.net;
  const to = addressesFor(key.pub, 'bsty').tr;
  const keys = keysFor(key.priv, lock.payer);
  try {
    const inner = xonly(keys.back);
    const root = hex.decode(lock.leaf);
    const tweak = btc.utils.taprootTweakPubkey(inner, root)[0];
    const script = concat(new Uint8Array([0x51, 0x20]), tweak);
    const address = btc.Address(net).encode({ type: 'tr', pubkey: tweak });
    const make = (value: number) => {
      const tx = new btc.Transaction();
      tx.addInput({ txid: lock.txid, index: lock.vout, sequence: SEQUENCE, witnessUtxo: { script, amount: BigInt(lock.value) }, tapInternalKey: inner, tapMerkleRoot: root });
      tx.addOutputAddress(to, BigInt(value), net);
      tx.signIdx(keys.back, 0);
      tx.finalize();
      return tx;
    };
    const fee = Math.ceil(make(lock.value).vsize * feeRate);
    const value = lock.value - fee;
    if (value < dustLimit('tr', 'bsty')) throw new TxError('What was set aside is smaller than the fee to take it back.', 'funds');
    const tx = make(value);
    return {
      chain: 'bsty', kind: 'refund', fee, feeRate: fee / tx.vsize, vsize: tx.vsize, txid: tx.id, hex: tx.hex, sent: 0, warnings: [],
      inputs: [{ txid: lock.txid, vout: lock.vout, value: lock.value, address, type: 'tr', inscriptions: [], note: 'Set aside for it', foreign: true }],
      outputs: [{ address: to, value, role: 'recipient', mine: true, inscriptions: [], note: 'Back to you' }],
    };
  } finally {
    wipe(keys.open);
    wipe(keys.back);
  }
}

