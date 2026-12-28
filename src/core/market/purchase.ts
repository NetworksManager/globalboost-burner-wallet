/**
 * Buying: checking and signing the transaction Ordpool GlobalBoost builds
 * around a seller's offer. No network, no React.
 *
 *   coins in                        coins out
 *   0  yours (lines up)             0  both of those together, back to you
 *   1  yours (lines up)             1  the inscription, to you
 *   2  the seller's inscription     2  the price, to the seller
 *   3+ yours (pay)                  3  change, back to you
 *
 * Boosts flow from inputs to outputs in order. The first two coins fill output
 * 0 exactly, so the seller's coin lands whole in output 1 and the inscription
 * keeps its place on it.
 *
 * The explorer proposes, this file decides. Every line of the proposal is
 * checked against what the person was shown, what the seller signed and what
 * this burner really holds. Then a new transaction is built from the checked
 * numbers and signed: nothing else that may be hidden in the proposal gets
 * anywhere near a key.
 */
import * as btc from '@scure/btc-signer';
import { base64 } from '@scure/base';
import { schnorr } from '@noble/curves/secp256k1.js';
import { formatCoin } from '../format';
import { bytesToHex, watchList } from '../keys';
import { CHAINS } from '../networks';
import { TxError, type KeyPair, type PlanInput, type PlanOutput, type TxPlan, type Utxo } from '../tx';
import { OFFER_SIGHASH, outpoint, readOffer, scriptOf, type OfferedCoin } from './offer';

/** What the person agreed to buy, and on which terms. */
export interface Wanted {
  /** The seller's signed offer. */
  psbt: string;
  coin: OfferedCoin;
  /** Every inscription on that coin. */
  inscriptions: string[];
  /** The price on the page the person looked at. */
  price: number;
  /** The burner's address the money comes from and the change goes to. */
  payFrom: string;
  /** Where the inscription goes. */
  receive: string;
  feeRate: number;
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const sum = (xs: { value: number }[]) => xs.reduce((n, x) => n + x.value, 0);
const refuse = (why: string) => new TxError(`The market sent back something else than you asked for: ${why} Nothing was signed.`);

const HELD: Partial<Record<NonNullable<Utxo['hold']>, string>> = {
  inscription: 'one of your own inscriptions',
  runes: 'a coin that carries runes',
  pledged: 'a coin you promised to a pool',
  immature: 'a mined coin that cannot be spent yet',
};

/** The purchase, checked line by line: the burner's coins in order, and what comes out. */
export interface CheckedPurchase {
  want: Wanted;
  pads: [Utxo, Utxo];
  payments: Utxo[];
  payout: string;
  change: number;
  fee: number;
  signature: Uint8Array;
  sequence: number;
}

/** Reads the explorer's proposal and compares it with what was agreed. Throws the reason when anything differs. */
export function checkPurchase(proposal: string, utxos: Utxo[], want: Wanted): CheckedPurchase {
  const offer = readOffer(want.psbt, want.coin);
  if (offer.price !== want.price) throw refuse(`the seller signed for ${formatCoin(offer.price)} BSTY, not ${formatCoin(want.price)}.`);
  if (utxos.some((u) => outpoint(u) === outpoint(want.coin))) throw new TxError('This is your own offer. You would pay yourself and lose the network fee.');
  let tx: btc.Transaction;
  try {
    tx = btc.Transaction.fromPSBT(base64.decode(proposal.replace(/\s+/g, '')), { allowUnknownOutputs: true, allowLegacyWitnessUtxo: true });
  } catch {
    throw refuse('it cannot be read.');
  }
  if (tx.inputsLength < 4 || (tx.outputsLength !== 3 && tx.outputsLength !== 4)) throw refuse('it does not have the shape of a purchase.');
  if (tx.lockTime !== 0) throw refuse('it could only be sent later.');

  // The coins going in: the seller's at place 2, all others ours, free to spend and each one once.
  const mine: Utxo[] = [];
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    const at = input.txid ? `${bytesToHex(input.txid)}:${input.index}` : '';
    if (i === 2) {
      if (at !== outpoint(want.coin)) throw refuse('it buys a different coin.');
      continue;
    }
    const coin = utxos.find((u) => outpoint(u) === at);
    if (!coin) throw refuse('it spends a coin this burner does not know.');
    if (mine.includes(coin)) throw refuse('it spends a coin twice.');
    if (coin.hold) throw new TxError(`The market wants to pay with ${HELD[coin.hold] ?? 'a coin that is set aside'}. Nothing was signed. Buy with a burner that holds only plain coins.`);
    if (!coin.confirmed) throw new TxError('One of the coins is still waiting for a block. Try again after the next one.');
    if (coin.address !== want.payFrom || coin.type === 'pkh') throw refuse('it pays from another address.');
    mine.push(coin);
  }
  const pads: [Utxo, Utxo] = [mine[0], mine[1]];
  const payments = mine.slice(2);

  // What comes out, one by one.
  const out = (i: number, address: string, value: number | null, what: string): number => {
    const o = tx.getOutput(i);
    if (!o.script || o.amount === undefined || !same(o.script, scriptOf(address))) throw refuse(`${what} goes to another address.`);
    if (value !== null && o.amount !== BigInt(value)) throw refuse(`${what} has another amount.`);
    return Number(o.amount);
  };
  out(0, want.payFrom, sum(pads), 'what comes back to you');
  out(1, want.receive, want.coin.value, 'the inscription');
  out(2, offer.payout, offer.price, 'the payment to the seller');
  const change = tx.outputsLength === 4 ? out(3, want.payFrom, null, 'your change') : 0;

  const fee = sum(payments) - offer.price - change;
  if (fee < 0) throw refuse('the amounts do not add up.');
  return { want, pads, payments, payout: offer.payout, change, fee, signature: offer.signature, sequence: offer.sequence };
}

/** Builds the checked purchase from scratch, signs the burner's coins and returns it as a plan for the preview. */
export function signPurchase(key: KeyPair, c: CheckedPurchase): TxPlan<'bsty'> {
  const net = CHAINS.bsty.net;
  const xonly = key.pub.slice(1);
  const { want } = c;
  const seller = scriptOf(want.coin.address);
  const tx = new btc.Transaction({ version: 2, lockTime: 0 });
  const add = (u: Utxo) =>
    tx.addInput({ txid: u.txid, index: u.vout, sequence: 0xffffffff, ...(u.type === 'tr' ? { witnessUtxo: { script: btc.p2tr(xonly, undefined, net).script, amount: BigInt(u.value) }, tapInternalKey: xonly } : { witnessUtxo: { script: btc.p2wpkh(key.pub, net).script, amount: BigInt(u.value) } }) }, true);
  c.pads.forEach(add);
  tx.addInput({ txid: want.coin.txid, index: want.coin.vout, sequence: c.sequence, witnessUtxo: { script: seller, amount: BigInt(want.coin.value) }, finalScriptWitness: [c.signature] }, true);
  c.payments.forEach(add);
  const back = scriptOf(want.payFrom);
  tx.addOutput({ script: back, amount: BigInt(sum(c.pads)) }, true);
  tx.addOutput({ script: scriptOf(want.receive), amount: BigInt(want.coin.value) }, true);
  tx.addOutput({ script: scriptOf(c.payout), amount: BigInt(want.price) }, true);
  if (c.change > 0) tx.addOutput({ script: back, amount: BigInt(c.change) }, true);

  for (let i = 0; i < tx.inputsLength; i++) {
    if (i === 2) continue;
    // Default and ALL: each signature covers every coin in and every payment out.
    tx.signIdx(key.priv, i);
    tx.finalizeIdx(i);
  }
  const vsize = tx.vsize;
  // Fee and size as they really are. A proposal that quietly pays the miners a fortune stops here.
  if (Number(tx.fee) !== c.fee) throw refuse('the fee does not add up.');
  if (c.fee > Math.max(vsize * want.feeRate * 2, vsize * want.feeRate + 1000)) throw refuse(`the network fee would be ${formatCoin(c.fee)} BSTY, far more than it should be.`);
  // The explorer estimates the size before anything is signed, which can be a few bytes off.
  if (c.fee < vsize - 4) throw refuse('the network fee is too small for the network to pass it on.');
  if (!sellerStillAgrees(tx, c)) throw refuse("the seller's signature does not fit it.");

  const own = new Set(watchList(key.pub, 'bsty').map((w) => w.address));
  const input = (u: Utxo, note: string): PlanInput => ({ txid: u.txid, vout: u.vout, value: u.value, address: u.address, type: u.type, inscriptions: [], note });
  const output = (address: string, value: number, role: PlanOutput['role'], note: string, inscriptions: string[] = []): PlanOutput => ({ address, value, role, mine: own.has(address), inscriptions, note });
  const warnings: string[] = [];
  if (want.inscriptions.length > 1) warnings.push(`This coin carries ${want.inscriptions.length} inscriptions. You get all of them.`);
  if (!own.has(want.receive)) warnings.push('The inscription goes to an address outside this burner. Check that it is yours.');
  return {
    chain: 'bsty',
    kind: 'purchase',
    inputs: [
      ...c.pads.map((u) => input(u, 'Lines it up')),
      { txid: want.coin.txid, vout: want.coin.vout, value: want.coin.value, address: want.coin.address, type: 'tr', inscriptions: want.inscriptions, note: 'From the seller', foreign: true },
      ...c.payments.map((u) => input(u, 'Pays')),
    ],
    outputs: [
      output(want.payFrom, sum(c.pads), 'change', 'Back to you'),
      output(want.receive, want.coin.value, 'inscription', 'Inscription to', want.inscriptions),
      output(c.payout, want.price, 'recipient', 'Price to seller'),
      ...(c.change > 0 ? [output(want.payFrom, c.change, 'change', 'Change, back to you')] : []),
    ],
    fee: c.fee,
    feeRate: c.fee / vsize,
    vsize,
    txid: tx.id,
    hex: tx.hex,
    sent: want.price + (own.has(want.receive) ? 0 : want.coin.value),
    warnings,
  };
}

/** The seller signed "my coin in, my payment out, at the same place". Verifies that inside the finished transaction. */
function sellerStillAgrees(tx: btc.Transaction, c: CheckedPurchase): boolean {
  const scripts: Uint8Array[] = [];
  const amounts: bigint[] = [];
  for (let i = 0; i < tx.inputsLength; i++) {
    const w = tx.getInput(i).witnessUtxo;
    if (!w) return false;
    scripts.push(w.script);
    amounts.push(w.amount);
  }
  try {
    return schnorr.verify(c.signature.subarray(0, 64), tx.preimageWitnessV1(2, scripts, OFFER_SIGHASH, amounts), scripts[2].subarray(2));
  } catch {
    return false;
  }
}
