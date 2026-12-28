/**
 * GlobalBoost (BSTY) through Ordpool GlobalBoost, the project's own explorer
 * (https://ordpool.globalboost.ai, source: NetworksManager/ordpool-globalboost).
 * One server gives balances, coins with the inscriptions they carry, history,
 * fees, broadcast and every GlobalBoost Ordinal with its metadata.
 * The routes used here are the ones in its backend/src/api/routes.
 */
import { collectionOf, descriptionOf, kindOf, traitsOf, type InscriptionKind } from '../core/inscriptions';
import type { Utxo } from '../core/tx';
import { getJson, getText, HttpError, post, pool, trimSlash } from './http';
import type { AddressBalance, ChainProvider, FeeRates, HistoryItem, InscriptionCard, InscriptionDetail, InscriptionTransfer, TxDetail, Unspent } from './types';

interface ApiAddress {
  balance: number;
  txCount: number;
  utxoCount: number;
  inscriptionCount: number;
  mempool: { txCount: number; received: number; sent: number };
}
interface ApiUtxo {
  txid: string;
  vout: number;
  value: number;
  height: number;
  mature: boolean;
  inscriptions: { id: string; number: number; offset: number; kind: string }[];
}
interface ApiIo {
  value: number;
  address: string | null;
  type: string;
  inscriptions?: { id: string; number: number }[];
}
interface ApiTxSummary {
  txid: string;
  blockHeight: number | null;
  blockTime: number | null;
  fee: number;
  inputs: ApiIo[];
  outputs: ApiIo[];
  inscriptionsCreated: { id: string; number: number; kind: string }[];
  delta: number;
}
export interface ApiCard {
  id: string;
  number: number;
  contentType: string | null;
  kind: string;
  contentLength: number | null;
  genesisHeight: number | null;
  genesisTime: number | null;
  location: string | null;
  outputValue: number | null;
  address?: string | null;
  title?: string | null;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v) || 0);

export function card(c: ApiCard, fallbackAddress: string | null): InscriptionCard {
  const loc = c.location?.split(':');
  return {
    chain: 'bsty',
    id: c.id,
    number: c.number ?? null,
    contentType: c.contentType,
    kind: (c.kind as InscriptionKind) || kindOf(c.contentType),
    contentLength: c.contentLength,
    genesisHeight: c.genesisHeight,
    genesisTime: c.genesisTime,
    location: loc && loc.length === 3 ? { txid: loc[0], vout: Number(loc[1]), offset: Number(loc[2]) } : null,
    outputValue: c.outputValue === null || c.outputValue === undefined ? null : num(c.outputValue),
    address: c.address ?? fallbackAddress,
    title: c.title ?? null,
  };
}

export function ordpoolProvider(baseUrl: string): ChainProvider {
  const base = trimSlash(baseUrl);
  const api = (path: string) => `${base}/api/v1${path}`;

  return {
    chain: 'bsty',

    async getBalances(watch) {
      return pool(watch, 3, async (w): Promise<AddressBalance> => {
        const a = await getJson<ApiAddress>(api(`/address/${w.address}`));
        return {
          address: w.address,
          type: w.type,
          confirmed: num(a.balance),
          pending: num(a.mempool?.received) - num(a.mempool?.sent),
          txCount: num(a.txCount) + num(a.mempool?.txCount),
          inscriptionCount: num(a.inscriptionCount),
        };
      });
    },

    async getUtxos(watch) {
      const lists = await pool(watch, 3, async (w) => {
        const out: Utxo[] = [];
        for (let page = 0; page < 4; page++) {
          const r = await getJson<{ total: number; utxos: ApiUtxo[] }>(api(`/address/${w.address}/utxo?limit=500&page=${page}`));
          for (const u of r.utxos) {
            out.push({
              txid: u.txid,
              vout: u.vout,
              value: num(u.value),
              address: w.address,
              type: w.type,
              confirmed: true,
              height: u.height,
              inscriptions: (u.inscriptions ?? []).map((i) => ({ id: i.id, number: i.number, offset: num(i.offset), kind: i.kind })),
              // The explorer indexes every inscription, so this answer is definitive.
              hold: u.inscriptions?.length ? 'inscription' : u.mature === false ? 'immature' : undefined,
            });
          }
          if (out.length >= r.total || r.utxos.length === 0) break;
        }
        return out;
      });
      return { utxos: lists.flat(), status: { ordinalsOk: true } };
    },

    async getHistory(watch) {
      const mine = new Set(watch.map((w) => w.address));
      const byId = new Map<string, HistoryItem>();
      await pool(watch, 3, async (w) => {
        const r = await getJson<{ mempool: { txid: string; received: number; sent: number; time: number }[]; txs: ApiTxSummary[] }>(
          api(`/address/${w.address}/txs?limit=25`),
        );
        for (const m of r.mempool ?? []) {
          const item = byId.get(m.txid) ?? { chain: 'bsty' as const, txid: m.txid, time: m.time || null, height: null, confirmed: false, delta: 0, fee: null, others: [], inscriptions: [], hasData: false };
          item.delta += num(m.received) - num(m.sent);
          byId.set(m.txid, item);
        }
        for (const t of r.txs ?? []) {
          const prev = byId.get(t.txid);
          const delta = (prev?.delta ?? 0) + num(t.delta);
          const side = delta < 0 ? t.outputs : t.inputs;
          const insc = new Map<string, { id: string; number?: number | null; kind?: string }>();
          for (const o of t.outputs) for (const i of o.inscriptions ?? []) insc.set(i.id, { id: i.id, number: i.number });
          for (const c of t.inscriptionsCreated ?? []) insc.set(c.id, { id: c.id, number: c.number, kind: c.kind });
          byId.set(t.txid, {
            chain: 'bsty',
            txid: t.txid,
            time: t.blockTime,
            height: t.blockHeight,
            confirmed: t.blockHeight !== null,
            delta,
            fee: num(t.fee),
            others: [...new Set(side.map((x) => x.address).filter((a): a is string => !!a && !mine.has(a)))].slice(0, 4),
            inscriptions: [...insc.values()].slice(0, 6),
            hasData: t.outputs.some((o) => o.type === 'nulldata'),
          });
        }
      });
      return [...byId.values()];
    },

    async getFees(): Promise<FeeRates> {
      const f = await getJson<{ fastestFee: number; halfHourFee: number; economyFee: number; minimumFee: number }>(api('/fees/recommended'), { retry: 1 });
      const min = Math.max(1, num(f.minimumFee));
      return { fast: Math.max(min, num(f.fastestFee)), normal: Math.max(min, num(f.halfHourFee)), slow: Math.max(min, num(f.economyFee)), min };
    },

    getRawTx: (txid) => getText(api(`/tx/${txid}/hex`), { retry: 1 }).then((t) => t.trim()),
    // Ordpool answers the newest block as JSON. The plain-number route of Esplora servers is not one of its own.
    async getTipHeight() {
      const { height } = await getJson<{ height?: number }>(api('/blocks/tip'), { retry: 1 });
      if (!Number.isSafeInteger(height)) throw new HttpError('Ordpool did not say how tall the chain is.', 502);
      return height as number;
    },

    async getUnspent(address) {
      const out: Unspent[] = [];
      for (let page = 0; page < 20; page++) {
        const r = await getJson<{ total: number; utxos: ApiUtxo[] }>(api(`/address/${address}/utxo?limit=500&page=${page}`), { retry: 1 });
        out.push(...r.utxos.map((u) => ({ txid: u.txid, vout: u.vout, value: num(u.value), height: u.height })));
        if (out.length >= r.total || r.utxos.length === 0) break;
      }
      return out;
    },

    async getOutspend(txid, vout) {
      const t = await getJson<{ vout: { spent?: { txid: string } | null }[] }>(api(`/tx/${txid}`), { retry: 1 });
      return t.vout[vout]?.spent?.txid ?? null;
    },

    async getTx(txid): Promise<TxDetail> {
      const t = await getJson<{
        status: { confirmed: boolean; blockHeight?: number; blockTime?: number; firstSeen?: number | null };
        vin: { prevout?: { address: string | null; scriptHex: string; value: number } | null }[];
        vout: { address: string | null; scriptHex: string; value: number }[];
      }>(api(`/tx/${txid}`), { retry: 1 });
      return {
        txid,
        confirmed: !!t.status?.confirmed,
        height: t.status?.blockHeight ?? null,
        time: t.status?.blockTime ?? t.status?.firstSeen ?? null,
        inputs: t.vin.map((i) => ({ address: i.prevout?.address ?? null, scriptHex: i.prevout?.scriptHex ?? null, value: i.prevout?.value ?? null })),
        outputs: t.vout.map((o) => ({ address: o.address, scriptHex: o.scriptHex, value: num(o.value) })),
      };
    },

    async broadcast(hex) {
      const r = JSON.parse(await post(api('/tx'), JSON.stringify({ hex }), 'application/json')) as { txid: string };
      return r.txid;
    },

    async getInscriptions(watch, search) {
      const q = search?.trim() ? `&q=${encodeURIComponent(search.trim())}` : '';
      const lists = await pool(watch, 3, async (w) => {
        const out: InscriptionCard[] = [];
        for (let page = 0; page < 5; page++) {
          const r = await getJson<{ total: number; inscriptions: ApiCard[] }>(api(`/inscriptions?address=${w.address}&limit=200&page=${page}${q}`));
          out.push(...r.inscriptions.map((c) => card(c, w.address)));
          if (out.length >= r.total || r.inscriptions.length === 0) break;
        }
        return out;
      });
      return lists.flat().sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
    },

    async getInscription(id): Promise<InscriptionDetail> {
      const d = await getJson<
        ApiCard & {
          genesis: { txid: string; height: number | null; time: number | null; fee: number | null };
          location: { txid: string; vout: number; offset: number } | null;
          sat: number | string | null;
          satInfo: { rarity?: string } | null;
          ordNumber: number | null;
          charms: (string | { name: string })[];
          metaprotocol: string | null;
          metadata: unknown;
          title: string | null;
          categories: string[];
          locations: string[];
          tags: string[];
          parents: { id: string }[];
          children: { id: string }[];
          delegate: string | null;
          transferCount: number | null;
        }
      >(api(`/inscription/${id}`));
      return {
        chain: 'bsty',
        id: d.id,
        number: d.number,
        contentType: d.contentType,
        kind: (d.kind as InscriptionKind) || kindOf(d.contentType),
        contentLength: d.contentLength,
        genesisHeight: d.genesis?.height ?? null,
        genesisTime: d.genesis?.time ?? null,
        genesisTxid: d.genesis?.txid ?? null,
        genesisFee: d.genesis?.fee ?? null,
        location: d.location ? { txid: d.location.txid, vout: d.location.vout, offset: num(d.location.offset) } : null,
        outputValue: d.outputValue === null ? null : num(d.outputValue),
        address: d.address ?? null,
        title: d.title ?? null,
        metadata: d.metadata ?? null,
        traits: traitsOf(d.metadata),
        description: descriptionOf(d.metadata),
        collection: collectionOf(d.metadata),
        categories: d.categories ?? [],
        tags: d.tags ?? [],
        places: d.locations ?? [],
        metaprotocol: d.metaprotocol ?? null,
        charms: (d.charms ?? []).map((c) => (typeof c === 'string' ? c : c.name)).filter(Boolean),
        unitNumber: d.sat === null || d.sat === undefined ? null : String(d.sat),
        rarity: d.satInfo?.rarity ?? null,
        transferCount: d.transferCount ?? null,
        parents: (d.parents ?? []).map((p) => p.id),
        children: (d.children ?? []).map((c) => c.id),
        delegate: d.delegate ?? null,
        ordNumber: d.ordNumber ?? null,
      };
    },

    async getTransfers(id): Promise<InscriptionTransfer[]> {
      const rows = await getJson<{ kind: string; txid: string; height: number | null; time: number | null; address: string | null; value: number | null }[]>(
        api(`/inscription/${id}/transfers`),
      );
      return rows.map((r) => ({ kind: r.kind === 'genesis' ? 'genesis' : 'transfer', txid: r.txid, height: r.height, time: r.time, address: r.address, value: r.value }));
    },

    contentUrl: (id) => `${base}/content/${id}`,
    explorerTx: (txid) => `${base}/tx/${txid}`,
    explorerAddress: (a) => `${base}/address/${a}`,
    explorerInscription: (id) => `${base}/inscription/${id}`,
  };
}
