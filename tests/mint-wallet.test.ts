/**
 * From nothing to a listing, through the whole wallet minus the screens: the
 * demo's network reads new inscriptions the way an explorer does, and every
 * signature in it is real.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, burnBurner, refresh, updateSettings } = await import('../src/state/actions');
const market = await import('../src/state/market');
const m = await import('../src/state/mint');
const { chainData, getState, setState } = await import('../src/state/store');
const { DEMO_BLOCK_MS } = await import('../src/chain/demo');
const { providerFor } = await import('../src/chain');
const { addressesFor, hexToBytes } = await import('../src/core/keys');
const { textContent } = await import('../src/core/mint/content');
type MintDraft = import('../src/state/mint').MintDraft;

const COIN = 100_000_000;
const realTimeout = setTimeout;
const wait = async (ms: number) => {
  for (let i = 0; i < ms; i += 250) {
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => realTimeout(r, 1));
  }
};
const run = async <T>(job: Promise<T>): Promise<T> => {
  let done = false;
  const watched = job.finally(() => (done = true));
  watched.catch(() => undefined);
  for (let i = 0; i < 80 && !done; i++) await wait(250);
  return watched;
};
const reload = () => run(refresh(undefined, ['bsty'], { force: true }));
const data = () => chainData(getState(), getState().activeId, 'bsty');
const me = () => addressesFor(hexToBytes(getState().accounts.find((a) => a.id === getState().activeId)!.pub), 'bsty').tr;
const draft = (o: Partial<MintDraft> = {}): MintDraft => ({ content: textContent('We were here'), title: 'We were here', description: 'At the bar', metaprotocol: 'Night out', to: '', parent: null, feeRate: 1, ...o });
const make = async (d = draft()) => {
  const plan = await run(m.planMint(d));
  expect(await run(m.mint(plan, d))).toBe('sent');
  return plan.id;
};
const block = async () => {
  await wait(DEMO_BLOCK_MS + 1000);
  await reload();
  await wait(4000);
};

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: 1_800_000_000_000 });
  setState({ online: true, settings: { ...getState().settings, demo: true } });
  await run(boot());
  market.startMarket();
  m.startMint();
  await reload();
});
afterAll(() => vi.useRealTimers());

describe('create, then sell', () => {
  it('can be priced at once, and goes on the market by itself when the block is there', async () => {
    const id = await make();
    const card = data().inscriptions.find((i) => i.id === id)!;
    // The market itself would not take it yet.
    expect(() => market.planOffer(id, 25 * COIN, me())).toThrow(/next block/);
    m.sellWhenReady(id, market.planOffer(id, 25 * COIN, me(), true));
    await wait(3000);
    expect(market.openOffers()).toHaveLength(0);

    await block();
    expect(market.openOffers()).toMatchObject([{ inscriptionId: id, price: 25 * COIN, state: 'active', payoutMine: true }]);
    expect(getState().mints).toHaveLength(0);
    expect(data().inscriptions.find((i) => i.id === id)!.number).toBeGreaterThan(card.number ?? 0);
    const d = await run(providerFor('bsty').getInscription(id));
    expect(d).toMatchObject({ title: 'We were here', description: 'At the bar', metaprotocol: 'Night out', kind: 'text' });
  });

  it('stays when it is stopped in time', async () => {
    const id = await make(draft({ title: 'Mine' }));
    m.sellWhenReady(id, market.planOffer(id, 30 * COIN, me(), true));
    m.keepIt(id);
    await block();
    expect(market.openOffers().some((l) => l.inscriptionId === id)).toBe(false);
    expect(data().inscriptions.some((i) => i.id === id)).toBe(true);
    expect(getState().mints).toHaveLength(0);
  });

  it('warns that a child cancels the offer for its parent, and it does', async () => {
    const parent = market.openOffers()[0].inscriptionId;
    const d = draft({ title: 'Child', parent });
    const plan = await run(m.planMint(d));
    expect(plan.warnings.join()).toMatch(/cancels that offer/);
    await run(m.mint(plan, d));
    await block();
    expect(market.openOffers()).toHaveLength(0);
    expect((await run(providerFor('bsty').getInscription(plan.id))).parents).toEqual([parent]);
    expect(data().inscriptions.some((i) => i.id === parent)).toBe(true);
  });
});

describe('what is left behind', () => {
  it('is nothing: not from the demo, and not from a burner that is gone', async () => {
    await make();
    expect(getState().mints).toHaveLength(1);
    updateSettings({ demo: false });
    expect(getState().mints).toHaveLength(0);
    updateSettings({ demo: true });
    await reload();
    await make();
    await run(burnBurner(getState().activeId!));
    expect(getState().mints).toHaveLength(0);
  });
});
