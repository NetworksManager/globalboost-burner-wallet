import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { defaultAddress, parseAddress, publicKey } from '../src/core/keys';
import { CHAINS, type UtxoChainId } from '../src/core/networks';
import { buildRedeem, buildRefund, carriesFirstInput, findHtlcOutput, HtlcError, htlcAddress, htlcOutputScript, htlcScript, secretFromSpend, suggestedReserve, type UtxoHtlc } from '../src/core/swap/htlc-utxo';
import { buildLock, buildPayment, TxError, type KeyPair, type Utxo } from '../src/core/tx';
import { parseTx } from './helpers/script';
import { UtxoChain } from './helpers/utxo-chain';

/**
 * Every spend of a lock in this file is accepted or refused by tests/helpers:
 * a ledger and a script machine written separately from the wallet's code.
 */
const pair = (name: string): KeyPair => {
  const priv = sha256(new TextEncoder().encode(name));
  return { priv, pub: publicKey(priv) };
};
const alice = pair('alice');
const bob = pair('bob');
const mallory = pair('mallory');
const secret = sha256(new TextEncoder().encode('the secret'));
const hash = sha256(secret);
const noRaw = async () => {
  throw new Error('no raw tx needed');
};

/** A chain with one coin for Alice, and a lock from Alice to Bob. */
function setup(chain: UtxoChainId, value = 5_000_000, feeRate = CHAINS[chain].minFeeRate) {
  const ledger = new UtxoChain();
  const own = defaultAddress(alice.pub, chain);
  const coin = (v: number, extra: Partial<Utxo> = {}): Utxo => ({ ...ledger.fund(parseAddress(own.address, chain)!.script, v), value: v, address: own.address, type: own.type, confirmed: true, inscriptions: [], ...extra });
  const htlc: UtxoHtlc = { chain, hash, recipient: bob.pub, sender: alice.pub, locktime: ledger.now + 3600 };
  const getRawTx = async (txid: string) => ledger.getRawTx(txid);
  return { ledger, coin, htlc, value, feeRate, getRawTx, bobTo: defaultAddress(bob.pub, chain).address, aliceTo: own.address };
}

describe('the lock script', () => {
  const htlc: UtxoHtlc = { chain: 'btc', hash, recipient: bob.pub, sender: alice.pub, locktime: 1_800_003_600 };

  it('is exactly the documented script, byte for byte', () => {
    // IF SIZE 32 EQUALVERIFY SHA256 <hash> EQUALVERIFY <recipient> ELSE <time> CHECKLOCKTIMEVERIFY DROP <sender> ENDIF CHECKSIG
    const time = '10e0496b'; // 1,800,003,600 = 0x6b49e010, little-endian
    expect(hex.encode(htlcScript(htlc))).toBe('63' + '82' + '0120' + '88' + 'a8' + '20' + hex.encode(hash) + '88' + '21' + hex.encode(bob.pub) + '67' + '04' + time + 'b1' + '75' + '21' + hex.encode(alice.pub) + '68' + 'ac');
  });

  it('gives both sides the same address, and any changed term another one', () => {
    const a = htlcAddress(htlc);
    expect(htlcAddress({ ...htlc })).toBe(a);
    expect(htlcAddress({ ...htlc, locktime: htlc.locktime + 1 })).not.toBe(a);
    expect(htlcAddress({ ...htlc, recipient: alice.pub, sender: bob.pub })).not.toBe(a);
    expect(htlcAddress({ ...htlc, hash: sha256(hash) })).not.toBe(a);
  });

  it('is SegWit where the chain has it, and P2SH on Dogecoin', () => {
    expect(htlcAddress(htlc)).toMatch(/^bc1q.{58}$/);
    expect(htlcAddress({ ...htlc, chain: 'bsty' })).toMatch(/^gb1q.{58}$/);
    expect(htlcAddress({ ...htlc, chain: 'ltc' })).toMatch(/^ltc1q/);
    expect(parseAddress(htlcAddress({ ...htlc, chain: 'doge' }), 'doge')?.type).toBe('sh');
    expect(htlcOutputScript({ ...htlc, chain: 'doge' })).toHaveLength(23);
  });

  it('refuses terms that are not a real lock', () => {
    expect(() => htlcScript({ ...htlc, hash: hash.slice(1) })).toThrow(HtlcError);
    expect(() => htlcScript({ ...htlc, locktime: 800_000 })).toThrow(HtlcError); // a block height, not a time
    expect(() => htlcScript({ ...htlc, recipient: new Uint8Array(33) })).toThrow();
  });
});

for (const chain of ['bsty', 'btc', 'ltc', 'doge'] as UtxoChainId[]) {
  describe(`swap lock on ${CHAINS[chain].name}`, () => {
    it('locks coins, and the recipient collects them with the secret', async () => {
      const s = setup(chain);
      const plan = await buildLock({ chain, key: alice, utxos: [s.coin(50_000_000)], to: htlcAddress(s.htlc), amount: s.value, feeRate: s.feeRate, getRawTx: s.getRawTx });
      expect(plan.kind).toBe('lock');
      expect(plan.outputs[0]).toMatchObject({ address: htlcAddress(s.htlc), value: s.value, mine: false });
      s.ledger.broadcast(plan.hex);
      const locked = findHtlcOutput(plan.hex, s.htlc)!;
      expect(locked).toEqual({ txid: plan.txid, vout: 0, value: s.value });

      const redeem = buildRedeem({ htlc: s.htlc, coin: locked, key: bob, to: s.bobTo, feeRate: s.feeRate, secret });
      expect(redeem.value + redeem.fee).toBe(s.value);
      expect(redeem.fee).toBeGreaterThanOrEqual(Math.ceil(redeem.vsize * s.feeRate));
      // The independent machine runs the script: size, hash, key and signature all have to hold.
      expect(s.ledger.broadcast(redeem.hex)).toBe(redeem.txid);
      // Collecting shows the secret to everyone. That is what the other side reads.
      expect(secretFromSpend(s.ledger.getRawTx(s.ledger.outspend(locked.txid, locked.vout)!), s.htlc)).toEqual(secret);
      const out = parseTx(redeem.hex).outputs[0];
      expect(hex.encode(out.script)).toBe(hex.encode(parseAddress(s.bobTo, chain)!.script));
    });

    it('lets the sender take it back after the refund time, and not a second before', async () => {
      const s = setup(chain);
      const plan = await buildLock({ chain, key: alice, utxos: [s.coin(50_000_000)], to: htlcAddress(s.htlc), amount: s.value, feeRate: s.feeRate, getRawTx: s.getRawTx });
      s.ledger.broadcast(plan.hex);
      const locked = findHtlcOutput(plan.hex, s.htlc)!;
      const refund = buildRefund({ htlc: s.htlc, coin: locked, key: alice, to: s.aliceTo, feeRate: s.feeRate });
      expect(parseTx(refund.hex).locktime).toBe(s.htlc.locktime);
      expect(() => s.ledger.broadcast(refund.hex)).toThrow('non-final');
      s.ledger.now = s.htlc.locktime + 1;
      expect(s.ledger.broadcast(refund.hex)).toBe(refund.txid);
      // Nothing is left for a late secret.
      const late = buildRedeem({ htlc: s.htlc, coin: locked, key: bob, to: s.bobTo, feeRate: s.feeRate, secret });
      expect(() => s.ledger.broadcast(late.hex)).toThrow('already spent');
      expect(secretFromSpend(refund.hex, s.htlc)).toBeNull();
    });

    it('cannot be opened by anyone else, with or without the secret', async () => {
      const s = setup(chain);
      const plan = await buildLock({ chain, key: alice, utxos: [s.coin(50_000_000)], to: htlcAddress(s.htlc), amount: s.value, feeRate: s.feeRate, getRawTx: s.getRawTx });
      s.ledger.broadcast(plan.hex);
      const locked = findHtlcOutput(plan.hex, s.htlc)!;
      const to = defaultAddress(mallory.pub, chain).address;
      // The builders refuse the wrong key and the wrong secret outright.
      expect(() => buildRedeem({ htlc: s.htlc, coin: locked, key: mallory, to, feeRate: s.feeRate, secret })).toThrow(HtlcError);
      expect(() => buildRedeem({ htlc: s.htlc, coin: locked, key: bob, to, feeRate: s.feeRate, secret: hash })).toThrow(HtlcError);
      expect(() => buildRefund({ htlc: s.htlc, coin: locked, key: bob, to, feeRate: s.feeRate })).toThrow(HtlcError);
      // And the network refuses what a modified wallet would build: Mallory signs with her own key and script.
      s.ledger.now = s.htlc.locktime + 1;
      const forged = buildRedeem({ htlc: { ...s.htlc, recipient: mallory.pub }, coin: locked, key: mallory, to, feeRate: s.feeRate, secret });
      expect(() => s.ledger.broadcast(forged.hex)).toThrow('does not match the output');
      // The sender cannot take it back with a refund dated earlier than agreed either.
      const early = buildRefund({ htlc: { ...s.htlc, locktime: s.htlc.locktime - 3000 }, coin: locked, key: alice, to, feeRate: s.feeRate });
      expect(() => s.ledger.broadcast(early.hex)).toThrow('does not match the output');
    });
  });
}

describe('an inscription through a swap lock', () => {
  const chain = 'bsty';
  const INSCRIBED = 10_000;

  async function lockInscription() {
    const s = setup(chain, 0, 2);
    const inscribed = s.coin(INSCRIBED, { inscriptions: [{ id: 'f'.repeat(64) + 'i0', offset: 0 }], hold: 'inscription' });
    const reserve = suggestedReserve(chain, s.feeRate);
    const plan = await buildLock({ chain, key: alice, utxos: [inscribed, s.coin(400_000)], to: htlcAddress(s.htlc), amount: reserve, carry: inscribed, feeRate: s.feeRate, getRawTx: s.getRawTx });
    s.ledger.broadcast(plan.hex);
    return { ...s, inscribed, reserve, plan, locked: findHtlcOutput(plan.hex, s.htlc)! };
  }

  it('goes in first and comes out first, with the reserve behind it', async () => {
    const { plan, inscribed, reserve, htlc } = await lockInscription();
    expect(plan.inputs[0]).toMatchObject({ txid: inscribed.txid, vout: inscribed.vout });
    expect(plan.outputs[0]).toMatchObject({ address: htlcAddress(htlc), value: INSCRIBED + reserve, role: 'inscription', inscriptions: [inscribed.inscriptions[0].id] });
    // The shape the other side checks from the raw bytes.
    expect(carriesFirstInput(plan.hex, htlc, inscribed)).toBe(true);
    expect(carriesFirstInput(plan.hex, htlc, { txid: inscribed.txid, vout: 1 })).toBe(false);
  });

  it('reaches the recipient whole: the fee comes out of the reserve, never out of the inscribed coin', async () => {
    const s = await lockInscription();
    const redeem = buildRedeem({ htlc: s.htlc, coin: s.locked, key: bob, to: s.bobTo, feeRate: s.feeRate, secret, keep: INSCRIBED });
    s.ledger.broadcast(redeem.hex);
    const tx = parseTx(redeem.hex);
    // One input, one output: the first INSCRIBED units of the lock are the first INSCRIBED units of Bob's coin.
    expect(tx.inputs).toHaveLength(1);
    expect(tx.outputs).toHaveLength(1);
    expect(redeem.value).toBeGreaterThanOrEqual(INSCRIBED);
    expect(redeem.fee).toBeLessThanOrEqual(s.reserve);
  });

  it('returns to its owner whole after the refund time', async () => {
    const s = await lockInscription();
    const refund = buildRefund({ htlc: s.htlc, coin: s.locked, key: alice, to: s.aliceTo, feeRate: s.feeRate, keep: INSCRIBED });
    s.ledger.now = s.htlc.locktime + 1;
    s.ledger.broadcast(refund.hex);
    expect(refund.value).toBeGreaterThanOrEqual(INSCRIBED);
    expect(parseTx(refund.hex).outputs).toHaveLength(1);
  });

  it('refuses to pay a fee that would cut into the inscribed coin', async () => {
    const s = await lockInscription();
    expect(() => buildRedeem({ htlc: s.htlc, coin: s.locked, key: bob, to: s.bobTo, feeRate: 500, secret, keep: INSCRIBED })).toThrow('reserve');
  });

  it('is never spent as money on the way in: the lock builder only takes it as the carried coin', async () => {
    const s = setup(chain, 0, 2);
    const inscribed = s.coin(INSCRIBED, { inscriptions: [{ id: 'e'.repeat(64) + 'i0', offset: 0 }], hold: 'inscription' });
    // Asked to lock coins with only an inscribed coin in the wallet: no.
    await expect(buildLock({ chain, key: alice, utxos: [inscribed], to: htlcAddress(s.htlc), amount: 5_000, feeRate: 2, getRawTx: noRaw })).rejects.toBeInstanceOf(TxError);
    // With money next to it, only the money is used.
    const plan = await buildLock({ chain, key: alice, utxos: [inscribed, s.coin(300_000)], to: htlcAddress(s.htlc), amount: 5_000, feeRate: 2, getRawTx: noRaw });
    expect(plan.inputs.map((i) => i.txid)).not.toContain(inscribed.txid);
  });

  it('only locks into a script address', async () => {
    const s = setup(chain);
    await expect(buildLock({ chain, key: alice, utxos: [s.coin(300_000)], to: s.bobTo, amount: 5_000, feeRate: 2, getRawTx: noRaw })).rejects.toThrow('script address');
  });
});

describe('Litecoin and Dogecoin through the ordinary builders', () => {
  it('pays on Litecoin from a SegWit coin with SegWit change', async () => {
    const s = setup('ltc');
    const plan = await buildPayment({ chain: 'ltc', key: alice, utxos: [s.coin(1_000_000)], to: s.bobTo, amount: 400_000, feeRate: 2, getRawTx: noRaw });
    expect(plan.outputs.map((o) => o.address)).toEqual([s.bobTo, s.aliceTo]);
    expect(s.aliceTo).toMatch(/^ltc1q/);
    // At the rate or a hair over: a byte is counted for a signature that may come out longer.
    expect(plan.fee - Math.ceil(plan.vsize * 2)).toBeGreaterThanOrEqual(0);
    expect(plan.fee - Math.ceil(plan.vsize * 2)).toBeLessThanOrEqual(1);
  });

  it('pays on Dogecoin with its own fee floor, dust limit and address type', async () => {
    const s = setup('doge');
    const DOGE = 100_000_000;
    // A legacy input is signed over its whole previous transaction, which the ledger keeps.
    const coin = s.coin(50 * DOGE);
    const getRaw = s.getRawTx;
    const plan = await buildPayment({ chain: 'doge', key: alice, utxos: [coin], to: s.bobTo, amount: 10 * DOGE, feeRate: 1000, getRawTx: getRaw });
    expect(plan.outputs.map((o) => o.address)).toEqual([s.bobTo, s.aliceTo]);
    expect(s.aliceTo).toMatch(/^D/);
    expect(plan.fee).toBeGreaterThanOrEqual(plan.vsize * 1000);
    // 0.001 DOGE per kilobyte is below what the network relays; 0.005 DOGE is below its smallest output.
    await expect(buildPayment({ chain: 'doge', key: alice, utxos: [coin], to: s.bobTo, amount: 10 * DOGE, feeRate: 100, getRawTx: getRaw })).rejects.toBeInstanceOf(TxError);
    await expect(buildPayment({ chain: 'doge', key: alice, utxos: [coin], to: s.bobTo, amount: DOGE / 200, feeRate: 1000, getRawTx: getRaw })).rejects.toBeInstanceOf(TxError);
  });
});
