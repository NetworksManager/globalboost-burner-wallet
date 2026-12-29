/**
 * Demo provider: made-up balances, history and inscriptions, with no network.
 * Used by the hosted preview, by `npm run dev:demo`, and by the "Demo data"
 * switch in Settings. Signing is real (the same code path as live), but
 * "broadcast" only updates this in-memory state. Nothing here is on a chain.
 */
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { decodeCbor } from '../core/cbor';
import { b64 } from '../core/crypto';
import { descriptionOf, kindOf, titleOf, traitsOf } from '../core/inscriptions';
import type { WatchAddress } from '../core/keys';
import { readEnvelopes, scriptOfWitness } from '../core/mint/envelope';
import { CHAINS, type ChainId } from '../core/networks';
import type { Utxo } from '../core/tx';
import type { ChainProvider, HistoryItem, InscriptionCard, InscriptionDetail } from './types';

interface DemoInscription {
  id: string;
  /** Null: made in the demo, and not in a block yet. The index does not list it until it is. */
  number: number | null;
  contentType: string;
  /** Text, or the bytes of anything else. */
  body: string | Uint8Array;
  title: string | null;
  metadata: Record<string, unknown> | null;
  genesisHeight: number;
  genesisTime: number;
  /** Made by this burner, with these parents. */
  made?: { fee: number; parents: string[]; metaprotocol: string | null };
}

interface DemoState {
  utxos: Utxo[];
  history: HistoryItem[];
  inscriptions: Map<string, DemoInscription>;
}

const enc = new TextEncoder();
const fakeTxid = (seed: string) => hex.encode(sha256(enc.encode('gbb-demo:' + seed)));
const now = () => Math.floor(Date.now() / 1000);

/** A plausible address of someone else, on the right chain. */
function otherAddress(chain: ChainId, seed: string): string {
  const pub = secp256k1.getPublicKey(sha256(enc.encode('gbb-demo-key:' + seed)), true);
  return btc.p2tr(pub.slice(1), undefined, CHAINS[chain].net).address!;
}

/* ---------------- generated artwork (original, abstract) ---------------- */

function runnerSvg(n: number, ring: string, core: string, bg: string, spokes: number): string {
  const lines = Array.from({ length: spokes }, (_, i) => {
    const a = (i / spokes) * Math.PI * 2 + n;
    const x1 = 200 + Math.cos(a) * 70;
    const y1 = 200 + Math.sin(a) * 70;
    const x2 = 200 + Math.cos(a) * 150;
    const y2 = 200 + Math.sin(a) * 150;
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${ring}" stroke-width="${3 + (i % 3) * 2}" stroke-linecap="round" opacity="${0.35 + (i % 4) * 0.15}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><radialGradient id="g" cx="50%" cy="42%"><stop offset="0" stop-color="${core}"/><stop offset="1" stop-color="${bg}"/></radialGradient></defs><rect width="400" height="400" fill="${bg}"/><circle cx="200" cy="200" r="180" fill="url(#g)" opacity=".55"/>${lines}<circle cx="200" cy="200" r="150" fill="none" stroke="${ring}" stroke-width="14"/><circle cx="200" cy="200" r="62" fill="${core}"/><path d="M${150 + n * 3} 320 L${250 - n * 2} 320" stroke="${ring}" stroke-width="6" stroke-linecap="round"/><text x="200" y="372" font-family="monospace" font-size="20" fill="${ring}" text-anchor="middle" opacity=".8">RUNNER ${String(n).padStart(2, '0')}</text></svg>`;
}

function dotSvg(n: number): string {
  const dots = Array.from({ length: 25 }, (_, i) => {
    const on = (i * 7 + n * 3) % 5 !== 0;
    return `<circle cx="${60 + (i % 5) * 70}" cy="${60 + Math.floor(i / 5) * 70}" r="${on ? 24 : 9}" fill="${on ? '#f7931a' : '#3a2a12'}"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#17110a"/>${dots}</svg>`;
}

const RUNNERS: [number, string, string, string, number, Record<string, string>][] = [
  [7, '#3d7bff', '#ff3348', '#0a0c24', 18, { Ring: 'Boost Blue', Core: 'Ember', Finish: 'Brushed', Spokes: '18' }],
  [21, '#d9e2f5', '#3fe5ff', '#11143a', 12, { Ring: 'Chrome', Core: 'Arc', Finish: 'Mirror', Spokes: '12' }],
  [42, '#ffb547', '#ff3348', '#1a0d16', 24, { Ring: 'Amber', Core: 'Ember', Finish: 'Forged', Spokes: '24' }],
  [58, '#ff3348', '#f5f8ff', '#0a0c24', 9, { Ring: 'Ember', Core: 'White Hot', Finish: 'Brushed', Spokes: '9' }],
];

function seedInscriptions(chain: ChainId): DemoInscription[] {
  const t = now();
  if (chain === 'bsty') {
    const runners = RUNNERS.map(([n, ring, core, bg, spokes, traits], i): DemoInscription => ({
      id: fakeTxid(`bsty-runner-${n}`) + 'i0',
      number: 4180 + i * 37,
      contentType: 'image/svg+xml',
      body: runnerSvg(n, ring, core, bg, spokes),
      title: `Boost Runner #${String(n).padStart(2, '0')}`,
      metadata: {
        name: `Boost Runner #${String(n).padStart(2, '0')}`,
        collection: 'Boost Runners',
        description: 'One of the Boost Runners, generated for the GlobalBoost Burner demo.',
        attributes: Object.entries(traits).map(([trait_type, value]) => ({ trait_type, value })),
      },
      genesisHeight: 861_200 + i * 310,
      genesisTime: t - (40 - i * 9) * 86400,
    }));
    return [
      ...runners,
      {
        id: fakeTxid('bsty-text-1') + 'i0',
        number: 3977,
        contentType: 'text/plain;charset=utf-8',
        body: 'Ownership. Liberty. Privacy.',
        title: 'Three words',
        metadata: { title: 'Three words', tags: ['motto'] },
        genesisHeight: 859_914,
        genesisTime: t - 61 * 86400,
      },
      {
        id: fakeTxid('bsty-json-1') + 'i0',
        number: 4302,
        contentType: 'application/json',
        body: JSON.stringify({ event: 'Blockchain Week', pass: 'General', seat: 'Open floor' }, null, 2),
        title: 'Event pass',
        metadata: { title: 'Event pass', attributes: [{ trait_type: 'Tier', value: 'General' }, { trait_type: 'Year', value: '2027' }] },
        genesisHeight: 862_640,
        genesisTime: t - 3 * 86400,
      },
    ];
  }
  return [
    { id: fakeTxid('btc-dot-3') + 'i0', number: 71_204_933, contentType: 'image/svg+xml', body: dotSvg(3), title: null, metadata: { name: 'Orange Grid 3', attributes: [{ trait_type: 'Grid', value: '5 x 5' }] }, genesisHeight: 871_002, genesisTime: t - 120 * 86400 },
    { id: fakeTxid('btc-text-1') + 'i0', number: 70_118_260, contentType: 'text/plain;charset=utf-8', body: 'gm from a burner', title: null, metadata: null, genesisHeight: 868_440, genesisTime: t - 200 * 86400 },
  ];
}

function seed(chain: ChainId, watch: WatchAddress[]): DemoState {
  const tr = watch.find((w) => w.type === 'tr')!;
  const t = now();
  const inscriptions = new Map(seedInscriptions(chain).map((i) => [i.id, i]));
  const coin = (seedName: string, value: number, extra: Partial<Utxo> = {}): Utxo => ({
    txid: fakeTxid(`${chain}-${seedName}`), vout: 0, value, address: tr.address, type: 'tr', confirmed: true, height: 860_000, inscriptions: [], ...extra,
  });
  const inscribed = [...inscriptions.values()].map((i) =>
    coin('insc-' + i.id, chain === 'bsty' ? 10_000 : 546, { txid: i.id.slice(0, 64), inscriptions: [{ id: i.id, number: i.number, offset: 0, kind: kindOf(i.contentType) }], hold: 'inscription' }),
  );
  const item = (seedName: string, delta: number, ago: number, extra: Partial<HistoryItem> = {}): HistoryItem => ({
    chain, txid: fakeTxid(`${chain}-${seedName}`), time: t - ago, height: 860_000, confirmed: true, delta, fee: delta < 0 ? (chain === 'bsty' ? 154 : 420) : null,
    others: [otherAddress(chain, seedName)], inscriptions: [], hasData: false, ...extra,
  });
  const ids = [...inscriptions.values()];
  if (chain === 'bsty') {
    return {
      inscriptions,
      utxos: [coin('a', 742_50000000), coin('b', 310_00000000), coin('c', 96_25000000), ...inscribed],
      history: [
        item('a', 742_50000000, 2 * 3600),
        item('tip1', -5_00000154, 5 * 3600),
        item('tip2', -10_00000154, 9 * 3600),
        item('insc-' + ids[3].id, 10_000, 26 * 3600, { txid: ids[3].id.slice(0, 64), inscriptions: [{ id: ids[3].id, number: ids[3].number, kind: 'svg' }] }),
        item('b', 310_00000000, 3 * 86400),
        item('game', -25_00000154, 4 * 86400),
        item('c', 96_25000000, 6 * 86400),
        item('insc-' + ids[0].id, 10_000, 12 * 86400, { txid: ids[0].id.slice(0, 64), inscriptions: [{ id: ids[0].id, number: ids[0].number, kind: 'svg' }] }),
      ],
    };
  }
  return {
    inscriptions,
    utxos: [coin('a', 142_000), coin('b', 43_500), ...inscribed],
    history: [
      item('a', 142_000, 7 * 3600),
      item('b', 43_500, 2 * 86400),
      item('out1', -21_420, 5 * 86400),
      item('insc-' + ids[0].id, 546, 20 * 86400, { txid: ids[0].id.slice(0, 64), inscriptions: [{ id: ids[0].id, number: ids[0].number, kind: 'svg' }] }),
    ],
  };
}

/** How long the made-up network takes to confirm. */
export const DEMO_BLOCK_MS = 25_000;

const states = new Map<string, DemoState>();
/** What was broadcast in the demo, and which transaction spent which coin. */
const sent = new Map<string, { at: number; outputs: { address: string | null; scriptHex: string; value: number }[] }>();
const spends = new Map<string, string>();
/** Number of the next inscription somebody makes in the demo. */
let nextNumber = 4303;
/** Chains whose showcase data has been handed to a burner already. */
const seeded = new Set<ChainId>();
const wait = (ms = 220) => new Promise((r) => setTimeout(r, ms + Math.random() * 180));

export function demoProvider(chain: ChainId): ChainProvider {
  /** Fresh burners made in demo mode start empty except the very first, so the demo shows both states. */
  const state = (watch: WatchAddress[]): DemoState => {
    const key = chain + ':' + watch[0].address;
    let s = states.get(key);
    if (!s) {
      s = seeded.has(chain) ? { utxos: [], history: [], inscriptions: new Map() } : seed(chain, watch);
      seeded.add(chain);
      states.set(key, s);
    }
    return s;
  };
  const findInscription = (id: string): { s: DemoState; i: DemoInscription } | null => {
    for (const [k, s] of states) if (k.startsWith(chain + ':') && s.inscriptions.has(id)) return { s, i: s.inscriptions.get(id)! };
    return null;
  };
  const toCard = (s: DemoState, i: DemoInscription): InscriptionCard => {
    const u = s.utxos.find((x) => x.inscriptions.some((y) => y.id === i.id));
    return {
      chain, id: i.id, number: i.number, contentType: i.contentType, kind: kindOf(i.contentType), contentLength: i.body.length,
      genesisHeight: i.genesisHeight, genesisTime: i.genesisTime,
      location: u ? { txid: u.txid, vout: u.vout, offset: 0 } : null, outputValue: u?.value ?? null, address: u?.address ?? null, title: i.title,
    };
  };

  return {
    chain,
    async getBalances(watch) {
      await wait();
      const s = state(watch);
      return watch.map((w) => {
        const mine = s.utxos.filter((u) => u.address === w.address);
        return {
          address: w.address, type: w.type,
          confirmed: mine.filter((u) => u.confirmed).reduce((n, u) => n + u.value, 0),
          pending: mine.filter((u) => !u.confirmed).reduce((n, u) => n + u.value, 0),
          txCount: w.type === 'tr' ? s.history.length : 0,
          inscriptionCount: w.type === 'tr' ? s.inscriptions.size : 0,
        };
      });
    },
    async getUtxos(watch) {
      await wait();
      return { utxos: state(watch).utxos.map((u) => ({ ...u, inscriptions: u.inscriptions.map((i) => ({ ...i })) })), status: { ordinalsOk: true } };
    },
    async getHistory(watch) {
      await wait();
      return state(watch).history.map((h) => ({ ...h }));
    },
    async getFees() {
      await wait(80);
      return chain === 'bsty' ? { fast: 2, normal: 1, slow: 1, min: 1 } : { fast: 9, normal: 5, slow: 2, min: 1 };
    },
    async getRawTx() {
      throw new Error('Demo data has no raw transactions.');
    },
    async getTipHeight() {
      return 862_700;
    },
    async getTx(txid) {
      const t = sent.get(txid);
      return { txid, confirmed: t ? Date.now() - t.at >= DEMO_BLOCK_MS : true, time: t ? Math.floor(t.at / 1000) : now(), inputs: [], outputs: t?.outputs ?? [] };
    },
    // Demo locks live in demo-multi.ts, not on the demo chain.
    getUnspent: async () => [],
    getOutspend: async (txid, vout) => spends.get(`${txid}:${vout}`) ?? null,

    /** Applies a signed transaction to the demo state: debits whoever's coins it spends and credits every address it pays. */
    async broadcast(rawHex) {
      await wait(500);
      const tx = btc.Transaction.fromRaw(hex.decode(rawHex), { allowUnknownOutputs: true });
      const net = CHAINS[chain].net;
      const prefix = chain + ':';
      // Take the coins out of whichever wallets held them. Several people can share one transaction (a pool, a purchase).
      const spentBy = new Map<DemoState, Utxo[]>();
      const inputs: { value: number; inscriptions: Utxo['inscriptions'] }[] = [];
      for (let i = 0; i < tx.inputsLength; i++) {
        const inp = tx.getInput(i);
        const id = hex.encode(inp.txid!);
        for (const [key, s] of states) {
          if (!key.startsWith(prefix)) continue;
          const at = s.utxos.findIndex((u) => u.txid === id && u.vout === inp.index);
          if (at < 0) continue;
          const [coin] = s.utxos.splice(at, 1);
          spends.set(`${id}:${inp.index}`, tx.id);
          spentBy.set(s, [...(spentBy.get(s) ?? []), coin]);
          inputs.push({ value: coin.value, inscriptions: coin.inscriptions });
        }
      }
      if (spentBy.size === 0) return tx.id;

      // First in, first out: find the output each inscribed unit lands in, and where in it.
      const outputs = Array.from({ length: tx.outputsLength }, (_, o) => {
        let address: string | null = null;
        try {
          address = tx.getOutputAddress(o, net) ?? null;
        } catch {
          /* a data output has no address */
        }
        return { address, value: Number(tx.getOutput(o).amount ?? 0n), inscriptions: [] as Utxo['inscriptions'] };
      });
      sent.set(tx.id, { at: Date.now(), outputs: outputs.map((o) => ({ address: o.address, scriptHex: '', value: o.value })) });
      let before = 0;
      for (const i of inputs) {
        for (const insc of i.inscriptions) {
          let pos = before + (insc.offset ?? 0);
          const to = outputs.find((o) => (pos < o.value ? true : ((pos -= o.value), false)));
          to?.inscriptions.push({ ...insc, offset: pos });
        }
        before += i.value;
      }
      // New ones: what the first transaction of a mint set aside, opened by the second. Read like an explorer reads it.
      const made = new Map<string, DemoInscription>();
      const fee = inputs.reduce((n, i) => n + i.value, 0) - outputs.reduce((n, o) => n + o.value, 0);
      let start = 0;
      for (let i = 0; i < tx.inputsLength && chain === 'bsty'; i++) {
        const script = scriptOfWitness(tx.getInput(i).finalScriptWitness);
        for (const e of script ? readEnvelopes(script) : []) {
          const id = `${tx.id}i${made.size}`;
          const metadata = e.metadata ? (decodeCbor(e.metadata) as Record<string, unknown>) : null;
          const contentType = e.contentType ?? 'application/octet-stream';
          const kind = kindOf(contentType);
          const body = e.body ?? new Uint8Array();
          made.set(id, { id, number: null, contentType, body: kind === 'text' || kind === 'json' || kind === 'html' || kind === 'svg' ? new TextDecoder().decode(body) : body, title: titleOf(metadata), metadata, genesisHeight: 862_700, genesisTime: now(), made: { fee, parents: e.parents ?? [], metaprotocol: e.metaprotocol ?? null } });
          let pos = start;
          outputs.find((o) => (pos < o.value ? true : ((pos -= o.value), false)))?.inscriptions.push({ id, offset: pos, kind });
        }
        start += inputs[i]?.value ?? 0;
      }

      const objects = new Map([...[...spentBy.keys()].flatMap((s) => [...s.inscriptions]), ...made]);
      const received = new Map<DemoState, { value: number; inscriptions: Utxo['inscriptions'] }>();
      outputs.forEach((o, vout) => {
        if (!o.address) return;
        // Pays another demo wallet, or one nobody has opened yet: it finds the coins when somebody does.
        const to = states.get(prefix + o.address) ?? { utxos: [], history: [], inscriptions: new Map<string, DemoInscription>() };
        states.set(prefix + o.address, to);
        to.utxos.push({ txid: tx.id, vout, value: o.value, address: o.address, type: 'tr', confirmed: false, height: null, inscriptions: o.inscriptions, hold: o.inscriptions.length ? 'inscription' : undefined });
        for (const i of o.inscriptions) {
          const object = objects.get(i.id);
          for (const s of spentBy.keys()) if (s !== to) s.inscriptions.delete(i.id);
          if (object) to.inscriptions.set(i.id, object);
        }
        const r = received.get(to) ?? { value: 0, inscriptions: [] };
        received.set(to, { value: r.value + o.value, inscriptions: [...r.inscriptions, ...o.inscriptions] });
      });

      const payers = [...spentBy.values()].flat().map((u) => u.address);
      for (const s of new Set([...spentBy.keys(), ...received.keys()])) {
        const spent = spentBy.get(s) ?? [];
        const got = received.get(s) ?? { value: 0, inscriptions: [] };
        const mine = new Set([...spent.map((u) => u.address), ...s.utxos.map((u) => u.address)]);
        const others = spent.length ? outputs.flatMap((o) => (o.address && !mine.has(o.address) ? [o.address] : [])) : payers.slice(0, 1);
        // What came or went, not what only changed places at home.
        const left = spent.flatMap((u) => u.inscriptions).filter((i) => !got.inscriptions.some((g) => g.id === i.id));
        const came = got.inscriptions.filter((i) => !spent.some((u) => u.inscriptions.some((x) => x.id === i.id)));
        s.history.unshift({
          chain, txid: tx.id, time: now(), height: null, confirmed: false, delta: got.value - spent.reduce((n, u) => n + u.value, 0), fee: spent.length ? fee : null,
          others: [...new Set(others)].slice(0, 4), inscriptions: [...left, ...came].map((i) => ({ id: i.id, number: i.number, kind: i.kind })), hasData: false,
        });
        setTimeout(() => {
          for (const u of s.utxos) if (u.txid === tx.id) { u.confirmed = true; u.height = 862_700; }
          const h = s.history.find((x) => x.txid === tx.id);
          if (h) { h.confirmed = true; h.height = 862_700; }
        }, DEMO_BLOCK_MS);
      }
      if (made.size) setTimeout(() => { for (const i of made.values()) i.number = nextNumber++; }, DEMO_BLOCK_MS);
      return tx.id;
    },

    async getInscriptions(watch, search) {
      await wait();
      const s = state(watch);
      const q = search?.trim().toLowerCase();
      return [...s.inscriptions.values()]
        .filter((i) => i.number !== null)
        .filter((i) => !q || JSON.stringify([i.title, i.metadata, i.contentType]).toLowerCase().includes(q))
        .map((i) => toCard(s, i))
        .sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
    },
    async getInscription(id): Promise<InscriptionDetail> {
      await wait();
      const hit = findInscription(id);
      if (!hit || hit.i.number === null) throw new Error('Inscription not found.');
      const { s, i } = hit;
      const m = i.metadata;
      return {
        ...toCard(s, i),
        genesisTxid: id.slice(0, 64), genesisFee: i.made?.fee ?? (chain === 'bsty' ? 1830 : 4210), metadata: m, traits: traitsOf(m),
        description: descriptionOf(m), collection: (m?.collection as string) ?? null,
        categories: chain === 'bsty' && m?.collection ? ['Art'] : [], tags: (m?.tags as string[]) ?? [], places: [],
        metaprotocol: i.made?.metaprotocol ?? null, charms: [], unitNumber: String(1_203_400_000_000 + (i.number ?? 0) * 977), rarity: 'common',
        transferCount: i.made ? 0 : 2, parents: i.made?.parents ?? [], children: [], delegate: null, ordNumber: null,
      };
    },
    async getTransfers(id) {
      await wait();
      if (chain !== 'bsty') return null;
      const hit = findInscription(id);
      if (!hit) return [];
      const u = hit.s.utxos.find((x) => x.inscriptions.some((y) => y.id === id));
      if (hit.i.made) return hit.i.number === null ? [] : [{ kind: 'genesis', txid: id.slice(0, 64), height: hit.i.genesisHeight, time: hit.i.genesisTime, address: u?.address ?? null, value: 10_000 }];
      return [
        { kind: 'genesis', txid: id.slice(0, 64), height: hit.i.genesisHeight, time: hit.i.genesisTime, address: otherAddress(chain, 'minter-' + id), value: 10_000 },
        { kind: 'transfer', txid: u?.txid ?? fakeTxid('t-' + id), height: hit.i.genesisHeight + 420, time: hit.i.genesisTime + 3 * 86400, address: u?.address ?? null, value: u?.value ?? 10_000 },
      ];
    },
    contentUrl(id) {
      const hit = findInscription(id);
      if (!hit) return 'data:text/plain,missing';
      const type = hit.i.contentType.split(';')[0];
      return typeof hit.i.body === 'string' ? `data:${type};charset=utf-8,${encodeURIComponent(hit.i.body)}` : `data:${type};base64,${b64.enc(hit.i.body)}`;
    },
    explorerTx: (txid) => `#demo-tx-${txid}`,
    explorerAddress: (a) => `#demo-address-${a}`,
    explorerInscription: (id) => `#demo-inscription-${id}`,
  };
}

/** Demo only: drops made-up coins into a burner so sending can be tried. */
export function demoFaucet(chain: ChainId, address: string, value: number): void {
  for (const [key, s] of states) {
    if (key !== chain + ':' + address) continue;
    const txid = fakeTxid('faucet-' + Date.now() + Math.random());
    s.utxos.push({ txid, vout: 0, value, address, type: 'tr', confirmed: true, height: 862_700, inscriptions: [] });
    s.history.unshift({ chain, txid, time: now(), height: 862_700, confirmed: true, delta: value, fee: null, others: [otherAddress(chain, 'faucet')], inscriptions: [], hasData: false });
  }
}

/** Demo only: gives somebody else's address a coin, so the people of the demo can pay with real signatures. */
export function demoGrant(chain: ChainId, address: string, value: number): Utxo {
  const key = chain + ':' + address;
  const s = states.get(key) ?? { utxos: [], history: [], inscriptions: new Map<string, DemoInscription>() };
  states.set(key, s);
  const coin: Utxo = { txid: fakeTxid(`grant-${address}-${value}-${s.utxos.length}-${Math.random()}`), vout: 0, value, address, type: 'tr', confirmed: true, height: 862_600, inscriptions: [] };
  s.utxos.push(coin);
  return coin;
}

/** Demo only: the made-up sellers of the demo market, each with one piece of artwork on a coin of their own. */
export const DEMO_ART: [number, string, string, string, number, Record<string, string>][] = [
  [3, '#4be3a0', '#f5f8ff', '#07201a', 15, { Ring: 'Mint', Core: 'White Hot', Finish: 'Brushed', Spokes: '15' }],
  [11, '#ffb547', '#3d7bff', '#120d24', 20, { Ring: 'Amber', Core: 'Boost Blue', Finish: 'Mirror', Spokes: '20' }],
  [33, '#d97bff', '#ff3348', '#1a0b26', 11, { Ring: 'Violet', Core: 'Ember', Finish: 'Forged', Spokes: '11' }],
  [64, '#3fe5ff', '#4be3a0', '#06182a', 32, { Ring: 'Arc', Core: 'Mint', Finish: 'Mirror', Spokes: '32' }],
  [77, '#ff3348', '#ffb547', '#200a0c', 7, { Ring: 'Ember', Core: 'Amber', Finish: 'Forged', Spokes: '7' }],
  [90, '#d9e2f5', '#3d7bff', '#0a0c24', 28, { Ring: 'Chrome', Core: 'Boost Blue', Finish: 'Brushed', Spokes: '28' }],
];

export function demoMint(address: string, n: number): { coin: Utxo; card: InscriptionCard } {
  const [, ring, core, bg, spokes, traits] = DEMO_ART.find((a) => a[0] === n)!;
  const t = now();
  const title = `Boost Runner #${String(n).padStart(2, '0')}`;
  const i: DemoInscription = {
    id: fakeTxid(`bsty-runner-${n}`) + 'i0', number: 4100 + n * 3, contentType: 'image/svg+xml', body: runnerSvg(n, ring, core, bg, spokes), title,
    metadata: { name: title, collection: 'Boost Runners', description: 'One of the Boost Runners, generated for the GlobalBoost Burner demo.', attributes: Object.entries(traits).map(([trait_type, value]) => ({ trait_type, value })) },
    genesisHeight: 860_400 + n * 9, genesisTime: t - (90 - n / 2) * 86400,
  };
  const coin: Utxo = { txid: i.id.slice(0, 64), vout: 0, value: 10_000, address, type: 'tr', confirmed: true, height: 860_500, inscriptions: [{ id: i.id, number: i.number, offset: 0, kind: 'svg' }], hold: 'inscription' };
  states.set('bsty:' + address, { utxos: [coin], history: [], inscriptions: new Map([[i.id, i]]) });
  return { coin, card: { chain: 'bsty', id: i.id, number: i.number, contentType: i.contentType, kind: 'svg', contentLength: i.body.length, genesisHeight: i.genesisHeight, genesisTime: i.genesisTime, location: { txid: coin.txid, vout: 0, offset: 0 }, outputValue: coin.value, address, title } };
}

/** Demo only: the coins of any made-up wallet, as the market would see them, and one wallet's card for an inscription. */
export const demoCoins = (address: string): Utxo[] => states.get('bsty:' + address)?.utxos ?? [];
export function demoHolder(inscription: string): { coin: Utxo; title: string | null } | null {
  for (const [k, s] of states) {
    const coin = k.startsWith('bsty:') && s.utxos.find((u) => u.inscriptions.some((i) => i.id === inscription));
    if (coin) return { coin, title: s.inscriptions.get(inscription)?.title ?? null };
  }
  return null;
}

export function resetDemo(): void {
  states.clear();
  seeded.clear();
  sent.clear();
  spends.clear();
  nextNumber = 4303;
}
