/**
 * Creating inscriptions with demo mode off: the wallet's real state layer
 * against a stand-in for Ordpool with the real routes, whose index reads new
 * inscriptions with the explorer's own parser. Every spend is checked by the
 * independent machine in helpers/script.ts. Mostly about what happens when the
 * connection breaks between the two transactions, because money is set aside
 * by then.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hex } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { parseInscriptions } from './helpers/ordpool-inscription';
import { parseTx } from './helpers/script';
import { Net, ordpoolServer } from './helpers/servers';
import { UtxoChain } from './helpers/utxo-chain';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, planPayment, refresh, totalsOf } = await import('../src/state/actions');
const { setLocalMode } = await import('../src/state/energy');
const m = await import('../src/state/mint');
const { ownContent } = await import('../src/state/mintbox');
const { chainData, getState, setState } = await import('../src/state/store');
const { addressesFor, hexToBytes, parseAddress, publicKey } = await import('../src/core/keys');
const { textContent } = await import('../src/core/mint/content');
type MintDraft = import('../src/state/mint').MintDraft;

const COIN = 100_000_000;
const HOST = 'https://ordpool.test';
const other = addressesFor(publicKey(sha256(new TextEncoder().encode('somebody else'))), 'bsty').tr;
const script = (a: string) => parseAddress(a, 'bsty')!.script;

let chain: UtxoChain;
let where: Map<string, string>;
let web: Net;
/** What the next broadcasts meet: 'ok', 'mute' (carried out, answer lost), 'down' (never arrives) or a refusal in the node's words. */
let fate: string[] = [];
const posts = () => web.log.filter((l) => l.startsWith('POST')).length;

/** The explorer's index: reads new inscriptions, and follows the ones it knows. First in, first out. */
function index(raw: string): void {
  const tx = parseTx(raw);
  const values = tx.inputs.map((i) => Number(parseTx(chain.getRawTx(i.txid)).outputs[i.vout].value));
  const place = (input: number, offset: number) => {
    let pos = values.slice(0, input).reduce((a, b) => a + b, 0) + offset;
    const out = tx.outputs.findIndex((x) => (pos < Number(x.value) ? true : ((pos -= Number(x.value)), false)));
    return `${tx.txid}:${out}:${pos}`;
  };
  for (const [id, at] of where) {
    const [t, v, o] = at.split(':');
    const n = tx.inputs.findIndex((i) => i.txid === t && i.vout === Number(v));
    if (n >= 0) where.set(id, place(n, Number(o)));
  }
  parseInscriptions(tx.inputs.map((i) => i.witness.map((w) => hex.encode(w)))).forEach((e, k) => where.set(`${tx.txid}i${k}`, place(e.input, 0)));
}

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
const pass = (ms: number) => run(new Promise((r) => setTimeout(r, ms)));
const id = () => getState().activeId!;
const me = () => addressesFor(hexToBytes(getState().accounts[0].pub), 'bsty').tr;
const data = () => chainData(getState(), id(), 'bsty');
const total = () => totalsOf(data(), getState().pending, id(), 'bsty').total;
const reload = () => run(refresh(id(), ['bsty'], { force: true }).then(() => new Promise((r) => setTimeout(r, 500))));
const told = (kind: string) => getState().events.filter((e) => e.kind === kind);
const draft = (o: Partial<MintDraft> = {}): MintDraft => ({ content: textContent('Ownership. Liberty. Privacy.'), title: 'Three words', description: '', to: '', parent: null, feeRate: 1, ...o });
const make = async (d = draft()) => {
  const plan = await run(m.planMint(d));
  return { plan, out: await run(m.mint(plan, d)) };
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: 1_800_000_000_000 });
  setState({ online: true, settings: { ...getState().settings, demo: false, endpoints: { ordpool: HOST, esplora: 'https://nobody.test/api', ord: 'https://nobody.test' } } });
  await run(boot());
  m.startMint();
});
beforeEach(async () => {
  chain = new UtxoChain();
  where = new Map();
  fate = [];
  const inside = new Net({ [HOST]: ordpoolServer(chain, where) });
  web = new Net({
    [HOST]: Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return inside.fetch(url, init);
      const next = fate.shift() ?? 'ok';
      if (next === 'down') throw new TypeError('Failed to fetch');
      if (next !== 'ok' && next !== 'mute') return new Response(JSON.stringify({ error: `Node error: ${next}` }), { status: 502 });
      const res = await inside.fetch(url, init);
      if (res.ok) index((JSON.parse(String(init.body)) as { hex: string }).hex);
      if (next === 'mute') throw new TypeError('Failed to fetch');
      return res;
    }, { rpc: true }) as unknown as typeof fetch,
  });
  vi.stubGlobal('fetch', web.fetch);
  setState({ listings: [], events: [], pending: [], mints: [], data: {}, online: true });
  for (const v of [50 * COIN, 20_000]) chain.fund(script(me()), v);
  await reload();
});
afterAll(() => (vi.useRealTimers(), vi.unstubAllGlobals()));

describe('creating on the real protocol', () => {
  it('sends both, shows it at once, and lets go of it when it is in a block', async () => {
    chain.automine = false;
    const before = total();
    const { plan, out } = await make();
    expect(out).toBe('sent');
    expect(posts()).toBe(2);
    // In the gallery before any index knows it, with its content from this device.
    expect(data().inscriptions[0]).toMatchObject({ id: plan.id, title: 'Three words', number: null, kind: 'text' });
    expect(decodeURIComponent(ownContent(plan.id)!)).toMatch(/^data:text\/plain;charset=utf-8,Ownership\. Liberty\. Privacy\.$/);
    // Only the fees are gone. The postage is ours, under the inscription, and is not money.
    expect(total()).toBe(before - plan.fee);
    expect(data().utxos.find((u) => u.inscriptions.some((i) => i.id === plan.id))).toMatchObject({ value: 10_000, hold: 'inscription', confirmed: false });
    expect(told('minted')).toHaveLength(2);
    await reload();
    expect(data().inscriptions.filter((i) => i.id === plan.id)).toHaveLength(1);
    expect(total()).toBe(before - plan.fee);
    expect(getState().mints).toHaveLength(1);

    chain.mine();
    await reload();
    await pass(500);
    expect(getState().mints).toHaveLength(0);
    expect(ownContent(plan.id)).toBeNull();
    // Now with the number the index gave it, and not announced as something that came in from nowhere.
    expect(data().inscriptions).toMatchObject([{ id: plan.id, number: 1 }]);
    expect(total()).toBe(before - plan.fee);
    expect(told('ordinal-received')).toHaveLength(0);
    expect(told('received')).toHaveLength(0);
    expect(where.get(plan.id)).toBe(`${plan.reveal.txid}:0:0`);
  });

  it('gives a child its parent, and keeps the parent', async () => {
    const parent = (await make()).plan.id;
    await reload();
    await pass(500);
    const { plan, out } = await make(draft({ title: 'Child', parent }));
    expect(out).toBe('sent');
    await reload();
    expect(data().inscriptions.map((i) => i.id).sort()).toEqual([parent, plan.id].sort());
    expect(where.get(parent)).toBe(`${plan.reveal.txid}:1:0`);
    await expect(run(m.planMint(draft({ parent: 'ab'.repeat(32) + 'i0' })))).rejects.toThrow(/not in this burner/);
  });

  it('can go straight to somebody else, and leaves no loose ends here', async () => {
    const before = total();
    const { plan, out } = await make(draft({ to: other }));
    expect(out).toBe('sent');
    await reload();
    await pass(1000);
    expect(where.get(plan.id)).toBe(`${plan.reveal.txid}:0:0`);
    expect(total()).toBe(before - plan.fee - plan.postage);
    expect(data().inscriptions).toHaveLength(0);
    expect(getState().mints).toHaveLength(0);
    expect(data().history.filter((h) => !h.confirmed)).toHaveLength(0);
  });

  it('is estimated as it is typed, without asking anybody', () => {
    web.log = [];
    expect(m.mintCost(draft())).toMatchObject({ enough: true, postage: 10_000, have: 50 * COIN + 20_000 });
    expect(web.log).toEqual([]);
  });
});

describe('when the connection breaks', () => {
  it('after the network took it, but before it said so: carries on as if nothing happened', async () => {
    fate = ['mute', 'mute'];
    const { plan, out } = await make();
    expect(out).toBe('sent');
    await reload();
    expect(where.has(plan.id)).toBe(true);
  });

  it('between the two: keeps the second one and finishes by itself', async () => {
    fate = ['ok', 'down'];
    const { plan, out } = await make();
    expect(out).toBe('waiting');
    expect(m.unfinishedMints()).toMatchObject([{ id: plan.id, stage: 'reveal' }]);
    expect(where.has(plan.id)).toBe(false);
    expect(data().inscriptions).toHaveLength(0); // it does not exist yet, so it is not shown
    await pass(20_000);
    expect(where.has(plan.id)).toBe(true);
    await reload();
    expect(m.unfinishedMints()).toHaveLength(0);
    expect(data().inscriptions.map((i) => i.id)).toEqual([plan.id]);
  });

  it('before the first one arrived: reserves the coins, sends it later, and pays once', async () => {
    const before = total();
    const plan = await run(m.planMint(draft()));
    web.down.add(HOST);
    expect(await run(m.mint(plan, draft()))).toBe('waiting');
    expect(m.unfinishedMints()).toMatchObject([{ stage: 'commit' }]);
    // The large coin is spoken for. A payment meanwhile must not take it.
    expect(data().utxos.some((u) => u.txid === plan.commit.inputs[0].txid)).toBe(false);
    // Longer than a payment is given before it counts as lost.
    await run(vi.advanceTimersByTimeAsync(150_000));
    await reload();
    expect(getState().pending.some((p) => p.txid === plan.commit.txid)).toBe(true);
    setState({ online: false });
    web.down.clear();
    setState({ online: true }); // a new connection does not wait for the next try
    await pass(2_000);
    expect(where.has(plan.id)).toBe(true);
    await reload();
    expect(total()).toBe(before - plan.fee);
    expect(told('minted')).toHaveLength(2);
  });

  it('a plain no to the first one: nothing is spent and nothing is remembered', async () => {
    const before = total();
    fate = ['min relay fee not met'];
    const plan = await run(m.planMint(draft()));
    await expect(run(m.mint(plan, draft()))).rejects.toThrow(/did not take it: min relay fee not met\. Nothing was spent/);
    expect(getState().mints).toHaveLength(0);
    expect(getState().pending).toHaveLength(0);
    expect(total()).toBe(before);
  });

  it('a no to the second one: says why, keeps trying, and gives the money back when asked', async () => {
    const before = total();
    fate = ['ok', 'bad-witness-nonstandard', 'bad-witness-nonstandard'];
    const { plan, out } = await make();
    expect(out).toBe('waiting');
    expect(m.unfinishedMints()).toMatchObject([{ stage: 'reveal', error: 'bad-witness-nonstandard' }]);
    await expect(run(m.retryMint(plan.id))).rejects.toThrow(/nonstandard/);
    await run(m.takeBack(plan.id));
    expect(getState().mints).toHaveLength(0);
    await reload();
    // Everything but two small fees: the one for setting it aside, and the one for taking it back.
    expect(before - total()).toBeGreaterThan(plan.commit.fee);
    expect(before - total()).toBeLessThan(plan.commit.fee + 130);
    expect(where.has(plan.id)).toBe(false);
    // The content never went anywhere.
    expect(() => chain.broadcast(plan.reveal.hex)).toThrow(/already spent/);
  });

  it('taking it back notices when it has arrived after all', async () => {
    fate = ['ok', 'down'];
    const { plan } = await make();
    chain.broadcast(plan.reveal.hex);
    index(plan.reveal.hex);
    await expect(run(m.takeBack(plan.id))).rejects.toThrow(/arrived after all/);
    await reload();
    expect(data().inscriptions.map((i) => i.id)).toEqual([plan.id]);
  });

  it('coins that moved since the review stop it before anything is sent', async () => {
    const plan = await run(m.planMint(draft()));
    const pay = await run(planPayment({ chain: 'bsty', to: other, amount: 40 * COIN, feeRate: 1 }));
    chain.broadcast(pay.hex);
    index(pay.hex);
    await reload();
    web.log = [];
    await expect(run(m.mint(plan, draft()))).rejects.toThrow(/moved in the meantime/);
    expect(posts()).toBe(0);
  });
});

describe('local mode', () => {
  it('lets somebody work it out and look at it, and sends nothing', async () => {
    setLocalMode(true);
    web.log = [];
    const plan = await run(m.planMint(draft()));
    expect(plan.id).toMatch(/i0$/);
    await expect(run(m.mint(plan, draft()))).rejects.toThrow(/Local mode is on/);
    setLocalMode(false);
    setState({ online: false });
    await expect(run(m.mint(plan, draft()))).rejects.toThrow(/no connection/);
    setState({ online: true });
    expect(posts()).toBe(0);
    expect(getState().mints).toHaveLength(0);
    await pass(1000);
  });
});
