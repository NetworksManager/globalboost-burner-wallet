/**
 * State for the networks beyond GlobalBoost and Bitcoin: the burner's address
 * on each, balances, tracked NFTs, servers, and sending on the chains this
 * wallet can already act on.
 *
 * It is a small store of its own, next to store.ts, so nothing about the home
 * chains had to change. Like that one it holds no secrets: addresses, balances
 * and settings only. Keys are borrowed through withKey() in actions.ts for one
 * job and wiped, and every transaction is built and signed first, shown, and
 * then broadcast exactly as shown.
 */
import { useSyncExternalStore } from 'react';
import { adapterFor, endpointOf, setNetEndpoints, utxoProviderFor } from '../chain';
import type { Collectible, Intent } from '../chain/adapter';
import { resetDemoBoard } from '../chain/demo-board';
import { resetDemoMulti } from '../chain/demo-multi';
import { NET_ENDPOINTS, SWAP_CONTRACTS, type EndpointKey } from '../chain/endpoints';
import { parseEvmAddress } from '../core/addresses';
import { asset, assetsOn, isEvm, NET_IDS, NETS, type EvmNetId, type NetId } from '../core/assets';
import { evmPrivateKey, exportChainKey, publicProfile, type ExportedKey } from '../core/chainkeys';
import { wipe } from '../core/crypto';
import { signEvmTx, type EvmTx, type SignedEvmTx } from '../core/evm';
import { hexToBytes, parseAddress } from '../core/keys';
import { CHAINS } from '../core/networks';
import { buildPayment, type TxPlan } from '../core/tx';
import { withKey } from './actions';
import { chainData, getState, subscribe as subscribeMain, toast, type Account, type ChainData } from './store';
import type { SwapRecord } from './swaps';

export interface TrackedNft {
  net: EvmNetId;
  kind: 'erc721' | 'erc1155';
  contract: string;
  /** Decimal string: token ids do not fit a number. */
  tokenId: string;
}

export interface MultiState {
  /** Each burner's address on every network. Public, like the public key in the main store. */
  profiles: Record<string, Record<NetId, string>>;
  /** Smallest units as decimal strings, by burner and asset id. */
  balances: Record<string, Record<string, { amount: string; at: number }>>;
  /** "burner:network" -> why the last read failed, in whole or for some tokens. */
  errors: Record<string, string>;
  /** "burner:network" -> assets the last read has no answer for, when it did get the coin itself. */
  gaps: Record<string, string[]>;
  loading: Record<string, boolean>;
  tracked: Record<string, TrackedNft[]>;
  /** Servers the owner changed. Missing: the default. */
  endpoints: Partial<Record<EndpointKey, string>>;
  /** The swap lock contract on each EVM network. Only the owner's own choices are saved: the defaults ship with the wallet, so a new one reaches everybody. */
  contracts: Partial<Record<EvmNetId, string>>;
  /** "Safe to leave" per asset, in smallest units as decimal strings. Unset: no line. */
  safe: Record<string, string>;
  /** Unix seconds of sends and swap steps on these networks, by burner. They warm a burner like any other use. */
  used: Record<string, number[]>;
  swaps: SwapRecord[];
}

/* ---------------- swaps, as the rest of the wallet counts them ---------------- */

/** Coins set aside for an offer that are still out, as far as the chain has said. */
export const isSetAside = (r: Pick<SwapRecord, 'aside'>): boolean => !!r.aside && !r.aside.done;
/** A swap with something out of the burner that only its record and its key can bring back. */
export const isOpenSwap = (r: SwapRecord): boolean => isSetAside(r) || (r.last?.do !== 'stop' && r.txs.some((t) => t.what === 'lock'));
/** An offer of ours that hangs on the board right now. */
export const isListedSwap = (r: SwapRecord, at = Date.now()): boolean => r.role === 'maker' && r.board?.state === 'listed' && r.board.until * 1000 > at;

/** How far a record has come. Of two copies of one swap, the one that knows more is right. */
const progress = (r: SwapRecord): number => (r.terms ? 1 : 0) + r.txs.length * 2 + (r.aside?.done ? 1 : 0) + (r.board ? 1 : 0) + (r.board?.token ? 1 : 0) + (r.secret ? 1 : 0);

/**
 * Two lists of swaps into one, for two tabs that share this browser's storage.
 * `base` leads: what it lacks was removed there, unless it is open (an open one
 * cannot be removed) or too new to have been seen.
 */
export function mergeSwaps(base: SwapRecord[], extra: SwapRecord[], newerThan = Infinity): SwapRecord[] {
  const other = new Map(extra.map((r) => [r.id, r]));
  const known = new Set(base.map((r) => r.id));
  const late = extra.filter((r) => !known.has(r.id) && (isOpenSwap(r) || r.createdAt > newerThan));
  const both = base.map((r) => {
    const o = other.get(r.id);
    return o && progress(o) > progress(r) ? o : r;
  });
  return late.length ? [...late, ...both].sort((a, b) => b.createdAt - a.createdAt) : both;
}

const KEY = 'gbb:multi';
const EMPTY: MultiState = { profiles: {}, balances: {}, errors: {}, gaps: {}, loading: {}, tracked: {}, endpoints: {}, contracts: { ...SWAP_CONTRACTS }, safe: {}, used: {}, swaps: [] };

let state: MultiState = load();
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function load(): MultiState {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    if (!raw) return { ...EMPTY };
    const p = JSON.parse(raw) as Partial<MultiState>;
    return { ...EMPTY, ...p, contracts: { ...SWAP_CONTRACTS, ...p.contracts }, errors: {}, gaps: {}, loading: {} };
  } catch {
    return { ...EMPTY };
  }
}

/** What another tab has written since. Null when there is nothing, or nothing that can be read. */
function storedSwaps(raw = globalThis.localStorage?.getItem(KEY)): SwapRecord[] | null {
  try {
    const list = raw ? (JSON.parse(raw) as Partial<MultiState>).swaps : null;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

function save(): void {
  saveTimer = null;
  try {
    // A tab that slept through what another one did must not write that away again.
    const elsewhere = storedSwaps();
    if (elsewhere) state = { ...state, swaps: mergeSwaps(state.swaps, elsewhere) };
    const { errors: _e, gaps: _g, loading: _l, ...keep } = state;
    const contracts = Object.fromEntries(Object.entries(keep.contracts).filter(([net, at]) => at !== SWAP_CONTRACTS[net as EvmNetId]));
    globalThis.localStorage?.setItem(KEY, JSON.stringify({ ...keep, contracts }));
  } catch {
    /* storage full or blocked: everything here can be read again from the chains */
  }
}

/** Writes everything down now. For the moment before something is sent that only its record can bring back. */
export function flushMulti(): void {
  if (saveTimer) clearTimeout(saveTimer);
  save();
}

// Another tab of this wallet saved something: a swap it moved along is not moved again from here.
if (typeof window !== 'undefined') {
  window.addEventListener?.('storage', (e) => {
    const theirs = e.key === KEY ? storedSwaps(e.newValue ?? undefined) : null;
    if (!theirs) return;
    const mine = new Map(state.swaps.map((r) => [r.id, r]));
    const merged = mergeSwaps(theirs, state.swaps, Date.now() - 5000).map((r) => {
      const own = mine.get(r.id);
      return own && progress(own) >= progress(r) ? own : r;
    });
    // Only news is taken over. Taking over everything would be saved, which the other tab hears of, and so on for ever.
    if (merged.length !== state.swaps.length || merged.some((r) => mine.get(r.id) !== r)) setMulti({ swaps: merged });
  });
}

export const getMulti = (): MultiState => state;

export function setMulti(patch: Partial<MultiState> | ((s: MultiState) => Partial<MultiState>)): void {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  listeners.forEach((l) => l());
  if (!saveTimer) saveTimer = setTimeout(save, 250);
}

export function useMulti<T>(selector: (s: MultiState) => T): T {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => selector(state),
  );
}

setNetEndpoints(state.endpoints);

/* Follow the main store: a burned burner takes its data here with it, and switching demo data on or off starts clean. */
let wasDemo = getState().settings.demo;
subscribeMain(() => {
  const main = getState();
  if (main.phase !== 'ready') return;
  const alive = new Set(main.accounts.map((a) => a.id));
  const gone = Object.keys(state.profiles).filter((id) => !alive.has(id));
  if (gone.length) {
    const drop = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([id]) => alive.has(id)));
    // Swaps stay: a lock that is still open can only be refunded with its record, and that needs no key that is gone.
    setMulti((s) => ({ profiles: drop(s.profiles), balances: drop(s.balances), tracked: drop(s.tracked), used: drop(s.used) }));
  }
  if (main.settings.demo !== wasDemo) {
    wasDemo = main.settings.demo;
    resetDemoMulti();
    resetDemoBoard();
    // Real swaps stay, out of sight: one that is open can only be brought back with its record.
    setMulti((s) => ({ balances: {}, errors: {}, gaps: {}, swaps: s.swaps.filter((r) => !r.demo), tracked: {} }));
  }
});

/* ---------------- who the burner is on each network ---------------- */

/** The burner's addresses everywhere. Derived once while the key is unlocked, then kept: they are public. */
export async function ensureProfile(accountId: string): Promise<Record<NetId, string>> {
  const have = state.profiles[accountId];
  if (have && NET_IDS.every((n) => have[n])) return have;
  const profile = await withKey(accountId, ({ priv }) => publicProfile(priv).addresses);
  setMulti((s) => ({ profiles: { ...s.profiles, [accountId]: profile } }));
  return profile;
}

const pubOf = (account: Account) => () => hexToBytes(account.pub);
const accountOf = (id: string): Account => {
  const a = getState().accounts.find((x) => x.id === id);
  if (!a) throw new Error('That burner is not in this browser.');
  return a;
};

/** The adapter for a network, set up for one burner. */
export const adapterOf = (net: NetId, accountId: string) => adapterFor(net, pubOf(accountOf(accountId)));

/** Keys in the form each chain's own wallets import. Shown after a hold on the export screen, never stored. */
export function exportKeys(accountId: string, net: NetId): Promise<ExportedKey[]> {
  return withKey(accountId, ({ priv }) => exportChainKey(priv, net));
}

/* ---------------- balances ---------------- */

/** Reads per burner and network run one after another, so a read asked for after a payment never loses to one started before it. */
const queue = new Map<string, Promise<void>>();

/** Reads one network's balances for a burner. The promise settles after a read that started after this call. */
export function refreshNet(accountId: string, net: NetId): Promise<void> {
  // GlobalBoost and Bitcoin are read by the main store, with everything that belongs to them. Monero cannot be read at all.
  if (net === 'bsty' || net === 'btc' || NETS[net].level === 'address' || getState().settings.localOnly) return Promise.resolve();
  const tag = `${accountId}:${net}`;
  const job = (queue.get(tag) ?? Promise.resolve()).then(() => readNet(accountId, net, tag));
  queue.set(tag, job);
  void job.finally(() => queue.get(tag) === job && queue.delete(tag));
  return job;
}

async function readNet(accountId: string, net: NetId, tag: string): Promise<void> {
  setMulti((s) => ({ loading: { ...s.loading, [tag]: true } }));
  try {
    const profile = await ensureProfile(accountId);
    const missed: string[] = [];
    let why = '';
    const rows = await adapterOf(net, accountId).getBalance(profile[net], assetsOn(net), (id, reason) => (missed.push(id), (why = reason)));
    const at = Date.now();
    setMulti((s) => {
      const { [tag]: _error, ...errors } = s.errors;
      const { [tag]: _gap, ...gaps } = s.gaps;
      if (missed.length) {
        errors[tag] = `Could not read ${missed.map(tickerOf).join(', ')} just now. ${why}`;
        gaps[tag] = missed;
      }
      return { errors, gaps, balances: { ...s.balances, [accountId]: { ...s.balances[accountId], ...Object.fromEntries(rows.map((r) => [r.asset, { amount: r.amount.toString(), at }])) } } };
    });
  } catch (e) {
    setMulti((s) => {
      const { [tag]: _gap, ...gaps } = s.gaps;
      return { gaps, errors: { ...s.errors, [tag]: (e as Error).message || 'Could not load.' } };
    });
  } finally {
    setMulti((s) => ({ loading: { ...s.loading, [tag]: false } }));
  }
}

export function refreshAllNets(accountId: string): Promise<void[]> {
  return Promise.all(NET_IDS.map((n) => refreshNet(accountId, n)));
}

export const balanceOf = (s: MultiState, accountId: string | null, assetId: string): bigint | null => {
  const b = accountId ? s.balances[accountId]?.[assetId] : undefined;
  return b ? BigInt(b.amount) : null;
};

/** A network that may hold something this wallet cannot tell. */
export interface Unread {
  net: NetId;
  /** 'hidden': its balances cannot be read at all. 'never': not asked yet. 'old': the answer is too old to act on. 'failed': the server did not say. */
  why: 'hidden' | 'never' | 'old' | 'failed';
}

/** How old an answer may be before somebody throws a key away on the strength of it. */
const FRESH = 10 * 60_000;

/** Every network whose balance is not known right now. An unread balance is not an empty one. */
export function unreadNets(s: MultiState, accountId: string, home: (chain: 'bsty' | 'btc') => Pick<ChainData, 'updatedAt' | 'error'> = (c) => chainData(getState(), accountId, c), at = Date.now()): Unread[] {
  const judge = (net: NetId): Unread['why'] | null => {
    if (NETS[net].level === 'address') return 'hidden';
    if (net === 'bsty' || net === 'btc') {
      const { updatedAt, error } = home(net);
      return error ? 'failed' : updatedAt === 0 ? 'never' : at - updatedAt > FRESH ? 'old' : null;
    }
    if (s.errors[`${accountId}:${net}`]) return 'failed';
    const read = assetsOn(net).map((a) => s.balances[accountId]?.[a.id]);
    return read.some((b) => !b) ? 'never' : read.some((b) => at - b.at > FRESH) ? 'old' : null;
  };
  return NET_IDS.flatMap((net) => {
    const why = judge(net);
    return why ? [{ net, why }] : [];
  });
}

/** Notes that the burner was used just now. */
export function markUsed(accountId: string): void {
  setMulti((s) => ({ used: { ...s.used, [accountId]: [...(s.used[accountId] ?? []), Math.floor(Date.now() / 1000)].slice(-200) } }));
}

/** How far the burner is over its safe-to-leave lines on these networks: the largest balance-to-line ratio. */
export function exposureOf(s: MultiState, accountId: string | null): number {
  if (!accountId) return 0;
  let worst = 0;
  for (const [assetId, line] of Object.entries(s.safe)) {
    const have = balanceOf(s, accountId, assetId);
    const safe = BigInt(line || '0');
    if (have !== null && safe > 0n) worst = Math.max(worst, Number((have * 1000n) / safe) / 1000);
  }
  return worst;
}

/** Swaps with something locked or set aside that still has to be collected or taken back. */
export const openSwaps = (s: MultiState): number => s.swaps.filter((r) => !r.demo && isOpenSwap(r)).length;
/** Offers on the swap board. They name this burner's public key, and with it every address of the Bitcoin family. */
export const listedSwaps = (s: MultiState, accountId?: string | null): number => s.swaps.filter((r) => (!accountId || r.accountId === accountId) && !!r.demo === getState().settings.demo && isListedSwap(r)).length;

/* ---------------- settings ---------------- */

export function saveEndpoints(e: Partial<Record<EndpointKey, string>>): void {
  const clean = Object.fromEntries(Object.entries(e).filter(([k, v]) => v && v.trim() && v.trim() !== NET_ENDPOINTS[k as EndpointKey])) as Partial<Record<EndpointKey, string>>;
  setNetEndpoints(clean);
  // Another server may say other things: forget what the old ones said.
  setMulti({ endpoints: clean, balances: {}, errors: {}, gaps: {} });
}
export { endpointOf };

export function setSafeLine(assetId: string, units: bigint | null): void {
  setMulti((s) => {
    const { [assetId]: _old, ...rest } = s.safe;
    return { safe: units && units > 0n ? { ...rest, [assetId]: units.toString() } : rest };
  });
}

/* ---------------- NFTs ---------------- */

/** Starts tracking a token after checking on chain that this burner holds it. */
export async function trackNft(accountId: string, net: EvmNetId, contractText: string, tokenIdText: string): Promise<Collectible> {
  const contract = parseEvmAddress(contractText);
  if (!contract) throw new Error('That is not a contract address.');
  if (!/^\d{1,78}$/.test(tokenIdText.trim())) throw new Error('Enter the token id as a number.');
  const tokenId = BigInt(tokenIdText.trim());
  const profile = await ensureProfile(accountId);
  const adapter = adapterOf(net, accountId);
  for (const kind of ['erc721', 'erc1155'] as const) {
    const [found] = await adapter.getAssets(profile[net], [{ kind, contract, tokenId }]).catch(() => []);
    if (found) {
      const entry: TrackedNft = { net, kind, contract, tokenId: tokenId.toString() };
      setMulti((s) => ({ tracked: { ...s.tracked, [accountId]: [...(s.tracked[accountId] ?? []).filter((t) => !(t.net === net && t.contract === contract && t.tokenId === entry.tokenId)), entry] } }));
      return found;
    }
  }
  throw new Error(`This burner does not hold that token on ${NETS[net].name}.`);
}

/** The tracked NFTs a burner still holds on a network, as the chain says right now. */
export async function loadNfts(accountId: string, net: EvmNetId): Promise<Collectible[]> {
  const mine = (state.tracked[accountId] ?? []).filter((t) => t.net === net);
  if (mine.length === 0) return [];
  const profile = await ensureProfile(accountId);
  return adapterOf(net, accountId).getAssets(profile[net], mine.map((t) => ({ kind: t.kind, contract: t.contract, tokenId: BigInt(t.tokenId) })));
}

/* ---------------- sending on EVM networks ---------------- */

export interface EvmPlan {
  net: EvmNetId;
  accountId: string;
  from: string;
  /** What it does, for the preview. */
  intent: Intent;
  tx: EvmTx;
  /** Signed and ready: exactly these bytes are broadcast when the person confirms. */
  signed: SignedEvmTx;
}

/** Asks the network for what a signer needs, then builds and signs. Nothing is sent. */
export async function planEvm(accountId: string, net: EvmNetId, intent: Intent): Promise<EvmPlan> {
  const from = (await ensureProfile(accountId))[net];
  const draft = await adapterOf(net, accountId).buildUnsignedTx(from, intent);
  if (draft.family !== 'evm') throw new Error('That network does not use this kind of transaction.');
  const signed = await withKey(accountId, ({ priv }) => {
    const key = evmPrivateKey(priv);
    try {
      return signEvmTx(draft.tx, key);
    } finally {
      wipe(key);
    }
  });
  return { net, accountId, from, intent, tx: draft.tx, signed };
}

/** Broadcasts a plan exactly as previewed. Returns the transaction hash. */
export async function sendEvm(plan: EvmPlan): Promise<string> {
  const hash = (await adapterOf(plan.net, plan.accountId).broadcastSignedTx(plan.signed.raw)) || plan.signed.hash;
  markUsed(plan.accountId);
  setTimeout(() => void refreshNet(plan.accountId, plan.net), 2500);
  return hash;
}

/** Waits until a transaction is in a block. Throws when it failed there, or when it does not show up in time. */
export async function waitMined(accountId: string, net: NetId, txid: string, timeoutMs = 180_000): Promise<void> {
  const adapter = adapterOf(net, accountId);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const mined = await adapter.isMined(txid).catch(() => null);
    if (mined === true) return;
    if (mined === false) throw new Error('The network included the transaction, but it failed. Nothing moved except the fee.');
    await new Promise((r) => setTimeout(r, getState().settings.demo ? 300 : 4000));
  }
  throw new Error('The transaction has not been confirmed yet. Check again in a moment.');
}

/* ---------------- sending on Litecoin and Dogecoin ---------------- */

export type AltChain = 'ltc' | 'doge';

/** Builds and signs a payment with the same builder, and the same rule about small unchecked coins, as the home chains. */
export async function planAlt(accountId: string, chain: AltChain, to: string, amount: number | 'max'): Promise<TxPlan<AltChain>> {
  if (getState().settings.demo) throw new Error(`The demo does not send on ${CHAINS[chain].name}.`);
  if (!parseAddress(to.trim(), chain)) throw new Error(`That is not a ${CHAINS[chain].name} address.`);
  const from = (await ensureProfile(accountId))[chain];
  const draft = await adapterOf(chain, accountId).buildUnsignedTx(from, { kind: 'coin', to, amount: amount === 'max' ? 'max' : BigInt(amount) });
  if (draft.family !== 'utxo') throw new Error('That network does not use this kind of transaction.');
  return withKey(accountId, (key) => buildPayment({ chain, key, utxos: draft.utxos, to: to.trim(), amount, feeRate: draft.feeRate, getRawTx: draft.getRawTx }));
}

export async function sendAlt(accountId: string, plan: TxPlan<AltChain>): Promise<string> {
  const txid = (await utxoProviderFor(plan.chain).broadcast(plan.hex)) || plan.txid;
  markUsed(accountId);
  toast('Payment sent', 'success');
  setTimeout(() => void refreshNet(accountId, plan.chain), 2500);
  return txid;
}

/** What an asset id is called on screen. */
export const tickerOf = (assetId: string): string => asset(assetId)?.ticker ?? assetId;
export { isEvm };
