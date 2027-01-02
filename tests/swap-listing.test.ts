/**
 * Offers with coins set aside for them, before anybody has taken them: the
 * script and its spends on all four chains (judged by the separate script
 * machine in helpers/), what the offer says about them, and the one decision
 * the wallet makes while it waits. The first test is the reason for all of it.
 */
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad, hex, utf8 } from '@scure/base';
import { defaultAddress, parseAddress, publicKey } from '../src/core/keys';
import { CHAINS, UTXO_CHAIN_IDS, type UtxoChainId } from '../src/core/networks';
import { buildRedeem, htlcAddress, suggestedReserve, type UtxoHtlc } from '../src/core/swap/htlc-utxo';
import { nextOfferStep, usableAnswer, type SetAsideView } from '../src/core/swap/listing';
import { buildSetAsideSpend, findSetAside, firstCoinOf, setAsideAddress, setAsideNonce, setAsideOf, setAsideOutputScript, setAsideReserve, setAsideScript, type SetAside } from '../src/core/swap/setaside';
import { acceptOffer, decodeOffer, decodeTerms, encodeOffer, encodeTerms, hashOfSecret, offerProblem, storedOffer, termsMatchOffer, utxoLock, type SwapOffer } from '../src/core/swap/terms';
import { buildCommit, buildLock, type KeyPair, type Utxo } from '../src/core/tx';
import { parseTx } from './helpers/script';
import { UtxoChain } from './helpers/utxo-chain';

const H = 3600;
const pair = (name: string): KeyPair => {
  const priv = sha256(new TextEncoder().encode(name));
  return { priv, pub: publicKey(priv) };
};
const maker = pair('maker');
const taker = pair('taker');
const mallory = pair('mallory');
const secret = sha256(new TextEncoder().encode('the secret'));
const rate = (chain: UtxoChainId) => CHAINS[chain].minFeeRate * 2;

function world(chain: UtxoChainId) {
  const ledger = new UtxoChain();
  const coinFor = (who: KeyPair, value: number): Utxo => {
    const own = defaultAddress(who.pub, chain);
    return { ...ledger.fund(parseAddress(own.address, chain)!.script, value), value, address: own.address, type: own.type, confirmed: true, inscriptions: [] };
  };
  const getRawTx = async (txid: string) => ledger.getRawTx(txid);
  return { ledger, coinFor, getRawTx, home: (who: KeyPair) => defaultAddress(who.pub, chain).address };
}

/** An offer of 1 coin on `chain` for 2 coins on the other, with the coin for it set aside on a ledger. */
async function setUp(chain: UtxoChainId, feeRate = rate(chain)) {
  const w = world(chain);
  const amount = 1_00000000;
  const coins = [w.coinFor(maker, 3_00000000), w.coinFor(maker, 50_000_000)];
  const bare: SwapOffer = {
    v: 1, hash: hashOfSecret(secret), give: { kind: 'coin', net: chain, amount: BigInt(amount) }, want: { kind: 'coin', net: chain === 'bsty' ? 'ltc' : 'bsty', amount: 2_00000000n },
    maker: { give: hex.encode(maker.pub), want: hex.encode(maker.pub) }, contracts: {}, takerWindow: 12 * H, gap: 12 * H, expires: w.ledger.now + 24 * H,
  };
  const s = setAsideOf(bare);
  const plan = await buildCommit({ chain, key: maker, utxos: coins, outputs: [{ address: setAsideAddress(s), value: amount + setAsideReserve(chain, feeRate), note: 'Set aside' }], feeRate, getRawTx: w.getRawTx });
  w.ledger.broadcast(plan.hex);
  const coin = findSetAside(plan.hex, s)!;
  const offer: SwapOffer = { ...bare, setAside: coin };
  return { ...w, chain, amount, coins, plan, s, coin, offer, now: w.ledger.now };
}

describe('why an offer cannot be locked before it is taken', () => {
  it('with no taker to name, the maker holds everything that opens the lock, and can take both sides', async () => {
    const a = world('bsty');
    const b = world('ltc');
    const t = a.ledger.now;
    // "Locked early": nobody has answered, so the only key there is to name as the recipient is the maker's.
    const early: UtxoHtlc = { chain: 'bsty', hash: sha256(secret), recipient: maker.pub, sender: maker.pub, locktime: t + 24 * H };
    const give = await buildLock({ chain: 'bsty', key: maker, utxos: [a.coinFor(maker, 2_00000000)], to: htlcAddress(early), amount: 1_00000000, feeRate: 2, getRawTx: a.getRawTx });
    a.ledger.broadcast(give.hex);
    a.ledger.mine(6);
    // A taker sees it on the chain, with the right hash, amount and refund time, and locks theirs against it.
    const theirs: UtxoHtlc = { chain: 'ltc', hash: sha256(secret), recipient: maker.pub, sender: taker.pub, locktime: t + 12 * H };
    const want = await buildLock({ chain: 'ltc', key: taker, utxos: [b.coinFor(taker, 2_00000000)], to: htlcAddress(theirs), amount: 1_00000000, feeRate: 2, getRawTx: b.getRawTx });
    b.ledger.broadcast(want.hex);
    // The maker knows the secret. Nothing stops them from opening both, long before any refund time.
    const both = [
      b.ledger.broadcast(buildRedeem({ htlc: theirs, coin: { txid: want.txid, vout: 0, value: 1_00000000 }, key: maker, to: b.home(maker), feeRate: 2, secret }).hex),
      a.ledger.broadcast(buildRedeem({ htlc: early, coin: { txid: give.txid, vout: 0, value: 1_00000000 }, key: maker, to: a.home(maker), feeRate: 2, secret }).hex),
    ];
    expect(b.ledger.coin(both[0], 0)?.value).toBeGreaterThan(0.99 * 1_00000000);
    expect(a.ledger.coin(both[1], 0)?.value).toBeGreaterThan(0.99 * 1_00000000);
    // And the taker, who did everything right, cannot open what was "locked" for them.
    expect(() => buildRedeem({ htlc: early, coin: { txid: give.txid, vout: 0, value: 1_00000000 }, key: taker, to: a.home(taker), feeRate: 2, secret })).toThrow('This lock pays to another key.');
  });
});

describe('coins set aside for an offer', () => {
  const s: SetAside = { chain: 'btc', hash: sha256(secret), owner: maker.pub };

  it('sit under exactly the documented script, at an address anybody can work out from the offer', () => {
    expect(hex.encode(setAsideScript(s))).toBe('20' + hex.encode(s.hash) + '75' + '21' + hex.encode(maker.pub) + 'ac');
    expect(setAsideAddress(s)).toMatch(/^bc1q.{58}$/);
    expect(setAsideAddress({ ...s, chain: 'bsty' })).toMatch(/^gb1q.{58}$/);
    expect(setAsideAddress({ ...s, chain: 'ltc' })).toMatch(/^ltc1q.{58}$/);
    expect(parseAddress(setAsideAddress({ ...s, chain: 'doge' }), 'doge')?.type).toBe('sh');
    // The worked example in docs/UNIVERSAL.md, for anybody who checks offers from the outside. Its hash was also computed with Python's hashlib.
    expect(hex.encode(setAsideOutputScript({ ...s, chain: 'bsty' }))).toBe('002097ba93b09f67675b0c811eb0e233c8aa96b972f8a919fe930d45487f84bbf819');
    expect(setAsideAddress({ ...s, chain: 'bsty' })).toBe('gb1qj7af8vylvan4krypr6cwyv7g42ttjuhc4yvlaycdg4y8lp9mlqvs809q7k');
    // Another offer of the same maker, or another maker, is another address: one coin cannot stand behind two offers.
    expect(setAsideAddress({ ...s, hash: sha256(s.hash) })).not.toBe(setAsideAddress(s));
    expect(setAsideAddress({ ...s, owner: taker.pub })).not.toBe(setAsideAddress(s));
    expect(() => setAsideScript({ ...s, owner: new Uint8Array(33) })).toThrow();
    expect(() => setAsideScript({ ...s, hash: s.hash.slice(1) })).toThrow();
  });

  it.each(UTXO_CHAIN_IDS)('go from there into the lock of one taker on %s, who collects it with the secret', async (chain) => {
    const w = await setUp(chain);
    const t = acceptOffer(w.offer, { give: hex.encode(taker.pub), want: hex.encode(taker.pub) }, w.now);
    const lock = utxoLock(t, 'give');
    const plan = buildSetAsideSpend({ from: w.s, coin: w.coin, key: maker, feeRate: rate(chain), lock: { to: htlcAddress(lock), amount: w.amount } });
    expect(plan).toMatchObject({ kind: 'lock', sent: w.amount });
    expect(plan.inputs).toEqual([expect.objectContaining({ txid: w.plan.txid, vout: 0, foreign: true })]);
    // Exactly what was agreed, first, and the rest of the reserve back to the maker.
    expect(plan.outputs[0]).toMatchObject({ address: htlcAddress(lock), value: w.amount, mine: false });
    expect(plan.outputs[1]).toMatchObject({ address: w.home(maker), mine: true });
    expect(plan.feeRate).toBeGreaterThanOrEqual(rate(chain));
    expect(plan.feeRate).toBeLessThan(rate(chain) * 1.05);
    // The ledger runs the spend through its own script machine.
    w.ledger.broadcast(plan.hex);
    const got = buildRedeem({ htlc: lock, coin: { txid: plan.txid, vout: 0, value: w.amount }, key: taker, to: w.home(taker), feeRate: rate(chain), secret });
    w.ledger.broadcast(got.hex);
    expect(w.ledger.coin(got.txid, 0)?.value).toBe(w.amount - got.fee);
    // There was one coin, so there can only ever be one lock.
    expect(() => w.ledger.broadcast(buildSetAsideSpend({ from: w.s, coin: w.coin, key: maker, feeRate: rate(chain) }).hex)).toThrow('already spent');
  });

  it.each(UTXO_CHAIN_IDS)('come back to the maker on %s at any time, and to nobody else', async (chain) => {
    const w = await setUp(chain);
    expect(() => buildSetAsideSpend({ from: w.s, coin: w.coin, key: mallory, feeRate: rate(chain) })).toThrow('another key');
    // Somebody who skips that check and signs with their own key anyway gets nowhere.
    const forged = buildSetAsideSpend({ from: { ...w.s, owner: mallory.pub }, coin: w.coin, key: mallory, feeRate: rate(chain) });
    expect(() => w.ledger.broadcast(forged.hex)).toThrow();
    const back = buildSetAsideSpend({ from: w.s, coin: w.coin, key: maker, feeRate: rate(chain) });
    expect(back).toMatchObject({ kind: 'refund', sent: 0 });
    expect(back.outputs).toEqual([expect.objectContaining({ address: w.home(maker), mine: true, value: w.coin.value - back.fee })]);
    w.ledger.broadcast(back.hex);
  });

  it('still make the lock when fees have climbed past the reserve, whole, and say that it may take a while', async () => {
    const w = await setUp('btc', 1);
    const to = htlcAddress(utxoLock(acceptOffer(w.offer, { give: hex.encode(taker.pub), want: hex.encode(taker.pub) }, w.now), 'give'));
    const plan = buildSetAsideSpend({ from: w.s, coin: w.coin, key: maker, feeRate: 400, lock: { to, amount: w.amount } });
    expect(plan.outputs).toEqual([expect.objectContaining({ value: w.amount })]);
    expect(plan.fee).toBe(w.coin.value - w.amount);
    expect(plan.feeRate).toBeGreaterThan(25);
    expect(plan.warnings.join()).toContain('Fees are high');
    w.ledger.broadcast(plan.hex);
    // Never at the price of the amount that was agreed.
    expect(() => buildSetAsideSpend({ from: w.s, coin: { ...w.coin, value: w.amount }, key: maker, feeRate: 2, lock: { to, amount: w.amount } })).toThrow('Less is set aside');
    expect(() => buildSetAsideSpend({ from: w.s, coin: { ...w.coin, value: w.amount + 50 }, key: maker, feeRate: 2, lock: { to, amount: w.amount } })).toThrow('lowest one the network relays');
    expect(() => buildSetAsideSpend({ from: w.s, coin: w.coin, key: maker, feeRate: 2, lock: { to: w.home(taker), amount: w.amount } })).toThrow('script address');
  });

  it('can be found again from the key and the chain alone', async () => {
    const w = await setUp('ltc');
    // The largest coin always pays first, and the offer's nonce is named after it.
    expect(firstCoinOf(w.plan.hex)).toEqual({ txid: w.coins[0].txid, vout: 0 });
    expect(setAsideNonce(w.coins[0])).toHaveLength(16);
    expect(setAsideNonce(w.coins[0])).not.toEqual(setAsideNonce(w.coins[1]));
    expect(setAsideNonce({ txid: w.coins[0].txid, vout: 1 })).not.toEqual(setAsideNonce(w.coins[0]));
    // Only this offer's output counts, whatever else the transaction holds.
    expect(findSetAside(w.plan.hex, w.s, 1)).toBeNull();
    expect(findSetAside(w.plan.hex, w.s, 9)).toBeNull();
    expect(findSetAside(w.plan.hex, { ...w.s, hash: sha256(w.s.hash) })).toBeNull();
    expect(parseTx(w.plan.hex).outputs[0].script).toEqual(setAsideOutputScript(w.s));
  });
});

describe('what the offer says about them', () => {
  const T0 = 1_800_000_000;
  const k = { give: hex.encode(maker.pub), want: hex.encode(maker.pub) };
  const offer: SwapOffer = { v: 1, hash: hashOfSecret(secret), give: { kind: 'coin', net: 'bsty', amount: 500_00000000n }, want: { kind: 'coin', net: 'ltc', amount: 1_00000000n }, maker: k, contracts: {}, takerWindow: 12 * H, gap: 12 * H, expires: T0 + 24 * H, setAside: { txid: 'ab'.repeat(32), vout: 0, value: 500_00002000 } };
  const who = { give: hex.encode(taker.pub), want: hex.encode(taker.pub) };

  it('travels with it, and an answer has to repeat it unchanged', () => {
    expect(decodeOffer(encodeOffer(offer), T0)).toEqual(offer);
    expect(storedOffer(encodeOffer(offer)).setAside).toEqual(offer.setAside);
    const t = acceptOffer(offer, who, T0);
    expect(t.setAside).toEqual(offer.setAside);
    expect(termsMatchOffer(decodeTerms(encodeTerms(t), T0), offer)).toBe(true);
    expect(termsMatchOffer({ ...t, setAside: { ...t.setAside!, vout: 1 } }, offer)).toBe(false);
    const { setAside: _gone, ...without } = t;
    expect(termsMatchOffer(without, offer)).toBe(false);
  });

  it('adds one field and changes nothing else, so an offer without one reads as it always did', () => {
    const { setAside: _s, ...plain } = offer;
    const json = (o: SwapOffer) => JSON.parse(utf8.encode(base64urlnopad.decode(encodeOffer(o).slice(1)))) as Record<string, unknown>;
    expect(Object.keys(json(plain))).toEqual(['contracts', 'expires', 'gap', 'give', 'hash', 'maker', 'takerWindow', 'v', 'want']);
    expect(json(offer)).toEqual({ ...json(plain), setAside: offer.setAside });
    expect(encodeOffer(offer).length).toBeLessThan(1500);
  });

  it('is refused when it is unclear or too little', () => {
    const say = (setAside: unknown, give = offer.give) => offerProblem({ ...offer, give, setAside } as SwapOffer, T0);
    expect(say(undefined)).toBeNull();
    expect(say(offer.setAside)).toBeNull();
    expect(say({ ...offer.setAside, value: 499_99999999 })).toBe('Less is set aside for this offer than it gives.');
    for (const bad of [null, 'x', {}, { ...offer.setAside, txid: 'AB'.repeat(32) }, { ...offer.setAside, txid: ['ab'.repeat(32)] }, { ...offer.setAside, vout: -1 }, { ...offer.setAside, vout: 0.5 }, { ...offer.setAside, value: '500' }]) expect(say(bad)).toMatch(/does not say clearly/);
    expect(say(offer.setAside, { kind: 'inscription', net: 'bsty', id: 'ab'.repeat(32) + 'i0', coin: { txid: 'ab'.repeat(32), vout: 0, value: 10_000 }, reserve: suggestedReserve('bsty', 1) })).toMatch(/does not say clearly/);
    expect(() => setAsideOf({ ...offer, give: { kind: 'coin', net: 'eth', amount: 1n } })).toThrow('Only coins on');
  });
});

describe('the next step for an offer nobody has taken yet', () => {
  const T0 = 1_800_000_000;
  const k = (p: KeyPair) => ({ give: hex.encode(p.pub), want: hex.encode(p.pub) });
  const offer: SwapOffer = { v: 1, hash: hashOfSecret(secret), give: { kind: 'coin', net: 'bsty', amount: 500_00000000n }, want: { kind: 'coin', net: 'ltc', amount: 1_00000000n }, maker: k(maker), contracts: {}, takerWindow: 12 * H, gap: 12 * H, expires: T0 + 24 * H, setAside: { txid: 'ab'.repeat(32), vout: 0, value: 500_00002000 } };
  const there: SetAsideView = { state: 'there', confirmations: 1 };
  const answer = (who = taker, at = T0, o = offer) => encodeTerms(acceptOffer(o, k(who), at));
  const step = (coin: SetAsideView | null, answers: { text: string; funded: boolean | null }[] | null, now = T0) => nextOfferStep(offer, { coin, answers }, now);

  it('takes the first answer from somebody who holds what they are to pay', () => {
    const [a, b] = [answer(mallory), answer(taker)];
    expect(step(there, [{ text: a, funded: false }, { text: b, funded: true }])).toMatchObject({ do: 'take', answer: b });
    expect(step(there, [{ text: a, funded: true }, { text: b, funded: true }])).toMatchObject({ do: 'take', answer: a });
    // An empty wallet ties up nothing, and one that cannot be checked is asked about again.
    expect(step(there, [{ text: a, funded: false }])).toMatchObject({ do: 'wait', text: expect.stringContaining('does not hold') });
    expect(step(there, [{ text: a, funded: null }])).toMatchObject({ do: 'wait', text: expect.stringContaining('Litecoin cannot say') });
  });

  it('ignores answers that are too old, for another offer, or changed', () => {
    const late = T0 + 9 * H;
    expect(usableAnswer(offer, answer(), late - 1)).not.toBeNull();
    expect(usableAnswer(offer, answer(), late)).toBeNull();
    expect(usableAnswer(offer, answer(taker, T0, { ...offer, want: { kind: 'coin', net: 'ltc', amount: 1n } }), T0)).toBeNull();
    expect(usableAnswer(offer, answer(taker, T0, { ...offer, hash: 'cd'.repeat(32) }), T0)).toBeNull();
    expect(usableAnswer(offer, 'tnonsense', T0)).toBeNull();
    expect(step(there, [{ text: answer(), funded: true }], late).do).toBe('wait');
  });

  it('moves nothing until the coins are in a block, and nothing at all when the chain cannot be read', () => {
    const good = [{ text: answer(), funded: true }];
    expect(step({ state: 'there', confirmations: 0 }, good)).toMatchObject({ do: 'wait', text: expect.stringContaining('in a block') });
    expect(step({ state: 'none', confirmations: 0 }, good)).toMatchObject({ do: 'wait', text: expect.stringContaining('to show it') });
    expect(step({ state: 'unknown', confirmations: 0, problem: 'the server took too long to answer' }, good, T0 + 90 * H)).toMatchObject({ do: 'wait', text: 'GlobalBoost cannot be read right now (the server took too long to answer). Trying again.' });
    expect(step({ state: 'spent', confirmations: 0 }, good).do).toBe('wait');
    expect(step({ state: 'spent', confirmations: 1 }, good).do).toBe('over');
  });

  it('brings the coins back when the offer has run out, unless somebody took it in time', () => {
    const end = T0 + 24 * H;
    expect(step(there, [], end - 1).do).toBe('wait');
    expect(step(there, [], end).do).toBe('return');
    // A board that cannot be asked is no reason to keep them longer.
    expect(step(there, null, end).do).toBe('return');
    expect(step(there, [{ text: answer(taker, end - 60), funded: true }], end).do).toBe('take');
  });

  it('works the same for an open offer, which has nothing to bring back', () => {
    expect(step(null, null)).toMatchObject({ do: 'wait', text: expect.stringContaining('Nothing is set aside or locked') });
    expect(step(null, [{ text: answer(), funded: true }]).do).toBe('take');
    expect(step(null, [], T0 + 24 * H)).toMatchObject({ do: 'over', text: expect.stringContaining('expired') });
  });
});
