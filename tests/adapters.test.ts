import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { compile, type Compiled } from '../scripts/compile-contracts.mjs';
import { NotYet } from '../src/chain/adapter';
import { evmAdapter, resolveUri } from '../src/chain/evm';
import type { ChainProvider } from '../src/chain/types';
import { blockbookProvider, esploraProvider, utxoAdapter } from '../src/chain/utxo';
import { watchAdapter } from '../src/chain/watch';
import { asset, assetsOn } from '../src/core/assets';
import { callData, evmAddressOf, signEvmTx, unhex, wordToAddress } from '../src/core/evm';
import { defaultAddress, parseAddress, publicKey } from '../src/core/keys';
import { deployData, evmLockId, lockCalls, redeemCall } from '../src/core/swap/htlc-evm';
import { buildRedeem, htlcAddress } from '../src/core/swap/htlc-utxo';
import { acceptOffer, evmLock, hashOfSecret, utxoLock, type SwapOffer } from '../src/core/swap/terms';
import { buildLock, type KeyPair, type Utxo } from '../src/core/tx';
import { EvmChain } from './helpers/evm-chain';
import { parseTx } from './helpers/script';
import { UtxoChain } from './helpers/utxo-chain';

const key = (n: string) => sha256(new TextEncoder().encode(n));
const pair = (n: string): KeyPair => ({ priv: key(n), pub: publicKey(key(n)) });

/** Answers `fetch` from a table of URL endings. */
function serve(routes: Record<string, unknown>) {
  const seen: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    seen.push(url + (init?.body ? ' ' + String(init.body) : ''));
    const hit = Object.keys(routes).find((r) => url.endsWith(r) || (init?.body && String(init.body).includes(`"method":"${r}"`)));
    if (!hit) return new Response('not found', { status: 404 });
    const body = routes[hit];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
  });
  return seen;
}
afterEach(() => vi.unstubAllGlobals());

describe('Litecoin through an Esplora-compatible server', () => {
  const p = esploraProvider('ltc', 'https://ltc.example/api/');
  const w = [{ address: 'ltc1qexample', type: 'wpkh' as const }];

  it('reads balances, and holds back small coins because nothing can check them for inscriptions', async () => {
    serve({
      '/address/ltc1qexample': { chain_stats: { funded_txo_sum: 900_000, spent_txo_sum: 100_000, tx_count: 3 }, mempool_stats: { funded_txo_sum: 5_000, spent_txo_sum: 0, tx_count: 1 } },
      '/address/ltc1qexample/utxo': [
        { txid: 'a'.repeat(64), vout: 0, value: 795_000, status: { confirmed: true, block_height: 10 } },
        { txid: 'b'.repeat(64), vout: 1, value: 5_000, status: { confirmed: true, block_height: 11 } },
        { txid: 'c'.repeat(64), vout: 0, value: 50_000, status: { confirmed: false } },
      ],
    });
    expect(await p.getBalances(w)).toEqual([{ address: 'ltc1qexample', type: 'wpkh', confirmed: 800_000, pending: 5_000, txCount: 4 }]);
    const { utxos, status } = await p.getUtxos(w, new Set(['c'.repeat(64)]));
    expect(utxos.map((u) => u.hold)).toEqual([undefined, 'small', undefined]);
    expect(status.ordinalsOk).toBe(false);
    // Somebody else's unconfirmed coin waits for a block.
    expect((await p.getUtxos(w, new Set())).utxos[2].hold).toBe('unconfirmed');
  });

  it('falls back to plain Esplora fee estimates, never below the network minimum', async () => {
    serve({ '/fee-estimates': { '1': 12.2, '6': 3.1, '144': 0.4 } });
    expect(await p.getFees()).toEqual({ fast: 13, normal: 4, slow: 1, min: 1 });
  });

  it('broadcasts raw hex and reads the height of the chain', async () => {
    const seen = serve({ '/tx': 'd'.repeat(64) + '\n', '/blocks/tip/height': '2800123' });
    expect(await p.broadcast('0200')).toBe('d'.repeat(64));
    expect(seen[0]).toBe('https://ltc.example/api/tx 0200');
    expect(await p.getTipHeight()).toBe(2_800_123);
  });
});

describe('Dogecoin through a Blockbook server', () => {
  const p = blockbookProvider('doge', 'https://doge.example');
  const w = [{ address: 'Dexample', type: 'pkh' as const }];

  it('reads balances, coins and fees in Dogecoin terms', async () => {
    serve({
      '/api/v2/address/Dexample?details=basic': { balance: '4200000000', unconfirmedBalance: '-100000000', txs: 5 },
      '/api/v2/utxo/Dexample': [{ txid: 'a'.repeat(64), vout: 0, value: '4100000000', height: 5, confirmations: 20 }, { txid: 'b'.repeat(64), vout: 0, value: '100000', confirmations: 3 }],
      '/api/v2/estimatefee/2': { result: '0.05' },
      '/api/v2/estimatefee/6': { result: '0.01' },
      '/api/v2/estimatefee/25': { result: '-1' },
    });
    expect(await p.getBalances(w)).toEqual([{ address: 'Dexample', type: 'pkh', confirmed: 4_200_000_000, pending: -100_000_000, txCount: 5 }]);
    // A 0.001 DOGE coin is what Doginals sit on: held back.
    expect((await p.getUtxos(w, new Set())).utxos.map((u) => u.hold)).toEqual([undefined, 'small']);
    // 0.05 DOGE per kilobyte is 5,000 koinu per byte; a server with no estimate means the network minimum.
    expect(await p.getFees()).toEqual({ fast: 5000, normal: 1000, slow: 1000, min: 1000 });
  });

  it('says so when the network refuses a transaction', async () => {
    serve({ '/api/v2/sendtx/': { error: { message: 'min relay fee not met' } } });
    await expect(p.broadcast('00')).rejects.toThrow('min relay fee not met');
  });
});

describe('networks the wallet can watch but not act on yet', () => {
  it('reads a balance from each, including an account that does not exist yet', async () => {
    // A real owner and a real token: the account that holds it is worked out here, and the address was read off the chain.
    const owner = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
    const usdc = asset('usdc@sol')!;
    const seen = serve({ getBalance: { result: { value: 2_400_000_000 } }, getMultipleAccounts: { result: { value: [{ data: { parsed: { info: { mint: usdc.contract, owner, tokenAmount: { amount: '40000000' } } } } }, null] } } });
    expect(await watchAdapter('sol', 'https://sol.example').getBalance(owner, [asset('sol')!, usdc, asset('usdt@sol')!])).toEqual([{ asset: 'sol', amount: 2_400_000_000n }, { asset: 'usdc@sol', amount: 40_000_000n }, { asset: 'usdt@sol', amount: 0n }]);
    expect(seen[1]).toContain('FGETo8T8wMcN2wCjav8VK6eh3dLk63evNDPxzLSJra8B');
    serve({ '/v1/accounts/Tabc': { data: [{ balance: 1_500_000_000, trc20: [{ TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t: '75000000' }] }] } });
    expect(await watchAdapter('tron', 'https://tron.example').getBalance('Tabc', assetsOn('tron'))).toEqual([{ asset: 'tron', amount: 1_500_000_000n }, { asset: 'usdt@tron', amount: 75_000_000n }]);
    serve({ query: { error: { cause: { name: 'UNKNOWN_ACCOUNT' } } } });
    expect(await watchAdapter('near', 'https://near.example').getBalance('ab'.repeat(32), [])).toEqual([{ asset: 'near', amount: 0n }]);
    serve({ '/graphql': { data: { address: { balance: { totalBalance: '120000000000' } } } } });
    expect((await watchAdapter('sui', 'https://sui.example/graphql').getBalance('0x1', []))[0].amount).toBe(120_000_000_000n);
    serve({ '/accounts/GABC': { balances: [{ asset_type: 'credit_alphanum4', balance: '5.0' }, { asset_type: 'native', balance: '800.1234567' }] } });
    expect((await watchAdapter('xlm', 'https://xlm.example').getBalance('GABC', []))[0].amount).toBe(8_001_234_567n);
    serve({});
    expect((await watchAdapter('xlm', 'https://xlm.example').getBalance('GNEW', []))[0].amount).toBe(0n);
    serve({ account_info: { result: { account_data: { Balance: '310000000' } } } });
    expect((await watchAdapter('xrp', 'https://xrp.example').getBalance('rABC', []))[0].amount).toBe(310_000_000n);
    serve({ '/api/v2/address/t1abc?details=basic': { balance: '80000000' } });
    expect((await watchAdapter('zec', 'https://zec.example').getBalance('t1abc', []))[0].amount).toBe(80_000_000n);
    // The two Zcash explorers write the same number in two ways.
    serve({ '/api/v1/address/t1abc': { balance_zat: 80_000_000 } });
    expect((await watchAdapter('zec', 'https://explorer.example/api/v1').getBalance('t1abc', []))[0].amount).toBe(80_000_000n);
    serve({ '/api/address/t1abc': { balanceZat: '70000000' } });
    expect((await watchAdapter('zec', 'https://explorer.example/api').getBalance('t1abc', []))[0].amount).toBe(70_000_000n);
  });

  it('says plainly what it cannot do, and never guesses a Monero balance', async () => {
    await expect(watchAdapter('sol', 'https://sol.example').buildUnsignedTx('So1', { kind: 'coin', to: 'So2', amount: 1n })).rejects.toBeInstanceOf(NotYet);
    await expect(watchAdapter('xmr', '').getBalance('4abc', [])).rejects.toThrow(/Monero/);
  });
});

describe('NFT metadata links', () => {
  it('loads only from places that cannot run code in the wallet', () => {
    expect(resolveUri('ipfs://bafy/1.json')).toBe('https://ipfs.io/ipfs/bafy/1.json');
    expect(resolveUri('ipfs://ipfs/Qm/1', 'https://gw.example/ipfs')).toBe('https://gw.example/ipfs/Qm/1');
    expect(resolveUri('ar://abc')).toBe('https://arweave.net/abc');
    expect(resolveUri('https://example.com/1.png')).toBe('https://example.com/1.png');
    expect(resolveUri('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(resolveUri('javascript:alert(1)')).toBeNull();
    expect(resolveUri('data:text/html,<script>1</script>')).toBeNull();
    expect(resolveUri('http://plain.example/x')).toBeNull();
  });
});

/* ---------------- adapters reading real locks ---------------- */

const maker = { ...pair('maker a'), evm: key('maker a evm') };
const taker = { ...pair('taker a'), evm: key('taker a evm') };
const secret = key('adapter secret');
const T0 = 1_800_000_000;
const paidTo = (raw: string, script: Uint8Array) => parseTx(raw).outputs.reduce((n, o) => n + (hex.encode(o.script) === hex.encode(script) ? Number(o.value) : 0), 0);
let built: Record<string, Compiled>;
beforeAll(() => {
  built = compile(true);
}, 60_000);

describe('the EVM adapter against a real EVM', () => {
  it('builds, relays and reads: a payment, then a lock from first sight to collected', async () => {
    const chain = await EvmChain.start(1);
    chain.now = T0;
    const [M, K] = [evmAddressOf(maker.evm), evmAddressOf(taker.evm)];
    for (const a of [M, K]) await chain.fund(a, 10n ** 19n);
    const a = evmAdapter('eth', 'https://rpc.example', { fetchImpl: chain.fetch });
    const sendAs = async (priv: Uint8Array, intent: Parameters<typeof a.buildUnsignedTx>[1]) => {
      const u = await a.buildUnsignedTx(evmAddressOf(priv), intent);
      if (u.family !== 'evm') throw new Error('expected an EVM draft');
      const hash = await a.broadcastSignedTx(signEvmTx(u.tx, priv).raw);
      expect(await a.isMined(hash)).toBe(true);
      return u;
    };

    // A plain payment: the draft has the nonce, the fees and a type 2 envelope; the balance follows.
    const pay = await sendAs(maker.evm, { kind: 'coin', to: K, amount: 10n ** 18n });
    expect(pay.family === 'evm' && pay.tx).toMatchObject({ chainId: 1, nonce: 0, to: K, value: 10n ** 18n, maxPriorityFeePerGas: 1_000_000_000n });
    expect((await a.getBalance(K, [asset('eth')!]))[0].amount).toBe(11n * 10n ** 18n);
    await expect(a.buildUnsignedTx(M, { kind: 'coin', to: K, amount: 10n ** 20n })).rejects.toThrow(/Not enough ETH/);
    // Sending everything leaves room for the fee.
    const all = await a.buildUnsignedTx(M, { kind: 'coin', to: K, amount: 'max' });
    expect(all.family === 'evm' && all.tx.value + all.maxFee).toBe((await a.getBalance(M, [asset('eth')!]))[0].amount);

    // The lock contract and an NFT.
    const deploy = async (code: Uint8Array) => {
      const from = evmAddressOf(maker.evm);
      const r = await chain.send(signEvmTx({ chainId: 1, nonce: await chain.nonce(from), to: null, value: 0n, data: code, gas: 3_000_000n, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, maker.evm).raw);
      return wordToAddress(unhex('0x' + '00'.repeat(12) + r.created!.slice(2)));
    };
    const htlc = await deploy(deployData());
    const nft = await deploy(unhex(built.TestNFT.bytecode));
    await sendAs(maker.evm, { kind: 'call', call: { to: nft, value: 0n, data: callData('mint(address,uint256)', [K, 5n]) } });

    const offer: SwapOffer = { v: 1, hash: hashOfSecret(secret), give: { kind: 'coin', net: 'bsty', amount: 1_00000000n }, want: { kind: 'nft', net: 'eth', contract: nft, tokenId: 5n }, maker: { give: hex.encode(maker.pub), want: M }, contracts: { eth: htlc }, takerWindow: 12 * 3600, gap: 12 * 3600, expires: T0 + 60 };
    const terms = acceptOffer(offer, { give: hex.encode(taker.pub), want: K }, T0);
    expect(await a.readLock(terms, 'want')).toMatchObject({ state: 'none' });

    // The NFT shows up as the taker's collectible, and only as theirs.
    const tracked = [{ kind: 'erc721' as const, contract: nft, tokenId: 5n }];
    expect((await a.getAssets(K, tracked)).map((c) => c.id)).toEqual([`${nft}:5`]);
    expect(await a.getAssets(M, tracked)).toEqual([]);

    const lock = evmLock(terms, 'want');
    for (const c of lockCalls(lock)) await sendAs(taker.evm, { kind: 'call', call: c });
    const fresh = await a.readLock(terms, 'want');
    expect(fresh).toMatchObject({ state: 'open', ok: true, confirmations: 1 });
    // Three blocks later it has the confirmations Ethereum is asked for.
    for (let i = 0; i < 3; i++) await sendAs(maker.evm, { kind: 'coin', to: K, amount: 1n });
    expect((await a.readLock(terms, 'want')).confirmations).toBe(3);

    // Terms that name another contract address are refused before anything else is read.
    expect(await a.readLock({ ...terms, contracts: { eth: nft } }, 'want')).toMatchObject({ ok: false, problem: expect.stringContaining('not the reviewed one') });

    await sendAs(maker.evm, { kind: 'call', call: redeemCall(htlc, evmLockId(lock), secret) });
    const done = await a.readLock(terms, 'want');
    expect(done.state).toBe('redeemed');
    expect(done.secret).toEqual(secret);
  });
});

describe('the Bitcoin-style adapter reading a lock', () => {
  it('finds it by its script, counts confirmations, checks the inscription, and reads the secret when it is collected', async () => {
    const ledger = new UtxoChain();
    const own = defaultAddress(maker.pub, 'bsty');
    const coin = (value: number, extra: Partial<Utxo> = {}): Utxo => ({ ...ledger.fund(parseAddress(own.address, 'bsty')!.script, value), value, address: own.address, type: own.type, confirmed: true, inscriptions: [], ...extra });
    const ID = 'd'.repeat(64) + 'i0';
    const inscribed = coin(10_000, { inscriptions: [{ id: ID, offset: 0 }], hold: 'inscription' });
    let location: { txid: string; vout: number; offset: number } | null = { txid: inscribed.txid, vout: 0, offset: 0 };
    // A provider that answers from the test ledger, the way an explorer answers from a chain.
    const provider = {
      chain: 'bsty',
      getHistory: async (w: { address: string }[]) => ledger.touching(parseAddress(w[0].address, 'bsty')!.script).map((txid) => ({ chain: 'bsty', txid, time: null, height: ledger.heightOf(txid), confirmed: true, delta: paidTo(ledger.getRawTx(txid), parseAddress(w[0].address, 'bsty')!.script), fee: null, others: [], inscriptions: [], hasData: false })),
      getRawTx: async (txid: string) => ledger.getRawTx(txid),
      getTipHeight: async () => ledger.height,
      getUnspent: async (address: string) => ledger.unspent().filter((u) => u.scriptHex === hex.encode(parseAddress(address, 'bsty')!.script)),
      getOutspend: async (txid: string, vout: number) => ledger.outspend(txid, vout),
      getTx: async (txid: string) => ({ txid, confirmed: true, height: ledger.heightOf(txid), time: null, inputs: [], outputs: [] }),
      getInscription: async () => ({ location }),
      explorerTx: () => '',
      explorerAddress: () => '',
    } as unknown as ChainProvider<'bsty'>;
    const adapter = utxoAdapter(provider, () => maker.pub);

    const offer: SwapOffer = { v: 1, hash: hashOfSecret(secret), give: { kind: 'inscription', net: 'bsty', id: ID, coin: { txid: inscribed.txid, vout: 0, value: 10_000 }, reserve: 1_000 }, want: { kind: 'coin', net: 'eth', amount: 5n }, maker: { give: hex.encode(maker.pub), want: evmAddressOf(maker.evm) }, contracts: { eth: evmAddressOf(key('c')) }, takerWindow: 12 * 3600, gap: 12 * 3600, expires: T0 + 60 };
    const terms = acceptOffer(offer, { give: hex.encode(taker.pub), want: evmAddressOf(taker.evm) }, T0);
    expect(await adapter.readLock(terms, 'give')).toMatchObject({ state: 'none' });

    const h = utxoLock(terms, 'give');
    const plan = await buildLock({ chain: 'bsty', key: maker, utxos: [inscribed, coin(300_000)], to: htlcAddress(h), amount: 1_000, carry: inscribed, feeRate: 2, getRawTx: provider.getRawTx });
    ledger.broadcast(plan.hex);

    // The index has not caught up: the lock is there, but nothing says the inscription is in it.
    expect(await adapter.readLock(terms, 'give')).toMatchObject({ state: 'open', ok: false, problem: expect.stringContaining('index') });
    location = { txid: plan.txid, vout: 0, offset: 0 };
    expect(await adapter.readLock(terms, 'give')).toMatchObject({ state: 'open', ok: true, confirmations: 1, coin: { txid: plan.txid, vout: 0, value: 11_000 } });
    ledger.mine(2);
    expect((await adapter.readLock(terms, 'give')).confirmations).toBe(3);
    // An index that puts the inscription in the reserve, where a fee could eat it, is not good enough.
    location = { txid: plan.txid, vout: 0, offset: 10_500 };
    expect((await adapter.readLock(terms, 'give')).ok).toBe(false);

    // The taker collects. From then on the adapter reports the secret to anyone who asks.
    const redeem = buildRedeem({ htlc: h, coin: { txid: plan.txid, vout: 0, value: 11_000 }, key: taker, to: defaultAddress(taker.pub, 'bsty').address, feeRate: 2, secret, keep: 10_000 });
    ledger.broadcast(redeem.hex);
    const done = await adapter.readLock(terms, 'give');
    expect(done.state).toBe('redeemed');
    expect(done.secret).toEqual(secret);
  });
});
