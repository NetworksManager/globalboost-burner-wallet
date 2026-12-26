/**
 * The whole wallet among the people of the demo: real sessions, real cards,
 * real signatures, made-up coins. This is the path a person takes, minus the screen.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, dropDemoCoins, openThread, refresh, totalsOf, updateSettings } = await import('../src/state/actions');
const e = await import('../src/state/energy');
const { goDark, setOpen } = await import('../src/state/nearby');
const { chainData, getState, personByKey, setState, subscribe } = await import('../src/state/store');

const { DEMO_CAST } = await import('../src/demo/neighbours');

const COIN = 100_000_000;
const wait = async (ms: number) => {
  for (let i = 0; i < ms; i += 250) {
    await vi.advanceTimersByTimeAsync(250);
    // The vault's encryption is real and finishes in real time: let it.
    await new Promise((r) => setImmediate(r));
  }
};
/** Real encryption takes real time, so wait for an outcome, not for a number of ticks. */
const until = async (done: () => unknown, ms = 60_000) => {
  for (let i = 0; i < ms && !(await done()); i += 250) await wait(250);
};
const people = () => Object.values(getState().nearby.people);
const met = () => people().filter((p) => p.key);
/** The room's people by what they do, since the order of meeting them is chance. */
const role = { giver: 0, asker: 1, steward: 2, drummer: 3 };
let cast: string[] = [];
const the = (who: keyof typeof role) => met().find((p) => p.key === cast[role[who]])!;
const spendable = () => totalsOf(chainData(getState(), getState().activeId, 'bsty')).spendable;
const balance = () => totalsOf(chainData(getState(), getState().activeId, 'bsty'), getState().pending, getState().activeId!, 'bsty').total;
const words = async (key: string) => Object.values(await openThread(getState().activeId!, key));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: 1_800_000_000_000 });
  setState({ online: true, settings: { ...getState().settings, demo: true } });
  const ready = boot();
  await wait(1000);
  await ready;
  e.startEnergy();
  void refresh();
  await wait(1500);
});
afterAll(() => {
  goDark();
  vi.useRealTimers();
});

describe('in a room of burners', () => {
  it('meets everyone, two hops on included, and learns proven wallets', async () => {
    void e.joinDemoRoom();
    await until(() => met().length === 4 && people().length === 6);
    cast = [...DEMO_CAST];
    expect(cast).toHaveLength(4);
    expect(people().filter((p) => !p.burner).map((p) => p.name).sort()).toEqual(['anna', 'milo']);
    expect(met()).toHaveLength(4);
    expect(Math.max(...met().map((p) => p.hops))).toBe(3);
  });

  it('gives in one go: the payment itself arrives, a receipt comes back, thanks follow', async () => {
    const to = the('drummer');
    const before = spendable();
    const plan = e.planGive(to.key!, 5 * COIN);
    await wait(1000);
    const x = e.give(await plan, to.key!, { words: 'for the coffee' });
    await wait(4000);
    expect(await x).toMatchObject({ state: 'sent', route: 'near', amount: 5 * COIN });
    const now = getState().exchanges.find((y) => y.peer === to.key && y.kind === 'give')!;
    expect(now.delivered).toBe(true);
    expect(spendable()).toBeLessThan(before - 5 * COIN + 1);
    expect(await words(to.key!)).toContain('for the coffee');
    await until(async () => (await words(to.key!)).length > 1);
    expect((await words(to.key!)).length).toBe(2);
  });

  it('is asked, and paying the ask closes it', async () => {
    await until(() => getState().exchanges.some((x) => x.kind === 'ask' && x.direction === 'in'));
    await wait(500);
    const asked = getState().exchanges.find((x) => x.kind === 'ask' && x.direction === 'in')!;
    expect(asked).toMatchObject({ state: 'open', amount: 3 * COIN });
    expect(await words(asked.peer)).toContain('Two coffees at the red booth');
    const plan = e.planGive(asked.peer, asked.amount);
    await wait(1000);
    void e.give(await plan, asked.peer, { askId: asked.id });
    const paid = () => getState().exchanges.find((x) => x.id === asked.id && x.kind === 'ask')!.state === 'done';
    await until(paid);
    expect(getState().exchanges.find((x) => x.id === asked.id && x.kind === 'ask')!.state).toBe('done');
  });

  it('receives: what counts is what the transaction pays', async () => {
    await until(() => getState().exchanges.some((x) => x.kind === 'give' && x.direction === 'in' && x.state === 'sent'));
    const got = getState().exchanges.find((x) => x.kind === 'give' && x.direction === 'in')!;
    expect(got).toMatchObject({ amount: 2 * COIN, state: 'sent' });
    expect(getState().held).toEqual([]);
    await wait(4000);
    expect(chainData(getState(), getState().activeId, 'bsty').history.some((h) => h.txid === got.txid && h.delta === 2 * COIN)).toBe(true);
  });

  it('asks somebody, who pays', async () => {
    const who = the('giver');
    const route = e.ask(who.key!, 4 * COIN, 'pizza split');
    await until(() => getState().exchanges.some((x) => x.peer === who.key && x.kind === 'give' && x.amount === 4 * COIN));
    await wait(500);
    expect(await route).toBe('near');
    const mine = getState().exchanges.filter((x) => x.peer === who.key);
    expect(mine.find((x) => x.kind === 'ask')!.state).toBe('done');
    expect(mine.find((x) => x.kind === 'give')).toMatchObject({ direction: 'in', amount: 4 * COIN });
  });

  it('runs a tab that pays by itself, only inside its limits and only while they are here', async () => {
    const who = the('drummer');
    const tab = e.openTab(who.key!, 4 * COIN, 2 * COIN, 60);
    await wait(16_000);
    const paid = getState().exchanges.filter((x) => x.peer === who.key && x.kind === 'give' && x.direction === 'out' && x.time * 1000 > tab.createdAt);
    expect(paid.map((x) => x.amount)).toEqual([2 * COIN]); // the second round would go over the budget with its fee
    expect(getState().exchanges.some((x) => x.peer === who.key && x.kind === 'ask' && x.state === 'open')).toBe(true);
    const { spendUnderSession } = await import('../src/state/actions');
    const people0 = getState().nearby.people;
    setState((s) => ({ nearby: { ...s.nearby, people: {} } }));
    await expect(spendUnderSession(tab.id, e.addressOf(who.key!), COIN / 2, null, async () => 'x')).rejects.toThrow(/nearby/);
    setState((s) => ({ nearby: { ...s.nearby, people: people0 } }));
    e.closeTab(tab);
    expect(e.tabWith(who.key!)).toBeUndefined();
  });

  it('works without internet: signs, hands over, keeps, and settles later', async () => {
    e.pretendOffline(true);
    const who = the('steward');
    const before = spendable();
    const p1 = e.planGive(who.key!, 6 * COIN);
    await wait(500);
    void e.give(await p1, who.key!);
    await until(() => getState().exchanges.some((x) => x.peer === who.key && x.delivered));
    // A second one, built on the change of the first.
    const p2 = e.planGive(who.key!, 7 * COIN);
    await wait(500);
    void e.give(await p2, who.key!);
    await until(() => getState().exchanges.filter((x) => x.peer === who.key && x.delivered).length === 2);
    const xs = getState().exchanges.filter((x) => x.peer === who.key && x.kind === 'give' && x.direction === 'out');
    expect(xs.map((x) => [x.state, x.delivered])).toEqual([['promised', true], ['promised', true]]);
    expect(getState().held.filter((h) => h.role === 'mine')).toHaveLength(2);
    expect(spendable()).toBeLessThan(before - 13 * COIN + 1);
    await wait(150_000); // long enough for the "never seen" rule that must not touch held payments
    expect(getState().pending.filter((p) => p.held)).toHaveLength(2);
    // The balance must not bounce back up while the network catches on.
    const settling = balance();
    const seen: number[] = [];
    const stop = subscribe(() => void seen.push(balance()));
    e.pretendOffline(false);
    await until(() => !getState().held.length);
    await wait(6000);
    stop();
    expect(seen.length).toBeGreaterThan(3);
    expect([Math.min(...seen), Math.max(...seen)]).toEqual([settling, settling]);
    expect(getState().held).toEqual([]);
    expect(getState().exchanges.filter((x) => x.peer === who.key && x.kind === 'give' && x.direction === 'out').map((x) => x.state)).toEqual(['sent', 'sent']);
  });

  it('fills a pool together, keeping every coin at home until it is full', async () => {
    const record = getState().pools[0];
    const pool = e.poolOf(record)!;
    const { gathered, remaining } = await import('../src/energy/pool');
    const all = () => e.pledgesOf(pool.id).map((x) => x.pledge);
    expect(gathered(pool, all())).toBe(33 * COIN);
    const total = () => totalsOf(chainData(getState(), getState().activeId, 'bsty')).total;
    const before = total();
    const one = e.chipIn(pool, 10 * COIN);
    await wait(3000);
    await one;
    expect(gathered(pool, all())).toBe(43 * COIN);
    expect(total()).toBeGreaterThan(before - 1000); // only the fee for setting the coin aside
    expect(chainData(getState(), getState().activeId, 'bsty').utxos.some((u) => u.hold === 'pledged')).toBe(true);
    // Taken back, pledged again, then the rest.
    const back = e.takeBack(e.pledgesOf(pool.id).find((x) => x.record.accountId)!.record);
    await wait(3000);
    await back;
    expect(gathered(pool, all())).toBe(33 * COIN);
    expect(chainData(getState(), getState().activeId, 'bsty').utxos.some((u) => u.hold === 'pledged')).toBe(false);
    const rest = e.chipIn(pool, remaining(pool, all()));
    await until(() => getState().pools[0].txid);
    await rest;
    expect(getState().pools[0].txid).toMatch(/^[0-9a-f]{64}$/);
    await wait(6000);
    expect(total()).toBeLessThan(before - 26 * COIN);
  });

  it('starts one of its own', async () => {
    const made = e.startPool({ title: 'Generator fuel', goal: 200 * COIN, hours: 6 });
    await wait(500);
    expect((await made).title).toBe('Generator fuel');
    expect(getState().pools).toHaveLength(2);
  });

  it('lets nobody into a pool that has ended', async () => {
    const pool = await e.startPool({ title: 'Too late', goal: 50 * COIN, hours: 1 });
    vi.setSystemTime(Date.now() + 61 * 60_000);
    await expect(e.chipIn(pool, 5 * COIN)).rejects.toThrow(/ended/);
    expect(e.pledgesOf(pool.id)).toHaveLength(0);
    vi.setSystemTime(Date.now() - 61 * 60_000);
  });

  it('can stay visible and take nothing, and goes dark without a trace', async () => {
    setOpen(false);
    await wait(500);
    const who = the('giver');
    const notes = getState().notes.length;
    const said = e.say(who.key!, 'quiet mode');
    await wait(4000);
    expect((await said).route).toBe('near');
    expect(getState().notes.length).toBe(notes + 1); // ours only: the reply was not let in
    goDark();
    expect(getState().nearby).toMatchObject({ on: false, people: {}, links: [] });
    expect(personByKey(getState(), who.key!)).toBeNull();
    const later = await e.say(who.key!, 'are you gone?');
    expect(later.route).toBeNull();
    expect(later.link).toContain('#/note/');
  });

  it('switching burners goes dark too', async () => {
    void dropDemoCoins;
    void updateSettings;
    void e.joinDemoRoom();
    await wait(3000);
    expect(getState().nearby.on).toBe(true);
    const { createBurner } = await import('../src/state/actions');
    const made = createBurner({ quiet: true });
    await wait(500);
    await made;
    expect(getState().nearby.on).toBe(false);
  });
});
