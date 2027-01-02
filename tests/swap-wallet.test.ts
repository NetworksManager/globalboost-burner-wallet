/**
 * Swaps through the wallet's own state layer, in demo mode: the real vault, the
 * real key derivation, the real engine and the real lock builders and signer,
 * with made-up chains and a made-up counterparty. This is the path the Swap
 * screen takes, minus the screen.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, refresh, totalsOf } = await import('../src/state/actions');
const { chainData, getState, setState } = await import('../src/state/store');
const multi = await import('../src/state/multi');
const swaps = await import('../src/state/swaps');
const offers = await import('../src/state/offers');
const { DEMO_NFT, demoSetNftOwner } = await import('../src/chain/demo-multi');
const { NET_IDS, NETS } = await import('../src/core/assets');
const { exposureOf } = multi;

const wait = async (ms: number) => {
  for (let i = 0; i < ms; i += 250) {
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => setImmediate(r));
  }
};
const until = async (done: () => unknown, ms = 60_000) => {
  for (let i = 0; i < ms && !(await done()); i += 250) await wait(250);
};
/** Runs an async wallet call to its end while the fake clock keeps moving. */
async function run<T>(job: Promise<T>): Promise<T> {
  let out: { v: T } | { e: unknown } | null = null;
  job.then((v) => (out = { v }), (e: unknown) => (out = { e }));
  // The vault's encryption is real and takes real time, however fast the fake clock runs: wait for the outcome itself.
  for (let i = 0; i < 100_000 && out === null; i++) {
    await vi.advanceTimersByTimeAsync(50);
    await new Promise((r) => setImmediate(r));
  }
  if (out && 'e' in out) throw (out as { e: unknown }).e;
  return (out as unknown as { v: T }).v;
}
const id = () => getState().activeId!;
const bsty = () => totalsOf(chainData(getState(), id(), 'bsty'), getState().pending, id(), 'bsty').total;
const held = (assetId: string) => multi.balanceOf(multi.getMulti(), id(), assetId)!;
const ETH = 10n ** 18n;

/** Keeps looking and acting, as the open Swap screen does, until the swap is over. */
async function finish(swapId: string) {
  for (let i = 0; i < 40; i++) {
    await run(swaps.act(swapId));
    const seen = await run(swaps.look(swapId));
    if (seen?.step.do === 'stop') return seen.step;
    await wait(1000);
  }
  throw new Error('the swap did not finish');
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: 1_800_000_000_000 });
  setState({ online: true, settings: { ...getState().settings, demo: true } });
  const ready = boot();
  await wait(1000);
  await ready;
  void refresh();
  await wait(1500);
  await run(multi.refreshAllNets(id()));
});
afterAll(() => vi.useRealTimers());

describe('the burner on every network', () => {
  it('has an address everywhere, from the one key in the vault', async () => {
    const profile = await run(multi.ensureProfile(id()));
    for (const net of NET_IDS) expect(profile[net], net).toBeTruthy();
    expect(profile.bsty).toMatch(/^gb1p/);
    expect(profile.eth).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(profile.sol).not.toBe(profile.near);
    // Derived once, then kept: asking again does not need the key.
    expect(await multi.ensureProfile(id())).toBe(profile);
  });

  it('shows balances for the networks it can read, and none for Monero', () => {
    expect(held('eth')).toBeGreaterThan(0n);
    expect(held('usdt@eth')).toBeGreaterThan(0n);
    expect(held('sol')).toBeGreaterThan(0n);
    expect(multi.balanceOf(multi.getMulti(), id(), 'xmr')).toBeNull();
    expect(NETS.xmr.level).toBe('address');
  });

  it('sends on an EVM network: built and signed first, then broadcast exactly as previewed', async () => {
    const before = held('eth');
    const plan = await run(multi.planEvm(id(), 'eth', { kind: 'coin', to: '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf', amount: ETH / 10n }));
    expect(plan.tx).toMatchObject({ chainId: 1, value: ETH / 10n });
    expect(plan.signed.raw.startsWith('0x02')).toBe(true);
    // Nothing has moved yet.
    await run(multi.refreshNet(id(), 'eth'));
    expect(held('eth')).toBe(before);
    await run(multi.sendEvm(plan));
    await run(multi.refreshNet(id(), 'eth'));
    expect(before - held('eth')).toBeGreaterThanOrEqual(ETH / 10n);
  });

  it('exports each network key in its own format, and counts a balance over its safe line as exposure', async () => {
    expect((await run(multi.exportKeys(id(), 'eth')))[0].value).toMatch(/^0x[0-9a-f]{64}$/);
    expect((await run(multi.exportKeys(id(), 'xlm')))[0].value).toMatch(/^S[A-Z2-7]{55}$/);
    expect(exposureOf(multi.getMulti(), id())).toBe(0);
    multi.setSafeLine('eth', held('eth') / 2n);
    expect(exposureOf(multi.getMulti(), id())).toBeCloseTo(2, 1);
    multi.setSafeLine('eth', null);
  });
});

describe('a swap through the wallet', () => {
  it('swaps BSTY for ETH with a made-up taker, and nothing leaves before the lock is confirmed by the person', async () => {
    const [b0, e0] = [bsty(), held('eth')];
    const record = await run(swaps.makeOffer({ give: { kind: 'coin', net: 'bsty', amount: 20_00000000n }, want: { kind: 'coin', net: 'eth', amount: ETH / 100n } }));
    expect(record.role).toBe('maker');
    expect(record.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(swaps.describeItem(swaps.offerOf(record).give)).toBe('20 BSTY');
    // No taker yet: there is nothing to look at.
    expect(await run(swaps.look(record.id))).toBeNull();
    await until(() => swaps.swapById(record.id)?.terms);
    const terms = swaps.termsOf(swaps.swapById(record.id)!)!;
    expect(terms.makerRefund - terms.takerRefund).toBe(12 * 3600);

    expect((await run(swaps.look(record.id)))?.step).toMatchObject({ do: 'lock', side: 'give' });
    const preview = await run(swaps.prepareLock(record.id));
    expect(preview.kind).toBe('utxo');
    if (preview.kind !== 'utxo') return;
    expect(preview.plan.kind).toBe('lock');
    expect(preview.plan.outputs[0].value).toBe(20_00000000);
    expect(preview.plan.outputs[0].address).toMatch(/^gb1q.{58}$/); // a script address: the lock
    // Previewing sends nothing.
    expect(bsty()).toBe(b0);

    await run(swaps.sendLock(preview));
    expect(b0 - bsty()).toBe(20_00000000 + preview.plan.fee);
    const end = await finish(record.id);
    expect(end).toMatchObject({ do: 'stop', outcome: 'swapped' });
    await run(multi.refreshNet(id(), 'eth'));
    expect(held('eth') - e0).toBe(ETH / 100n);
    expect(swaps.swapById(record.id)!.txs.map((t) => t.what)).toEqual(['lock', 'collect']);
    expect(swaps.openSwaps(id())).toEqual([]);
  });

  it('swaps ETH for an NFT, which then shows among the burner’s collectibles', async () => {
    demoSetNftOwner(7n, 'someone else');
    const record = await run(swaps.makeOffer({ give: { kind: 'coin', net: 'eth', amount: ETH / 50n }, want: { kind: 'nft', net: 'eth', contract: DEMO_NFT, tokenId: 7n } }));
    await until(() => swaps.swapById(record.id)?.terms);
    await run(swaps.look(record.id));
    const preview = await run(swaps.prepareLock(record.id));
    expect(preview).toMatchObject({ kind: 'evm', stage: 'lock' });
    await run(swaps.sendLock(preview));
    expect(await finish(record.id)).toMatchObject({ outcome: 'swapped' });
    expect((await run(multi.loadNfts(id(), 'eth'))).map((c) => c.tokenId)).toEqual([7n]);
  });

  it('lists an offer with coins set aside, and locks for the made-up taker by itself', async () => {
    const b0 = bsty();
    const p = await run(offers.prepareListing({ give: { kind: 'coin', net: 'bsty', amount: 30_00000000n }, want: { kind: 'coin', net: 'ltc', amount: 10_000_000n } }));
    const r = await run(offers.setAsideAndList(p));
    expect(r).toMatchObject({ demo: true, board: { server: 'demo', state: 'listed' } });
    expect(bsty()).toBe(b0 - 30_00000000 - p.reserve - p.plan.fee);
    await until(async () => (await run(offers.tendOffer(r.id)), swaps.swapById(r.id)!.txs.some((t) => t.what === 'lock')), 120_000);
    expect(await finish(r.id)).toMatchObject({ outcome: 'swapped' });
    await run(offers.tendOffer(r.id));
    expect(swaps.openSwaps(id())).toEqual([]);
  });

  it('takes an offer of a made-up person from the board, to the end', async () => {
    const page = await run(offers.browseBoard({ give: 'ltc', want: 'bsty' }));
    expect(page.rows[0].offer.setAside).toBeDefined();
    expect(await run(offers.fundsOf(page.rows[0].offer))).toBe('there');
    const l0 = held('ltc');
    const r = await run(offers.takeOffer(page.rows[0].text, page.rows[0].id));
    await until(async () => (await run(swaps.look(r.id)))?.step.do === 'lock');
    await run(swaps.sendLock(await run(swaps.prepareLock(r.id))));
    expect(await finish(r.id)).toMatchObject({ outcome: 'swapped' });
    await run(multi.refreshNet(id(), 'ltc'));
    expect(held('ltc') - l0).toBe(40_000_000n);
    // What the demo cannot play, it says before anything is agreed.
    const other = (await run(offers.browseBoard({ give: 'bsty', want: 'ltc' }))).rows.find((x) => !x.own)!;
    await expect(run(offers.takeOffer(other.text, other.id))).rejects.toThrow('The demo does not send on Litecoin');
  });

  it('opens on BSTY for LTC, and takes another pair from a link', () => {
    const pair = (q: string) => Object.values(offers.startingPair(new URLSearchParams(q))).join('>');
    expect(pair('')).toBe('bsty>ltc');
    expect(pair('give=doge&want=bsty')).toBe('doge>bsty');
    expect(pair('give=ltc')).toBe('ltc>bsty');
    expect(pair('give=nft&net=eth')).toBe('eth>ltc');
    expect(pair('give=sol&want=__proto__')).toBe('bsty>ltc');
    const coin = (net: 'bsty' | 'ltc' | 'doge' | 'btc', amount: bigint) => ({ kind: 'coin' as const, net, amount });
    expect(offers.rateText({ give: coin('bsty', 250_00000000n), want: coin('ltc', 1_00000000n) })).toBe('1 LTC = 250 BSTY');
    expect(offers.rateText({ give: coin('doge', 1900_00000000n), want: coin('bsty', 1000_00000000n) })).toBe('1 DOGE = 0.5263 BSTY');
    expect(offers.rateText({ give: coin('btc', 1n), want: coin('ltc', 1n) })).toBeNull();
    expect(offers.rateText({ give: coin('bsty', 1n), want: coin('ltc', 0n) })).toBeNull();
  });

  it('refuses an answer that changes the offer, and an offer on a network that cannot swap yet', async () => {
    const record = await run(swaps.makeOffer({ give: { kind: 'coin', net: 'bsty', amount: 1_00000000n }, want: { kind: 'coin', net: 'eth', amount: ETH / 1000n } }));
    await until(() => swaps.swapById(record.id)?.terms);
    await expect(run(swaps.makeOffer({ give: { kind: 'coin', net: 'bsty', amount: 1_00000000n }, want: { kind: 'coin', net: 'sol', amount: 5n } }))).rejects.toThrow(/cannot take part/);
    expect(() => swaps.adoptTerms('tnonsense')).toThrow();
    swaps.forgetSwap(record.id);
    expect(swaps.swapById(record.id)).toBeUndefined();
  });
});
