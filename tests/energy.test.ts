/** What burners say to each other: messages, cards, handed payments and pools. */
import { describe, expect, it } from 'vitest';
import * as btc from '@scure/btc-signer';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concat, text } from '../src/core/crypto';
import { addressesFor, bytesToHex as hex, hexToBytes as raw, publicKey, taprootOutputKey } from '../src/core/keys';
import { openEnvelope, sealEnvelope } from '../src/core/messaging';
import { buildPayment, type KeyPair, type Utxo } from '../src/core/tx';
import { checkCard, signCard, warmthOf } from '../src/energy/card';
import { assemble, checkPledge, coinFor, createPool, decodePledge, decodePool, encodePledge, encodePool, inputFee, makePledge, remaining, target, type Pool } from '../src/energy/pool';
import { readHandedTx } from '../src/energy/promise';
import { decodeEnergy, encodeEnergy, type Energy } from '../src/energy/protocol';

const person = (name: string): KeyPair => {
  const priv = sha256(text.enc('energy test ' + name));
  return { priv, pub: publicKey(priv) };
};
const [alice, bob, carol, eve] = ['alice', 'bob', 'carol', 'eve'].map(person);
const addr = (k: KeyPair) => addressesFor(k.pub, 'bsty').tr;
const outKey = (k: KeyPair) => hex(taprootOutputKey(k.pub));
const txid = (n: number) => hex(sha256(new Uint8Array([n, 77])));
const coin = (k: KeyPair, n: number, value: number): Utxo => ({ txid: txid(n), vout: 0, value, address: addr(k), type: 'tr', confirmed: true, inscriptions: [] });
const noRaw = async () => {
  throw new Error('unused');
};

describe('energy messages', () => {
  const id = '00112233445566aa';
  const tx = new Uint8Array(200).fill(7);
  const sealed = new Uint8Array(90).fill(3);
  const samples: Energy[] = [
    { kind: 'card', key: 'ab'.repeat(32), name: 'Neon Fox', hue: 213, warmth: 2, sig: new Uint8Array(64).fill(1) },
    { kind: 'note', sealed },
    { kind: 'give', id, chain: 'bsty', amount: 5_00000000, tx, sent: false, sealed },
    { kind: 'give', id, chain: 'btc', amount: 1200, tx, sent: true },
    { kind: 'ask', id, chain: 'bsty', amount: 21e14 },
    { kind: 'receipt', id, status: 'settled' },
    { kind: 'carry', chain: 'bsty', tx },
    { kind: 'tab', id, chain: 'bsty', budget: 25_00000000, perPayment: 5_00000000, until: 1_800_000_000_000, open: true },
    { kind: 'have', pools: ['11'.repeat(32)], pledges: ['22'.repeat(32), '33'.repeat(32)] },
    { kind: 'pool', body: new Uint8Array([1, 2, 3]) },
  ];
  it('round-trips every kind', () => {
    for (const m of samples) expect(decodeEnergy(encodeEnergy(m))).toEqual(m);
  });
  it('refuses nonsense and survives noise', () => {
    expect(decodeEnergy(new Uint8Array())).toBeNull();
    expect(decodeEnergy(encodeEnergy({ kind: 'give', id, chain: 'bsty', amount: 0, tx, sent: false }))).toBeNull();
    expect(decodeEnergy(encodeEnergy({ kind: 'give', id, chain: 'bsty', amount: 5, tx: new Uint8Array(9000), sent: false }))).toBeNull();
    const good = encodeEnergy(samples[2]);
    for (let i = 0; i < 600; i++) {
      const bad = good.slice(0, 1 + (i % good.length));
      bad[i % bad.length] ^= 1 << i % 8;
      expect(() => decodeEnergy(bad)).not.toThrow();
    }
    // A newer version may add records: they are skipped.
    expect(decodeEnergy(concat(good, new Uint8Array([200, 0, 2, 9, 9])))).toEqual(samples[2]);
  });
});

describe('cards', () => {
  const session = sha256(text.enc('session'));
  const radio = sha256(text.enc('radio key'));
  it('prove the wallet behind this session, and only this one', () => {
    const sig = signCard(alice, session, radio);
    expect(checkCard(outKey(alice), sig, session, radio)).toBe(true);
    expect(checkCard(outKey(alice), sig, sha256(session), radio)).toBe(false); // replayed elsewhere
    expect(checkCard(outKey(alice), sig, session, sha256(radio))).toBe(false); // passed off by a man in the middle
    expect(checkCard(outKey(bob), sig, session, radio)).toBe(false); // somebody else's address
    expect(checkCard('zz', sig, session, radio)).toBe(false);
  });
  it('share warmth in four coarse steps', () => {
    const now = 1_800_000_000;
    expect(warmthOf([], now)).toBe(0);
    expect(warmthOf([now - 60], now)).toBe(1);
    expect(warmthOf(Array(4).fill(now - 60), now)).toBe(2);
    expect(warmthOf(Array(40).fill(now - 60), now)).toBe(3);
    expect(warmthOf(Array(40).fill(now - 7200), now)).toBe(0);
  });
});

it('envelopes open for the right burner and name their sender', () => {
  const e = sealEnvelope(alice.priv, alice.pub, taprootOutputKey(bob.pub), text.enc('hi'));
  const o = openEnvelope(bob.priv, bob.pub, e)!;
  expect([text.dec(o.body), hex(o.senderKey)]).toEqual(['hi', outKey(alice)]);
  expect(openEnvelope(eve.priv, eve.pub, e)).toBeNull();
  // Claiming another sender breaks it.
  const forged = e.slice();
  forged.set(taprootOutputKey(eve.pub), 1);
  expect(openEnvelope(bob.priv, bob.pub, forged)).toBeNull();
});

describe('a payment handed over', () => {
  it('is read for what it really pays', async () => {
    const plan = await buildPayment({ chain: 'bsty', key: alice, utxos: [coin(alice, 1, 9_00000000)], to: addr(bob), amount: 5_00000000, feeRate: 1, getRawTx: noRaw });
    const got = readHandedTx(raw(plan.hex), bob.pub, 'bsty')!;
    expect(got).toMatchObject({ txid: plan.txid, paid: 5_00000000, vsize: plan.vsize });
    expect(readHandedTx(raw(plan.hex), eve.pub, 'bsty')!.paid).toBe(0);
  });
  it('is refused when unsigned or broken', () => {
    const t = new btc.Transaction({ allowUnknownOutputs: true });
    t.addInput({ txid: txid(1), index: 0, witnessUtxo: { script: btc.p2tr(alice.pub.slice(1)).script, amount: 1000n } });
    t.addOutput({ script: btc.p2tr(bob.pub.slice(1)).script, amount: 900n });
    expect(readHandedTx(t.unsignedTx, bob.pub, 'bsty')).toBeNull();
    expect(readHandedTx(new Uint8Array(100), bob.pub, 'bsty')).toBeNull();
  });
});

/** BIP341 signature hash for ALL | ANYONECANPAY written out by hand, so the check does not lean on the code under test. */
function sighash81(tx: btc.Transaction, index: number, value: number, script: Uint8Array): Uint8Array {
  const le = (n: bigint, bytes: number) => Uint8Array.from({ length: bytes }, (_, i) => Number((n >> BigInt(8 * i)) & 255n));
  const outs = Array.from({ length: tx.outputsLength }, (_, i) => tx.getOutput(i)).map((o) => concat(le(o.amount!, 8), new Uint8Array([o.script!.length]), o.script!));
  const inp = tx.getInput(index);
  return schnorr.utils.taggedHash(
    'TapSighash',
    concat(new Uint8Array([0, 0x81]), le(2n, 4), le(0n, 4), sha256(concat(...outs)), new Uint8Array([0]), inp.txid!.slice().reverse(), le(BigInt(inp.index!), 4), le(BigInt(value), 8), new Uint8Array([script.length]), script, le(BigInt(inp.sequence!), 4)),
  );
}

describe('energy pools', () => {
  const now = 1_800_000_000;
  const pool: Pool = createPool(carol, { chain: 'bsty', title: ' Water for\nthe shelter ', to: addr(carol), goal: 100_00000000, feeRate: 1, deadline: now + 86400 }, now);
  const pledge = (k: KeyPair, n: number, amount: number) => makePledge(k, pool, coin(k, n, coinFor(pool, amount)));

  it('travels, and any change makes it invalid', () => {
    expect(pool.title).toBe('Water for the shelter');
    expect(decodePool(encodePool(pool), now)).toEqual(pool);
    const wire = encodePool(pool);
    for (const at of [3, 70, wire.length - 1]) {
      const bad = wire.slice();
      bad[at] ^= 1;
      expect(decodePool(bad, now)).toBeNull();
    }
    expect(() => createPool(carol, { ...pool, to: 'bc1nope' }, now)).toThrow();
    expect(() => createPool(carol, { ...pool, deadline: now + 100 * 86400 }, now)).toThrow();
  });

  it('counts pledges without the fee each one brings along', () => {
    const p = pledge(alice, 1, 40_00000000);
    expect(remaining(pool, [])).toBe(target(pool));
    expect(remaining(pool, [p])).toBe(target(pool) - 40_00000000);
    expect(decodePledge(encodePledge(p))).toEqual(p);
  });

  it('is worthless until it is full, then anyone can complete it', () => {
    const a = pledge(alice, 1, 60_00000000);
    expect(assemble(pool, [a])).toBeNull();
    const b = pledge(bob, 2, remaining(pool, [a]));
    const done = assemble(pool, [a, b])!;
    const tx = btc.Transaction.fromRaw(raw(done.hex), { allowUnknownOutputs: true });
    expect(tx.outputsLength).toBe(1);
    expect(Number(tx.getOutput(0).amount)).toBe(pool.goal);
    expect(done.fee / tx.vsize).toBeGreaterThanOrEqual(1);
    expect(done.fee / tx.vsize).toBeLessThan(1.1);
    // Every signature holds in the finished transaction, checked with a separate implementation of the rule.
    done.used.forEach((x, i) => {
      const sig = tx.getInput(i).finalScriptWitness![0];
      const script = concat(new Uint8Array([0x51, 0x20]), raw(x.key));
      expect(schnorr.verify(sig.slice(0, 64), sighash81(tx, i, x.value, script), raw(x.key))).toBe(true);
      expect(sig[64]).toBe(0x81);
    });
  });

  it('only takes what it needs', () => {
    const many = [1, 2, 3, 4].map((n) => pledge([alice, bob, carol, eve][n - 1], n, 50_00000000));
    const done = assemble(pool, many)!;
    // Two of 50 reach the goal but not the shared fee, so a third joins; the fourth stays home.
    expect(done.used).toHaveLength(3);
    const exact = [...many.slice(0, 1), pledge(bob, 9, remaining(pool, many.slice(0, 1))), many[2]];
    expect(assemble(pool, exact)!.used).toHaveLength(2);
  });

  it('refuses pledges that are not real commitments', () => {
    const a = pledge(alice, 1, 10_00000000);
    expect(checkPledge(pool, a)).toBe(true);
    expect(checkPledge(pool, { ...a, value: a.value + 1 })).toBe(false); // inflated
    expect(checkPledge(pool, { ...a, key: outKey(eve) })).toBe(false);
    expect(checkPledge(pool, { ...a, vout: 1 })).toBe(false);
    const other = createPool(eve, { chain: 'bsty', title: 'Mine now', to: addr(eve), goal: 100_00000000, feeRate: 1, deadline: now + 86400 }, now);
    // A pledge to one goal cannot be moved to another beneficiary.
    expect(checkPledge(other, { ...a, poolId: other.id, id: decodePledge(encodePledge({ ...a, poolId: other.id }))!.id })).toBe(false);
    expect(inputFee(pool)).toBe(58);
  });

  it('checks the parent transaction that made the coin', async () => {
    const amount = 10_00000000;
    const split = await buildPayment({ chain: 'bsty', key: alice, utxos: [coin(alice, 5, 90_00000000)], to: addr(alice), amount: coinFor(pool, amount), feeRate: 1, getRawTx: noRaw });
    const made = { txid: split.txid, vout: 0, value: coinFor(pool, amount) };
    const p = makePledge(alice, pool, made, raw(split.hex));
    expect(checkPledge(pool, p)).toBe(true);
    expect(checkPledge(pool, { ...p, parent: raw((await buildPayment({ chain: 'bsty', key: alice, utxos: [coin(alice, 6, 90_00000000)], to: addr(alice), amount: 1_00000000, feeRate: 1, getRawTx: noRaw })).hex) })).toBe(false);
  });
});
