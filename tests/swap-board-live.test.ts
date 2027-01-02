/**
 * Offers with coins set aside, through the wallet's own state layer with demo
 * mode off: listing one on the board, being taken, locking by itself, taking
 * one of somebody else, and everything that can go wrong on the way. The chains
 * and the board are stand-ins with the real servers' routes and rules
 * (helpers/servers.ts, helpers/ordpool-board.ts). The other person is built from
 * core functions alone: all they share with the wallet is the board and the chains.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { SwapBoard } from './helpers/ordpool-board';
import { blockbookServer, esploraServer, Net, no, ordpoolServer } from './helpers/servers';
import { parseTx } from './helpers/script';
import { UtxoChain } from './helpers/utxo-chain';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, refresh, withKey } = await import('../src/state/actions');
const { getState, setState } = await import('../src/state/store');
const multi = await import('../src/state/multi');
const swaps = await import('../src/state/swaps');
const offers = await import('../src/state/offers');
const { defaultAddress, hexToBytes, parseAddress, publicKey } = await import('../src/core/keys');
const { buildRedeem, findHtlcOutput, htlcAddress, secretFromSpend } = await import('../src/core/swap/htlc-utxo');
const { buildSetAsideSpend, findSetAside, setAsideAddress, setAsideOf, setAsideOutputScript } = await import('../src/core/swap/setaside');
const terms_ = await import('../src/core/swap/terms');
const { buildCommit, buildLock, buildPayment } = await import('../src/core/tx');
type SwapItem = import('../src/core/swap/terms').SwapItem;
type SwapOffer = import('../src/core/swap/terms').SwapOffer;
type SwapTerms = import('../src/core/swap/terms').SwapTerms;
type Side = import('../src/core/swap/terms').Side;
type UtxoChainId = import('../src/core/networks').UtxoChainId;
type Utxo = import('../src/core/tx').Utxo;

const T0 = 1_800_000_000;
const H = 3600;
const COIN = 1_00000000;
const keyOf = (n: string) => sha256(new TextEncoder().encode(n));
const person = (n: string) => ({ priv: keyOf(n), pub: publicKey(keyOf(n)) });
const them = person('counterparty');
const secret = keyOf('counterparty secret');
const HOST = { bsty: 'https://ordpool.test', btc: 'https://mempool.test/api', ltc: 'https://ltc.test/api', doge: 'https://doge.test' };
const rate = (net: UtxoChainId) => (net === 'doge' ? 1000 : 2);

let ledgers: Record<UtxoChainId, UtxoChain>;
let web: Net;
let board: SwapBoard;

async function run<T>(job: Promise<T>): Promise<T> {
  let out: { v: T } | { e: unknown } | null = null;
  job.then((v) => (out = { v }), (e: unknown) => (out = { e }));
  for (let i = 0; i < 100_000 && out === null; i++) {
    await vi.advanceTimersByTimeAsync(50);
    await new Promise((r) => setImmediate(r));
  }
  if (out && 'e' in out) throw (out as { e: unknown }).e;
  return (out as unknown as { v: T }).v;
}
const now = () => Math.floor(Date.now() / 1000);
function pass(seconds: number, blocks = 6): void {
  vi.setSystemTime(Date.now() + seconds * 1000);
  for (const l of Object.values(ledgers)) {
    l.now = now();
    l.mine(blocks);
  }
}
const me = () => getState().accounts.find((a) => a.id === getState().activeId)!;
const id = () => me().id;
const addr = (pub: Uint8Array, net: UtxoChainId) => defaultAddress(pub, net).address;
const scriptOf = (address: string, net: UtxoChainId) => parseAddress(address, net)!.script;
const holds = (net: UtxoChainId, pub: Uint8Array) => ledgers[net].unspent().filter((u) => u.scriptHex === hex.encode(scriptOf(addr(pub, net), net))).reduce((n, u) => n + u.value, 0);
const myPub = () => hexToBytes(me().pub);
const coinItem = (net: UtxoChainId, amount: number): SwapItem => ({ kind: 'coin', net, amount: BigInt(amount) });
const record = (swap: string) => swaps.swapById(swap)!;
const sent = (swap: string) => record(swap).txs.map((x) => x.what);
const look = async (swap: string) => (await run(swaps.look(swap)))!.step;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: T0 * 1000 });
  setState({ online: true, settings: { ...getState().settings, demo: false, endpoints: { ordpool: HOST.bsty, esplora: HOST.btc, ord: 'https://ord.test' } } });
  multi.saveEndpoints({ ltc: HOST.ltc, doge: HOST.doge });
  await run(boot());
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  vi.setSystemTime(T0 * 1000);
  ledgers = { bsty: new UtxoChain(), btc: new UtxoChain(), ltc: new UtxoChain(), doge: new UtxoChain() };
  board = new SwapBoard(now);
  const ordpool = ordpoolServer(ledgers.bsty);
  const ordpoolWithBoard = (path: string, init?: RequestInit) => {
    if (!path.startsWith('/api/v1/swap')) return ordpool(path, init);
    const [status, body] = board.handle(init?.method ?? 'GET', path, init?.body ? String(init.body) : undefined);
    return status === 200 ? body : no(status, body);
  };
  web = new Net({ [HOST.bsty]: ordpoolWithBoard, [HOST.btc]: esploraServer(ledgers.btc, 'btc'), [HOST.ltc]: esploraServer(ledgers.ltc, 'ltc'), [HOST.doge]: blockbookServer(ledgers.doge, 'doge'), 'https://ord.test': (path: string) => (/\/r\/utxo\//.test(path) ? { inscriptions: [], runes: {}, value: 1 } : no(404, 'not found')) });
  vi.stubGlobal('fetch', web.fetch);
  multi.setMulti({ swaps: [] });
  setState({ pending: [], data: {}, events: [], recents: [] });
  for (const net of ['bsty', 'btc', 'ltc', 'doge'] as const) ledgers[net].fund(scriptOf(addr(myPub(), net), net), net === 'btc' ? 2_000_000 : 1000 * COIN);
  await run(refresh(id(), ['bsty', 'btc'], { force: true }));
});

/* ---------------- the other person ---------------- */

const other = {
  party: { give: hex.encode(them.pub), want: hex.encode(them.pub) },
  coin(net: UtxoChainId, value: number, who = them): Utxo {
    const own = defaultAddress(who.pub, net);
    return { ...ledgers[net].fund(scriptOf(own.address, net), value), value, address: own.address, type: own.type, confirmed: true, inscriptions: [] };
  },
  getRaw: (net: UtxoChainId) => async (x: string) => ledgers[net].getRawTx(x),
  /** Answers the first offer on the board, the way the Ordpool page lets people do it. */
  answer(row = board.rows[0], who = them): SwapTerms {
    const t = terms_.acceptOffer(terms_.decodeOffer(row.payload, now()), { give: hex.encode(who.pub), want: hex.encode(who.pub) }, now());
    const [status, body] = board.handle('POST', `/api/v1/swap/offers/${row.id}/answers`, JSON.stringify({ answer: `https://burner.globalboost.ai/#/swap/t/${terms_.encodeTerms(t)}` }));
    expect(body).toMatchObject({ received: true });
    expect(status).toBe(200);
    return t;
  },
  async lock(t: SwapTerms, side: Side) {
    const net = t[side].net as UtxoChainId;
    const { value } = terms_.utxoLockValue(t[side]);
    ledgers[net].broadcast((await buildLock({ chain: net, key: them, utxos: [this.coin(net, value * 2)], to: htlcAddress(terms_.utxoLock(t, side)), amount: value, feeRate: rate(net), getRawTx: this.getRaw(net) })).hex);
  },
  lockCoin(t: SwapTerms, side: Side) {
    const net = t[side].net as UtxoChainId;
    const htlc = terms_.utxoLock(t, side);
    const txid = ledgers[net].touching(scriptOf(htlcAddress(htlc), net)).at(-1)!;
    const coin = findHtlcOutput(ledgers[net].getRawTx(txid), htlc)!;
    return { net, htlc, coin, spentBy: ledgers[net].outspend(coin.txid, coin.vout) };
  },
  collect(t: SwapTerms, side: Side, s: Uint8Array) {
    const { net, htlc, coin } = this.lockCoin(t, side);
    ledgers[net].broadcast(buildRedeem({ htlc, coin, key: them, to: addr(them.pub, net), feeRate: rate(net), secret: s }).hex);
  },
  /** Puts an offer of theirs on the board, with coins set aside for it. */
  async list(give: SwapItem, want: SwapItem, aside = true): Promise<{ offer: SwapOffer; row: number }> {
    const net = give.net as UtxoChainId;
    const bare: SwapOffer = { v: 1, hash: terms_.hashOfSecret(secret), give, want, maker: this.party, contracts: {}, takerWindow: 12 * H, gap: 12 * H, expires: now() + 24 * H };
    let offer = bare;
    if (aside) {
      const amount = terms_.utxoLockValue(give).value;
      const plan = await buildCommit({ chain: net, key: them, utxos: [this.coin(net, amount * 2)], outputs: [{ address: setAsideAddress(setAsideOf(bare)), value: amount + (net === 'doge' ? 2_000_000 : 3000), note: '' }], feeRate: rate(net), getRawTx: this.getRaw(net) });
      ledgers[net].broadcast(plan.hex);
      offer = { ...bare, setAside: findSetAside(plan.hex, setAsideOf(bare))! };
    }
    const [status, body] = board.handle('POST', '/api/v1/swap/offers', JSON.stringify({ offer: terms_.encodeOffer(offer) }));
    expect(status).toBe(200);
    return { offer, row: (body as { id: number }).id };
  },
  /** Locks for a taker from the coins they set aside. */
  lockFromAside(offer: SwapOffer, t: SwapTerms) {
    const net = offer.give.net as UtxoChainId;
    ledgers[net].broadcast(buildSetAsideSpend({ from: setAsideOf(offer), coin: offer.setAside!, key: them, feeRate: rate(net), lock: { to: htlcAddress(terms_.utxoLock(t, 'give')), amount: terms_.utxoLockValue(offer.give).value } }).hex);
  },
};

/** The wallet sets coins aside and lists the offer. */
async function walletLists(give: SwapItem, want: SwapItem, validFor = 24 * H) {
  const p = await run(offers.prepareListing({ give, want, validFor }));
  const r = await run(offers.setAsideAndList(p));
  return { p, swap: r.id };
}

/* ---------------- as a maker ---------------- */

describe('an offer of ours with coins set aside', () => {
  it.each([['bsty', 500 * COIN, 'ltc', 2 * COIN], ['ltc', 2 * COIN, 'bsty', 500 * COIN], ['doge', 300 * COIN, 'bsty', 90 * COIN], ['btc', 400_000, 'bsty', 800 * COIN]] as const)('goes up, is taken, and swaps %s without another press: %i for %s', async (giveNet, g, wantNet, w) => {
    const ledger = ledgers[giveNet];
    const p = await run(offers.prepareListing({ give: coinItem(giveNet, g), want: coinItem(wantNet, w) }));
    // The preview has sent nothing and remembers nothing.
    expect(ledger.knows(p.plan.txid)).toBe(false);
    expect([board.rows.length, multi.getMulti().swaps.length]).toEqual([0, 0]);
    expect(p.plan.outputs[0]).toMatchObject({ value: g + p.reserve, note: 'Set aside', mine: false });

    const { id: swap } = await run(offers.setAsideAndList(p));
    // On the chain, in exactly the coin the offer names, and on the board.
    expect(ledger.coin(p.plan.txid, 0)).toMatchObject({ value: g + p.reserve, scriptHex: hex.encode(setAsideOutputScript(setAsideOf(p.offer))) });
    expect(terms_.decodeOffer(board.rows[0].payload, now()).setAside).toEqual({ txid: p.plan.txid, vout: 0, value: g + p.reserve });
    expect(record(swap)).toMatchObject({ role: 'maker', board: { state: 'listed', id: 1, token: board.rows[0].token } });
    expect([multi.openSwaps(multi.getMulti()), multi.listedSwaps(multi.getMulti(), id())]).toEqual([1, 1]);
    // A lock's or a set-aside address is never offered as somebody to pay.
    expect(getState().recents).toEqual([]);

    await run(offers.tendOffers());
    expect(record(swap).last?.text).toBe('Your coins are set aside. Waiting for somebody to take the offer.');
    expect(sent(swap)).toEqual(['aside']);

    // Somebody answers with an empty wallet: that ties up nothing.
    const t = other.answer();
    await run(offers.tendOffers());
    expect(record(swap).last?.text).toContain('does not hold');
    expect(sent(swap)).toEqual(['aside']);
    // They put the coins in. Now the wallet locks for them, by itself.
    other.coin(wantNet, w);
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'lock']);
    const lock = other.lockCoin(t, 'give');
    expect(lock.coin.value).toBe(g);
    // From the coins that were set aside, and from nothing else.
    expect(parseTx(ledger.getRawTx(lock.coin.txid)).inputs.map((i) => `${i.txid}:${i.vout}`)).toEqual([`${p.plan.txid}:0`]);
    expect(board.rows[0].status).toBe('closed');

    // From here it is a swap like any other.
    pass(600);
    await run(offers.tendOffers());
    expect(record(swap).aside?.done).toBe(true);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('Waiting for the other side to lock') });
    await other.lock(t, 'want');
    pass(900);
    const before = holds(wantNet, myPub());
    await run(swaps.tendSwaps());
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'swapped' });
    expect(holds(wantNet, myPub()) - before).toBeGreaterThan(w * 0.98);
    const shown = secretFromSpend(ledgers[wantNet].getRawTx(other.lockCoin(t, 'want').spentBy!), terms_.utxoLock(t, 'want'))!;
    other.collect(t, 'give', shown);
    expect(holds(giveNet, them.pub)).toBeGreaterThan(g * 0.98);
    await run(offers.tendOffers());
    expect(multi.openSwaps(multi.getMulti())).toBe(0);
  }, 60_000);

  it('survives a reload at every step: everything is read again from the record, the chain and the board', async () => {
    const { swap } = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    const reload = () => multi.setMulti({ swaps: JSON.parse(JSON.stringify(multi.getMulti().swaps)) });
    reload();
    other.coin('ltc', COIN);
    const t = other.answer();
    reload();
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'lock']);
    reload();
    await run(offers.tendOffers());
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'lock']);
    // Nobody follows: the lock comes back on time, as it always did.
    pass(24 * H + 60);
    await run(swaps.tendSwaps());
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'refunded' });
    expect(t.setAside).toBeDefined();
  }, 60_000);

  it('locks once, for the first who can pay, however often and from wherever it is looked at', async () => {
    const { swap } = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    const second = person('second');
    other.coin('ltc', COIN);
    other.coin('ltc', COIN, second);
    const t = other.answer();
    other.answer(board.rows[0], second);
    await run(Promise.all([offers.tendOffers(), offers.tendOffer(swap), swaps.act(swap), offers.tendOffer(swap)]));
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'lock']);
    expect(swaps.termsOf(record(swap))!.taker).toEqual(t.taker);
    // The one who came second sees that the coins went to somebody else: nothing of theirs is locked.
    expect(ledgers.bsty.touching(scriptOf(htlcAddress(terms_.utxoLock({ ...t, taker: { give: hex.encode(second.pub), want: hex.encode(second.pub) } }, 'give')), 'bsty'))).toEqual([]);
  }, 60_000);

  it('locks for nobody while either chain is silent, and brings coins back only when theirs can be read', async () => {
    const { swap } = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    other.coin('ltc', COIN);
    other.answer();
    web.down.add(HOST.ltc);
    await run(offers.tendOffers());
    expect(record(swap).last?.text).toContain('Litecoin cannot say right now');
    web.down = new Set([HOST.bsty]);
    await run(offers.tendOffers());
    expect(record(swap).last?.text).toContain('GlobalBoost cannot be read');
    await expect(run(offers.takeBack(swap))).rejects.toThrow('GlobalBoost cannot be read right now');
    expect(sent(swap)).toEqual(['aside']);
    web.down.clear();
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'lock']);
  }, 60_000);

  it('comes back at the press of a button, and is off the board', async () => {
    const before = holds('bsty', myPub());
    const { swap } = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    expect(holds('bsty', myPub())).toBeLessThan(before - 50 * COIN);
    // It cannot be forgotten while coins are out.
    expect(() => swaps.forgetSwap(swap)).toThrow('still has coins out');
    await run(offers.takeBack(swap));
    await run(offers.tendOffers());
    expect(board.rows[0].status).toBe('closed');
    expect(before - holds('bsty', myPub())).toBeLessThan(1000);
    expect(record(swap)).toMatchObject({ aside: { done: true }, last: { do: 'stop', text: expect.stringContaining('back in your burner') } });
    await expect(run(offers.takeBack(swap))).rejects.toThrow('Nothing is set aside');
    // An answer that arrives now is too late, and changes nothing.
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'release']);
    swaps.forgetSwap(swap);
    expect(swaps.swapById(swap)).toBeUndefined();
  }, 60_000);

  it('comes back by itself when nobody took it in time', async () => {
    const { swap } = await walletLists(coinItem('ltc', 3 * COIN), coinItem('bsty', 50 * COIN));
    pass(23 * H);
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside']);
    pass(H + 60);
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'release']);
    pass(600);
    await run(offers.tendOffers());
    expect(multi.openSwaps(multi.getMulti())).toBe(0);
    expect(holds('ltc', myPub())).toBeGreaterThan(1000 * COIN - 5000);
  }, 60_000);

  it('comes back when it was taken too late to start', async () => {
    const { swap } = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    other.coin('ltc', COIN);
    swaps.adoptTerms(terms_.encodeTerms(other.answer()));
    // The wallet was closed all day.
    pass(10 * H);
    await run(offers.tendOffers());
    expect(record(swap).last).toMatchObject({ do: 'stop', outcome: 'expired' });
    await run(offers.tendOffers());
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'release']);
    expect(multi.openSwaps(multi.getMulti())).toBe(0);
  }, 60_000);
});

describe('when setting coins aside goes wrong', () => {
  it('leaves nothing behind when the network says no', async () => {
    const p = await run(offers.prepareListing({ give: coinItem('ltc', 3 * COIN), want: coinItem('bsty', 50 * COIN) }));
    // Another device with the same burner spends those coins before the button is held here.
    const own = defaultAddress(myPub(), 'ltc');
    const [{ txid, vout }] = parseTx(p.plan.hex).inputs;
    const coin: Utxo = { txid, vout, value: 1000 * COIN, address: own.address, type: own.type, confirmed: true, inscriptions: [] };
    ledgers.ltc.broadcast((await run(withKey(id(), (key) => buildPayment({ chain: 'ltc', key, utxos: [coin], to: addr(them.pub, 'ltc'), amount: 'max', feeRate: 2, getRawTx: other.getRaw('ltc') })))).hex);
    await expect(run(offers.setAsideAndList(p))).rejects.toThrow('already spent');
    expect(multi.getMulti().swaps).toEqual([]);
    expect(board.rows).toEqual([]);
  }, 60_000);

  it('remembers them when only the answer got lost, and sends the same transaction again when it was dropped', async () => {
    const p = await run(offers.prepareListing({ give: coinItem('ltc', 3 * COIN), want: coinItem('bsty', 50 * COIN) }));
    ledgers.ltc.automine = false;
    web.mute.add(HOST.ltc);
    const { id: swap } = await run(offers.setAsideAndList(p));
    web.mute.clear();
    expect(ledgers.ltc.knows(p.plan.txid)).toBe(true);
    expect(record(swap).aside).toMatchObject({ txid: p.plan.txid, raw: p.plan.hex });
    ledgers.ltc.drop(p.plan.txid);
    await run(offers.tendOffers());
    expect(record(swap).last?.text).toContain('Waiting for Litecoin to show it');
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await run(offers.tendOffers());
    expect(ledgers.ltc.knows(p.plan.txid)).toBe(true);
    // Not in a block yet, so nobody gets a lock made from it.
    other.coin('bsty', 50 * COIN);
    other.answer();
    await run(offers.tendOffers());
    expect(record(swap).last?.text).toContain('to put that in a block');
    ledgers.ltc.automine = true;
    ledgers.ltc.mine();
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'lock']);
  }, 60_000);

  it('gives the next offer a name of its own when the network never took the first one in', async () => {
    ledgers.ltc.automine = false;
    const a = await walletLists(coinItem('ltc', 3 * COIN), coinItem('bsty', 50 * COIN));
    // While the first is under way, nothing else is built on its coin.
    ledgers.ltc.drop(a.p.plan.txid);
    await expect(run(offers.prepareListing({ give: coinItem('ltc', 2 * COIN), want: coinItem('bsty', 50 * COIN) }))).rejects.toThrow('has not reached a block yet');
    // For good: the network refuses it from now on.
    const real = ledgers.ltc.broadcast.bind(ledgers.ltc);
    ledgers.ltc.broadcast = (raw: string) => {
      if (raw === a.p.plan.hex) throw new Error('bad-txns-inputs-missingorspent');
      return real(raw);
    };
    vi.setSystemTime(Date.now() + 40 * 60_000);
    await run(offers.tendOffers());
    expect(record(a.swap).last).toMatchObject({ do: 'stop', text: expect.stringContaining('never took these coins in') });
    expect(multi.openSwaps(multi.getMulti())).toBe(0);
    ledgers.ltc.automine = true;
    const b = await walletLists(coinItem('ltc', 2 * COIN), coinItem('bsty', 50 * COIN));
    expect(b.swap).not.toBe(a.swap);
    expect(b.p.plan.inputs[0].txid).toBe(a.p.plan.inputs[0].txid);
    expect(record(b.swap).board?.state).toBe('listed');
    // And it is found again from the key alone, like any other.
    multi.setMulti({ swaps: [] });
    expect((await run(offers.findForgotten())).found.map((f) => f.hash)).toEqual([b.swap]);
  }, 60_000);

  it('sends it once, however often the button is held, and refuses what cannot be set aside', async () => {
    const p = await run(offers.prepareListing({ give: coinItem('bsty', 5 * COIN), want: coinItem('ltc', COIN) }));
    const all = await run(Promise.all([1, 2, 3].map(() => offers.setAsideAndList(p).then(() => 'sent', (e: Error) => e.message))));
    expect(all).toEqual(['sent', 'This is being sent already.', 'This is being sent already.']);
    expect(board.rows).toHaveLength(1);
    await expect(run(offers.prepareListing({ give: coinItem('bsty', 100_000 * COIN), want: coinItem('ltc', COIN) }))).rejects.toThrow('Not enough BSTY');
    await expect(run(offers.prepareListing({ give: { kind: 'coin', net: 'eth', amount: 1n }, want: coinItem('bsty', COIN) }))).rejects.toThrow('Only coins on');
    setState({ settings: { ...getState().settings, localOnly: true } });
    await expect(run(offers.prepareListing({ give: coinItem('bsty', COIN), want: coinItem('ltc', COIN) }))).rejects.toThrow('Local mode is on');
    setState({ settings: { ...getState().settings, localOnly: false } });
  }, 60_000);

  it('finds coins again that this browser has forgotten, from the key and the chains alone', async () => {
    const a = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    const b = await walletLists(coinItem('doge', 60 * COIN), coinItem('bsty', COIN));
    expect((await run(offers.findForgotten())).found).toEqual([]);
    // The browser's data is gone. The key came back from a backup.
    multi.setMulti({ swaps: [] });
    web.down.add(HOST.ltc);
    const { found, silent } = await run(offers.findForgotten());
    expect(silent).toEqual(['ltc']);
    expect(found.map((f) => [f.chain, f.hash, f.coin.txid])).toEqual([['bsty', a.swap, a.p.plan.txid], ['doge', b.swap, b.p.plan.txid]]);
    for (const f of found) await run(offers.takeBackForgotten(f));
    web.down.clear();
    expect((await run(offers.findForgotten())).found).toEqual([]);
    expect(holds('doge', myPub())).toBeGreaterThan(999 * COIN);
  }, 60_000);
});

describe('when the board is the problem', () => {
  const problem = (swap: string) => record(swap).board?.problem;

  it('says why in words, keeps the coins set aside, and lists it with one tap later', async () => {
    board.fails = { status: 502, body: '<html>Bad gateway</html>' };
    const { swap } = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    expect(record(swap).board?.state).toBe('unlisted');
    expect(problem(swap)).toContain('a problem of its own right now (error 502)');
    expect(multi.openSwaps(multi.getMulti())).toBe(1);
    for (const [status, body, words] of [
      [501, '{"error":"The swap board is turned off on this explorer"}', 'switched off'],
      [404, '{"error":"No route for POST /api/v1/swap/offers"}', 'has no swap board yet'],
      [429, '{"error":"Rate limit exceeded, retry in 1 minute"}', 'busy. Wait a minute'],
      [400, '{"error":"The offer would lock coins for too long."}', 'said no: The offer would lock coins for too long.'],
    ] as const) {
      board.fails = { status, body };
      expect(await run(offers.listOnBoard(swap))).toBe(false);
      expect(problem(swap), String(status)).toContain(words);
    }
    board.fails = null;
    board.maxOpen = 0;
    await run(offers.listOnBoard(swap));
    expect(problem(swap)).toContain('The board is full right now.');
    board.maxOpen = 500;
    web.down.add(HOST.bsty);
    await run(offers.listOnBoard(swap));
    expect(problem(swap)).toContain('could not be reached');
    web.down.clear();
    expect(await run(offers.listOnBoard(swap))).toBe(true);
    expect(record(swap).board).toMatchObject({ state: 'listed', problem: undefined });
    // Twice is not two offers.
    expect(await run(offers.listOnBoard(swap))).toBe(true);
    expect(board.rows).toHaveLength(1);
  }, 120_000);

  it('notices when the offer went up but the code for it never arrived', async () => {
    const r = await run(swaps.makeOffer({ give: coinItem('bsty', 50 * COIN), want: coinItem('ltc', COIN) }));
    // The offer is up already, from a try whose answer got lost.
    board.handle('POST', '/api/v1/swap/offers', JSON.stringify({ offer: r.offer }));
    expect(await run(offers.listOnBoard(r.id))).toBe(false);
    expect(record(r.id).board).toMatchObject({ state: 'lost', id: 1, problem: expect.stringContaining('never arrived here') });
  }, 60_000);

  it('goes on without the board: an offer with coins set aside also works as a link', async () => {
    board.fails = { status: 500, body: '{}' };
    const { swap } = await walletLists(coinItem('bsty', 50 * COIN), coinItem('ltc', COIN));
    const t = terms_.acceptOffer(swaps.readOffer(record(swap).offer), other.party, now());
    swaps.adoptTerms(terms_.encodeTerms(t));
    await run(offers.tendOffers());
    expect(sent(swap)).toEqual(['aside', 'lock']);
  }, 60_000);
});

describe('an open offer on the board', () => {
  it('sets nothing aside, and its lock still takes a hold by the person', async () => {
    const r = await run(swaps.makeOffer({ give: coinItem('bsty', 50 * COIN), want: coinItem('ltc', COIN) }));
    expect(swaps.offerOf(r).setAside).toBeUndefined();
    expect(await run(offers.listOnBoard(r.id))).toBe(true);
    await run(offers.tendOffers());
    expect(record(r.id).last?.text).toContain('Nothing is set aside or locked');
    other.coin('ltc', COIN);
    other.answer();
    await run(offers.tendOffers());
    await run(offers.tendOffers());
    await run(swaps.tendSwaps());
    expect(record(r.id).terms).toBeDefined();
    expect(sent(r.id)).toEqual([]);
    expect(await look(r.id)).toMatchObject({ do: 'lock', side: 'give' });
    const lock = await run(swaps.prepareLock(r.id));
    await run(swaps.sendLock(lock));
    await run(offers.tendOffers());
    expect(board.rows[0].status).toBe('closed');
  }, 60_000);

  it('comes off the board before it is removed from the list', async () => {
    const r = await run(swaps.makeOffer({ give: coinItem('bsty', 50 * COIN), want: coinItem('ltc', COIN) }));
    await run(offers.listOnBoard(r.id));
    web.down.add(HOST.bsty);
    await expect(run(offers.removeOffer(r.id))).rejects.toThrow('still up');
    web.down.clear();
    await run(offers.removeOffer(r.id));
    expect(board.rows[0].status).toBe('closed');
    expect(swaps.swapById(r.id)).toBeUndefined();
  }, 60_000);

  it('is not put up when the board does not list its kind', async () => {
    const r = await run(swaps.makeOffer({ give: coinItem('btc', 50_000), want: coinItem('ltc', COIN) }));
    await expect(run(offers.listOnBoard(r.id))).rejects.toThrow('GlobalBoost on one side');
  }, 60_000);
});

/* ---------------- as a taker ---------------- */

describe('taking an offer from the board', () => {
  it('reads it, checks the coins behind it, answers through the board, and locks only after the real lock is confirmed', async () => {
    const { offer, row } = await other.list(coinItem('ltc', 2 * COIN), coinItem('bsty', 300 * COIN));
    const page = await run(offers.browseBoard({ give: 'ltc', want: 'bsty' }));
    expect(page).toMatchObject({ total: 1, rows: [{ id: row, own: false, offer }] });
    expect(await run(offers.fundsOf(page.rows[0].offer))).toBe('there');

    const { id: swap } = await run(offers.takeOffer(page.rows[0].text, row));
    expect(record(swap)).toMatchObject({ role: 'taker', board: { state: 'answered', id: row } });
    const t = swaps.termsOf(record(swap))!;
    expect(board.rows[0].answers).toEqual([record(swap).terms]);

    // The coins that were set aside are no lock. Nothing of ours moves on the strength of them.
    pass(1200);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('lock first') });
    await expect(run(swaps.prepareLock(swap))).rejects.toThrow('Waiting for the other side to lock first');

    other.lockFromAside(offer, t);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('2 confirmations') });
    pass(600);
    expect(await look(swap)).toMatchObject({ do: 'lock', side: 'want' });
    await run(swaps.sendLock(await run(swaps.prepareLock(swap))));
    pass(600);
    other.collect(t, 'want', secret);
    await run(swaps.tendSwaps());
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'swapped' });
    expect(holds('ltc', myPub())).toBeGreaterThan(1001.9 * COIN);
  }, 60_000);

  it('stops waiting when the coins went to somebody else', async () => {
    const { offer, row } = await other.list(coinItem('ltc', 2 * COIN), coinItem('bsty', 300 * COIN));
    const { id: swap } = await run(offers.takeOffer(board.rows[0].payload, row));
    const rival = terms_.acceptOffer(offer, { give: hex.encode(person('rival').pub), want: hex.encode(person('rival').pub) }, now());
    other.lockFromAside(offer, rival);
    pass(120);
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'expired', text: expect.stringContaining('went with somebody else') });
    expect(sent(swap)).toEqual([]);
  }, 60_000);

  it('refuses when the coins are gone, when this burner cannot pay, and for its own offers', async () => {
    const { offer, row } = await other.list(coinItem('ltc', 2 * COIN), coinItem('bsty', 5000 * COIN));
    const text = board.rows[0].payload;
    await expect(run(offers.takeOffer(text, row))).rejects.toThrow('This burner does not hold the 5,000 BSTY');
    expect(board.rows[0].answers).toEqual([]);
    ledgers.ltc.broadcast(buildSetAsideSpend({ from: setAsideOf(offer), coin: offer.setAside!, key: them, feeRate: 2 }).hex);
    expect(await run(offers.fundsOf(offer, true))).toBe('gone');
    await expect(run(offers.takeOffer(text, row))).rejects.toThrow('not there any more');
    await walletLists(coinItem('bsty', COIN), coinItem('ltc', COIN));
    const own = (await run(offers.browseBoard({ give: 'bsty' }))).rows[0];
    expect(own.own).toBe(true);
    await expect(run(offers.takeOffer(own.text, own.id))).rejects.toThrow('already one of your swaps');
    multi.setMulti({ swaps: [] });
    await expect(run(offers.takeOffer(own.text, own.id))).rejects.toThrow('your own offer');
  }, 60_000);

  it('is not fooled by an offer that names somebody else\'s coin, or one too small', async () => {
    const { offer } = await other.list(coinItem('ltc', 2 * COIN), coinItem('bsty', 30 * COIN));
    const big = ledgers.ltc.fund(scriptOf(addr(them.pub, 'ltc'), 'ltc'), 50 * COIN);
    // A real coin of theirs, but not set aside for anything.
    expect(await run(offers.fundsOf({ ...offer, setAside: { ...big, value: 50 * COIN } }, true))).toBe('gone');
    // The same coin, shown for a second offer.
    expect(await run(offers.fundsOf({ ...offer, hash: 'cd'.repeat(32) }, true))).toBe('gone');
    // More claimed than there is.
    expect(await run(offers.fundsOf({ ...offer, setAside: { ...offer.setAside!, value: 9 * COIN } }, true))).toBe('gone');
    web.down.add(HOST.ltc);
    expect(await run(offers.fundsOf(offer, true))).toBe('unknown');
  }, 60_000);

  it('keeps an answer the board did not take, says why, and sends it with one tap later', async () => {
    const { row } = await other.list(coinItem('ltc', 2 * COIN), coinItem('bsty', 30 * COIN));
    const text = board.rows[0].payload;
    const answering = board.handle.bind(board);
    board.handle = (m, url, b) => (url.endsWith('/answers') ? [503, { error: 'Try again later' }] : answering(m, url, b));
    const { id: swap } = await run(offers.takeOffer(text, row));
    expect(record(swap).board).toMatchObject({ state: 'unsent', problem: expect.stringContaining('said no: Try again later.') });
    board.handle = answering;
    expect(await run(offers.sendAnswer(swap))).toBe(true);
    expect(await run(offers.sendAnswer(swap))).toBe(true);
    expect(board.rows[0].answers).toHaveLength(1);
  }, 60_000);

  it('finds the offer on the board by itself when it was opened from a link', async () => {
    const { row } = await other.list(coinItem('ltc', 2 * COIN), coinItem('bsty', 30 * COIN));
    const r = await run(swaps.acceptSwap(board.rows[0].payload));
    expect(r.board).toBeUndefined();
    expect(await run(offers.sendAnswer(r.id))).toBe(true);
    expect(record(r.id).board).toMatchObject({ id: row, state: 'answered' });
  }, 60_000);

  it('leaves out what it cannot read or would not accept', async () => {
    await other.list(coinItem('ltc', 2 * COIN), coinItem('bsty', 30 * COIN));
    const good = board.rows[0];
    board.rows.push({ ...good, id: 2, payload: 'oAAAA' }, { ...good, id: 3, payload: terms_.encodeOffer({ ...terms_.decodeOffer(good.payload, now()), gap: 60 }) });
    const page = await run(offers.browseBoard({}));
    expect([page.shown, page.rows.map((r) => r.id)]).toEqual([3, [1]]);
  }, 60_000);
});

/* ---------------- one wallet, two tabs ---------------- */

describe('two tabs of one wallet', () => {
  const base = (x: Partial<import('../src/state/swaps').SwapRecord>) => ({ id: 'a', accountId: 'b', role: 'maker' as const, offer: 'o', createdAt: 1000, txs: [], ...x });
  const lock = { what: 'lock' as const, net: 'bsty' as const, id: 'x', at: 1 };
  const aside = { txid: 'ab', vout: 0, value: 1, raw: '' };

  it('never write away what the other one did', () => {
    const old = base({ aside });
    const further = base({ aside, terms: 't', txs: [lock] });
    expect(multi.mergeSwaps([old], [further])).toEqual([further]);
    expect(multi.mergeSwaps([further], [old])).toEqual([further]);
    // An open one that this tab never saw is kept. One that ended was removed on purpose.
    expect(multi.mergeSwaps([], [further])).toEqual([further]);
    expect(multi.mergeSwaps([], [base({ last: { do: 'stop', text: '', at: 1 }, txs: [lock] })])).toEqual([]);
    expect(multi.mergeSwaps([], [base({})])).toEqual([]);
    expect(multi.mergeSwaps([], [base({})], 500)).toHaveLength(1);
  });

  it('hear of each other through the browser\'s storage', () => {
    multi.setMulti({ swaps: [base({ aside })] });
    const theirs = JSON.stringify({ swaps: [base({ aside, terms: 't', txs: [lock] })] });
    window.dispatchEvent(Object.assign(new Event('storage'), { key: 'gbb:multi', newValue: theirs }));
    expect(multi.getMulti().swaps[0]).toMatchObject({ terms: 't', txs: [lock] });
    window.dispatchEvent(Object.assign(new Event('storage'), { key: 'gbb:multi', newValue: '{broken' }));
    expect(multi.getMulti().swaps).toHaveLength(1);
    // What is no news changes nothing, so nothing is saved and the two do not keep each other busy.
    const before = multi.getMulti();
    const older = JSON.stringify({ balances: { x: {} }, swaps: [base({ aside, last: { do: 'wait', text: 'seen later', at: 9 } })] });
    for (const newValue of [theirs, older]) window.dispatchEvent(Object.assign(new Event('storage'), { key: 'gbb:multi', newValue }));
    expect(multi.getMulti()).toBe(before);
    // One that the other tab removed goes here too.
    multi.setMulti({ swaps: [base({})] });
    window.dispatchEvent(Object.assign(new Event('storage'), { key: 'gbb:multi', newValue: '{"swaps":[]}' }));
    expect(multi.getMulti().swaps).toEqual([]);
    multi.setMulti({ swaps: [] });
  });

  it('keep real swaps when demo data is switched on and off, and never trim an open one', () => {
    const open = base({ aside });
    multi.setMulti({ swaps: [open, base({ id: 'd', demo: true })] });
    const demo = (on: boolean) => setState({ settings: { ...getState().settings, demo: on } });
    demo(true);
    expect(multi.getMulti().swaps).toEqual([open]);
    demo(false);
    expect(multi.getMulti().swaps).toEqual([open]);
    for (let i = 0; i < 80; i++) swaps.addSwap(base({ id: `n${i}` }));
    expect(multi.getMulti().swaps).toHaveLength(61);
    expect(multi.getMulti().swaps.at(-1)).toEqual(open);
    multi.setMulti({ swaps: [] });
  });
});
