/**
 * What the live review of PR #4 found (commit 2c7010a), one test or more per
 * finding, against stand-ins that have only the routes the real servers have
 * (helpers/servers.ts). The cases that first reproduced the findings all
 * failed on that commit; the rest pin down the fixes.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { compile, type Compiled } from '../scripts/compile-contracts.mjs';
import { bitcoinProvider } from '../src/chain/bitcoin';
import { evmAdapter } from '../src/chain/evm';
import { reasonIn } from '../src/chain/http';
import { ordpoolProvider } from '../src/chain/ordpool';
import { blockbookProvider, esploraProvider, utxoAdapter } from '../src/chain/utxo';
import { watchAdapter } from '../src/chain/watch';
import { parseSolanaAddress, solanaTokenAccount } from '../src/core/addresses';
import { asset, assetsOn, coinAmountProblem } from '../src/core/assets';
import { abiEncode, callData, evmAddressOf, hex0x, signEvmTx, unhex, wordToAddress } from '../src/core/evm';
import { defaultAddress, parseAddress, publicKey } from '../src/core/keys';
import type { UtxoChainId } from '../src/core/networks';
import { nextStep, unreadLock, type LockView, type Role } from '../src/core/swap/engine';
import { deployData, evmLockId, lockCalls } from '../src/core/swap/htlc-evm';
import { buildRedeem, buildRefund, findHtlcOutput, htlcAddress, minReserve, suggestedReserve } from '../src/core/swap/htlc-utxo';
import { acceptOffer, evmLock, hashOfSecret, offerProblem, POLICY, utxoLock, type SwapItem, type SwapOffer } from '../src/core/swap/terms';
import { buildLock, buildPayment, buildSweep, moneyCoins, type Utxo } from '../src/core/tx';
import { EvmChain } from './helpers/evm-chain';
import { blockbookServer, esploraServer, Net, ordpoolServer } from './helpers/servers';
import { UtxoChain } from './helpers/utxo-chain';

const key = (n: string) => sha256(new TextEncoder().encode(n));
const pair = (n: string) => ({ priv: key(n), pub: publicKey(key(n)), evm: key(n + ' evm') });
const maker = pair('maker');
const taker = pair('taker');
const secret = key('secret');
const T0 = 1_800_000_000;
const H = 3600;
const ETH = 10n ** 18n;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** An offer of a coin on any Bitcoin-style chain for something on an EVM network. */
const termsFor = (want: SwapItem, give: SwapItem = { kind: 'coin', net: 'bsty', amount: 1_00000000n }, contract = evmAddressOf(key('contract'))) => {
  const offer: SwapOffer = { v: 1, hash: hashOfSecret(secret), give, want, maker: { give: hex.encode(maker.pub), want: evmAddressOf(maker.evm) }, contracts: { [want.net]: contract }, takerWindow: 12 * H, gap: 12 * H, expires: T0 + 60 };
  return acceptOffer(offer, { give: hex.encode(taker.pub), want: evmAddressOf(taker.evm) }, T0);
};
const ETHER: SwapItem = { kind: 'coin', net: 'eth', amount: 5n };
const json = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

/** The clock keeps moving while the wallet waits between tries, so a test does not have to. */
async function hurry<T>(job: Promise<T>): Promise<T> {
  let over = false;
  job.then(() => (over = true), () => (over = true));
  while (!over) await vi.advanceTimersByTimeAsync(200);
  return job;
}

describe('1. a lock is found by the coin, not by recent activity', () => {
  const servers: [string, UtxoChainId, (c: UtxoChain) => Net, () => ReturnType<typeof utxoAdapter>][] = [
    ['GlobalBoost through Ordpool', 'bsty', (c) => new Net({ 'https://s.test': ordpoolServer(c) }), () => utxoAdapter(ordpoolProvider('https://s.test') as never, () => taker.pub)],
    ['Bitcoin through Esplora', 'btc', (c) => new Net({ 'https://s.test/api': esploraServer(c, 'btc') }), () => utxoAdapter(bitcoinProvider('https://s.test/api', 'https://ord.test') as never, () => taker.pub)],
    ['Litecoin through Esplora', 'ltc', (c) => new Net({ 'https://s.test/api': esploraServer(c, 'ltc') }), () => utxoAdapter(esploraProvider('ltc', 'https://s.test/api'), () => taker.pub)],
    ['Dogecoin through Blockbook', 'doge', (c) => new Net({ 'https://s.test': blockbookServer(c, 'doge') }), () => utxoAdapter(blockbookProvider('doge', 'https://s.test'), () => taker.pub)],
  ];
  it.each(servers)('%s: 30 small payments before and after do not hide it, waiting, mined, collected or refunded', async (_name, net, serve, adapterOf) => {
    const ledger = new UtxoChain();
    const web = serve(ledger);
    vi.stubGlobal('fetch', web.fetch);
    const adapter = adapterOf();
    const rate = net === 'doge' ? 1000 : 1;
    const own = defaultAddress(maker.pub, net);
    const coin = (value: number): Utxo => ({ ...ledger.fund(parseAddress(own.address, net)!.script, value), value, address: own.address, type: own.type, confirmed: true, inscriptions: [] });
    const terms = termsFor(ETHER, { kind: 'coin', net, amount: 20_00000000n });
    const h = utxoLock(terms, 'give');
    const to = htlcAddress(h);
    const getRawTx = async (t: string) => ledger.getRawTx(t);
    const dust = async (n: number) => {
      for (let i = 0; i < n; i++) ledger.broadcast((await buildPayment({ chain: net, key: maker, utxos: [coin(5_000_000)], to, amount: 1_000_000, feeRate: rate, getRawTx })).hex);
    };

    await dust(30);
    // Small payments alone are not a lock, but the reason is kept.
    expect(await adapter.readLock(terms, 'give')).toMatchObject({ state: 'none', problem: expect.stringContaining('less than agreed') });

    ledger.automine = false;
    const plan = await buildLock({ chain: net, key: maker, utxos: [coin(21_00000000)], to, amount: 20_00000000, feeRate: rate, getRawTx });
    ledger.broadcast(plan.hex);
    expect(await adapter.readLock(terms, 'give')).toMatchObject({ state: 'open', ok: true, confirmations: 0, coin: { txid: plan.txid, vout: 0 } });
    ledger.automine = true;
    ledger.mine();
    await dust(30);
    const seen = await adapter.readLock(terms, 'give');
    expect(seen).toMatchObject({ state: 'open', ok: true, coin: { txid: plan.txid, vout: 0, value: 20_00000000 } });
    expect(seen.confirmations).toBe(31);

    // Once the wallet knows the coin, it asks about that coin and nothing else.
    web.log.length = 0;
    expect(await adapter.readLock(terms, 'give', seen.coin)).toEqual(seen);
    expect(web.log.filter((l) => /\/(utxo|txs)\b/.test(l) || (net !== 'doge' && l.includes('/address/')))).toEqual([]);

    // Collected, first while it waits for a block and then in one: the secret is there from the first moment.
    ledger.automine = false;
    const spend = buildRedeem({ htlc: h, coin: seen.coin!, key: taker, to: defaultAddress(taker.pub, net).address, feeRate: rate, secret });
    ledger.broadcast(spend.hex);
    expect(await adapter.readLock(terms, 'give', seen.coin)).toMatchObject({ state: 'redeemed', confirmations: 0, secret });
    ledger.mine();
    expect(await adapter.readLock(terms, 'give', seen.coin)).toMatchObject({ state: 'redeemed', confirmations: 1, secret });
  }, 30_000);

  it('says it does not know, rather than "no lock", when the list cannot be read', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async (u: string) => (u.endsWith('/blocks/tip') ? json({ height: 9 }) : u.includes('/utxo') ? json({ error: 'busy' }, 503) : json({ mempool: [], txs: [] })));
    await expect(hurry(utxoAdapter(ordpoolProvider('https://ordpool.test') as never, () => null).readLock(termsFor(ETHER), 'give'))).rejects.toThrow('busy');
  });
});

describe('3. HBAR', () => {
  let built: Record<string, Compiled>;
  beforeAll(() => {
    built = compile(true);
  }, 60_000);

  it('locks the number of tinybars the contract will see, and sends the value the relay expects', () => {
    const lock = evmLock(termsFor({ kind: 'coin', net: 'hedera', amount: ETH }), 'want');
    expect(lock.amount).toBe(10n ** 8n);
    expect(lockCalls(lock)[0].value).toBe(ETH);
    // Every other network counts its coin in one way only.
    expect(evmLock(termsFor({ kind: 'coin', net: 'eth', amount: ETH }), 'want').amount).toBe(ETH);
  });

  it('refuses amounts Hedera would cut short', () => {
    expect(() => termsFor({ kind: 'coin', net: 'hedera', amount: ETH + 1n })).toThrow('HBAR has 8 decimal places');
    expect(coinAmountProblem('hedera', 10n ** 10n)).toBeNull();
    expect(coinAmountProblem('eth', 1n)).toBeNull();
  });

  it('swaps against the contract on a chain that hands contracts tinybars, from lock to payout', async () => {
    // Hedera's relay divides the value of a transaction by 10^10 before the contract runs. Do the same around a real EVM.
    const chain = await EvmChain.start(295);
    const unit = 10n ** 10n;
    const [M, K] = [evmAddressOf(maker.evm), evmAddressOf(taker.evm)];
    for (const a of [M, K]) await chain.fund(a, 10n ** 18n);
    const send = async (priv: Uint8Array, to: string | null, value: bigint, data: Uint8Array) => {
      expect(value % unit).toBe(0n);
      const r = await chain.send(signEvmTx({ chainId: 295, nonce: await chain.nonce(evmAddressOf(priv)), to, value: value / unit, data, gas: 3_000_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, priv).raw);
      expect(r.reason).toBeNull();
      return r;
    };
    const created = (await send(maker.evm, null, 0n, deployData())).created!;
    const htlc = wordToAddress(unhex('0x' + '00'.repeat(12) + created.slice(2)));
    const terms = termsFor({ kind: 'coin', net: 'hedera', amount: 25n * ETH }, undefined, htlc);
    const lock = evmLock(terms, 'want');
    for (const c of lockCalls(lock)) await send(taker.evm, c.to, c.value, c.data);
    const adapter = evmAdapter('hedera', 'https://hedera.test', { fetchImpl: chain.fetch });
    expect(await adapter.readLock(terms, 'want')).toMatchObject({ state: 'open', ok: true });
    const before = await chain.balance(M);
    await send(taker.evm, htlc, 0n, callData('redeem(bytes32,bytes32)', [evmLockId(lock), secret]));
    expect((await chain.balance(M)) - before).toBe(25n * 10n ** 8n);
    expect(await adapter.readLock(terms, 'want')).toMatchObject({ state: 'redeemed', secret });
  });

  it("sends Hedera's native NFTs with the call they do have, and keeps them out of locks", async () => {
    const native = '0xef0100' + '167'.padStart(40, '0');
    const node = (code: string): typeof fetch => async (_u, init) => {
      const { method } = JSON.parse(String(init?.body)) as { method: string };
      return json({ jsonrpc: '2.0', id: 1, result: { eth_getCode: code, eth_getBalance: '0xde0b6b3a7640000', eth_getBlockByNumber: null }[method as string] ?? '0x5208' });
    };
    const nft = evmAddressOf(key('nft'));
    const selector = async (net: 'hedera' | 'eth', code: string) => {
      const u = await evmAdapter(net, 'https://rpc.test', { fetchImpl: node(code) }).buildUnsignedTx(evmAddressOf(maker.evm), { kind: 'nft', contract: nft, tokenId: 1n, to: evmAddressOf(taker.evm) });
      return u.family === 'evm' ? hex0x(u.tx.data).slice(0, 10) : '';
    };
    expect(await selector('hedera', native)).toBe('0x23b872dd'); // transferFrom
    expect(await selector('hedera', '0x' + built.TestNFT.runtime)).toBe('0xb88d4fde'); // safeTransferFrom
    expect(await selector('eth', native)).toBe('0xb88d4fde');
    expect(await evmAdapter('hedera', 'https://rpc.test', { fetchImpl: node(native) }).whyNotLockable!(nft)).toMatch(/native tokens/);
    expect(await evmAdapter('hedera', 'https://rpc.test', { fetchImpl: node('0x6080') }).whyNotLockable!(nft)).toBeNull();
  });
});

describe('4. a Bitcoin coin nobody could vouch for is not money', () => {
  const mine = [{ address: defaultAddress(maker.pub, 'btc').address, type: 'tr' as const }];
  const T = (c: string) => c.repeat(64);
  const coins = [['a', 50_000], ['b', 5_000_000], ['c', 9_000]].map(([c, value]) => ({ txid: T(c as string), vout: 0, value, status: { confirmed: true, block_height: 1 } }));
  const p = () => bitcoinProvider('https://esplora.test/api', 'https://ord.test');

  it('holds back every coin while the index is down, whatever its size, and says so', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async (u: string) => (u.includes('esplora') ? json(coins) : json('JSON API disabled', 406)));
    const { utxos, status } = await hurry(p().getUtxos(mine, new Set()));
    expect(utxos.map((u) => u.hold)).toEqual(['unchecked', 'unchecked', 'small']);
    expect(moneyCoins(utxos)).toHaveLength(0);
    expect(status).toMatchObject({ ordinalsOk: false, note: expect.stringContaining('held back') });
    // A payment says why there is nothing to spend, and a sweep does not pay its fee with a coin it knows nothing about.
    await expect(buildPayment({ chain: 'btc', key: maker, utxos, to: mine[0].address, amount: 1000, feeRate: 1, getRawTx: async () => '' })).rejects.toThrow(/held back until the Ordinals server/);
    await expect(buildSweep({ chain: 'btc', key: maker, utxos, to: mine[0].address, feeRate: 1, includeHeld: true, getRawTx: async () => '' })).rejects.toThrow(/Ordinals server has not said/);
  });

  it('asks the recursive endpoint, which answers where the others are switched off', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      asked.push(u);
      if (u.includes('esplora')) return json(coins);
      if (!u.includes('/r/')) return json('JSON API disabled', 406);
      if (u.includes('/r/inscription/')) return json({ id: T('a') + 'i0', number: 1, satpoint: `${T('a')}:0:0` });
      return json({ inscriptions: u.includes(T('a')) ? [T('a') + 'i0'] : [], runes: u.includes(T('c')) ? { 'UNCOMMON•GOODS': { amount: 5 } } : {}, value: 1 });
    });
    const { utxos, status } = await p().getUtxos(mine, new Set());
    expect(utxos.map((u) => u.hold)).toEqual(['inscription', undefined, 'runes']);
    expect(status.ordinalsOk).toBe(true);
    expect(asked.filter((u) => u.includes('/output/'))).toEqual([]);
  });

  it('does not take an answer without a list of inscriptions for "none"', async () => {
    const fresh = [{ ...coins[1], txid: T('d') }];
    vi.stubGlobal('fetch', async (u: string) => (u.includes('esplora') ? json(fresh) : json({ value: 50_000 })));
    expect(moneyCoins((await p().getUtxos(mine, new Set())).utxos)).toHaveLength(0);
  });
});

describe('5. GlobalBoost', () => {
  it('reads the height from the route Ordpool has', async () => {
    const ledger = new UtxoChain();
    ledger.height = 614_401;
    vi.stubGlobal('fetch', new Net({ 'https://ordpool.test': ordpoolServer(ledger) }).fetch);
    expect(await ordpoolProvider('https://ordpool.test').getTipHeight()).toBe(614_401);
  });
  it('does not go on without one', async () => {
    vi.stubGlobal('fetch', async () => json({}));
    await expect(ordpoolProvider('https://ordpool.test').getTipHeight()).rejects.toThrow(/how tall/);
  });
});

describe('6. a server that fails is not an empty account', () => {
  const owner = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  it.each(['sol', 'near', 'sui', 'xrp', 'tron', 'xlm', 'zec'] as const)('%s reports the error, whatever shape it comes in', async (net) => {
    vi.useFakeTimers();
    const read = () => hurry(watchAdapter(net, 'https://rpc.test/api').getBalance(owner, assetsOn(net)));
    for (const [body, status] of [[{ jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'rate limited' } }, 200], [{ errors: [{ message: 'rate limited' }], data: null }, 200], [{}, 200], ['<html>gateway</html>', 200], [{ error: 'slow down' }, 429], ['', 503]] as [unknown, number][]) {
      vi.stubGlobal('fetch', async () => json(body, status));
      await expect(read(), JSON.stringify(body) + status).rejects.toThrow();
    }
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(read()).rejects.toThrow(/reach the server/);
  });

  it('knows how each network says that an account was never opened', async () => {
    const none = { sol: { result: { value: 0 } }, near: { error: { message: 'Server error', cause: { name: 'UNKNOWN_ACCOUNT' } } }, sui: { data: { address: { balance: { totalBalance: '0' } } } }, xrp: { result: { error: 'actNotFound', status: 'error' } }, tron: { success: true, data: [] }, zec: { address: 'x', balance_zat: 0 } };
    for (const [net, body] of Object.entries(none)) {
      vi.stubGlobal('fetch', async () => json(body));
      expect((await watchAdapter(net as 'sol', 'https://rpc.test/api').getBalance(owner, []))[0], net).toEqual({ asset: net, amount: 0n });
    }
  });

  it('only counts a Solana token account that belongs to the burner and holds that token', async () => {
    const usdc = asset('usdc@sol')!;
    expect(solanaTokenAccount(parseSolanaAddress(owner)!, parseSolanaAddress(usdc.contract!)!)).toBe('FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B');
    const says = async (info: { owner: string; mint: string }) => {
      vi.stubGlobal('fetch', async (_u: string, i: RequestInit) => json({ result: { value: String(i.body).includes('getBalance') ? 1 : [{ data: { parsed: { info: { ...info, tokenAmount: { amount: '7' } } } } }] } }));
      return (await watchAdapter('sol', 'https://rpc.test').getBalance(owner, [asset('sol')!, usdc]))[1].amount;
    };
    expect(await says({ owner, mint: usdc.contract! })).toBe(7n);
    expect(await says({ owner: 'somebody else', mint: usdc.contract! })).toBe(0n);
    expect(await says({ owner, mint: 'another token' })).toBe(0n);
  });

  it('asks a busy server again, and a server that says no only once', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.stubGlobal('fetch', async () => (++calls < 3 ? json({ Error: 'too many requests' }, 429) : json({ success: true, data: [{ balance: 5 }] })));
    expect((await hurry(watchAdapter('tron', 'https://rpc.test').getBalance('T', [])))[0].amount).toBe(5n);
    expect(calls).toBe(3);
    calls = 0;
    vi.stubGlobal('fetch', async () => (calls++, json({ error: 'bad address' }, 400)));
    await expect(hurry(watchAdapter('tron', 'https://rpc.test').getBalance('T', []))).rejects.toThrow('bad address');
    expect(calls).toBe(1);
  });
});

describe('7. an inscription always gets out of its lock', () => {
  const inLock = (reserve: number) => ({ htlc: { ...utxoLock(termsFor(ETHER), 'give'), chain: 'btc' as const }, coin: { txid: 'a'.repeat(64), vout: 0, value: 10_000 + reserve }, to: defaultAddress(taker.pub, 'btc').address, keep: 10_000 });

  it('sets a reserve that still pays when fees go from 1 to 20 sat/vB', () => {
    const lock = inLock(suggestedReserve('btc', 1));
    for (const feeRate of [1, 10, 20]) expect(buildRedeem({ ...lock, key: taker, feeRate, secret }).capped).toBe(false);
  });

  it('uses what the reserve can pay when fees go beyond it, and never touches the inscribed coin', () => {
    const lock = inLock(suggestedReserve('btc', 1));
    expect(() => buildRedeem({ ...lock, key: taker, feeRate: 200, secret })).toThrow('reserve');
    const spend = buildRedeem({ ...lock, key: taker, feeRate: 200, secret, capFee: true });
    expect(spend).toMatchObject({ capped: true, value: 10_000 });
    expect(spend.fee / spend.vsize).toBeGreaterThan(20);
    expect(buildRefund({ ...lock, key: maker, to: defaultAddress(maker.pub, 'btc').address, feeRate: 200, capFee: true }).value).toBe(10_000);
    // From a lock of plain coins, at most half goes to the network.
    expect(buildRedeem({ ...lock, keep: undefined, key: taker, feeRate: 200, secret, capFee: true }).value).toBe(Math.ceil(lock.coin.value / 2));
  });

  it('refuses an offer whose reserve would trap the inscription', () => {
    const give = (reserve: number): SwapItem => ({ kind: 'inscription', net: 'btc', id: 'a'.repeat(64) + 'i0', coin: { txid: 'a'.repeat(64), vout: 0, value: 10_000 }, reserve });
    expect(() => termsFor(ETHER, give(1))).toThrow(/reserve is too small/);
    expect(offerProblem({ ...termsFor(ETHER, give(minReserve('btc'))), expires: T0 + 60 }, T0)).toBeNull();
  });
});

describe('8. Dogecoin fees', () => {
  it('stay within the 25 blocks the server can look ahead, in order, and never below what is relayed', async () => {
    const web = new Net({ 'https://doge.test': blockbookServer(new UtxoChain(), 'doge') });
    vi.stubGlobal('fetch', web.fetch);
    expect(await blockbookProvider('doge', 'https://doge.test').getFees()).toEqual({ fast: 1006, normal: 1006, slow: 1006, min: 1000 });
    expect(web.log.map((l) => Number(l.split('/').pop())).sort((a, b) => a - b)).toEqual([2, 6, 25]);
  });
  it('fall back to the network minimum when there is no estimate at all', async () => {
    vi.stubGlobal('fetch', async () => json({ error: 'Internal server error' }, 500));
    expect(await blockbookProvider('doge', 'https://doge.test').getFees()).toEqual({ fast: 1000, normal: 1000, slow: 1000, min: 1000 });
  });
});

describe('9. a chain that cannot be read', () => {
  const t = termsFor(ETHER);
  const open: LockView = { state: 'open', ok: true, confirmations: 99 };
  const none: LockView = { state: 'none', ok: false, confirmations: 0 };
  const paid: LockView = { state: 'redeemed', ok: true, confirmations: 1, secret };
  const dark = unreadLock('the server took too long to answer.');
  const step = (role: Role, give: LockView, want: LockView, at = T0 + H, done = {}) => nextStep(role, t, { give, want }, at, POLICY, done);

  it('never holds up a collect or a refund the other chain already allows', () => {
    const locked = { locked: true };
    expect(step('maker', dark, open, T0 + H, locked)).toMatchObject({ do: 'redeem', side: 'want' });
    expect(step('maker', open, dark, t.makerRefund, locked)).toMatchObject({ do: 'refund', side: 'give' });
    expect(step('taker', dark, open, t.takerRefund, locked)).toMatchObject({ do: 'refund', side: 'want' });
    // The secret was seen before its chain went away: it still opens the other lock.
    expect(step('taker', open, dark, T0 + H, { ...locked, secret: true })).toMatchObject({ do: 'redeem', side: 'give', urgent: true });
    expect(step('taker', paid, dark, T0 + H, locked)).toMatchObject({ do: 'stop', outcome: 'swapped' });
  });

  it('is named, and never mistaken for "nothing there"', () => {
    const locked = { locked: true };
    expect(step('maker', open, dark, T0 + H, locked)).toMatchObject({ do: 'wait', text: expect.stringContaining('Ethereum cannot be read right now (the server took too long to answer).') });
    expect(step('taker', dark, paid, T0 + H, locked)).toMatchObject({ do: 'wait', text: expect.stringContaining('GlobalBoost cannot be read') });
    expect(step('maker', paid, dark, T0 + H, locked).do).toBe('wait');
    // Not "lost", not "expired" and not "lock again".
    for (const at of [T0 + H, t.takerRefund, t.makerRefund + H]) {
      expect(step('maker', dark, none, at, locked).do).toBe('wait');
      expect(step('taker', open, dark, at, locked).do).toBe('wait');
    }
  });

  it('starts nothing', () => {
    expect(step('maker', none, dark)).toMatchObject({ do: 'wait', text: expect.stringContaining('Nothing is locked yet') });
    expect(step('maker', dark, none).do).toBe('wait');
    expect(step('taker', dark, none).do).toBe('wait');
    expect(step('taker', open, dark).do).toBe('wait');
    // With nothing locked and no time left, it ends.
    expect(step('maker', dark, dark, t.takerRefund)).toMatchObject({ do: 'stop', outcome: 'expired' });
    expect(step('taker', dark, dark, t.takerRefund)).toMatchObject({ do: 'stop', outcome: 'expired' });
  });

  it('does not take a lock back while a collect that was sent cannot be checked', () => {
    expect(step('maker', open, dark, t.makerRefund, { locked: true, collected: true })).toMatchObject({ do: 'wait', text: expect.stringContaining('Checking that it arrived') });
  });

  it('calls a swap done once the collect is in a block, not before', () => {
    expect(step('maker', open, { ...paid, confirmations: 0 })).toMatchObject({ do: 'wait' });
    expect(step('maker', open, paid)).toMatchObject({ do: 'stop', outcome: 'swapped' });
    // The other side does not have to wait for that block to use the secret.
    expect(step('taker', open, { ...paid, confirmations: 0 })).toMatchObject({ do: 'redeem', side: 'give' });
  });
});

describe('smaller findings', () => {
  const me = evmAddressOf(maker.evm);
  /** A JSON-RPC node from a table. A function gets the call's parameters. */
  const node = (table: Record<string, unknown>): typeof fetch => async (_u, init) => {
    const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const v = table[method];
    const r = typeof v === 'function' ? (v as (p: unknown[]) => unknown)(params) : v;
    return r instanceof Response ? r : r instanceof Error ? json({ jsonrpc: '2.0', id, error: { code: -32000, message: r.message } }) : json({ jsonrpc: '2.0', id, result: r ?? null });
  };

  it('one token that cannot be read does not hide the rest, and is named', async () => {
    const [usdt, usdc] = [asset('usdt@eth')!, asset('usdc@eth')!];
    const a = evmAdapter('eth', 'https://rpc.test', { fetchImpl: node({ eth_getBalance: '0x5', eth_call: (p: unknown[]) => ((p[0] as { to: string }).to === usdt.contract ? new Error('execution reverted') : hex0x(abiEncode(['uint256'], [9n]))) }) });
    const missed: string[] = [];
    expect(await a.getBalance(me, [asset('eth')!, usdt, usdc], (id, why) => missed.push(`${id}: ${why}`))).toEqual([{ asset: 'eth', amount: 5n }, { asset: 'usdc@eth', amount: 9n }]);
    expect(missed).toEqual(['usdt@eth: execution reverted']);
    // A caller that did not ask to be told gets the error, not a shorter list.
    await expect(a.getBalance(me, [asset('eth')!, usdt])).rejects.toThrow('execution reverted');
    // An empty answer is no balance, and neither is a coin balance that is not a number.
    await expect(evmAdapter('eth', 'https://rpc.test', { fetchImpl: node({ eth_getBalance: '0x5', eth_call: '0x' }) }).getBalance(me, [usdc])).rejects.toThrow(/no answer/);
    await expect(evmAdapter('eth', 'https://rpc.test', { fetchImpl: node({}) }).getBalance(me, [asset('eth')!])).rejects.toThrow(/cannot read/);
  });

  it('an empty burner hears it from the wallet, not from the node', async () => {
    const build = (balance: string, estimate: unknown) => evmAdapter('hyper', 'https://rpc.test', { fetchImpl: node({ eth_getTransactionCount: '0x0', eth_gasPrice: '0x3b9aca00', eth_getBalance: balance, eth_estimateGas: estimate }) }).buildUnsignedTx(me, { kind: 'coin', to: evmAddressOf(taker.evm), amount: 10n });
    await expect(build('0x0', () => { throw new Error('never asked'); })).rejects.toThrow('Not enough HYPE for this and its network fee');
    await expect(build('0xff', new Error('EVM error: OutOfFunds'))).rejects.toThrow('Not enough HYPE');
    // A real refusal keeps its own words.
    await expect(build('0xff', new Error('execution reverted: paused'))).rejects.toThrow('execution reverted: paused');
  });

  it('passes on why a server refused', async () => {
    vi.useFakeTimers();
    const refuse = (body: unknown, status: number) => hurry(evmAdapter('hedera', 'https://rpc.test', { fetchImpl: node({ eth_getBalance: () => json(body, status) }) }).getBalance(me, [asset('hedera')!]));
    await expect(refuse({ error: { message: '[Request ID: 1-2] HBAR Rate limit exceeded' } }, 429)).rejects.toThrow('Hedera server answered with an error: HBAR Rate limit exceeded');
    await expect(refuse('<html>Bad gateway</html>', 502)).rejects.toThrow('Server error 502');
    expect(reasonIn('{"error":{"message":"min relay fee not met"}}')).toBe('min relay fee not met');
    expect(reasonIn('{"error":"plain","message":"better"}')).toBe('better');
    expect(reasonIn('<!doctype html>')).toBeNull();
  });

  it('counts confirmations by its own blocks where the node cannot look back, and never too high', async () => {
    const chain = await EvmChain.start(999);
    const [M, K] = [evmAddressOf(maker.evm), evmAddressOf(taker.evm)];
    for (const a of [M, K]) await chain.fund(a, 10n ** 19n);
    const tx = async (priv: Uint8Array, to: string | null, value: bigint, data: Uint8Array) => chain.send(signEvmTx({ chainId: 999, nonce: await chain.nonce(evmAddressOf(priv)), to, value, data, gas: 3_000_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, priv).raw);
    const htlc = wordToAddress(unhex('0x' + '00'.repeat(12) + (await tx(maker.evm, null, 0n, deployData())).created!.slice(2)));
    const terms = termsFor({ kind: 'coin', net: 'hyper', amount: 7n }, undefined, htlc);
    // HyperEVM's own node answers a question about any block with the newest state.
    const forgetful: typeof fetch = (u, i) => {
      const b = JSON.parse(String(i?.body)) as { method: string; params: unknown[] };
      if (b.method === 'eth_call') b.params[1] = 'latest';
      return chain.fetch(u, { ...i, body: JSON.stringify(b) });
    };
    const a = evmAdapter('hyper', 'https://rpc.test', { fetchImpl: forgetful });
    for (const c of lockCalls(evmLock(terms, 'want'))) await tx(taker.evm, c.to, c.value, c.data);
    expect((await a.readLock(terms, 'want')).confirmations).toBe(1);
    expect((await a.readLock(terms, 'want')).confirmations).toBe(1);
    await tx(maker.evm, K, 1n, new Uint8Array());
    expect((await a.readLock(terms, 'want')).confirmations).toBe(2);
  });

  it('tells an Esplora address from a Blockbook one when the answer does not fit', async () => {
    const w = [{ address: 'x', type: 'wpkh' as const }];
    vi.useFakeTimers();
    vi.stubGlobal('fetch', async () => json('<html>explorer</html>'));
    await expect(hurry(esploraProvider('ltc', 'https://blockbook.test/api').getBalances(w))).rejects.toThrow(/without \/api at the end/);
    await expect(hurry(blockbookProvider('ltc', 'https://esplora.test').getBalances(w))).rejects.toThrow(/has to end in \/api/);
  });

  it('finds the lock in the raw transaction whichever server delivered it', async () => {
    // The last word on a lock is its own bytes: a server that names the wrong transaction gets nowhere.
    const ledger = new UtxoChain();
    const own = defaultAddress(maker.pub, 'bsty');
    const stray = ledger.fund(parseAddress(own.address, 'bsty')!.script, 1_00000000);
    expect(findHtlcOutput(ledger.getRawTx(stray.txid), utxoLock(termsFor(ETHER), 'give'))).toBeNull();
  });
});
