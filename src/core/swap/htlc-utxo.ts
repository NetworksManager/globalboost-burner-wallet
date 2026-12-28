/**
 * The hash-timelock on Bitcoin-style chains: one output script, two ways out.
 *
 *   OP_IF
 *     OP_SIZE 32 OP_EQUALVERIFY OP_SHA256 <hash> OP_EQUALVERIFY <recipient key>
 *   OP_ELSE
 *     <refund time> OP_CHECKLOCKTIMEVERIFY OP_DROP <sender key>
 *   OP_ENDIF
 *   OP_CHECKSIG
 *
 * The recipient spends it with the 32-byte secret behind the hash, at any time.
 * The sender spends it back once the refund time has passed. Nobody else can
 * spend it at all, and there is nothing else in it: no third key, no fee, no
 * server. It uses only rules these chains have enforced for years, so it works
 * on GlobalBoost, Bitcoin and Litecoin as SegWit (P2WSH), and on Dogecoin,
 * which has no SegWit, as P2SH.
 *
 * The secret must be exactly 32 bytes. Without that check a secret could be
 * made too large for the other chain to accept, leaving one side unable to
 * collect.
 *
 * Inscriptions: tx.ts `buildLock` puts the inscribed coin in first and the lock
 * out first, with a reserve behind it. Redeem and refund here spend that one
 * output into one output, and take the fee from the end of it. Units flow first
 * in, first out, so every inscribed unit keeps its position from the owner's
 * coin, through the lock, to whoever ends up with it. `keep` is the size of the
 * original coin: the builders refuse to cut into it.
 */
import * as btc from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { parseAddress } from '../keys';
import { CHAINS, dustLimit, type UtxoChainId } from '../networks';
import type { KeyPair } from '../tx';
import type { LockView } from './engine';

export interface UtxoHtlc {
  chain: UtxoChainId;
  /** SHA-256 of the secret, 32 bytes. */
  hash: Uint8Array;
  /** Compressed public key that may collect with the secret. */
  recipient: Uint8Array;
  /** Compressed public key that may take it back after `locktime`. */
  sender: Uint8Array;
  /** Unix seconds. */
  locktime: number;
}

/** The coin a lock transaction made. */
export interface HtlcCoin {
  txid: string;
  vout: number;
  value: number;
}

export interface HtlcSpend {
  hex: string;
  txid: string;
  fee: number;
  vsize: number;
  /** What arrives at `to`. */
  value: number;
  to: string;
  /** True when the lock could not pay the rate that was asked for, and a lower fee was used. */
  capped: boolean;
}

const SIGHASH_ALL = 1;
/** Times below this are block heights to the network. A swap always uses clock time. */
const LOCKTIME_IS_TIME = 500_000_000;

export class HtlcError extends Error {}

function check(h: UtxoHtlc): void {
  if (h.hash.length !== 32) throw new HtlcError('The swap hash must be 32 bytes.');
  for (const k of [h.recipient, h.sender]) {
    if (k.length !== 33 || (k[0] !== 2 && k[0] !== 3)) throw new HtlcError('A swap key is not a compressed public key.');
    secp256k1.Point.fromBytes(k); // throws when it is not on the curve
  }
  if (!Number.isSafeInteger(h.locktime) || h.locktime < LOCKTIME_IS_TIME || h.locktime > 0xffffffff) throw new HtlcError('The refund time is not a valid clock time.');
}

/** The script itself. Both sides build it from the agreed terms and must get the same bytes. */
export function htlcScript(h: UtxoHtlc): Uint8Array {
  check(h);
  return btc.Script.encode(['IF', 'SIZE', 32, 'EQUALVERIFY', 'SHA256', h.hash, 'EQUALVERIFY', h.recipient, 'ELSE', h.locktime, 'CHECKLOCKTIMEVERIFY', 'DROP', h.sender, 'ENDIF', 'CHECKSIG']);
}

const segwit = (chain: UtxoChainId) => CHAINS[chain].types.includes('wpkh');

function payment(h: UtxoHtlc) {
  const inner = { type: 'unknown', script: htlcScript(h) } as unknown as Parameters<typeof btc.p2wsh>[0];
  return segwit(h.chain) ? btc.p2wsh(inner, CHAINS[h.chain].net) : btc.p2sh(inner, CHAINS[h.chain].net);
}

/** The address a lock pays into. */
export const htlcAddress = (h: UtxoHtlc): string => payment(h).address!;
/** The output script of that address. */
export const htlcOutputScript = (h: UtxoHtlc): Uint8Array => payment(h).script;

const eq = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const parse = (rawHex: string) => btc.Transaction.fromRaw(hex.decode(rawHex), { allowUnknownOutputs: true, allowUnknownInputs: true, allowLegacyWitnessUtxo: true, disableScriptCheck: true });

/**
 * Finds the lock in a transaction: the output that pays exactly this script.
 * This is how a side checks the other side's lock from the raw bytes, without
 * believing anyone's description of it.
 */
export function findHtlcOutput(rawTxHex: string, h: UtxoHtlc): HtlcCoin | null {
  const want = htlcOutputScript(h);
  const tx = parse(rawTxHex);
  for (let i = 0; i < tx.outputsLength; i++) {
    const o = tx.getOutput(i);
    if (o.script && eq(o.script, want)) return { txid: tx.id, vout: i, value: Number(o.amount) };
  }
  return null;
}

/**
 * True when the lock is the first output and the transaction's first input
 * spends `carried`: the shape that keeps an inscription in place (first in,
 * first out). Whether that coin really carried the inscription is a question
 * for the index, asked separately.
 */
export function carriesFirstInput(rawTxHex: string, h: UtxoHtlc, carried: { txid: string; vout: number }): boolean {
  const tx = parse(rawTxHex);
  const first = tx.getInput(0);
  return findHtlcOutput(rawTxHex, h)?.vout === 0 && !!first.txid && hex.encode(first.txid) === carried.txid && first.index === carried.vout;
}

interface SpendRequest {
  htlc: UtxoHtlc;
  coin: HtlcCoin;
  key: KeyPair;
  /** Where it goes: an address on the same chain. */
  to: string;
  /** Units per virtual byte. */
  feeRate: number;
  /** Units at the front of the coin that must arrive untouched (the size of the inscribed coin that was locked). */
  keep?: number;
  /**
   * When the lock cannot pay `feeRate`, pay what it can instead of failing, as
   * long as the network still relays it. From an inscription's lock that is the
   * whole reserve, and from a lock of coins at most half of them.
   */
  capFee?: boolean;
}

function spend(p: SpendRequest, secret: Uint8Array | null): HtlcSpend {
  const { htlc, coin } = p;
  const script = htlcScript(htlc);
  const dest = parseAddress(p.to, htlc.chain);
  if (!dest) throw new HtlcError(`That is not a ${CHAINS[htlc.chain].name} address.`);
  if (!Number.isFinite(p.feeRate) || p.feeRate < CHAINS[htlc.chain].minFeeRate) throw new HtlcError('The fee rate is too low for the network to relay.');
  const who = secret ? htlc.recipient : htlc.sender;
  if (!eq(p.key.pub, who)) throw new HtlcError(secret ? 'This lock pays to another key.' : 'This lock was made by another key.');
  if (secret && (secret.length !== 32 || !eq(sha256(secret), htlc.hash))) throw new HtlcError('That is not the secret for this swap.');
  const net = CHAINS[htlc.chain].net;
  const sw = segwit(htlc.chain);

  const build = (fee: number) => {
    // A refund is only valid from the refund time on: the lock time says so, and the sequence switches it on.
    const tx = new btc.Transaction({ version: 2, lockTime: secret ? 0 : htlc.locktime, allowUnknownInputs: true, allowUnknownOutputs: true, allowLegacyWitnessUtxo: true });
    // This sequence also lets the same spend be sent again at a better fee while it waits for a block.
    const base = { txid: coin.txid, index: coin.vout, sequence: 0xfffffffd, witnessUtxo: { script: htlcOutputScript(htlc), amount: BigInt(coin.value) } };
    tx.addInput(sw ? { ...base, witnessScript: script } : { ...base, redeemScript: script });
    tx.addOutputAddress(p.to, BigInt(coin.value - fee), net);
    const digest = sw
      ? tx.preimageWitnessV0(0, script, SIGHASH_ALL, BigInt(coin.value))
      : (tx as unknown as { preimageLegacy(i: number, s: Uint8Array, h: number): Uint8Array }).preimageLegacy(0, script, SIGHASH_ALL);
    const der = secp256k1.sign(digest, p.key.priv, { prehash: false, format: 'der' });
    const sig = new Uint8Array(der.length + 1);
    sig.set(der);
    sig[der.length] = SIGHASH_ALL;
    // With the secret: take the first branch. Without: an empty value takes the second.
    const stack = secret ? [sig, secret, new Uint8Array([1])] : [sig, new Uint8Array()];
    if (sw) tx.updateInput(0, { finalScriptWitness: [...stack, script] }, true);
    else tx.updateInput(0, { finalScriptSig: btc.Script.encode(secret ? [sig, secret, 1, script] : [sig, 0, script]) }, true);
    return tx;
  };

  // Sign once to learn the size, then again with the fee in. A signature can come out a byte or two longer the
  // second time, so those bytes are paid for up front: the rate never lands under what was asked.
  const paid = build(0).vsize + (sw ? 1 : 2);
  const dust = dustLimit(dest.type, htlc.chain);
  let fee = Math.ceil(paid * p.feeRate);
  let capped = false;
  if (p.capFee) {
    const most = coin.value - Math.max(dust, p.keep ?? Math.ceil(coin.value / 2));
    if (fee > most && most >= Math.ceil(paid * CHAINS[htlc.chain].minFeeRate)) [fee, capped] = [most, true];
  }
  const value = coin.value - fee;
  if (value < Math.max(dust, p.keep ?? 0)) {
    if (p.keep) throw new HtlcError(p.capFee ? 'The reserve in this lock does not cover even the lowest fee the network relays.' : 'The reserve in this lock no longer covers the network fee at this rate. Try a lower fee rate.');
    throw new HtlcError('This lock is too small to cover the network fee.');
  }
  const tx = build(fee);
  return { hex: tx.hex, txid: tx.id, fee, vsize: tx.vsize, value, to: p.to, capped };
}

/** Collects a lock with the secret. Broadcasting this shows the secret to everyone, which is the point. */
export function buildRedeem(p: SpendRequest & { secret: Uint8Array }): HtlcSpend {
  return spend(p, p.secret);
}

/** Takes a lock back. The network accepts it once the refund time has passed. */
export function buildRefund(p: SpendRequest): HtlcSpend {
  return spend(p, null);
}

/**
 * Reads the secret out of the transaction that collected a lock. Whoever
 * collects has to show it, and that is what lets the other side collect too.
 */
export function secretFromSpend(rawTxHex: string, h: UtxoHtlc): Uint8Array | null {
  const tx = parse(rawTxHex);
  for (let i = 0; i < tx.inputsLength; i++) {
    const input = tx.getInput(i);
    const items: Uint8Array[] = [...(input.finalScriptWitness ?? [])];
    if (input.finalScriptSig?.length) {
      try {
        for (const part of btc.Script.decode(input.finalScriptSig)) if (part instanceof Uint8Array) items.push(part);
      } catch {
        /* not a script we can read: nothing to find in it */
      }
    }
    const found = items.find((b) => b.length === 32 && eq(sha256(b), h.hash));
    if (found) return found;
  }
  return null;
}

/** A redeem or refund is about 140 virtual bytes with SegWit and about 310 bytes without. */
const spendSize = (chain: UtxoChainId) => (segwit(chain) ? 150 : 320);

/**
 * The fee rate a reserve is at least good for, however quiet the network is on
 * the day of the offer: a lock can sit for days while fees climb. What the fee
 * does not use arrives with the inscription.
 */
const RESERVE_RATE: Record<UtxoChainId, number> = { bsty: 10, btc: 25, ltc: 10, doge: 5000 };

/** What a reserve should be so a redeem or refund can pay its fee from it with room to spare: three times today's fee, and never less than the floor above. */
export function suggestedReserve(chain: UtxoChainId, feeRate: number): number {
  return Math.max(dustLimit('wsh', chain), Math.ceil(spendSize(chain) * Math.max(feeRate * 3, RESERVE_RATE[chain])));
}

/** The least a reserve can be. Below this the inscription might not get out of the lock again at all, for either side. */
export const minReserve = (chain: UtxoChainId): number => spendSize(chain) * CHAINS[chain].minFeeRate * 5;

/** A transaction as a chain reports it: the raw bytes and where it was mined (null while unconfirmed). */
export interface SeenTx {
  raw: string;
  height: number | null;
}

/**
 * What a chain shows about a lock, worked out from the raw transactions that
 * touch the lock's address and the height of the chain. Nothing here is taken
 * on anyone's word: the lock is found by its exact script, a spend by the
 * outpoint it consumes, and the secret by hashing what the spend revealed.
 */
export function utxoLockView(h: UtxoHtlc, value: number, txs: SeenTx[], tip: number): LockView & { coin?: HtlcCoin } {
  const depth = (height: number | null) => (height === null ? 0 : Math.max(0, tip - height + 1));
  const fundings = txs.flatMap((t) => {
    const coin = findHtlcOutput(t.raw, h);
    return coin ? [{ coin, height: t.height }] : [];
  });
  if (fundings.length === 0) return { state: 'none', ok: false, confirmations: 0 };
  // If somebody paid the address more than once, the lock is the payment that holds what was agreed.
  const funding = fundings.find((f) => f.coin.value >= value) ?? fundings[0];
  const { coin } = funding;
  for (const t of txs) {
    const tx = parse(t.raw);
    let spends = false;
    for (let i = 0; i < tx.inputsLength; i++) {
      const input = tx.getInput(i);
      if (input.txid && hex.encode(input.txid) === coin.txid && input.index === coin.vout) spends = true;
    }
    if (!spends) continue;
    const secret = secretFromSpend(t.raw, h);
    return secret ? { state: 'redeemed', ok: true, confirmations: depth(t.height), secret, coin } : { state: 'refunded', ok: true, confirmations: depth(t.height), coin };
  }
  const ok = coin.value >= value;
  return { state: 'open', ok, ...(ok ? {} : { problem: 'it holds less than agreed' }), confirmations: depth(funding.height), coin };
}
