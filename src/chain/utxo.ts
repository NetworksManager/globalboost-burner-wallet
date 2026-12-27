/**
 * Bitcoin-style chains behind the shared adapter interface.
 *
 * GlobalBoost and Bitcoin keep the providers they always had (ordpool.ts,
 * bitcoin.ts), untouched, and with them every Ordinals check. Litecoin and
 * Dogecoin get two small providers here, for the two kinds of public server
 * those chains have: Esplora-compatible (mempool forks such as
 * litecoinspace.org) and Blockbook (Trezor's indexer, which anyone can run).
 *
 * Neither of the new chains has an inscription index configured, so the rule
 * the wallet already had for that case applies: a coin small enough to be
 * carrying an inscription is held back and never spent as money.
 */
import { NETS } from '../core/assets';
import { defaultAddress, watchList, type WatchAddress } from '../core/keys';
import { CHAINS, UNITS_PER_COIN, type UtxoChainId } from '../core/networks';
import type { LockView } from '../core/swap/engine';
import { carriesFirstInput, htlcAddress, utxoLockView, type HtlcCoin, type SeenTx } from '../core/swap/htlc-utxo';
import { utxoLock, utxoLockValue, type Side, type SwapTerms } from '../core/swap/terms';
import type { Utxo } from '../core/tx';
import { link, NotYet, type Activity, type ChainAdapter, type Collectible, type FeeQuote } from './adapter';
import { getJson, getText, HttpError, pool, post, trimSlash } from './http';
import type { AddressBalance, ChainProvider, FeeRates, HistoryItem, InscriptionDetail, TxDetail } from './types';

const noInscriptions = <C extends UtxoChainId>(chain: C) => ({
  getInscriptions: async () => [],
  getInscription: async (): Promise<InscriptionDetail<C>> => {
    throw new Error(`No inscription index is set up for ${CHAINS[chain].name}.`);
  },
  getTransfers: async () => null,
  contentUrl: () => '',
  explorerInscription: () => '',
});

/** Marks coins that may not be spent as money on a chain without an inscription index. */
function hold(chain: UtxoChainId, u: Utxo, ownPending: Set<string>): Utxo {
  if (u.value <= CHAINS[chain].smallCoin) u.hold = 'small';
  else if (!u.confirmed && !ownPending.has(u.txid)) u.hold = 'unconfirmed';
  return u;
}
const STATUS = { ordinalsOk: false, note: 'No inscription index is set up for this chain, so small coins are held back.' };

/* ---------------- Esplora-compatible servers ---------------- */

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
  vout: { scriptpubkey: string; scriptpubkey_address?: string; value: number }[];
}

export function esploraProvider<C extends UtxoChainId>(chain: C, baseUrl: string): ChainProvider<C> {
  const api = trimSlash(baseUrl);
  const site = api.replace(/\/api$/, '');
  const min = CHAINS[chain].minFeeRate;
  return {
    chain,
    async getBalances(watch) {
      return pool(watch, 3, async (w): Promise<AddressBalance> => {
        const a = await getJson<{ chain_stats: EsploraStats; mempool_stats: EsploraStats }>(`${api}/address/${w.address}`);
        return { address: w.address, type: w.type, confirmed: a.chain_stats.funded_txo_sum - a.chain_stats.spent_txo_sum, pending: a.mempool_stats.funded_txo_sum - a.mempool_stats.spent_txo_sum, txCount: a.chain_stats.tx_count + a.mempool_stats.tx_count };
      });
    },
    async getUtxos(watch, ownPending) {
      const lists = await pool(watch, 3, async (w) => {
        const rows = await getJson<{ txid: string; vout: number; value: number; status: { confirmed: boolean; block_height?: number } }[]>(`${api}/address/${w.address}/utxo`);
        return rows.map((u) => hold(chain, { txid: u.txid, vout: u.vout, value: u.value, address: w.address, type: w.type, confirmed: u.status.confirmed, height: u.status.block_height ?? null, inscriptions: [] }, ownPending));
      });
      return { utxos: lists.flat(), status: STATUS };
    },
    async getHistory(watch) {
      const mine = new Set(watch.map((w) => w.address));
      const seen = new Map<string, HistoryItem<C>>();
      await pool(watch, 3, async (w) => {
        for (const t of await getJson<EsploraTx[]>(`${api}/address/${w.address}/txs`)) {
          const out = t.vin.reduce((n, i) => n + (i.prevout?.scriptpubkey_address && mine.has(i.prevout.scriptpubkey_address) ? i.prevout.value : 0), 0);
          const inn = t.vout.reduce((n, o) => n + (o.scriptpubkey_address && mine.has(o.scriptpubkey_address) ? o.value : 0), 0);
          const others = (inn - out > 0 ? t.vin.map((i) => i.prevout?.scriptpubkey_address) : t.vout.map((o) => o.scriptpubkey_address)).filter((a): a is string => !!a && !mine.has(a));
          seen.set(t.txid, { chain, txid: t.txid, time: t.status.block_time ?? null, height: t.status.block_height ?? null, confirmed: t.status.confirmed, delta: inn - out, fee: out > 0 ? t.fee : null, others: [...new Set(others)].slice(0, 4), inscriptions: [], hasData: t.vout.some((o) => o.scriptpubkey.startsWith('6a')) });
        }
      });
      return [...seen.values()];
    },
    async getFees(): Promise<FeeRates> {
      try {
        const f = await getJson<{ fastestFee: number; halfHourFee: number; economyFee: number; minimumFee: number }>(`${api}/v1/fees/recommended`);
        return { fast: Math.max(min, f.fastestFee), normal: Math.max(min, f.halfHourFee), slow: Math.max(min, f.economyFee), min: Math.max(min, f.minimumFee) };
      } catch {
        // Plain Esplora: fee per target number of blocks.
        const f = await getJson<Record<string, number>>(`${api}/fee-estimates`);
        const at = (n: number) => Math.max(min, Math.ceil(f[String(n)] ?? min));
        return { fast: at(1), normal: at(6), slow: at(144), min };
      }
    },
    getRawTx: (txid) => getText(`${api}/tx/${txid}/hex`).then((t) => t.trim()),
    getTipHeight: () => getText(`${api}/blocks/tip/height`).then((t) => Number(t.trim())),
    async getTx(txid): Promise<TxDetail> {
      const t = await getJson<EsploraTx>(`${api}/tx/${txid}`);
      return { txid, confirmed: t.status.confirmed, time: t.status.block_time ?? null, inputs: t.vin.map((i) => ({ address: i.prevout?.scriptpubkey_address ?? null, scriptHex: i.prevout?.scriptpubkey ?? null, value: i.prevout?.value ?? null })), outputs: t.vout.map((o) => ({ address: o.scriptpubkey_address ?? null, scriptHex: o.scriptpubkey, value: o.value })) };
    },
    broadcast: (hex) => post(`${api}/tx`, hex, 'text/plain').then((t) => t.trim()),
    ...noInscriptions(chain),
    explorerTx: (txid) => `${site}/tx/${txid}`,
    explorerAddress: (a) => `${site}/address/${a}`,
  };
}

/* ---------------- Blockbook servers ---------------- */

interface BbTx {
  txid: string;
  hex?: string;
  blockHeight?: number;
  confirmations?: number;
  blockTime?: number;
  fees?: string;
  vin: { addresses?: string[]; value?: string; isAddress?: boolean }[];
  vout: { addresses?: string[]; value?: string; hex?: string; n: number }[];
}

export function blockbookProvider<C extends UtxoChainId>(chain: C, baseUrl: string): ChainProvider<C> {
  const base = trimSlash(baseUrl);
  const api = `${base}/api/v2`;
  const min = CHAINS[chain].minFeeRate;
  const n = (s?: string) => Number(s ?? 0);
  return {
    chain,
    async getBalances(watch) {
      return pool(watch, 3, async (w): Promise<AddressBalance> => {
        const a = await getJson<{ balance: string; unconfirmedBalance: string; txs: number; unconfirmedTxs?: number }>(`${api}/address/${w.address}?details=basic`);
        return { address: w.address, type: w.type, confirmed: n(a.balance), pending: n(a.unconfirmedBalance), txCount: a.txs + (a.unconfirmedTxs ?? 0) };
      });
    },
    async getUtxos(watch, ownPending) {
      const lists = await pool(watch, 3, async (w) => {
        const rows = await getJson<{ txid: string; vout: number; value: string; height?: number; confirmations: number }[]>(`${api}/utxo/${w.address}`);
        return rows.map((u) => hold(chain, { txid: u.txid, vout: u.vout, value: n(u.value), address: w.address, type: w.type, confirmed: u.confirmations > 0, height: u.height ?? null, inscriptions: [] }, ownPending));
      });
      return { utxos: lists.flat(), status: STATUS };
    },
    async getHistory(watch) {
      const mine = new Set(watch.map((w) => w.address));
      const seen = new Map<string, HistoryItem<C>>();
      await pool(watch, 3, async (w) => {
        const a = await getJson<{ transactions?: BbTx[] }>(`${api}/address/${w.address}?details=txs&pageSize=25`);
        for (const t of a.transactions ?? []) {
          const own = (xs?: string[]) => !!xs?.some((x) => mine.has(x));
          const out = t.vin.reduce((s, i) => s + (own(i.addresses) ? n(i.value) : 0), 0);
          const inn = t.vout.reduce((s, o) => s + (own(o.addresses) ? n(o.value) : 0), 0);
          const others = (inn - out > 0 ? t.vin.flatMap((i) => i.addresses ?? []) : t.vout.flatMap((o) => o.addresses ?? [])).filter((x) => !mine.has(x));
          const confirmed = (t.confirmations ?? 0) > 0;
          seen.set(t.txid, { chain, txid: t.txid, time: t.blockTime ?? null, height: confirmed ? (t.blockHeight ?? null) : null, confirmed, delta: inn - out, fee: out > 0 ? n(t.fees) : null, others: [...new Set(others)].slice(0, 4), inscriptions: [], hasData: t.vout.some((o) => o.hex?.startsWith('6a')) });
        }
      });
      return [...seen.values()];
    },
    async getFees(): Promise<FeeRates> {
      // Blockbook answers in coins per kilobyte.
      const at = async (blocks: number) => {
        const r = await getJson<{ result: string }>(`${api}/estimatefee/${blocks}`);
        const perByte = Math.ceil((Number(r.result) * UNITS_PER_COIN) / 1000);
        return Number.isFinite(perByte) && perByte > 0 ? Math.max(min, perByte) : min;
      };
      const [fast, normal, slow] = await Promise.all([at(2), at(6), at(50)]);
      return { fast, normal, slow, min };
    },
    async getRawTx(txid) {
      const t = await getJson<BbTx>(`${api}/tx/${txid}`);
      if (!t.hex) throw new HttpError('The server did not return the transaction.', 502);
      return t.hex;
    },
    async getTipHeight() {
      const s = await getJson<{ blockbook?: { bestHeight?: number }; backend?: { blocks?: number } }>(`${api}`);
      const h = s.blockbook?.bestHeight ?? s.backend?.blocks;
      if (!h) throw new HttpError('The server did not say how tall the chain is.', 502);
      return h;
    },
    async getTx(txid): Promise<TxDetail> {
      const t = await getJson<BbTx>(`${api}/tx/${txid}`);
      return { txid, confirmed: (t.confirmations ?? 0) > 0, time: t.blockTime ?? null, inputs: t.vin.map((i) => ({ address: i.addresses?.[0] ?? null, scriptHex: null, value: i.value ? n(i.value) : null })), outputs: t.vout.map((o) => ({ address: o.addresses?.[0] ?? null, scriptHex: o.hex ?? '', value: n(o.value) })) };
    },
    async broadcast(hex) {
      const r = JSON.parse(await post(`${api}/sendtx/`, hex, 'text/plain')) as { result?: string; error?: { message?: string } | string };
      if (!r.result) throw new HttpError(typeof r.error === 'string' ? r.error : (r.error?.message ?? 'The network refused the transaction.'), 400);
      return r.result;
    },
    ...noInscriptions(chain),
    explorerTx: (txid) => `${base}/tx/${txid}`,
    explorerAddress: (a) => `${base}/address/${a}`,
  };
}

/* ---------------- the adapter ---------------- */

/**
 * Wraps a provider in the shared interface. `ownWatch` is the list of the
 * burner's own addresses on the chain, from its public key; the adapter is
 * given it by the caller, since an address string alone does not say which
 * other address types the same key has.
 */
export function utxoAdapter<C extends UtxoChainId>(provider: ChainProvider<C>, pubOf: (address: string) => Uint8Array | null): ChainAdapter & { provider: ChainProvider<C>; watch(address: string): WatchAddress[] } {
  const chain = provider.chain;
  const watch = (address: string): WatchAddress[] => {
    const pub = pubOf(address);
    // Only this burner's own key expands to all its address types. Anything else is read as the one address it is.
    return pub && defaultAddress(pub, chain).address === address ? watchList(pub, chain) : [{ address, type: CHAINS[chain].types[0] }];
  };
  return {
    net: chain,
    provider,
    watch,

    async getBalance(address) {
      const rows = await provider.getBalances(watch(address));
      return [{ asset: chain, amount: BigInt(rows.reduce((n, b) => n + b.confirmed + b.pending, 0)), pending: BigInt(rows.reduce((n, b) => n + b.pending, 0)) }];
    },

    async getHistory(address): Promise<Activity[]> {
      return (await provider.getHistory(watch(address))).map((h) => ({ id: h.txid, time: h.time, confirmed: h.confirmed, asset: chain, delta: BigInt(h.delta), other: h.others[0] }));
    },

    async getAssets(address): Promise<Collectible[]> {
      return (await provider.getInscriptions(watch(address))).map((c) => ({ net: chain, id: c.id, kind: 'inscription', title: c.title, image: c.kind === 'image' ? provider.contentUrl(c.id) : null }));
    },

    async getAssetDetail(id): Promise<Collectible> {
      const d = await provider.getInscription(id);
      return { net: chain, id, kind: 'inscription', title: d.title, image: d.kind === 'image' ? provider.contentUrl(id) : null, description: d.description };
    },

    async estimateFee(): Promise<FeeQuote> {
      const f = await provider.getFees();
      return { slow: BigInt(f.slow), normal: BigInt(f.normal), fast: BigInt(f.fast) };
    },

    async buildUnsignedTx(address) {
      const [coins, fees] = await Promise.all([provider.getUtxos(watch(address), new Set()), provider.getFees()]);
      return { family: 'utxo', chain, utxos: coins.utxos, feeRate: fees.normal, getRawTx: provider.getRawTx };
    },

    broadcastSignedTx: (raw) => provider.broadcast(raw),

    async readLock(terms: SwapTerms, side: Side): Promise<LockView & { coin?: HtlcCoin }> {
      const item = terms[side];
      const h = utxoLock(terms, side);
      // Everything that ever touched the lock's address, as raw bytes, plus how tall the chain is.
      const [history, tip] = await Promise.all([provider.getHistory([{ address: htlcAddress(h), type: 'wpkh' }]), provider.getTipHeight()]);
      const txs: SeenTx[] = await pool(history.slice(0, 12), 3, async (x) => ({ raw: await provider.getRawTx(x.txid), height: x.confirmed ? x.height : null }));
      const view = utxoLockView(h, utxoLockValue(item).value, txs, tip);
      if (view.state !== 'open' || !view.ok || item.kind !== 'inscription') return view;
      // An inscription lock is checked twice: the raw lock has the shape that keeps the inscription in place,
      // and the index says the inscription is in the lock now, inside the part that is never spent on fees.
      const funding = txs.find((t) => carriesFirstInput(t.raw, h, item.coin));
      if (!funding) return { ...view, ok: false, problem: 'it was not made from the coin that carries the inscription' };
      try {
        const at = (await provider.getInscription(item.id)).location;
        const there = at && at.txid === view.coin!.txid && at.vout === view.coin!.vout && at.offset < item.coin.value;
        return there ? view : { ...view, ok: false, problem: 'the index does not show the inscription in the lock' };
      } catch {
        return { ...view, ok: false, problem: 'the inscription index could not be asked' };
      }
    },

    async isMined(txid) {
      try {
        return (await provider.getTx(txid)).confirmed ? true : null;
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) return null;
        throw e;
      }
    },

    explorerTx: (id) => provider.explorerTx(id) || link(NETS[chain].explorer.tx, id),
    explorerAddress: (a) => provider.explorerAddress(a) || link(NETS[chain].explorer.address, a),
  };
}

export { NotYet };
