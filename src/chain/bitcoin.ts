/**
 * Bitcoin through two public, key-free services that can each be replaced by
 * your own server in Settings:
 *  - an Esplora-compatible API (mempool.space by default) for balances, coins,
 *    history, fees and broadcast
 *  - an ord server's JSON API (ordinals.com by default) for inscriptions and
 *    for checking what each coin carries before it is spent
 */
import { decodeCbor } from '../core/cbor';
import { collectionOf, descriptionOf, kindOf, titleOf, traitsOf } from '../core/inscriptions';
import type { Utxo } from '../core/tx';
import { getJson, getText, post, pool, trimSlash } from './http';
import { SMALL_COIN, type AddressBalance, type ChainProvider, type FeeRates, type HistoryItem, type InscriptionCard, type InscriptionDetail, type TxDetail } from './types';

interface EsploraStats {
  funded_txo_sum: number;
  spent_txo_sum: number;
  tx_count: number;
}
interface EsploraTx {
  txid: string;
  fee: number;
  status: { confirmed: boolean; block_height?: number; block_time?: number };
  vin: { prevout: { scriptpubkey: string; scriptpubkey_address?: string; value: number } | null }[];
  vout: { scriptpubkey: string; scriptpubkey_address?: string; scriptpubkey_type?: string; value: number }[];
}
interface OrdOutput {
  indexed?: boolean;
  inscriptions?: string[] | null;
  runes?: Record<string, unknown> | unknown[] | null;
  spent?: boolean;
}
interface OrdInscription {
  id: string;
  number: number;
  content_type: string | null;
  content_length: number | null;
  height: number | null;
  timestamp: number | null;
  fee: number | null;
  satpoint: string | null;
  value: number | null;
  address: string | null;
  sat: number | null;
  charms?: string[];
  delegate?: string | null;
}

/** What an ord server said about a coin. Cached: a coin's contents never change while it is unspent. */
const outputCache = new Map<string, { inscriptions: string[]; runes: boolean }>();
const inscriptionCache = new Map<string, OrdInscription>();

function toCard(i: OrdInscription): InscriptionCard {
  const sp = i.satpoint?.split(':');
  return {
    chain: 'btc',
    id: i.id,
    number: i.number ?? null,
    contentType: i.content_type,
    kind: kindOf(i.content_type),
    contentLength: i.content_length,
    genesisHeight: i.height,
    genesisTime: i.timestamp,
    location: sp && sp.length === 3 ? { txid: sp[0], vout: Number(sp[1]), offset: Number(sp[2]) } : null,
    outputValue: i.value,
    address: i.address,
    title: null,
  };
}

export function bitcoinProvider(esploraUrl: string, ordUrl: string): ChainProvider {
  const esplora = trimSlash(esploraUrl);
  const ord = trimSlash(ordUrl);
  // mempool.space serves its site one level above its API.
  const site = esplora.replace(/\/api$/, '');

  async function ordInscription(id: string): Promise<OrdInscription> {
    const hit = inscriptionCache.get(id);
    if (hit) return hit;
    const i = await getJson<OrdInscription>(`${ord}/r/inscription/${id}`);
    const full = { ...i, id: i.id ?? id };
    inscriptionCache.set(id, full);
    return full;
  }

  return {
    chain: 'btc',

    async getBalances(watch) {
      return pool(watch, 3, async (w): Promise<AddressBalance> => {
        const a = await getJson<{ chain_stats: EsploraStats; mempool_stats: EsploraStats }>(`${esplora}/address/${w.address}`);
        return {
          address: w.address,
          type: w.type,
          confirmed: a.chain_stats.funded_txo_sum - a.chain_stats.spent_txo_sum,
          pending: a.mempool_stats.funded_txo_sum - a.mempool_stats.spent_txo_sum,
          txCount: a.chain_stats.tx_count + a.mempool_stats.tx_count,
        };
      });
    },

    async getUtxos(watch, ownPending) {
      const lists = await pool(watch, 3, async (w) => {
        const rows = await getJson<{ txid: string; vout: number; value: number; status: { confirmed: boolean; block_height?: number } }[]>(`${esplora}/address/${w.address}/utxo`);
        return rows.map((u): Utxo => ({ txid: u.txid, vout: u.vout, value: u.value, address: w.address, type: w.type, confirmed: u.status.confirmed, height: u.status.block_height ?? null, inscriptions: [] }));
      });
      const utxos = lists.flat();
      let ordinalsOk = true;
      // Ask the ord server what each coin carries. Until it has answered, a coin is not money.
      await pool(utxos, 4, async (u) => {
        const key = `${u.txid}:${u.vout}`;
        let info = outputCache.get(key);
        if (!info) {
          try {
            const o = await getJson<OrdOutput>(`${ord}/output/${key}`);
            if (o.indexed === false) throw new Error('not indexed yet');
            const runes = Array.isArray(o.runes) ? o.runes.length > 0 : !!o.runes && Object.keys(o.runes).length > 0;
            info = { inscriptions: o.inscriptions ?? [], runes };
            if (u.confirmed) outputCache.set(key, info);
          } catch {
            info = undefined;
          }
        }
        if (info) {
          u.inscriptions = info.inscriptions.map((id) => ({ id }));
          if (info.inscriptions.length) u.hold = 'inscription';
          else if (info.runes) u.hold = 'runes';
        } else {
          ordinalsOk = false;
          // Could not check: anything small enough to be postage stays put.
          if (u.value <= SMALL_COIN) u.hold = 'small';
        }
        // Unconfirmed coins from other people wait for a block. Our own change does not.
        if (!u.hold && !u.confirmed && !ownPending.has(u.txid)) u.hold = 'unconfirmed';
      });
      // Offsets matter when a fee is paid from the postage: fetch them for inscribed coins.
      await pool(utxos.filter((u) => u.hold === 'inscription'), 4, async (u) => {
        await Promise.all(
          u.inscriptions.map(async (i) => {
            try {
              const d = await ordInscription(i.id);
              i.number = d.number;
              i.kind = kindOf(d.content_type);
              i.offset = d.satpoint ? Number(d.satpoint.split(':')[2]) : undefined;
            } catch {
              i.offset = undefined;
            }
          }),
        );
      });
      return { utxos, status: { ordinalsOk, note: ordinalsOk ? undefined : 'The Ordinals server could not be reached, so coins of 10,000 sats or less are held back.' } };
    },

    async getHistory(watch) {
      const mine = new Set(watch.map((w) => w.address));
      const byId = new Map<string, HistoryItem>();
      await pool(watch, 3, async (w) => {
        const txs = await getJson<EsploraTx[]>(`${esplora}/address/${w.address}/txs`);
        for (const t of txs) {
          if (byId.has(t.txid)) continue; // the same transaction seen from another of our addresses
          const received = t.vout.filter((o) => o.scriptpubkey_address && mine.has(o.scriptpubkey_address)).reduce((n, o) => n + o.value, 0);
          const sent = t.vin.filter((i) => i.prevout?.scriptpubkey_address && mine.has(i.prevout.scriptpubkey_address)).reduce((n, i) => n + (i.prevout?.value ?? 0), 0);
          const delta = received - sent;
          const side = delta < 0 ? t.vout.map((o) => o.scriptpubkey_address) : t.vin.map((i) => i.prevout?.scriptpubkey_address);
          byId.set(t.txid, {
            chain: 'btc',
            txid: t.txid,
            time: t.status.block_time ?? null,
            height: t.status.block_height ?? null,
            confirmed: t.status.confirmed,
            delta,
            fee: t.fee,
            others: [...new Set(side.filter((a): a is string => !!a && !mine.has(a)))].slice(0, 4),
            inscriptions: [],
            hasData: t.vout.some((o) => o.scriptpubkey_type === 'op_return'),
          });
        }
      });
      return [...byId.values()];
    },

    async getFees(): Promise<FeeRates> {
      const f = await getJson<{ fastestFee: number; halfHourFee: number; economyFee: number; minimumFee: number }>(`${esplora}/v1/fees/recommended`);
      const min = Math.max(1, f.minimumFee || 1);
      return { fast: Math.max(min, f.fastestFee), normal: Math.max(min, f.halfHourFee), slow: Math.max(min, f.economyFee), min };
    },

    getRawTx: (txid) => getText(`${esplora}/tx/${txid}/hex`).then((t) => t.trim()),
    getTipHeight: () => getText(`${esplora}/blocks/tip/height`).then((t) => Number(t.trim())),

    async getTx(txid): Promise<TxDetail> {
      const t = await getJson<EsploraTx>(`${esplora}/tx/${txid}`);
      return {
        txid,
        confirmed: t.status.confirmed,
        time: t.status.block_time ?? null,
        inputs: t.vin.map((i) => ({ address: i.prevout?.scriptpubkey_address ?? null, scriptHex: i.prevout?.scriptpubkey ?? null, value: i.prevout?.value ?? null })),
        outputs: t.vout.map((o) => ({ address: o.scriptpubkey_address ?? null, scriptHex: o.scriptpubkey, value: o.value })),
      };
    },

    broadcast: (hex) => post(`${esplora}/tx`, hex, 'text/plain').then((t) => t.trim()),

    async getInscriptions(watch) {
      const ids = (
        await pool(watch, 3, async (w) => {
          const a = await getJson<{ inscriptions?: string[] | null }>(`${ord}/address/${w.address}`);
          return a.inscriptions ?? [];
        })
      ).flat();
      const cards = await pool(ids.slice(0, 600), 6, async (id) => {
        try {
          return toCard(await ordInscription(id));
        } catch {
          return null;
        }
      });
      return cards.filter((c): c is InscriptionCard => c !== null).sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
    },

    async getInscription(id): Promise<InscriptionDetail> {
      inscriptionCache.delete(id);
      const i = await ordInscription(id);
      // Metadata is optional and comes back as a JSON string of hex-encoded CBOR.
      let metadata: unknown = null;
      try {
        const h = await getJson<string>(`${ord}/r/metadata/${id}`);
        if (typeof h === 'string' && h.length % 2 === 0) {
          const bytes = new Uint8Array(h.length / 2);
          for (let k = 0; k < bytes.length; k++) bytes[k] = parseInt(h.slice(k * 2, k * 2 + 2), 16);
          metadata = decodeCbor(bytes);
        }
      } catch {
        /* no metadata */
      }
      let children: string[] = [];
      try {
        children = (await getJson<{ ids: string[] }>(`${ord}/r/children/${id}`)).ids ?? [];
      } catch {
        /* none */
      }
      return {
        ...toCard(i),
        title: titleOf(metadata),
        genesisTxid: id.split('i')[0],
        genesisFee: i.fee,
        metadata,
        traits: traitsOf(metadata),
        description: descriptionOf(metadata),
        collection: collectionOf(metadata),
        categories: [],
        tags: [],
        places: [],
        metaprotocol: null,
        charms: i.charms ?? [],
        unitNumber: i.sat === null || i.sat === undefined ? null : String(i.sat),
        rarity: null,
        transferCount: null,
        parents: [],
        children,
        delegate: i.delegate ?? null,
        ordNumber: null,
      };
    },

    // ord servers keep no transfer list; the explorer link shows the current location.
    getTransfers: async () => null,

    contentUrl: (id) => `${ord}/content/${id}`,
    explorerTx: (txid) => `${site}/tx/${txid}`,
    explorerAddress: (a) => `${site}/address/${a}`,
    explorerInscription: (id) => `${ord}/inscription/${id}`,
  };
}
