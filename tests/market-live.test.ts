/**
 * The market with demo mode off: the wallet's real state layer against a
 * stand-in for Ordpool that has the real routes and runs the explorer's own
 * marketplace code (helpers/ordpool-market.ts). Mostly about what happens when
 * the connection breaks at the wrong moment.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { buildPurchasePsbt, MARKET_NETWORKS, signedTransactionHex, verifyListingPsbt, type Outpoint } from './helpers/ordpool-market';
import { parseTx } from './helpers/script';
import { Net, ordpoolServer } from './helpers/servers';
import { UtxoChain } from './helpers/utxo-chain';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, refresh, updateSettings } = await import('../src/state/actions');
const m = await import('../src/state/market');
const { chainData, getState, setState } = await import('../src/state/store');
const { addressesFor, hexToBytes, parseAddress, publicKey } = await import('../src/core/keys');
const { signOffer, draftOffer } = await import('../src/core/market/offer');
const { checkPurchase, signPurchase } = await import('../src/core/market/purchase');
type Utxo = import('../src/core/tx').Utxo;

const COIN = 100_000_000;
const HOST = 'https://ordpool.test';
const net = MARKET_NETWORKS.main!;
const person = (seed: string) => {
  const priv = sha256(new TextEncoder().encode(seed));
  const pub = publicKey(priv);
  return { priv, pub, at: addressesFor(pub, 'bsty').tr };
};
const other = person('somebody else');
const script = (a: string) => parseAddress(a, 'bsty')!.script;

let chain: UtxoChain;
let where: Map<string, string>;
let board: { id: number; inscription: string; psbt: string; price: number; payout: string; at: Outpoint; token: string; hidden?: boolean }[];
let web: Net;
/** A POST to this route is carried out, but its answer never arrives. */
let mute = '';
const asked = (route: string) => web.log.filter((l) => l.includes(route)).length;

const no = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });
/** backend/src/api/routes/market.ts in small. */
function market(path: string, init?: RequestInit): Response | null {
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, never>) : {};
  const live = (id: string): Outpoint => {
    const [txid, vout] = where.get(id)!.split(':');
    const c = chain.coin(txid, Number(vout))!;
    return { txid, vout: Number(vout), value: c.value, scriptHex: c.scriptHex };
  };
  const card = (id: string) => ({ id, number: 1, contentType: 'image/webp', kind: 'image', contentLength: 9, genesisHeight: 1, genesisTime: 1, location: where.get(id)!, outputValue: 10_000, title: 'Piece' });
  const json = (l: (typeof board)[number], psbt = false) => {
    const by = chain.outspend(l.at.txid, l.at.vout);
    const seller = other.at;
    const own = l.at.scriptHex === hex.encode(script(seller)) ? seller : me();
    return { id: l.id, status: by ? 'sold' : l.hidden ? 'delisted' : 'active', price: l.price, postage: l.at.value, seller: own, payout: l.payout, outpoint: { txid: l.at.txid, vout: l.at.vout }, createdAt: '2027-01-15T08:00:00.000Z', closed: by ? { txid: by } : null, pending: false, inscription: card(l.inscription), ...(psbt ? { psbt: l.psbt, verified: true, onOutput: [card(l.inscription)] } : {}) };
  };
  const ok = (v: unknown) => new Response(JSON.stringify(v));
  try {
    let r: RegExpExecArray | null;
    if (init?.method === 'POST') {
      if (path === '/listings') {
        const at = live(body.inscription);
        const v = verifyListingPsbt(body.psbt, at, net);
        for (const l of board) if (l.at.txid === at.txid) l.hidden = true;
        board.push({ id: board.length + 1, inscription: body.inscription, psbt: body.psbt, price: v.price, payout: v.payout, at, token: 'ab'.repeat(24) });
        return ok({ id: board.length, price: v.price, payout: v.payout, manageToken: 'ab'.repeat(24) });
      }
      if ((r = /^\/listings\/(\d+)\/delist$/.exec(path))) return body.token === board[Number(r[1]) - 1].token ? ((board[Number(r[1]) - 1].hidden = true), ok({ id: Number(r[1]), status: 'delisted' })) : no(403, 'That is not the manage code of this listing');
      if ((r = /^\/listings\/(\d+)\/buy$/.exec(path))) {
        const l = board[Number(r[1]) - 1];
        const carried = new Set([...where.values()].map((x) => x.split(':').slice(0, 2).join(':')));
        const coins = chain.unspent().filter((u) => u.scriptHex === hex.encode(script(body.payFrom)) && u.height !== Infinity && !carried.has(`${u.txid}:${u.vout}`)).map((u) => ({ ...u, type: 'witness_v1_taproot' }));
        return ok({ psbt: buildPurchasePsbt({ listingPsbt: l.psbt, outpoint: l.at, coins, payFrom: body.payFrom, receive: body.receive, feeRate: body.feeRate, net }).psbt });
      }
      if (path === '/broadcast') return ok({ txid: send(signedTransactionHex(body.signed)) });
    }
    if ((r = /^\/listings\/(\d+)$/.exec(path))) return ok(json(board[Number(r[1]) - 1], true));
    if ((r = /^\/inscription\/(.+)$/.exec(path))) {
      const l = board.find((x) => x.inscription === r![1] && !x.hidden && !chain.outspend(x.at.txid, x.at.vout));
      return ok({ id: r[1], active: l ? json(l) : null, history: [] });
    }
  } catch (e) {
    return no(400, (e as Error).message);
  }
  return null;
}
/** Broadcasts and moves the index along: first in, first out. */
function send(raw: string): string {
  const txid = chain.broadcast(raw);
  const tx = parseTx(raw);
  const values = tx.inputs.map((i) => Number(parseTx(chain.getRawTx(i.txid)).outputs[i.vout].value));
  for (const [id, at] of where) {
    const [t, v, o] = at.split(':');
    const n = tx.inputs.findIndex((i) => i.txid === t && i.vout === Number(v));
    if (n < 0) continue;
    let pos = values.slice(0, n).reduce((a, b) => a + b, 0) + Number(o);
    const out = tx.outputs.findIndex((x) => (pos < Number(x.value) ? true : ((pos -= Number(x.value)), false)));
    where.set(id, `${txid}:${out}:${pos}`);
  }
  return txid;
}

/** The vault's encryption is real and takes real time, while everything else runs on a made-up clock. */
const realTimeout = setTimeout;
const run = async <T>(job: Promise<T>): Promise<T> => {
  let done = false;
  const watched = job.finally(() => (done = true));
  watched.catch(() => undefined);
  for (let i = 0; i < 400 && !done; i++) {
    await vi.advanceTimersByTimeAsync(100);
    await new Promise((r) => realTimeout(r, 1));
  }
  return watched;
};
const id = () => getState().activeId!;
const me = () => addressesFor(hexToBytes(getState().accounts[0].pub), 'bsty').tr;
const data = () => chainData(getState(), id(), 'bsty');
const reload = () => run(refresh(id(), ['bsty'], { force: true }).then(() => new Promise((r) => setTimeout(r, 500))));
const inscribe = (at: string) => {
  const c = chain.fund(script(at), 10_000);
  where.set(`${c.txid}i0`, `${c.txid}:0:0`);
  return `${c.txid}i0`;
};
const mine = async () => {
  const insc = inscribe(me());
  await reload();
  return data().inscriptions.find((i) => i.id === insc)!;
};
const list = (card: { id: string; title: string | null; number: number | null }, price: number) => run(m.listOffer(m.planOffer(card.id, price, me()), card));
/** Somebody else puts an inscription of theirs on the market. */
const theirs = (price: number) => {
  const insc = inscribe(other.at);
  const [txid] = where.get(insc)!.split(':');
  const coin: Utxo = { txid, vout: 0, value: 10_000, address: other.at, type: 'tr', confirmed: true, inscriptions: [{ id: insc, offset: 0 }], hold: 'inscription' };
  market('/listings', { method: 'POST', body: JSON.stringify({ inscription: insc, psbt: signOffer(other, draftOffer(other.pub, coin, price, other.at)) }) });
  return board.length;
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: 1_800_000_000_000 });
  setState({ online: true, settings: { ...getState().settings, demo: false, endpoints: { ordpool: HOST, esplora: 'https://nobody.test/api', ord: 'https://nobody.test' } } });
  await run(boot());
  m.startMarket();
});
beforeEach(async () => {
  chain = new UtxoChain();
  where = new Map();
  board = [];
  mute = '';
  const inner = ordpoolServer(chain, where);
  const inside = new Net({ [HOST]: inner });
  web = new Net({
    [HOST]: Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = decodeURIComponent(String(url).slice(HOST.length));
      const m_ = path.startsWith('/api/v1/market') ? market(path.slice('/api/v1/market'.length), init) : null;
      const res = m_ ?? (await inside.fetch(url, init));
      if (mute && init?.method === 'POST' && path.endsWith(mute)) throw new TypeError('Failed to fetch');
      return res;
    }, { rpc: true }) as unknown as typeof fetch,
  });
  vi.stubGlobal('fetch', web.fetch);
  setState({ listings: [], events: [], pending: [], data: {}, online: true });
  for (const v of [50 * COIN, 20_000, 20_000]) chain.fund(script(me()), v);
  await reload();
});
afterAll(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe('selling on the real protocol', () => {
  it('lists, is bought by a stranger, and the money is here', async () => {
    const card = await mine();
    const l = await list(card, 25 * COIN);
    expect(l).toMatchObject({ id: 1, state: 'active', server: HOST });
    expect(board[0]).toMatchObject({ price: 25 * COIN, payout: me() });
    // While nothing moves, the market is not asked about it.
    web.log = [];
    await reload();
    await reload();
    expect(asked('/market')).toBe(0);

    for (const v of [40 * COIN, 5_000, 6_000]) chain.fund(script(other.at), v);
    const coins: Utxo[] = chain.unspent().filter((u) => u.scriptHex === hex.encode(script(other.at))).map((u) => ({ ...u, address: other.at, type: 'tr', confirmed: true, inscriptions: [] }));
    const w = { psbt: board[0].psbt, coin: { txid: l.txid, vout: l.vout, value: l.postage, address: me() }, inscriptions: [card.id], price: l.price, payFrom: other.at, receive: other.at, feeRate: 1 };
    const { psbt } = (await market('/listings/1/buy', { method: 'POST', body: JSON.stringify(w) })!.json()) as { psbt: string };
    send(signPurchase(other, checkPurchase(psbt, coins, w)).hex);
    expect(where.get(card.id)).toMatch(/:1:0$/);
    await reload();
    expect(getState().listings[0]).toMatchObject({ state: 'sold' });
    expect(getState().events.filter((e) => e.kind === 'sold')).toHaveLength(1);
    expect(data().balances.reduce((n, b) => n + b.confirmed, 0)).toBe(75 * COIN + 40_000);
    // Found on the chain alone.
    expect(asked('/market')).toBe(0);
  });

  it('keeps a real offer when the demo is tried or the server is changed', async () => {
    await list(await mine(), 25 * COIN);
    updateSettings({ demo: true });
    expect(m.openOffers()).toHaveLength(0);
    updateSettings({ demo: false });
    updateSettings({ endpoints: { ...getState().settings.endpoints, ordpool: 'https://another.test' } });
    expect(m.openOffers()).toHaveLength(1);
    await expect(run(m.hideListing(m.openOffers()[0]))).rejects.toThrow(/listed on https:\/\/ordpool\.test/);
    updateSettings({ endpoints: { ...getState().settings.endpoints, ordpool: HOST } });
    await run(m.hideListing(m.openOffers()[0]));
    expect(board[0].hidden).toBe(true);
  });
});

describe('when the connection breaks', () => {
  it('while listing, after it arrived: finds it on the board', async () => {
    const card = await mine();
    mute = '/market/listings';
    const l = await list(card, 25 * COIN);
    expect(l).toMatchObject({ id: 1, state: 'active', token: '' });
  });

  it('while listing, with no way to know: remembers that the offer has left, and asks later', async () => {
    const card = await mine();
    const draft = m.planOffer(card.id, 25 * COIN, me());
    await run(refresh(id(), ['bsty']));
    web.down.add(HOST);
    await expect(run(m.listOffer(draft, card))).rejects.toThrow(/may or may not be listed/);
    expect(m.openOffers()).toMatchObject([{ unsure: true, state: 'hidden', price: 25 * COIN }]);
    // Until that is cleared up, a dearer offer would be undercut by this one.
    expect(() => m.planOffer(card.id, 30 * COIN, me())).toThrow(m.CheaperOffer);
    web.down.clear();
    await run(m.checkUnsure(m.openOffers()[0]));
    expect(m.openOffers()).toHaveLength(0); // it never arrived
    expect((await list(card, 30 * COIN)).state).toBe('active');
  });

  it('a plain no is a no: nothing is remembered', async () => {
    const card = await mine();
    const draft = m.planOffer(card.id, 25 * COIN, me());
    // The explorer thinks the inscription is somewhere else by now.
    where.set(card.id, `${chain.fund(script(other.at), 10_000).txid}:0:0`);
    await expect(run(m.listOffer(draft, card))).rejects.toThrow(/different output/);
    expect(getState().listings).toHaveLength(0);
  });

  it('before listing: signs nothing', async () => {
    const card = await mine();
    const draft = m.planOffer(card.id, 25 * COIN, me());
    setState({ online: false });
    await expect(run(m.listOffer(draft, card))).rejects.toThrow(/Nothing was signed/);
    expect(getState().listings).toHaveLength(0);
  });

  it('while buying, after it arrived: counts it as bought', async () => {
    const l = await run(m.loadListing(theirs(12 * COIN)));
    expect(l.problem).toBeNull();
    const plan = await run(m.planPurchase(l, { payFrom: me(), receive: me(), feeRate: 1 }));
    mute = '/market/broadcast';
    expect(await run(m.buy(plan, l))).toBe(plan.txid);
    expect(getState().events.filter((e) => e.kind === 'bought')).toHaveLength(1);
    await reload();
    expect(data().inscriptions.map((i) => i.id)).toContain(l.card!.id);
    expect(data().utxos.find((u) => u.inscriptions.some((i) => i.id === l.card!.id))).toMatchObject({ hold: 'inscription', value: 10_000 });
  });

  it('while buying, and somebody was faster: says so, and nothing is spent', async () => {
    const l = await run(m.loadListing(theirs(12 * COIN)));
    const plan = await run(m.planPurchase(l, { payFrom: me(), receive: me(), feeRate: 1 }));
    // The seller moves it away in the same moment.
    const { buildInscriptionTransfer } = await import('../src/core/tx');
    const fee = chain.fund(script(other.at), 5_000);
    const coin: Utxo = { ...l.coin, type: 'tr', confirmed: true, inscriptions: [{ id: l.card!.id, offset: 0 }], hold: 'inscription' };
    const away = await buildInscriptionTransfer({ chain: 'bsty', key: other, utxos: [{ ...fee, value: 5_000, address: other.at, type: 'tr', confirmed: true, inscriptions: [] }], coin, to: other.at, feeRate: 1, getRawTx: async () => '' });
    send(away.hex);
    await expect(run(m.buy(plan, l))).rejects.toThrow(/faster/);
    expect(getState().pending).toHaveLength(0);
  });
});
