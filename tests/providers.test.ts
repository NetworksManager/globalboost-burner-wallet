/**
 * The chain adapters against recorded-shape replies. The GlobalBoost shapes
 * follow ordpool-globalboost's backend/src/api/routes; the Bitcoin ones follow
 * the Esplora and ord JSON APIs. No network is used.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bitcoinProvider } from '../src/chain/bitcoin';
import { ordpoolProvider } from '../src/chain/ordpool';
import type { WatchAddress } from '../src/core/keys';

const TX = (c: string) => c.repeat(64);
const watch: WatchAddress[] = [
  { address: 'gb1ptaproot', type: 'tr' },
  { address: 'gb1qsegwit', type: 'wpkh' },
];

interface Call {
  url: string;
  method: string;
  body?: string;
  headers: Record<string, string>;
}

/** Replaces fetch with a table of path fragments to replies. */
function mockFetch(routes: [string | RegExp, unknown, number?][]) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body as string | undefined, headers: (init.headers ?? {}) as Record<string, string> });
    const hit = routes.find(([m]) => (typeof m === 'string' ? url.includes(m) : m.test(url)));
    if (!hit) return new Response(JSON.stringify({ error: 'No route for ' + url }), { status: 404 });
    const [, body, status = 200] = hit;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('GlobalBoost through Ordpool', () => {
  const p = ordpoolProvider('https://ordpool.example/');

  it('reads balances with unconfirmed movement', async () => {
    mockFetch([
      ['/api/v1/address/gb1ptaproot', { balance: 5_000, txCount: 3, utxoCount: 2, inscriptionCount: 1, mempool: { txCount: 1, received: 700, sent: 200 } }],
      ['/api/v1/address/gb1qsegwit', { balance: 0, txCount: 0, utxoCount: 0, inscriptionCount: 0, mempool: { txCount: 0, received: 0, sent: 0 } }],
    ]);
    const b = await p.getBalances(watch);
    expect(b[0]).toMatchObject({ address: 'gb1ptaproot', type: 'tr', confirmed: 5_000, pending: 500, txCount: 4, inscriptionCount: 1 });
    expect(b[1].confirmed).toBe(0);
  });

  it('marks coins that carry inscriptions or are immature as held', async () => {
    mockFetch([
      ['/utxo', { total: 3, utxos: [
        { txid: TX('a'), vout: 0, value: 10_000, height: 100, mature: true, inscriptions: [{ id: TX('a') + 'i0', number: 7, offset: 0, kind: 'image' }] },
        { txid: TX('b'), vout: 1, value: 90_000, height: 101, mature: true, inscriptions: [] },
        { txid: TX('c'), vout: 0, value: 5_000_000_000, height: 102, mature: false, inscriptions: [] },
      ] }],
    ]);
    const { utxos, status } = await p.getUtxos([watch[0]], new Set());
    expect(utxos.map((u) => u.hold)).toEqual(['inscription', undefined, 'immature']);
    expect(utxos[0].inscriptions[0]).toMatchObject({ id: TX('a') + 'i0', number: 7, offset: 0 });
    expect(status.ordinalsOk).toBe(true);
  });

  it('merges history across addresses, with mempool entries and data outputs', async () => {
    mockFetch([
      ['gb1ptaproot/txs', {
        mempool: [{ txid: TX('d'), received: 1_000, sent: 0, time: 1_700_000_500 }],
        txs: [{
          txid: TX('e'), blockHeight: 500, blockTime: 1_700_000_000, fee: 150, delta: -2_150,
          inputs: [{ value: 9_000, address: 'gb1ptaproot', type: 'witness_v1_taproot' }],
          outputs: [
            { value: 2_000, address: 'gb1pother', type: 'witness_v1_taproot' },
            { value: 0, address: null, type: 'nulldata' },
            { value: 6_850, address: 'gb1ptaproot', type: 'witness_v1_taproot' },
          ],
          inscriptionsCreated: [],
        }],
      }],
      ['gb1qsegwit/txs', { mempool: [{ txid: TX('d'), received: 250, sent: 0, time: 1_700_000_500 }], txs: [] }],
    ]);
    const h = await p.getHistory(watch);
    const pending = h.find((x) => x.txid === TX('d'))!;
    expect(pending).toMatchObject({ confirmed: false, delta: 1_250 });
    const sent = h.find((x) => x.txid === TX('e'))!;
    expect(sent).toMatchObject({ confirmed: true, delta: -2_150, fee: 150, others: ['gb1pother'], hasData: true, height: 500 });
  });

  it('reads fees and never goes below the minimum', async () => {
    mockFetch([['/fees/recommended', { fastestFee: 4, halfHourFee: 2, hourFee: 1, economyFee: 0, minimumFee: 1 }]]);
    expect(await p.getFees()).toEqual({ fast: 4, normal: 2, slow: 1, min: 1 });
  });

  it('broadcasts as JSON and returns the id, or the node\'s reason', async () => {
    const calls = mockFetch([['/api/v1/tx', { txid: TX('f') }]]);
    expect(await p.broadcast('0200abcd')).toBe(TX('f'));
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://ordpool.example/api/v1/tx' });
    expect(JSON.parse(calls[0].body!)).toEqual({ hex: '0200abcd' });
    mockFetch([['/api/v1/tx', { error: 'Node error: min relay fee not met' }, 502]]);
    await expect(p.broadcast('00')).rejects.toThrow(/min relay fee not met/);
  });

  it('lists inscriptions with titles and searches on the server', async () => {
    const calls = mockFetch([
      ['/inscriptions?address=gb1ptaproot', { total: 1, page: 0, limit: 200, inscriptions: [
        { id: TX('a') + 'i0', number: 7, contentType: 'image/png', kind: 'image', contentLength: 2048, genesisHeight: 450_100, genesisTime: 1_700_000_000, location: `${TX('a')}:0:0`, outputValue: 10_000, address: 'gb1ptaproot', title: 'Boost Runner' },
      ] }],
    ]);
    const list = await p.getInscriptions([watch[0]], 'navy ring');
    expect(list[0]).toMatchObject({ chain: 'bsty', number: 7, kind: 'image', title: 'Boost Runner', location: { txid: TX('a'), vout: 0, offset: 0 }, outputValue: 10_000 });
    expect(calls[0].url).toContain('q=navy%20ring');
  });

  it('reads an inscription with metadata, traits, charms and its transfers', async () => {
    mockFetch([
      ['/transfers', [
        { kind: 'genesis', txid: TX('a'), height: 450_100, time: 1_700_000_000, satpoint: `${TX('a')}:0:0`, address: 'gb1pminter', value: 10_000, lost: false },
        { kind: 'transfer', txid: TX('b'), height: 450_200, time: 1_700_100_000, satpoint: `${TX('b')}:0:0`, address: 'gb1ptaproot', value: 10_000, lost: false },
      ]],
      ['/inscription/', {
        id: TX('a') + 'i0', number: 7, contentType: 'image/png', contentLength: 2048, kind: 'image',
        genesis: { txid: TX('a'), height: 450_100, time: 1_700_000_000, fee: 1830, input: 0 },
        location: { txid: TX('b'), vout: 0, offset: 0, satpoint: `${TX('b')}:0:0` }, lost: false, address: 'gb1ptaproot', outputValue: 10_000,
        sat: 2_351_200_000_000, satInfo: { rarity: 'uncommon' }, ordNumber: -3, charms: [{ name: 'cursed', icon: 'x' }], metaprotocol: null,
        metadata: { name: 'Boost Runner', collection: 'Boost Runners', attributes: [{ trait_type: 'Ring', value: 'Navy' }] },
        title: 'Boost Runner', categories: ['Art'], locations: [], tags: ['runner'], parents: [], children: [{ id: TX('9') + 'i0', number: 9 }], delegate: null, transferCount: 1,
      }],
    ]);
    const d = await p.getInscription(TX('a') + 'i0');
    expect(d).toMatchObject({ title: 'Boost Runner', collection: 'Boost Runners', traits: [{ trait: 'Ring', value: 'Navy' }], charms: ['cursed'], rarity: 'uncommon', unitNumber: '2351200000000', ordNumber: -3, genesisFee: 1830, children: [TX('9') + 'i0'], categories: ['Art'], tags: ['runner'] });
    const t = (await p.getTransfers(TX('a') + 'i0'))!;
    expect(t.map((x) => x.kind)).toEqual(['genesis', 'transfer']);
    expect(p.contentUrl('x')).toBe('https://ordpool.example/content/x');
    expect(p.explorerTx('y')).toBe('https://ordpool.example/tx/y');
  });
});

describe('Bitcoin through Esplora and an ord server', () => {
  const p = bitcoinProvider('https://esplora.example/api/', 'https://ord.example');
  const w: WatchAddress[] = [{ address: 'bc1ptaproot', type: 'tr' }];

  it('reads balances', async () => {
    mockFetch([['/address/bc1ptaproot', { chain_stats: { funded_txo_sum: 9_000, spent_txo_sum: 2_000, tx_count: 4 }, mempool_stats: { funded_txo_sum: 500, spent_txo_sum: 0, tx_count: 1 } }]]);
    expect((await p.getBalances(w))[0]).toMatchObject({ confirmed: 7_000, pending: 500, txCount: 5 });
  });

  it('asks the ord server what each coin carries before calling it money', async () => {
    mockFetch([
      ['/address/bc1ptaproot/utxo', [
        { txid: TX('1'), vout: 0, value: 546, status: { confirmed: true, block_height: 800_000 } },
        { txid: TX('2'), vout: 0, value: 50_000, status: { confirmed: true, block_height: 800_001 } },
        { txid: TX('3'), vout: 1, value: 546, status: { confirmed: true, block_height: 800_002 } },
        { txid: TX('4'), vout: 0, value: 9_000, status: { confirmed: true, block_height: 800_003 } },
        { txid: TX('5'), vout: 0, value: 80_000, status: { confirmed: true, block_height: 800_003 } },
        { txid: TX('6'), vout: 0, value: 30_000, status: { confirmed: false } },
        { txid: TX('7'), vout: 2, value: 20_000, status: { confirmed: false } },
      ]],
      [`/output/${TX('1')}:0`, { indexed: true, inscriptions: [TX('1') + 'i0'], runes: {}, spent: false }],
      [`/output/${TX('2')}:0`, { indexed: true, inscriptions: [], runes: {}, spent: false }],
      [`/output/${TX('3')}:1`, { indexed: true, inscriptions: [], runes: { 'UNCOMMON•GOODS': { amount: 5 } }, spent: false }],
      [`/output/${TX('4')}:0`, { error: 'down' }, 500],
      [`/output/${TX('5')}:0`, { indexed: false, inscriptions: [], runes: {} }],
      [`/output/${TX('6')}:0`, { indexed: true, inscriptions: [], runes: {} }],
      [`/output/${TX('7')}:2`, { indexed: true, inscriptions: [], runes: {} }],
      ['/r/inscription/', { id: TX('1') + 'i0', number: 71, content_type: 'image/webp', content_length: 900, height: 799_000, timestamp: 1_700_000_000, fee: 3_000, satpoint: `${TX('1')}:0:0`, value: 546, address: 'bc1ptaproot', sat: 123 }],
    ]);
    const { utxos, status } = await p.getUtxos(w, new Set([TX('7')]));
    const hold = Object.fromEntries(utxos.map((u) => [u.txid[0], u.hold]));
    expect(hold).toEqual({
      '1': 'inscription', // carries an inscription
      '2': undefined, // checked and clean: money
      '3': 'runes', // carries runes
      '4': 'small', // could not be checked and small enough to be postage
      '5': 'unchecked', // could not be checked: an inscription can sit on a coin of any size
      '6': 'unconfirmed', // someone else's unconfirmed payment waits for a block
      '7': undefined, // our own unconfirmed change is spendable
    });
    expect(status.ordinalsOk).toBe(false);
    expect(utxos[0].inscriptions[0]).toMatchObject({ number: 71, offset: 0, kind: 'image' });
  });

  it('works out each transaction\'s effect on the burner', async () => {
    mockFetch([['/address/bc1ptaproot/txs', [
      { txid: TX('a'), fee: 400, status: { confirmed: true, block_height: 800_000, block_time: 1_700_000_000 },
        vin: [{ prevout: { scriptpubkey: '5120' + 'aa'.repeat(32), scriptpubkey_address: 'bc1ptaproot', value: 50_000 } }],
        vout: [{ scriptpubkey: '0014' + 'bb'.repeat(20), scriptpubkey_address: 'bc1qfriend', scriptpubkey_type: 'v0_p2wpkh', value: 20_000 }, { scriptpubkey: '6a0401020304', scriptpubkey_type: 'op_return', value: 0 }, { scriptpubkey: '5120' + 'aa'.repeat(32), scriptpubkey_address: 'bc1ptaproot', scriptpubkey_type: 'v1_p2tr', value: 29_600 }] },
      { txid: TX('b'), fee: 200, status: { confirmed: false },
        vin: [{ prevout: { scriptpubkey: '0014' + 'cc'.repeat(20), scriptpubkey_address: 'bc1qpayer', value: 9_000 } }],
        vout: [{ scriptpubkey: '5120' + 'aa'.repeat(32), scriptpubkey_address: 'bc1ptaproot', scriptpubkey_type: 'v1_p2tr', value: 8_800 }] },
    ]]]);
    const h = await p.getHistory(w);
    expect(h[0]).toMatchObject({ delta: -20_400, others: ['bc1qfriend'], hasData: true, confirmed: true, fee: 400 });
    expect(h[1]).toMatchObject({ delta: 8_800, others: ['bc1qpayer'], confirmed: false, time: null });
  });

  it('broadcasts raw hex as text', async () => {
    const calls = mockFetch([['/api/tx', TX('f')]]);
    expect(await p.broadcast('0200beef')).toBe(TX('f'));
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://esplora.example/api/tx', body: '0200beef' });
    expect(calls[0].headers['Content-Type']).toBe('text/plain');
  });

  it('lists inscriptions and decodes CBOR metadata into traits', async () => {
    const id = TX('9') + 'i0';
    // {"name": "Runner", "attributes": [{"trait_type": "Ring", "value": "Navy"}]}
    const cbor = 'a2646e616d656652756e6e65726a6174747269627574657381a26a74726169745f747970656452696e676576616c7565644e617679';
    mockFetch([
      ['/address/bc1ptaproot', { outputs: [`${TX('9')}:0`], inscriptions: [id], sat_balance: 546 }],
      [`/r/inscription/${id}`, { id, number: 5, content_type: 'text/plain;charset=utf-8', content_length: 12, height: 790_000, timestamp: 1_690_000_000, fee: 900, satpoint: `${TX('9')}:0:0`, value: 546, address: 'bc1ptaproot', sat: 99, charms: ['vindicated'] }],
      [`/r/metadata/${id}`, JSON.stringify(cbor)],
      [`/r/children/${id}`, { ids: [], more: false, page: 0 }],
    ]);
    const list = await p.getInscriptions(w);
    expect(list[0]).toMatchObject({ chain: 'btc', number: 5, kind: 'text', location: { txid: TX('9'), vout: 0, offset: 0 } });
    const d = await p.getInscription(id);
    expect(d).toMatchObject({ title: 'Runner', traits: [{ trait: 'Ring', value: 'Navy' }], charms: ['vindicated'], unitNumber: '99', genesisTxid: TX('9') });
    expect(await p.getTransfers(id)).toBeNull();
    expect(p.explorerTx('z')).toBe('https://esplora.example/tx/z');
    expect(p.contentUrl(id)).toBe(`https://ord.example/content/${id}`);
  });
});
