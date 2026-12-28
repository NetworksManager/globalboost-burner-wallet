/**
 * Buying and selling through the whole wallet, minus the screens: the demo's
 * market keeps signed offers and builds purchases the way the explorer does,
 * and every signature in it is real.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, createBurner, feeRateFor, planInscriptionSend, refresh, sendPlan, switchBurner, totalsOf, updateSettings } = await import('../src/state/actions');
const { setLocalMode } = await import('../src/state/energy');
const m = await import('../src/state/market');
const { chainData, getState, setState } = await import('../src/state/store');
const { DEMO_BUYER_MS } = await import('../src/chain/demo-market');
const { DEMO_BLOCK_MS } = await import('../src/chain/demo');
const { marketFor } = await import('../src/chain');
const { addressesFor, hexToBytes } = await import('../src/core/keys');

const COIN = 100_000_000;
/** The vault's encryption is real and takes real time, while everything else runs on a made-up clock. */
const realTimeout = setTimeout;
const breathe = () => new Promise((r) => realTimeout(r, 1));
const wait = async (ms: number) => {
  for (let i = 0; i < ms; i += 250) {
    await vi.advanceTimersByTimeAsync(250);
    await breathe();
  }
};
/** Runs something that waits on the made-up network. */
const run = async <T>(job: Promise<T>): Promise<T> => {
  let done = false;
  const watched = job.finally(() => (done = true));
  watched.catch(() => undefined);
  for (let i = 0; i < 80 && !done; i++) await wait(250);
  return watched;
};
const reload = () => run(refresh(undefined, ['bsty'], { force: true }));
const data = () => chainData(getState(), getState().activeId, 'bsty');
const total = () => totalsOf(data(), getState().pending, getState().activeId!, 'bsty').total;
const me = () => addressesFor(hexToBytes(getState().accounts.find((a) => a.id === getState().activeId)!.pub), 'bsty').tr;
const first = () => data().inscriptions.find((i) => i.title === 'Boost Runner #07')!;
const offers = () => m.openOffers();
const told = (kind: string) => getState().events.filter((e) => e.kind === kind);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: 1_800_000_000_000 });
  setState({ online: true, settings: { ...getState().settings, demo: true } });
  await run(boot());
  m.startMarket();
  await reload();
});
afterAll(() => vi.useRealTimers());

describe('buying', () => {
  it('finds, checks, buys, and has it in the gallery at once', async () => {
    const page = await run(marketFor().browse({ sort: 'price_asc' }));
    expect(page.items.map((i) => i.price)).toEqual([...page.items.map((i) => i.price)].sort((a, b) => a - b));
    expect(page.floor).toBe(page.items[0].price);
    const l = await run(m.loadListing(page.items[0].id));
    expect(l.problem).toBeNull();
    // The demo burner starts with three coins, which is exactly enough.
    const ready = m.canPay(l.price);
    expect(ready.ok).toBe(true);
    const before = total();
    const plan = await run(m.planPurchase(l, { payFrom: me(), receive: me(), feeRate: 1 }));
    expect(plan.kind).toBe('purchase');
    await run(m.buy(plan, l));
    // Shown right away, and counted right: the price and the fee are gone, the postage came in.
    expect(data().inscriptions.some((i) => i.id === l.card!.id)).toBe(true);
    expect(data().utxos.find((u) => u.inscriptions.some((i) => i.id === l.card!.id))).toMatchObject({ hold: 'inscription', confirmed: false });
    expect(total()).toBe(before - l.price - plan.fee + l.coin.value);
    expect(told('bought')).toHaveLength(1);
    // Still there after the server has been asked, before and after the block.
    await wait(3000);
    expect(data().inscriptions.filter((i) => i.id === l.card!.id)).toHaveLength(1);
    await wait(DEMO_BLOCK_MS);
    await reload();
    expect(data().utxos.find((u) => u.inscriptions.some((i) => i.id === l.card!.id))).toMatchObject({ confirmed: true });
    expect(total()).toBe(before - l.price - plan.fee + l.coin.value);
    expect((await run(m.loadListing(l.id))).problem).toMatch(/sold/);
  });

  it('makes the small coins it needs, waits for a block, and can buy again', async () => {
    const page = await run(marketFor().browse({ sort: 'price_asc' }));
    const l = await run(m.loadListing(page.items[0].id));
    expect(m.canPay(l.price)).toMatchObject({ ok: false, why: 'coins' });
    await run(sendPlan(await run(m.planSpareCoins())));
    expect(m.canPay(l.price)).toMatchObject({ ok: false, why: 'waiting' });
    await wait(DEMO_BLOCK_MS + 1000);
    await reload();
    expect(m.canPay(l.price).ok).toBe(true);
  });

  it('refuses a listing whose page and signature disagree', async () => {
    const page = await run(marketFor().browse({}));
    const l = await run(marketFor().listing(page.items[0].id));
    expect(m.listingProblem({ ...l, price: l.price - 1 })).toMatch(/another price/);
    expect(m.listingProblem({ ...l, payout: me() })).toMatch(/another address/);
    expect(m.listingProblem({ ...l, onCoin: [] })).toMatch(/cannot confirm/);
    expect(m.listingProblem({ ...l, coin: { ...l.coin, address: me() } })).toMatch(/check out/);
    await expect(run(m.planPurchase({ ...l, problem: m.listingProblem({ ...l, pending: true }) }, { payFrom: me(), receive: me(), feeRate: 1 }))).rejects.toThrow(/buying it right now/);
  });
});

describe('selling', () => {
  it('lists, takes down, and will not raise the price while the old offer is out there', async () => {
    const card = first();
    const listed = await run(m.listOffer(m.planOffer(card.id, 900 * COIN, me()), card));
    expect(listed).toMatchObject({ state: 'active', price: 900 * COIN, payoutMine: true });
    expect(listed.token).toMatch(/^[0-9a-f]{48}$/);
    expect(offers()).toHaveLength(1);
    const own = await run(m.loadListing(listed.id));
    await expect(run(m.planPurchase(own, { payFrom: me(), receive: me(), feeRate: 1 }))).rejects.toThrow(/your own offer/);

    await run(m.hideListing(listed));
    expect(offers()[0].state).toBe('hidden');
    // Taken down is not cancelled: a higher price takes a move first. A lower one is fine.
    expect(() => m.planOffer(card.id, 950 * COIN, me())).toThrow(m.CheaperOffer);
    expect(m.planOffer(card.id, 800 * COIN, me()).price).toBe(800 * COIN);

    await run(sendPlan(await run(m.planCancel(card.id))));
    await wait(DEMO_BLOCK_MS + 1000);
    await reload();
    await wait(1000);
    expect(offers()).toHaveLength(0);
    expect(getState().listings[0].state).toBe('moved');
    expect(m.planOffer(card.id, 950 * COIN, me()).price).toBe(950 * COIN);
  });

  it('notices the sale by itself, once, with the right words', async () => {
    const card = first();
    const before = total();
    await run(m.listOffer(m.planOffer(card.id, 30 * COIN, me()), card));
    await wait(DEMO_BUYER_MS + 2000);
    await reload();
    await wait(1000);
    expect(offers()[0]).toMatchObject({ buying: true });
    await wait(DEMO_BLOCK_MS + 2000);
    await reload();
    await wait(4000);
    expect(offers()).toHaveLength(0);
    expect(getState().listings[0]).toMatchObject({ state: 'sold' });
    expect(told('sold')).toHaveLength(1);
    // The buyer paid the fee: price in, postage out.
    expect(total()).toBe(before + 30 * COIN - 10_000);
    expect(data().inscriptions.some((i) => i.id === card.id)).toBe(false);
    // Not also announced as money or an inscription that came in from nowhere.
    expect(told('ordinal-received')).toHaveLength(0);
    expect(told('received')).toHaveLength(0);
  });

  it('counts sending it away as the end of the offer', async () => {
    const card = data().inscriptions.find((i) => i.title === 'Boost Runner #21')!;
    await run(m.listOffer(m.planOffer(card.id, 900 * COIN, me()), card));
    const other = await run(createBurner({ quiet: true, activate: false }));
    const to = addressesFor(hexToBytes(other.pub), 'bsty').tr;
    await run(sendPlan(await run(planInscriptionSend('bsty', card.id, to, feeRateFor('bsty')))));
    await reload();
    await wait(1000);
    expect(offers()).toHaveLength(0);
  });
});

describe('local mode', () => {
  it('keeps a purchase, a listing and an inscription at home', async () => {
    const page = await run(marketFor().browse({}));
    const l = await run(m.loadListing(page.items[0].id));
    const plan = await run(m.planPurchase(l, { payFrom: me(), receive: me(), feeRate: 1 }));
    const card = data().inscriptions.find((i) => i.title === 'Boost Runner #42')!;
    const draft = m.planOffer(card.id, 50 * COIN, me()); // working an offer out needs nobody
    setLocalMode(true);
    const pending = getState().pending.length;
    await expect(run(m.buy(plan, l))).rejects.toThrow(/Local mode/);
    await expect(run(m.listOffer(draft, card))).rejects.toThrow(/Local mode/);
    const send = await run(planInscriptionSend('bsty', card.id, me(), 1));
    await expect(run(sendPlan(send))).rejects.toThrow(/Local mode/);
    expect(getState().pending).toHaveLength(pending);
    setLocalMode(false);
    await wait(1000);
  });

  it('survives a switch of burner and a demo reset without leaving offers behind', async () => {
    const id = getState().activeId!;
    const card = data().inscriptions.find((i) => i.title === 'Boost Runner #42')!;
    await run(m.listOffer(m.planOffer(card.id, 900 * COIN, me()), card));
    switchBurner(getState().accounts.find((a) => a.id !== id)!.id);
    expect(offers()).toHaveLength(0);
    switchBurner(id);
    expect(offers()).toHaveLength(1);
    updateSettings({ endpoints: { ...getState().settings.endpoints, ordpool: 'https://other.example' } });
    expect(getState().listings).toHaveLength(0);
  });
});
