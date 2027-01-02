/**
 * Stand-ins for the public servers, answering from a ledger in memory. Each one
 * has the routes the real server has, in the shapes the real server uses (both
 * were read from the live servers in December 2026), and answers anything else
 * the way the real one does. A wallet that asks for a route that does not
 * exist fails here too, which a hand-made provider object would hide.
 */
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { CHAINS, type UtxoChainId } from '../../src/core/networks';
import { parseTx } from './script';
import type { UtxoChain } from './utxo-chain';

type Server = (path: string, init?: RequestInit) => unknown;
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(String(status));
  }
}
export const no = (status: number, body: unknown): never => {
  throw new Refused(status, body);
};

/** The internet, for a test: hosts, which of them are down, and everything that was asked. */
export class Net {
  down = new Set<string>();
  /** Hosts that do what they are asked, but whose answer gets lost on the way back. */
  mute = new Set<string>();
  log: string[] = [];
  constructor(private hosts: Record<string, Server | typeof fetch>) {}

  fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const host = Object.keys(this.hosts).find((h) => url.startsWith(h));
    this.log.push(`${init?.method ?? 'GET'} ${url}`);
    if (!host || this.down.has(host)) throw new TypeError('Failed to fetch');
    const server = this.hosts[host];
    let res: Response;
    if (server.length === 2 && (server as { rpc?: boolean }).rpc) res = await (server as typeof fetch)(url, init);
    else {
      try {
        const body = (server as Server)(decodeURIComponent(url.slice(host.length)), init);
        res = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        res = new Response(typeof e.body === 'string' ? e.body : JSON.stringify(e.body), { status: e.status });
      }
    }
    if (this.mute.has(host)) throw new TypeError('Failed to fetch');
    return res;
  };
}
/** Marks a JSON-RPC server (tests/helpers/evm-chain.ts) that already speaks fetch. */
export const rpcServer = (f: typeof fetch): typeof fetch => Object.assign((u: RequestInfo | URL, i?: RequestInit) => f(u, i), { rpc: true }) as typeof fetch;

/** What every explorer works out from the same ledger. */
function reader(chain: UtxoChain, id: UtxoChainId) {
  const net = CHAINS[id].net;
  const addressOf = (script: Uint8Array): string | null => {
    try {
      return btc.Address(net).encode(btc.OutScript.decode(script));
    } catch {
      return null;
    }
  };
  const scriptOf = (address: string): Uint8Array => {
    try {
      return btc.OutScript.encode(btc.Address(net).decode(address));
    } catch {
      return no(400, { error: 'Invalid address' });
    }
  };
  const tx = (txid: string) => {
    const t = parseTx(chain.getRawTx(txid));
    const inputs = t.inputs.map((i) => {
      if (/^0+$/.test(i.txid)) return { txid: i.txid, vout: i.vout, address: null, script: null, value: 0 };
      const o = parseTx(chain.getRawTx(i.txid)).outputs[i.vout];
      return { txid: i.txid, vout: i.vout, address: addressOf(o.script), script: o.script, value: Number(o.value) };
    });
    const outputs = t.outputs.map((o, n) => ({ n, address: addressOf(o.script), script: o.script, value: Number(o.value), spentBy: chain.outspend(txid, n) }));
    const height = chain.minedIn(txid);
    return { txid, inputs, outputs, height, fee: Math.max(0, inputs.reduce((n, i) => n + i.value, 0) - outputs.reduce((n, o) => n + o.value, 0)) };
  };
  const of = (address: string) => {
    const script = scriptOf(address);
    const want = hex.encode(script);
    const txs = chain.touching(script).map(tx);
    const flow = (t: ReturnType<typeof tx>) => ({
      in: t.outputs.reduce((n, o) => n + (hex.encode(o.script) === want ? o.value : 0), 0),
      out: t.inputs.reduce((n, i) => n + (i.script && hex.encode(i.script) === want ? i.value : 0), 0),
    });
    return { txs, flow, coins: chain.unspent().filter((u) => u.scriptHex === want) };
  };
  return { tx, of };
}

/** ordpool.globalboost.ai: backend/src/api/routes. `where` is its inscription index: id to "txid:vout:offset". */
export function ordpoolServer(chain: UtxoChain, where: Map<string, string> = new Map(), fees = { fastestFee: 1, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 }): Server {
  const { tx, of } = reader(chain, 'bsty');
  const time = () => chain.now;
  const carried = (key: string) => [...where].filter(([, at]) => at.startsWith(key + ':')).map(([id, at], n) => ({ id, number: n + 1, offset: Number(at.split(':')[2]), kind: 'image' }));
  const known = (txid: string) => (chain.knows(txid) ? tx(txid) : no(404, { error: 'Transaction not found' }));
  const card = (id: string) => {
    const [txid, vout, offset] = where.get(id)!.split(':');
    const o = tx(txid).outputs[Number(vout)];
    return { id, number: 1, contentType: 'image/webp', kind: 'image', contentLength: 900, genesisHeight: 1, genesisTime: 1, outputValue: o.value, address: o.address, title: null, at: { txid, vout: Number(vout), offset: Number(offset) } };
  };
  return (path, init) => {
    const [route, query] = path.split('?');
    const q = new URLSearchParams(query);
    let m: RegExpExecArray | null;
    if (init?.method === 'POST' && route === '/api/v1/tx') {
      try {
        return { txid: chain.broadcast((JSON.parse(String(init.body)) as { hex: string }).hex) };
      } catch (e) {
        return no(400, { error: (e as Error).message });
      }
    }
    if (route === '/api/v1/blocks/tip') return { height: chain.height, hash: 'ab'.repeat(32), time: time() };
    if (route === '/api/v1/fees/recommended') return fees;
    if ((m = /^\/api\/v1\/tx\/([0-9a-f]{64})$/.exec(route))) {
      const t = known(m[1]);
      return {
        txid: t.txid,
        status: t.height === null ? { confirmed: false, firstSeen: time() } : { confirmed: true, blockHeight: t.height, blockTime: time(), confirmations: chain.height - t.height + 1 },
        vin: t.inputs.map((i) => ({ txid: i.txid, vout: i.vout, prevout: i.script ? { address: i.address, scriptHex: hex.encode(i.script), value: i.value } : null })),
        vout: t.outputs.map((o) => ({ address: o.address, scriptHex: hex.encode(o.script), value: o.value, spent: o.spentBy ? { txid: o.spentBy, vin: 0, height: chain.minedIn(o.spentBy) } : null })),
      };
    }
    if ((m = /^\/api\/v1\/tx\/([0-9a-f]{64})\/hex$/.exec(route))) return known(m[1]) && chain.getRawTx(m[1]);
    if ((m = /^\/api\/v1\/address\/([^/]+)$/.exec(route))) {
      const a = of(m[1]);
      const waiting = a.txs.filter((t) => t.height === null).map(a.flow);
      const settled = a.txs.filter((t) => t.height !== null).map(a.flow);
      return { balance: settled.reduce((n, f) => n + f.in - f.out, 0), txCount: settled.length, utxoCount: a.coins.length, inscriptionCount: 0, mempool: { txCount: waiting.length, received: waiting.reduce((n, f) => n + f.in, 0), sent: waiting.reduce((n, f) => n + f.out, 0) } };
    }
    if ((m = /^\/api\/v1\/address\/([^/]+)\/utxo$/.exec(route))) {
      // Only what is in a block, newest first, at most 500 to a page.
      const all = of(m[1]).coins.filter((u) => u.height !== Infinity).sort((a, b) => b.height - a.height);
      const limit = Math.min(500, Number(q.get('limit') ?? 50));
      const page = Number(q.get('page') ?? 0);
      return { total: all.length, utxos: all.slice(page * limit, (page + 1) * limit).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value, height: u.height, mature: true, inscriptions: carried(`${u.txid}:${u.vout}`) })) };
    }
    if ((m = /^\/api\/v1\/address\/([^/]+)\/txs$/.exec(route))) {
      const a = of(m[1]);
      return {
        mempool: a.txs.filter((t) => t.height === null).map((t) => ({ txid: t.txid, received: a.flow(t).in, sent: a.flow(t).out, time: time() })),
        txs: a.txs.filter((t) => t.height !== null).slice(0, Number(q.get('limit') ?? 25)).map((t) => ({ txid: t.txid, blockHeight: t.height, blockTime: time(), fee: t.fee, inputs: t.inputs.map((i) => ({ value: i.value, address: i.address, type: 'x' })), outputs: t.outputs.map((o) => ({ value: o.value, address: o.address, type: 'x' })), inscriptionsCreated: [], delta: a.flow(t).in - a.flow(t).out })),
      };
    }
    if (route === '/api/v1/inscriptions') {
      const list = [...where.keys()].map(card).filter((c) => c.address === q.get('address'));
      return { total: list.length, inscriptions: list.map(({ at, ...c }) => ({ ...c, location: `${at.txid}:${at.vout}:${at.offset}` })) };
    }
    if ((m = /^\/api\/v1\/inscription\/([0-9a-f]{64}i\d+)$/.exec(route))) {
      if (!where.has(m[1])) return no(404, { error: 'Inscription not found' });
      const { at, ...c } = card(m[1]);
      return { ...c, genesis: { txid: m[1].slice(0, 64), height: 1, time: 1, fee: 1 }, location: at, sat: null, satInfo: null, ordNumber: null, charms: [], metaprotocol: null, metadata: null, categories: [], locations: [], tags: [], parents: [], children: [], delegate: null, transferCount: 0 };
    }
    return no(404, { error: `No such route: ${route}` });
  };
}

/** litecoinspace.org and mempool.space. The host ends in /api. */
export function esploraServer(chain: UtxoChain, id: UtxoChainId, fees = { fastestFee: 2, halfHourFee: 1, economyFee: 1, minimumFee: 1 }): Server {
  const { tx, of } = reader(chain, id);
  const status = (height: number | null) => (height === null || height === Infinity ? { confirmed: false } : { confirmed: true, block_height: height, block_time: chain.now });
  const known = (txid: string) => (chain.knows(txid) ? tx(txid) : no(404, 'Transaction not found'));
  const shape = (t: ReturnType<typeof tx>) => ({
    txid: t.txid, fee: t.fee, status: status(t.height),
    vin: t.inputs.map((i) => ({ txid: i.txid, vout: i.vout, prevout: i.script ? { scriptpubkey: hex.encode(i.script), scriptpubkey_address: i.address, value: i.value } : null })),
    vout: t.outputs.map((o) => ({ scriptpubkey: hex.encode(o.script), scriptpubkey_address: o.address, scriptpubkey_type: 'x', value: o.value })),
  });
  return (path, init) => {
    let m: RegExpExecArray | null;
    if (init?.method === 'POST' && path === '/tx') {
      try {
        return chain.broadcast(String(init.body));
      } catch (e) {
        return no(400, `sendrawtransaction RPC error: {"code":-26,"message":"${(e as Error).message}"}`);
      }
    }
    if (path === '/blocks/tip/height') return String(chain.height);
    if (path === '/v1/fees/recommended') return fees;
    if (path === '/fee-estimates') return { 1: fees.fastestFee, 6: fees.halfHourFee, 144: fees.economyFee };
    if ((m = /^\/address\/([^/]+)$/.exec(path))) {
      const a = of(m[1]);
      const stats = (list: ReturnType<typeof tx>[]) => ({ funded_txo_sum: list.reduce((n, t) => n + a.flow(t).in, 0), spent_txo_sum: list.reduce((n, t) => n + a.flow(t).out, 0), tx_count: list.length });
      return { chain_stats: stats(a.txs.filter((t) => t.height !== null)), mempool_stats: stats(a.txs.filter((t) => t.height === null)) };
    }
    if ((m = /^\/address\/([^/]+)\/utxo$/.exec(path))) return of(m[1]).coins.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value, status: status(u.height) }));
    // Newest first: up to 50 that wait, then 25 from blocks.
    if ((m = /^\/address\/([^/]+)\/txs$/.exec(path))) {
      const { txs } = of(m[1]);
      return [...txs.filter((t) => t.height === null).slice(0, 50), ...txs.filter((t) => t.height !== null).slice(0, 25)].map(shape);
    }
    if ((m = /^\/tx\/([0-9a-f]{64})$/.exec(path))) return shape(known(m[1]));
    if ((m = /^\/tx\/([0-9a-f]{64})\/hex$/.exec(path))) return known(m[1]) && chain.getRawTx(m[1]);
    if ((m = /^\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(path))) {
      const by = known(m[1]).outputs[Number(m[2])]?.spentBy;
      return by ? { spent: true, txid: by, vin: 0, status: status(chain.minedIn(by)) } : { spent: false };
    }
    return no(404, 'Not Found');
  };
}

/** A Blockbook server. The host has no /api at the end. */
export function blockbookServer(chain: UtxoChain, id: UtxoChainId): Server {
  const { tx, of } = reader(chain, id);
  const coin = (units: number) => (units / 1e8).toFixed(8);
  const known = (txid: string) => (chain.knows(txid) ? tx(txid) : no(400, { error: `Transaction '${txid}' not found` }));
  const depth = (height: number | null) => (height === null || height === Infinity ? 0 : chain.height - height + 1);
  const shape = (t: ReturnType<typeof tx>, spending = false) => ({
    txid: t.txid, hex: chain.getRawTx(t.txid), blockHeight: t.height ?? -1, confirmations: depth(t.height), blockTime: chain.now, fees: String(t.fee), value: '0', valueIn: '0',
    // An index of zero is left out, as Go's omitempty does.
    vin: t.inputs.map((i) => ({ txid: i.txid, ...(i.vout ? { vout: i.vout } : {}), addresses: i.address ? [i.address] : [], isAddress: !!i.address, value: String(i.value) })),
    // Spends are only known once they are in a block, and which transaction it was only when asked with ?spending=true.
    vout: t.outputs.map((o) => ({ n: o.n, value: String(o.value), hex: hex.encode(o.script), addresses: o.address ? [o.address] : [], ...(o.spentBy && chain.minedIn(o.spentBy) !== null ? { spent: true, ...(spending ? { spentTxId: o.spentBy, spentHeight: chain.minedIn(o.spentBy) } : {}) } : {}) })),
  });
  return (path, init) => {
    const [route, query] = path.split('?');
    const q = new URLSearchParams(query);
    let m: RegExpExecArray | null;
    if (route === '/api/v2/sendtx/') {
      try {
        return { result: chain.broadcast(String(init?.body)) };
      } catch (e) {
        return no(400, { error: { message: `-26: ${(e as Error).message}` } });
      }
    }
    if (route === '/api/v2') return { blockbook: { bestHeight: chain.height }, backend: { blocks: chain.height } };
    if ((m = /^\/api\/v2\/estimatefee\/(\d+)$/.exec(route))) return Number(m[1]) > 25 ? no(500, { error: 'Internal server error' }) : { result: '0.01005282' };
    if ((m = /^\/api\/v2\/tx\/([0-9a-f]{64})$/.exec(route))) return shape(known(m[1]), q.get('spending') === 'true');
    if ((m = /^\/api\/v2\/utxo\/([^/]+)$/.exec(route))) return of(m[1]).coins.map((u) => ({ txid: u.txid, vout: u.vout, value: String(u.value), confirmations: depth(u.height), ...(u.height === Infinity ? {} : { height: u.height }) }));
    if ((m = /^\/api\/v2\/address\/([^/]+)$/.exec(route))) {
      const a = of(m[1]);
      const sum = (list: ReturnType<typeof tx>[]) => list.reduce((n, t) => n + a.flow(t).in - a.flow(t).out, 0);
      const page = a.txs.slice(0, Number(q.get('pageSize') ?? 1000));
      return { address: m[1], balance: String(sum(a.txs.filter((t) => t.height !== null))), unconfirmedBalance: String(sum(a.txs.filter((t) => t.height === null))), txs: a.txs.length, unconfirmedTxs: 0, ...(q.get('details') === 'txs' ? { transactions: page.map((t) => shape(t)) } : {}), feeUnit: coin(0) };
    }
    return no(404, 'Not Found');
  };
}
