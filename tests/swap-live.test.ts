/**
 * Swaps through the wallet's own state layer with demo mode off: the real
 * vault, providers, engine, builders and signer, talking to stand-ins for the
 * public servers that have only the routes the real ones have
 * (helpers/servers.ts). GlobalBoost is one side of every swap here. The
 * counterparty is built from core functions alone and never sees the wallet's
 * state: all the two share is an offer, an answer and the chains.
 */
import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { EvmChain } from './helpers/evm-chain';
import { blockbookServer, esploraServer, Net, ordpoolServer, rpcServer } from './helpers/servers';
import { UtxoChain } from './helpers/utxo-chain';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });

const { boot, planPayment, refresh, sendPlan } = await import('../src/state/actions');
const { getState, setState, chainData } = await import('../src/state/store');
const multi = await import('../src/state/multi');
const swaps = await import('../src/state/swaps');
const { evmAddressOf, signEvmTx, unhex, wordToAddress } = await import('../src/core/evm');
const { defaultAddress, hexToBytes, parseAddress, publicKey } = await import('../src/core/keys');
const { deployData, evmLockId, lockCalls, parseLock, readLockCall, redeemCall } = await import('../src/core/swap/htlc-evm');
const { buildRedeem, findHtlcOutput, htlcAddress, secretFromSpend } = await import('../src/core/swap/htlc-utxo');
const terms_ = await import('../src/core/swap/terms');
const { buildLock, buildPayment } = await import('../src/core/tx');
type SwapItem = import('../src/core/swap/terms').SwapItem;
type SwapTerms = import('../src/core/swap/terms').SwapTerms;
type Side = import('../src/core/swap/terms').Side;
type UtxoChainId = import('../src/core/networks').UtxoChainId;
type Utxo = import('../src/core/tx').Utxo;

const T0 = 1_800_000_000;
const H = 3600;
const ETH = 10n ** 18n;
const BSTY = 1_00000000;
const key = (n: string) => sha256(new TextEncoder().encode(n));
const them = { priv: key('counterparty'), pub: publicKey(key('counterparty')), evm: key('counterparty evm'), secret: key('counterparty secret') };

/* ---------------- the world ---------------- */

let ledgers: Record<UtxoChainId, UtxoChain>;
let evm: EvmChain;
let web: Net;
let contract: string;
let inscriptions: Map<string, string>;
const fees = { fastestFee: 1, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 };
/** When set, the Ethereum node relays what it is sent, and its answer never arrives. */
let ethLosesAnswers = false;
const HOST = { bsty: 'https://ordpool.test', btc: 'https://mempool.test/api', ltc: 'https://ltc.test/api', doge: 'https://doge.test', eth: 'https://eth.test' };

const turn = async (ms: number) => {
  for (let i = 0; i < ms; i += 250) {
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => setImmediate(r));
  }
};
/** Runs an async wallet call to its end while the fake clock keeps moving. */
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
/** Moves every clock: the wallet's, the chains' and, by enough blocks, the confirmations. */
async function pass(seconds: number, blocks = 6): Promise<void> {
  vi.setSystemTime(Date.now() + seconds * 1000);
  const now = Math.floor(Date.now() / 1000);
  for (const l of Object.values(ledgers)) {
    l.now = now;
    l.mine(blocks);
  }
  evm.now = now;
  for (let i = 0; i < blocks; i++) await tick();
}
const miner = key('miner');
/** One more Ethereum block. */
const tick = async () => void (await evm.send(signEvmTx({ chainId: 1, nonce: await evm.nonce(evmAddressOf(miner)), to: evmAddressOf(miner), value: 0n, data: new Uint8Array(), gas: 21_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, miner).raw));

const me = () => getState().accounts.find((a) => a.id === getState().activeId)!;
const id = () => me().id;
const mine = (net: UtxoChainId) => defaultAddress(hexToBytes(me().pub), net).address;
const theirs = (net: UtxoChainId) => defaultAddress(them.pub, net).address;
const scriptOf = (address: string, net: UtxoChainId) => parseAddress(address, net)!.script;
/** What an address holds, from the ledger itself. */
const holds = (net: UtxoChainId, address: string) => ledgers[net].unspent().filter((u) => u.scriptHex === hex.encode(scriptOf(address, net))).reduce((n, u) => n + u.value, 0);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'], now: T0 * 1000 });
  setState({ online: true, settings: { ...getState().settings, demo: false, endpoints: { ordpool: HOST.bsty, esplora: HOST.btc, ord: 'https://ord.test' } } });
  multi.saveEndpoints({ ltc: HOST.ltc, doge: HOST.doge, eth: HOST.eth });
  await run(boot());
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  vi.setSystemTime(T0 * 1000);
  ledgers = { bsty: new UtxoChain(), btc: new UtxoChain(), ltc: new UtxoChain(), doge: new UtxoChain() };
  evm = await EvmChain.start(1);
  inscriptions = new Map();
  Object.assign(fees, { fastestFee: 1, halfHourFee: 1 });
  ethLosesAnswers = false;
  for (const a of [evmAddressOf(miner), evmAddressOf(them.evm), (await run(multi.ensureProfile(id()))).eth]) await evm.fund(a, 10n * ETH);
  const eth: typeof fetch = async (u, i) => {
    const res = await evm.fetch(u, i);
    if (ethLosesAnswers && String(i?.body).includes('eth_sendRawTransaction')) throw new TypeError('Failed to fetch');
    return res;
  };
  web = new Net({ [HOST.bsty]: ordpoolServer(ledgers.bsty, inscriptions, fees), [HOST.btc]: esploraServer(ledgers.btc, 'btc'), [HOST.ltc]: esploraServer(ledgers.ltc, 'ltc'), [HOST.doge]: blockbookServer(ledgers.doge, 'doge'), [HOST.eth]: rpcServer(eth) });
  vi.stubGlobal('fetch', web.fetch);
  const made = await evm.send(signEvmTx({ chainId: 1, nonce: await evm.nonce(evmAddressOf(them.evm)), to: null, value: 0n, data: deployData(), gas: 3_000_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, them.evm).raw);
  contract = wordToAddress(unhex('0x' + '00'.repeat(12) + made.created!.slice(2)));
  await run(swaps.adoptContract('eth', contract));
  multi.setMulti({ swaps: [] });
  setState({ pending: [], data: {} });
  ledgers.bsty.fund(scriptOf(mine('bsty'), 'bsty'), 100 * BSTY);
  await run(refresh(id(), ['bsty'], { force: true }));
});

/* ---------------- the counterparty ---------------- */

const other = {
  party: (net: SwapItem['net']) => (net === 'eth' ? evmAddressOf(them.evm) : hex.encode(them.pub)),
  coin(net: UtxoChainId, value: number): Utxo {
    const own = defaultAddress(them.pub, net);
    return { ...ledgers[net].fund(scriptOf(own.address, net), value), value, address: own.address, type: own.type, confirmed: true, inscriptions: [] };
  },
  async send(call: { to: string; value: bigint; data: Uint8Array }) {
    const r = await evm.send(signEvmTx({ chainId: 1, nonce: await evm.nonce(evmAddressOf(them.evm)), ...call, gas: 500_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, them.evm).raw);
    if (!r.ok) throw new Error(r.reason ?? 'failed');
  },
  async lock(t: SwapTerms, side: Side) {
    const item = t[side];
    if (item.net === 'eth') {
      for (const c of lockCalls(terms_.evmLock(t, side))) await this.send(c);
      return;
    }
    const net = item.net as UtxoChainId;
    const h = terms_.utxoLock(t, side);
    const { value } = terms_.utxoLockValue(item);
    ledgers[net].broadcast((await buildLock({ chain: net, key: them, utxos: [this.coin(net, value * 2)], to: htlcAddress(h), amount: value, feeRate: net === 'doge' ? 1000 : 2, getRawTx: async (x) => ledgers[net].getRawTx(x) })).hex);
  },
  /** Small payments from a stranger to a lock's address. */
  async dust(t: SwapTerms, side: Side, n: number) {
    const net = t[side].net as UtxoChainId;
    const to = htlcAddress(terms_.utxoLock(t, side));
    const [size, value, feeRate] = net === 'doge' ? [5_000_000, 1_000_000, 1000] : [5_000, 400, 1];
    for (let i = 0; i < n; i++) ledgers[net].broadcast((await buildPayment({ chain: net, key: them, utxos: [this.coin(net, size)], to, amount: value, feeRate, getRawTx: async (x) => ledgers[net].getRawTx(x) })).hex);
  },
  lockCoin(t: SwapTerms, side: Side) {
    const net = t[side].net as UtxoChainId;
    const h = terms_.utxoLock(t, side);
    const { value, keep } = terms_.utxoLockValue(t[side]);
    for (const txid of ledgers[net].touching(scriptOf(htlcAddress(h), net))) {
      const coin = findHtlcOutput(ledgers[net].getRawTx(txid), h);
      if (coin && coin.value >= value) return { net, htlc: h, coin, keep: keep || undefined, spentBy: ledgers[net].outspend(coin.txid, coin.vout) };
    }
    throw new Error('no such lock');
  },
  /** The secret, as the other lock's spend shows it. */
  async secretFrom(t: SwapTerms, side: Side): Promise<Uint8Array> {
    if (t[side].net === 'eth') {
      const l = terms_.evmLock(t, side);
      return parseLock(await evm.call(l.contract, readLockCall(evmLockId(l)))).secret!;
    }
    const { net, htlc, spentBy } = this.lockCoin(t, side);
    return secretFromSpend(ledgers[net].getRawTx(spentBy!), htlc)!;
  },
  async collect(t: SwapTerms, side: Side, secret: Uint8Array) {
    if (t[side].net === 'eth') {
      const l = terms_.evmLock(t, side);
      return this.send(redeemCall(l.contract, evmLockId(l), secret));
    }
    const { net, htlc, coin, keep } = this.lockCoin(t, side);
    ledgers[net].broadcast(buildRedeem({ htlc, coin, keep, key: them, to: theirs(net), feeRate: net === 'doge' ? 1000 : 2, secret }).hex);
  },
};

/** The wallet offers; the counterparty accepts. */
async function walletMakes(give: SwapItem, want: SwapItem) {
  const made = await run(swaps.makeOffer({ give, want }));
  const answer = terms_.acceptOffer(swaps.offerOf(made), { give: other.party(give.net), want: other.party(want.net) }, Math.floor(Date.now() / 1000));
  swaps.adoptTerms(terms_.encodeTerms(answer));
  return { swap: made.id, t: answer };
}
/** The counterparty offers; the wallet accepts. */
async function walletTakes(give: SwapItem, want: SwapItem) {
  const offer = { v: 1 as const, hash: terms_.hashOfSecret(them.secret), give, want, maker: { give: other.party(give.net), want: other.party(want.net) }, contracts: give.net === 'eth' || want.net === 'eth' ? { eth: contract } : {}, takerWindow: 12 * H, gap: 12 * H, expires: Math.floor(Date.now() / 1000) + H };
  const record = await run(swaps.acceptSwap(terms_.encodeOffer(offer)));
  return { swap: record.id, t: swaps.termsOf(record)! };
}
const look = async (swap: string) => (await run(swaps.look(swap)))!.step;
const lockIt = async (swap: string) => {
  const p = await run(swaps.prepareLock(swap));
  return { p, txid: await run(swaps.sendLock(p)) };
};
const record = (swap: string) => swaps.swapById(swap)!;
const sentBy = (swap: string) => record(swap).txs.map((x) => x.what);
const coinItem = (net: SwapItem['net'], amount: bigint): SwapItem => ({ kind: 'coin', net, amount }) as SwapItem;

/* ---------------- the swaps ---------------- */

describe('GlobalBoost swaps from offer to end, demo mode off', () => {
  it.each([['ltc', 2_00000000n], ['btc', 200_000n], ['doge', 500_00000000n]] as const)('gives BSTY for coins on %s, with both locks buried under small payments', async (net, amount) => {
    const { swap, t } = await walletMakes(coinItem('bsty', 20n * BigInt(BSTY)), coinItem(net, amount));
    // Somebody pays small change into both addresses before anything is locked. It is not mistaken for either lock.
    await other.dust(t, 'give', 15);
    await other.dust(t, 'want', 15);
    expect(await look(swap)).toMatchObject({ do: 'lock', side: 'give' });
    const { txid } = await lockIt(swap);
    expect(record(swap).coins?.give).toMatchObject({ txid, vout: 0, value: 20 * BSTY, raw: expect.stringMatching(/^0[12]0000/) });
    await other.dust(t, 'give', 15);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('Waiting for the other side to lock theirs') });

    await other.lock(t, 'want');
    await pass(600);
    await other.dust(t, 'want', 15);
    expect(await run(swaps.act(swap))).toBe(true);
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'swapped' });
    expect(sentBy(swap)).toEqual(['lock', 'collect']);
    expect(holds(net, mine(net))).toBeGreaterThan(Number(amount) * 0.98);
    // The other side finds the secret on that chain and collects the BSTY.
    await other.collect(t, 'give', await other.secretFrom(t, 'want'));
    expect(holds('bsty', theirs('bsty'))).toBeGreaterThan(19.9 * BSTY);
  }, 60_000);

  it('takes an offer of ETH for BSTY: locks only after the other lock is confirmed, then collects with the secret Ordpool shows', async () => {
    const eth = (await run(multi.ensureProfile(id()))).eth;
    const { swap, t } = await walletTakes(coinItem('eth', ETH), coinItem('bsty', 30n * BigInt(BSTY)));
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('lock first') });
    await expect(run(swaps.prepareLock(swap))).rejects.toThrow('Waiting for the other side');
    await other.lock(t, 'give');
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('3 confirmations') });
    await pass(60);
    expect(await look(swap)).toMatchObject({ do: 'lock', side: 'want' });
    await lockIt(swap);
    await other.dust(t, 'want', 20);
    await pass(1800);
    expect(await look(swap)).toMatchObject({ do: 'wait', until: t.takerRefund });

    await other.collect(t, 'want', them.secret);
    const before = await evm.balance(eth);
    expect(await run(swaps.act(swap))).toBe(true);
    expect((await evm.balance(eth)) - before).toBeGreaterThan(ETH - ETH / 100n);
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'swapped' });
    expect(record(swap).secret).toBe(hex.encode(them.secret));
  }, 60_000);

  it('gives BSTY for ETH through the lock contract', async () => {
    const { swap, t } = await walletMakes(coinItem('bsty', 10n * BigInt(BSTY)), coinItem('eth', ETH / 2n));
    await look(swap);
    await lockIt(swap);
    await other.lock(t, 'want');
    await pass(600);
    expect(await run(swaps.act(swap))).toBe(true);
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'swapped' });
    await other.collect(t, 'give', await other.secretFrom(t, 'want'));
    expect(holds('bsty', theirs('bsty'))).toBeGreaterThan(9.9 * BSTY);
  }, 60_000);

  it('gives a GlobalBoost inscription, and it arrives whole after fees went up two hundredfold', async () => {
    const at = ledgers.bsty.fund(scriptOf(mine('bsty'), 'bsty'), 10_000);
    const ord = at.txid + 'i0';
    inscriptions.set(ord, `${at.txid}:0:0`);
    await run(refresh(id(), ['bsty'], { force: true }));
    const { swap, t } = await walletMakes(swaps.inscriptionItem('bsty', ord), coinItem('ltc', 1_00000000n));
    await look(swap);
    const { txid } = await lockIt(swap);
    // The explorer's index follows the coin.
    inscriptions.set(ord, `${txid}:0:0`);
    // Nobody follows. The fee market changes, and the refund time comes.
    Object.assign(fees, { fastestFee: 200, halfHourFee: 200 });
    await pass(24 * H + 60);
    expect(await run(swaps.act(swap))).toBe(true);
    expect(record(swap).last?.text).toContain('Fees are high');
    const back = record(swap).txs.at(-1)!;
    expect(back.what).toBe('refund');
    const o = ledgers.bsty.coin(back.id, 0)!;
    expect(o).toMatchObject({ value: 10_000, scriptHex: hex.encode(scriptOf(mine('bsty'), 'bsty')) });
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'refunded' });
    expect(t.give.kind).toBe('inscription');
  }, 60_000);
});

describe('when something goes wrong on the way', () => {
  it('takes its BSTY back on time although the other chain has been silent for a day, and names it', async () => {
    const { swap } = await walletMakes(coinItem('bsty', 20n * BigInt(BSTY)), coinItem('ltc', 2_00000000n));
    await look(swap);
    await lockIt(swap);
    web.down.add(HOST.ltc);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringMatching(/Litecoin cannot be read right now \(Could not reach the server/) });
    await pass(24 * H + 60);
    expect(await run(swaps.act(swap))).toBe(true);
    expect(sentBy(swap)).toEqual(['lock', 'refund']);
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'refunded' });
  }, 60_000);

  it('starts nothing while either chain is silent, and goes on by itself when it is back', async () => {
    const { swap } = await walletMakes(coinItem('bsty', 20n * BigInt(BSTY)), coinItem('ltc', 2_00000000n));
    web.down.add(HOST.ltc);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('Nothing is locked yet') });
    await expect(run(swaps.prepareLock(swap))).rejects.toThrow('Litecoin cannot be read');
    web.down = new Set([HOST.bsty]);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('GlobalBoost cannot be read') });
    web.down.clear();
    expect((await look(swap)).do).toBe('lock');
  }, 60_000);

  it('uses a secret it has seen even after the chain that showed it goes silent', async () => {
    const { swap, t } = await walletTakes(coinItem('eth', ETH), coinItem('bsty', 30n * BigInt(BSTY)));
    await other.lock(t, 'give');
    await pass(60);
    await lockIt(swap);
    await other.collect(t, 'want', them.secret);
    // The wallet sees the secret, but cannot use it yet.
    web.down.add(HOST.eth);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('Ethereum cannot be read') });
    web.down = new Set([HOST.bsty]);
    expect(await run(swaps.act(swap))).toBe(true);
    expect(await look(swap)).toMatchObject({ do: 'stop', outcome: 'swapped' });
  }, 60_000);

  it('never sends a second transaction for one step: not on two ticks at once, not when the answer got lost', async () => {
    const { swap, t } = await walletMakes(coinItem('bsty', 10n * BigInt(BSTY)), coinItem('eth', ETH / 2n));
    await look(swap);
    await lockIt(swap);
    await other.lock(t, 'want');
    await pass(600);
    ethLosesAnswers = true;
    const nonce = await evm.nonce((await run(multi.ensureProfile(id()))).eth);
    const both = await run(Promise.all([swaps.act(swap), swaps.act(swap)]));
    expect(both).toEqual([true, false]);
    expect(await run(swaps.act(swap))).toBe(false);
    expect(await evm.nonce((await run(multi.ensureProfile(id()))).eth)).toBe(nonce + 1);
    expect(sentBy(swap)).toEqual(['lock', 'collect']);
    expect(record(swap).last).toMatchObject({ do: 'stop', outcome: 'swapped' });
  }, 60_000);

  it('sends one lock however often the button is pressed, and does not trip over its own looking', async () => {
    const { swap } = await walletMakes(coinItem('bsty', 20n * BigInt(BSTY)), coinItem('ltc', 2_00000000n));
    await look(swap);
    const p = await run(swaps.prepareLock(swap));
    const outcome = (job: Promise<unknown>) => job.then(() => 'sent', (e: Error) => e.message);
    // The page's own tick is under way when the button is held, twice.
    const all = await run(Promise.all([swaps.act(swap), outcome(swaps.sendLock(p)), outcome(swaps.sendLock(p))]));
    expect(all).toEqual([false, 'sent', 'This is being sent already.']);
    expect(sentBy(swap)).toEqual(['lock']);
    // A preview that stayed open is worth nothing once the lock is made.
    await expect(run(swaps.sendLock(p))).rejects.toThrow('Your side is locked');
  }, 60_000);

  it('waits for a collect that is on its way instead of sending another', async () => {
    const { swap, t } = await walletMakes(coinItem('bsty', 10n * BigInt(BSTY)), coinItem('eth', ETH / 2n));
    await look(swap);
    await lockIt(swap);
    await other.lock(t, 'want');
    await pass(600);
    // A node that takes the transaction and leaves it waiting.
    let relayed = 0;
    const real = evm.fetch;
    evm.fetch = async (u, i) => {
      const { id: n, method } = JSON.parse(String(i?.body)) as { id: number; method: string };
      if (method === 'eth_sendRawTransaction') return (relayed++, new Response(JSON.stringify({ jsonrpc: '2.0', id: n, result: '0x' + 'ab'.repeat(32) })));
      return real(u, i);
    };
    expect(await run(swaps.act(swap))).toBe(true);
    for (let i = 0; i < 5; i++) {
      await pass(60);
      expect(await run(swaps.act(swap))).toBe(false);
    }
    expect(relayed).toBe(1);
    expect(record(swap).last).toMatchObject({ do: 'wait', text: expect.stringContaining('Waiting for Ethereum to include it') });
  }, 60_000);

  it('sends the same lock again when the network dropped it, and never a different one', async () => {
    const { swap } = await walletMakes(coinItem('bsty', 20n * BigInt(BSTY)), coinItem('ltc', 2_00000000n));
    await look(swap);
    ledgers.bsty.automine = false;
    const { txid } = await lockIt(swap);
    ledgers.bsty.drop(txid);
    // Just sent: give the server a moment.
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('Your lock has been sent') });
    expect(ledgers.bsty.knows(txid)).toBe(false);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('sent again') });
    expect(ledgers.bsty.knows(txid)).toBe(true);
    await expect(run(swaps.prepareLock(swap))).rejects.toThrow();
    ledgers.bsty.mine();
    expect(await look(swap)).toMatchObject({ do: 'wait', text: expect.stringContaining('Your side is locked') });
    expect(sentBy(swap)).toEqual(['lock']);
  }, 60_000);

  it('says why a refund did not go through, keeps it with the swap, and clears it when it works', async () => {
    const { swap } = await walletMakes(coinItem('bsty', 20n * BigInt(BSTY)), coinItem('ltc', 2_00000000n));
    await look(swap);
    await lockIt(swap);
    await pass(24 * H + 60);
    // The chain's own clock runs behind the wallet's.
    ledgers.bsty.now -= H;
    await expect(run(swaps.act(swap))).rejects.toThrow('non-final');
    expect(record(swap).trouble).toMatch(/a little behind/);
    ledgers.bsty.now += H;
    expect(await run(swaps.act(swap))).toBe(true);
    expect(record(swap).trouble).toBeUndefined();
  }, 60_000);

  it('looks after open swaps while another screen is showing', async () => {
    const { swap, t } = await walletMakes(coinItem('bsty', 20n * BigInt(BSTY)), coinItem('ltc', 2_00000000n));
    // Not locked yet: that needs the person.
    await run(swaps.tendSwaps());
    expect(sentBy(swap)).toEqual([]);
    await look(swap);
    await lockIt(swap);
    await other.lock(t, 'want');
    await pass(600);
    await run(swaps.tendSwaps());
    await run(swaps.tendSwaps());
    expect(sentBy(swap)).toEqual(['lock', 'collect']);
    expect(record(swap).last).toMatchObject({ do: 'stop', outcome: 'swapped' });
  }, 60_000);

  it('refuses a token that cannot go into a lock before anybody has agreed to anything', async () => {
    multi.saveEndpoints({ ltc: HOST.ltc, doge: HOST.doge, eth: HOST.eth, hedera: 'https://hedera.test' });
    multi.setMulti((s) => ({ contracts: { ...s.contracts, hedera: contract } }));
    const real = web.fetch;
    vi.stubGlobal('fetch', async (u: string, i?: RequestInit) => (u.startsWith('https://hedera.test') ? new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xef0100' + '167'.padStart(40, '0') })) : real(u, i)));
    await expect(run(swaps.makeOffer({ give: coinItem('bsty', BigInt(BSTY)), want: { kind: 'nft', net: 'hedera', contract, tokenId: 1n } }))).rejects.toThrow(/native tokens/);
    await expect(run(swaps.makeOffer({ give: coinItem('bsty', BigInt(BSTY)), want: coinItem('hedera', 1n) }))).rejects.toThrow('HBAR has 8 decimal places');
    multi.saveEndpoints({ ltc: HOST.ltc, doge: HOST.doge, eth: HOST.eth });
  }, 60_000);
});

describe('4. Bitcoin coins and the Ordinals index', () => {
  it('keeps this wallet\'s own change spendable while no index knows it yet, and nothing else that is unchecked', async () => {
    const ord = 'https://ord.test';
    const seen = web.fetch;
    // The real one: 404 for whatever is not in a block it has indexed.
    let up = true;
    vi.stubGlobal('fetch', async (u: string, i?: RequestInit) => {
      if (!u.startsWith(ord)) return seen(u, i);
      const m = /\/r\/utxo\/([0-9a-f]{64}):(\d+)$/.exec(u);
      const known = m && ledgers.btc.minedIn(m[1]) !== null && ledgers.btc.coin(m[1], Number(m[2]));
      return up && known ? new Response(JSON.stringify({ inscriptions: [], runes: {}, value: 1 })) : new Response('output not found', { status: 404 });
    });
    ledgers.btc.fund(scriptOf(mine('btc'), 'btc'), 1_000_000);
    await run(refresh(id(), ['btc'], { force: true }));
    const holds_ = () => chainData(getState(), id(), 'btc').utxos.map((u) => u.hold);
    expect(holds_()).toEqual([undefined]);
    ledgers.btc.automine = false;
    const plan = await run(planPayment({ chain: 'btc', to: theirs('btc'), amount: 100_000, feeRate: 1 }));
    await run(sendPlan(plan));
    await run(refresh(id(), ['btc'], { force: true }));
    expect(holds_()).toEqual([undefined]);
    // Once it is in a block the index has the last word, and until then it is held.
    up = false;
    ledgers.btc.mine();
    await run(refresh(id(), ['btc'], { force: true }));
    expect(holds_()).toEqual(['unchecked']);
    await expect(run(planPayment({ chain: 'btc', to: theirs('btc'), amount: 100_000, feeRate: 1 }))).rejects.toThrow(/held back until the Ordinals server/);
    up = true;
    await run(refresh(id(), ['btc'], { force: true }));
    expect(holds_()).toEqual([undefined]);
  }, 60_000);
});

describe('2. burning', () => {
  it('counts a network as empty only when it said so, and not long ago', async () => {
    const home = (c: 'bsty' | 'btc') => chainData(getState(), id(), c);
    const names = () => multi.unreadNets(multi.getMulti(), id(), home).map((u) => `${u.net}:${u.why}`);
    multi.setMulti({ balances: {}, errors: {}, gaps: {} });
    // Bitcoin was never asked in this test, and neither was anything beyond the home chains.
    expect(names()).toEqual(expect.arrayContaining(['btc:never', 'ltc:never', 'sol:never', 'eth:never', 'xmr:hidden']));
    expect(names()).not.toContain('bsty:never');
    await run(refresh(id(), ['btc'], { force: true }));
    await run(Promise.all([multi.refreshNet(id(), 'ltc'), multi.refreshNet(id(), 'doge'), multi.refreshNet(id(), 'eth'), multi.refreshNet(id(), 'near')]));
    // Litecoin and Dogecoin answered. Ethereum gave the coin but not its tokens. NEAR has no server in this test.
    expect(names()).not.toEqual(expect.arrayContaining(['ltc:never']));
    for (const net of ['bsty', 'btc', 'ltc', 'doge']) expect(names().some((n) => n.startsWith(net + ':')), net).toBe(false);
    expect(names()).toEqual(expect.arrayContaining(['near:failed', 'eth:failed', 'xmr:hidden']));
    expect(multi.balanceOf(multi.getMulti(), id(), 'eth')).toBeGreaterThan(0n);
    expect(multi.getMulti().gaps[`${id()}:eth`]).toContain('usdt@eth');
    expect(multi.getMulti().errors[`${id()}:eth`]).toMatch(/^Could not read USDT/);
    // An answer goes stale.
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(names()).toEqual(expect.arrayContaining(['bsty:old', 'ltc:old']));
  }, 60_000);

  it('saves only the lock contracts the owner chose, so new defaults still arrive', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    const { SWAP_CONTRACTS } = await import('../src/chain/endpoints');
    SWAP_CONTRACTS.avax = contract;
    try {
      multi.setMulti({ contracts: { eth: contract, avax: contract } });
      await turn(500);
      expect(JSON.parse(store.get('gbb:multi')!).contracts).toEqual({ eth: contract });
    } finally {
      delete SWAP_CONTRACTS.avax;
    }
  });
});
