/**
 * Selling: the offer a seller signs, as Ordpool GlobalBoost expects it
 * (ordpool-globalboost, docs/MARKETPLACE.md). No network, no React.
 *
 * An offer is a partially signed transaction with one input, the Taproot coin
 * that carries the inscription, and one output, the price paid to the seller.
 * It is signed SINGLE|ANYONECANPAY: "this coin of mine may be spent by any
 * transaction that pays me this much, here". A buyer can add everything else
 * around it, and nobody can change the price or the address.
 *
 * Built here instead of asked for from the explorer, so nothing goes online
 * before the person has seen the offer and agreed. The result is byte for byte
 * what the explorer would have prepared, plus the signature.
 */
import * as btc from '@scure/btc-signer';
import { base64 } from '@scure/base';
import { schnorr } from '@noble/curves/secp256k1.js';
import { taprootTweakPrivKey } from '@scure/btc-signer/utils.js';
import { concat, wipe } from '../crypto';
import { formatCoin, inUnits } from '../format';
import { bytesToHex, parseAddress, taprootOutputKey, watchList } from '../keys';
import { CHAINS } from '../networks';
import { TxError, type KeyPair, type Utxo } from '../tx';

/** SINGLE | ANYONECANPAY. */
export const OFFER_SIGHASH = 0x83;
/** Smallest price the marketplace takes. */
export const MIN_PRICE = 546;
/** All the BSTY there will ever be. */
const MAX_MONEY = 24_000_000n * 100_000_000n;
const SEQUENCE_FINAL = 0xffffffff;

/** A coin with an inscription on it, as an offer names it. */
export interface OfferedCoin {
  txid: string;
  vout: number;
  value: number;
  /** Taproot address that holds it. */
  address: string;
}

/** Everything an offer says, in the words of the review screen. */
export interface OfferDraft {
  coin: OfferedCoin;
  /** Every inscription on the coin. They are sold together. */
  inscriptions: string[];
  price: number;
  payout: string;
  /** False: the money goes to an address this burner has no key for. */
  payoutMine: boolean;
  warnings: string[];
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export function scriptOf(address: string, what = 'That'): Uint8Array {
  const a = parseAddress(address, 'bsty');
  if (!a || a.type === 'unknown') throw new TxError(`${what} is not a GlobalBoost address.`, 'address');
  return a.script;
}

/** Why a coin cannot be offered right now, or null when it can. */
export function whyNotSellable(coin: Utxo | undefined): string | null {
  if (!coin) return 'The coin that carries this inscription is not in this burner right now. Refresh and try again.';
  if (!coin.inscriptions.length) return 'This coin carries no inscription, so there is nothing to sell.';
  if (coin.type !== 'tr') return 'It sits on an older kind of address. The market only takes inscriptions on a Taproot address (gb1p…). Move it there first.';
  if (!coin.confirmed) return 'It has only just arrived. It can be sold once the next block has it.';
  return null;
}

/** Works out an offer and everything worth knowing about it. Signs nothing. */
export function draftOffer(pub: Uint8Array, coin: Utxo | undefined, price: number, payout: string): OfferDraft {
  const why = whyNotSellable(coin);
  if (why || !coin) throw new TxError(why ?? '');
  if (!Number.isSafeInteger(price) || price <= 0) throw new TxError('Enter a price.', 'amount');
  if (price < MIN_PRICE) throw new TxError(`The lowest price the market takes is ${inUnits(MIN_PRICE, 'bsty')}.`, 'amount');
  if (BigInt(price) > MAX_MONEY) throw new TxError('That is more than all the BSTY there will ever be.', 'amount');
  if (price < coin.value) {
    throw new TxError(`This inscription sits on ${inUnits(coin.value, 'bsty')}, and they go to the buyer with it. Below that price you would be paying the buyer.`, 'amount');
  }
  const to = payout.trim();
  scriptOf(to, 'The address to be paid at');
  const payoutMine = watchList(pub, 'bsty').some((w) => w.address === to);
  const warnings: string[] = [];
  if (coin.inscriptions.length > 1) warnings.push(`This coin carries ${coin.inscriptions.length} inscriptions. All of them are sold together, for this one price.`);
  if (!payoutMine) warnings.push('The money goes to an address outside this burner. Check it: a payment to a wrong address cannot be taken back.');
  // The usual postage is 10,000 boosts. Far more than that is money somebody forgot was there.
  if (coin.value > 100_000) warnings.push(`The buyer also gets the ${formatCoin(coin.value)} BSTY this inscription sits on. That is more than usual.`);
  return { coin: { txid: coin.txid, vout: coin.vout, value: coin.value, address: coin.address }, inscriptions: coin.inscriptions.map((i) => i.id), price, payout: to, payoutMine, warnings };
}

/** The unsigned transaction of an offer: version 2, no lock time, one coin in, one payment out. */
function offerTx(coin: OfferedCoin, price: number, payout: string, tapKeySig?: Uint8Array): btc.Transaction {
  const script = scriptOf(coin.address);
  const tx = new btc.Transaction({ version: 2, lockTime: 0 });
  tx.addOutput({ script: scriptOf(payout), amount: BigInt(price) });
  tx.addInput({ txid: coin.txid, index: coin.vout, sequence: SEQUENCE_FINAL, witnessUtxo: { script, amount: BigInt(coin.value) }, sighashType: OFFER_SIGHASH, ...(tapKeySig ? { tapKeySig } : {}) }, true);
  return tx;
}

const digest = (tx: btc.Transaction, coin: Pick<OfferedCoin, 'value'>, script: Uint8Array) => tx.preimageWitnessV1(0, [script], OFFER_SIGHASH, [BigInt(coin.value)]);

/** The offer before it is signed, as the explorer's own /market/sell/prepare would give it. */
export const unsignedOffer = (d: Pick<OfferDraft, 'coin' | 'price' | 'payout'>): string => base64.encode(offerTx(d.coin, d.price, d.payout).toPSBT());

/**
 * Signs an offer and returns it as the base64 PSBT the marketplace takes.
 *
 * The PSBT is public from then on, so it carries nothing but the coin, the
 * payment and the signature. In particular not the burner's untweaked public
 * key, which wallets usually put there: with it, anybody could work out the
 * burner's other addresses, on GlobalBoost and on every chain that shares its key.
 */
export function signOffer(key: KeyPair, d: Pick<OfferDraft, 'coin' | 'price' | 'payout'>): string {
  const outputKey = taprootOutputKey(key.pub);
  const script = concat(new Uint8Array([0x51, 0x20]), outputKey);
  if (!same(script, scriptOf(d.coin.address))) throw new TxError('This burner does not hold the key for that coin.');
  const tweaked = taprootTweakPrivKey(key.priv);
  try {
    const sig = concat(schnorr.sign(digest(offerTx(d.coin, d.price, d.payout), d.coin, script), tweaked), new Uint8Array([OFFER_SIGHASH]));
    const psbt = base64.encode(offerTx(d.coin, d.price, d.payout, sig).toPSBT());
    // Read it back the way everybody else will. A signature that does not hold must never leave.
    const back = readOffer(psbt, d.coin);
    if (back.price !== d.price || back.payout !== d.payout) throw new TxError('Internal check failed: the signed offer says something else. Nothing was sent.');
    return psbt;
  } finally {
    wipe(tweaked);
  }
}

export interface ReadOffer {
  price: number;
  payout: string;
  /** 65 bytes: the signature and its type. */
  signature: Uint8Array;
  sequence: number;
}

/**
 * Checks a signed offer against the coin it is supposed to sell, with the same
 * rules the explorer applies. A buyer runs this too: what counts is what the
 * seller signed, not what a page says about it.
 */
export function readOffer(psbt: string, coin: OfferedCoin): ReadOffer {
  const bad = (why: string) => new TxError(`This offer does not check out: ${why}`);
  let tx: btc.Transaction;
  try {
    tx = btc.Transaction.fromPSBT(base64.decode(psbt.replace(/\s+/g, '')), { allowUnknownOutputs: true, allowLegacyWitnessUtxo: true });
  } catch {
    throw bad('it cannot be read.');
  }
  if (tx.inputsLength !== 1 || tx.outputsLength !== 1 || tx.version !== 2 || tx.lockTime !== 0) throw bad('it is not one coin for one payment.');
  const input = tx.getInput(0);
  const script = scriptOf(coin.address);
  if (script.length !== 34 || script[0] !== 0x51) throw bad('the coin is not on a Taproot address.');
  if (!input.txid || bytesToHex(input.txid) !== coin.txid || input.index !== coin.vout) throw bad('it sells a different coin.');
  if (!input.witnessUtxo || input.witnessUtxo.amount !== BigInt(coin.value) || !same(input.witnessUtxo.script, script)) throw bad('it describes the coin wrongly.');
  const out = tx.getOutput(0);
  if (!out.script || out.amount === undefined || out.amount < BigInt(MIN_PRICE) || out.amount > MAX_MONEY) throw bad('the price is out of range.');
  let payout: string;
  try {
    payout = btc.Address(CHAINS.bsty.net).encode(btc.OutScript.decode(out.script));
  } catch {
    throw bad('the seller is paid at something that is not an address.');
  }
  // Wallets hand the signature back either way.
  const signature = input.tapKeySig ?? (input.finalScriptWitness?.length === 1 ? input.finalScriptWitness[0] : undefined);
  if (!signature) throw bad('it is not signed.');
  if (signature.length !== 65 || signature[64] !== OFFER_SIGHASH) throw bad('it is signed in a way that does not allow a sale.');
  let valid = false;
  try {
    valid = schnorr.verify(signature.subarray(0, 64), digest(tx, coin, script), script.subarray(2));
  } catch {
    valid = false;
  }
  if (!valid) throw bad('the signature is not from the owner of the inscription.');
  return { price: Number(out.amount), payout, signature, sequence: input.sequence ?? SEQUENCE_FINAL };
}

/** "txid:vout" */
export const outpoint = (c: { txid: string; vout: number }): string => `${c.txid}:${c.vout}`;
