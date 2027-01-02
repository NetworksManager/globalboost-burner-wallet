/**
 * App state: one plain object, a subscribe function and a React hook.
 * Private keys are never part of this state. They stay in the vault and are
 * only decrypted for the moment a signature is made (see actions.ts).
 *
 * Persisted to localStorage: burner names and public keys, settings, the local
 * activity log, sessions, sealed notes, exchanges with other burners, signed
 * payments that still wait for a connection, pools, and a cache of chain data
 * for instant start. All of it is public, meant to become public, or already
 * encrypted. Who is nearby lives in memory only and is never written down.
 */
import { useSyncExternalStore } from 'react';
import { setGate } from '../chain/gate';
import type { AddressBalance, FeeRates, HistoryItem, InscriptionCard, ProviderStatus } from '../chain/types';
import { DEFAULT_ENDPOINTS, type ChainId, type Endpoints } from '../core/networks';
import { DEFAULT_RELAYS } from '../energy/nostr';
import type { InscriptionKind } from '../core/inscriptions';
import type { MintLock } from '../core/mint/mint';
import type { Session } from '../core/sessions';
import type { Utxo } from '../core/tx';
import type { LinkKind } from '../mesh/link';

declare const __DEMO_BUILD__: boolean;
export const DEMO_BUILD = typeof __DEMO_BUILD__ !== 'undefined' && __DEMO_BUILD__;

export interface Account {
  id: string;
  name: string;
  /** 0-359, colors the burner's coin. */
  hue: number;
  /** Compressed public key, hex. */
  pub: string;
  createdAt: number;
}

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  /** Hides amounts, addresses and artwork until tapped off. */
  privacy: boolean;
  demo: boolean;
  haptics: boolean;
  /** Local mode: this wallet talks to people nearby and to no server at all, until it is switched off by hand. */
  localOnly: boolean;
  endpoints: Endpoints;
  /** "Safe to leave": what the owner is comfortable keeping in a browser, per chain, in units. */
  safeLine: Record<ChainId, number>;
  /** Cold wallet addresses for sweeping. */
  cold: Record<ChainId, string>;
  /** Minutes of inactivity before a PIN-protected wallet locks. 0: never. */
  autoLockMin: number;
  feePreset: 'slow' | 'normal' | 'fast';
  /** Tip buttons, in BSTY units. */
  tipPresets: number[];
  nearby: NearbySettings;
  /** False until the first-run note has been dismissed. */
  onboarded: boolean;
}

export interface NearbySettings {
  /** Use Nostr relays to reach people who are not around. Off until asked for: it talks to other people's servers. */
  far: boolean;
  relays: string[];
  /** Put signed payments of others on the network when this device has a connection and they do not. */
  carry: boolean;
  /** Let burners we meet see roughly how busy this one is (four steps, no numbers). */
  warmth: boolean;
  /** Stop being visible after this many minutes without a touch. 0: never. */
  autoOffMin: number;
}

export interface ChainData {
  balances: AddressBalance[];
  utxos: Utxo[];
  history: HistoryItem[];
  inscriptions: InscriptionCard[];
  fees: FeeRates | null;
  status: ProviderStatus;
  /** ms of the last successful refresh. 0: never loaded. */
  updatedAt: number;
  error: string | null;
  loading: boolean;
}

export type EventKind = 'minted' | 'listed' | 'delisted' | 'sold' | 'bought' | 'pool' | 'created' | 'imported' | 'sent' | 'received' | 'ordinal-sent' | 'ordinal-received' | 'note' | 'session' | 'backup' | 'swept' | 'shared' | 'claimed' | 'security';

export interface LocalEvent {
  id: string;
  accountId: string;
  /** Unix seconds. */
  time: number;
  kind: EventKind;
  text: string;
  chain?: ChainId;
  txid?: string;
  amount?: number;
}

/** A transaction this wallet broadcast that has not confirmed yet. */
export interface Pending {
  accountId: string;
  chain: ChainId;
  txid: string;
  time: number;
  /** Outpoints it spends ("txid:vout"). */
  spent: string[];
  /** Outputs that pay back to the burner, spendable right away. */
  change: Utxo[];
  item: HistoryItem;
  /** True once the server reports this transaction, so its balance already includes it. */
  seen?: boolean;
  /** Signed but not on the network yet: it waits in `held` for a connection. */
  held?: boolean;
  /** Inscriptions it brings in, shown in the gallery before the index knows. */
  arriving?: InscriptionCard[];
}

/**
 * An offer this wallet put on the market. It is remembered until the coin
 * moves, also after it was taken down: whoever kept a copy can still use it.
 */
export interface OwnListing {
  /** The marketplace's number for it. */
  id: number;
  /** The Ordpool server it was put on. */
  server: string;
  accountId: string;
  inscriptionId: string;
  title: string;
  txid: string;
  vout: number;
  /** Boosts that go to the buyer with the inscription. */
  postage: number;
  price: number;
  payout: string;
  /** The payment goes to this burner. */
  payoutMine: boolean;
  /** The manage code: lets whoever has it take the listing down, and nothing else. Empty when the market's answer got lost. */
  token: string;
  /** Unix seconds. */
  createdAt: number;
  /** 'hidden': taken down, but the signed offer still holds. 'sold' and 'moved': the coin is gone and the offer with it. */
  state: 'active' | 'hidden' | 'sold' | 'moved';
  /** The connection broke while it was being listed: it may be on the board, or not. The signed offer has left either way. */
  unsure?: boolean;
  /** A buyer's transaction is waiting for a block. */
  buying?: boolean;
  /** The transaction that ended it. */
  closedTxid?: string;
}

/**
 * An inscription being created here (see state/mint.ts). It is remembered until
 * it is in a block, because the money is set aside before the inscription
 * exists. The two transactions themselves are in state/mintbox.ts.
 */
export interface OwnMint {
  /** The inscription's id, certain before anything is sent. */
  id: string;
  accountId: string;
  demo: boolean;
  title: string | null;
  contentType: string | null;
  kind: InscriptionKind;
  /** Bytes of content. */
  size: number;
  to: string;
  /** It comes to this burner. */
  mine: boolean;
  postage: number;
  parent: string | null;
  /** What it takes to get the money back. Nothing secret. */
  lock: MintLock;
  /** Unix seconds. */
  createdAt: number;
  /** What still has to reach the network. 'commit': both transactions. 'reveal': the second one. 'sent': nothing. */
  stage: 'commit' | 'reveal' | 'sent';
  /** Why the network said no, in its own words. */
  error?: string;
  tries: number;
  /** ms */
  nextTry: number;
  /** Goes on the market by itself once it is in a block. Agreed to in the Sell sheet. */
  sell?: { price: number; payout: string };
}

/** A signed payment on its way to the network: ours, one handed to us, or one we carry for somebody else. */
export interface HeldTx {
  txid: string;
  hex: string;
  chain: ChainId;
  role: 'mine' | 'theirs' | 'carried';
  accountId: string | null;
  /** Exchange it belongs to. */
  exchange?: string;
  /** ms */
  addedAt: number;
  /** Times the network refused it. */
  tries: number;
  nextTry: number;
}

/**
 * Value or a request passed between two burners. For a give: 'promised' is
 * signed and handed over but not on the network, 'sent' is on the network,
 * 'failed' was refused by it. For an ask: 'open', 'done' or 'declined'.
 */
export interface Exchange {
  id: string;
  accountId: string;
  /** Taproot output key of the other burner, hex. */
  peer: string;
  peerName: string;
  kind: 'give' | 'ask';
  direction: 'in' | 'out';
  chain: ChainId;
  amount: number;
  state: 'promised' | 'sent' | 'failed' | 'open' | 'done' | 'declined';
  txid?: string;
  /** A few words with it, sealed (link-note payload). */
  sealed?: string;
  /** The other side confirmed it has this in hand. */
  delivered?: boolean;
  /** How it travelled. Null: nobody was within reach. */
  route: 'near' | 'far' | null;
  /** Unix seconds. */
  time: number;
  read: boolean;
}

export interface PoolRecord {
  id: string;
  /** The signed pool as it travels (base64url). */
  wire: string;
  /** Set once the finished transaction is on the network. */
  txid?: string;
  addedAt: number;
  hidden?: boolean;
}

export interface PledgeRecord {
  id: string;
  poolId: string;
  wire: string;
  /** Burner in this wallet that made it. Null: somebody else's. */
  accountId: string | null;
  /** The coin behind it turned out to be spent. */
  gone?: boolean;
}

/** Someone within reach of the mesh right now. */
export interface Person {
  /** Mesh ID: new every time they become visible. */
  id: string;
  /** Their wallet's Taproot output key, once proven inside a session. */
  key: string | null;
  name: string;
  hue: number;
  /** False: a phone running plain Bitchat. */
  burner: boolean;
  /** Takes tips and asks at the moment. */
  open: boolean;
  /** 0 to 3, or 0 when they do not share it. */
  warmth: number;
  hops: number;
  via: LinkKind;
  /** ms */
  lastSeen: number;
  session: boolean;
}

export interface TabOffer {
  id: string;
  chain: ChainId;
  budget: number;
  perPayment: number;
  until: number;
}

export interface ChatLine {
  id: string;
  out: boolean;
  text: string;
  time: number;
  delivered?: boolean;
}

export interface NearbyState {
  on: boolean;
  /** Visible but not taking anything when false. */
  open: boolean;
  since: number;
  accountId: string | null;
  links: { id: string; kind: LinkKind; state: 'open' | 'reconnecting' }[];
  people: Record<string, Person>;
  /** Tabs others opened for us, by their key. */
  tabs: Record<string, TabOffer>;
  /** Conversations with plain Bitchat phones. Kept in memory only, like Bitchat's own default was. */
  chats: Record<string, ChatLine[]>;
  /** Connected Nostr relays. */
  relays: number;
}

/** An encrypted note. Only the sealed form is stored; it is opened when shown. */
export interface Note {
  id: string;
  accountId: string;
  /** Taproot output key of the other burner, hex. */
  peer: string;
  direction: 'in' | 'out';
  /** 'near': over the local mesh. 'far': through a Nostr relay. */
  via: 'link' | 'payment' | 'near' | 'far';
  /** Link payload (base64url) or payment-note bytes (hex). */
  sealed: string;
  time: number;
  chain?: ChainId;
  txid?: string;
  amount?: number;
  read: boolean;
}

export interface Recent {
  chain: ChainId;
  address: string;
  label?: string;
  lastUsed: number;
}

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export interface State {
  phase: 'loading' | 'welcome' | 'locked' | 'ready';
  accounts: Account[];
  activeId: string | null;
  settings: Settings;
  data: Record<string, Partial<Record<ChainId, ChainData>>>;
  events: LocalEvent[];
  pending: Pending[];
  sessions: Session[];
  notes: Note[];
  recents: Recent[];
  /** Transactions already checked for payment notes. */
  scanned: string[];
  exchanges: Exchange[];
  held: HeldTx[];
  pools: PoolRecord[];
  pledges: PledgeRecord[];
  listings: OwnListing[];
  mints: OwnMint[];
  /** The person agreed to look at the market during this visit. Asked again every time the wallet opens. */
  marketOpen: boolean;
  /** The same for the swap board. */
  boardOpen: boolean;
  nearby: NearbyState;
  /** Demo only: behave as if there were no internet. */
  pretendOffline: boolean;
  toasts: Toast[];
  hasPin: boolean;
  protection: 'device-key' | 'basic';
  online: boolean;
  /** True once the browser granted persistent storage. */
  persisted: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  privacy: false,
  demo: DEMO_BUILD,
  haptics: true,
  localOnly: false,
  endpoints: { ...DEFAULT_ENDPOINTS },
  safeLine: { bsty: 500_00000000, btc: 50_000 },
  cold: { bsty: '', btc: '' },
  autoLockMin: 5,
  feePreset: 'normal',
  tipPresets: [1_00000000, 5_00000000, 10_00000000, 25_00000000, 100_00000000],
  nearby: { far: false, relays: DEFAULT_RELAYS, carry: true, warmth: true, autoOffMin: 60 },
  onboarded: false,
};

export const EMPTY_CHAIN: ChainData = {
  balances: [],
  utxos: [],
  history: [],
  inscriptions: [],
  fees: null,
  status: { ordinalsOk: true },
  updatedAt: 0,
  error: null,
  loading: false,
};

export const DARK: NearbyState = { on: false, open: true, since: 0, accountId: null, links: [], people: {}, tabs: {}, chats: {}, relays: 0 };

const STATE_KEY = 'gbb:state';
const CACHE_KEY = 'gbb:cache';

let state: State = {
  phase: 'loading',
  accounts: [],
  activeId: null,
  settings: DEFAULT_SETTINGS,
  data: {},
  events: [],
  pending: [],
  sessions: [],
  notes: [],
  recents: [],
  scanned: [],
  exchanges: [],
  held: [],
  pools: [],
  pledges: [],
  listings: [],
  mints: [],
  marketOpen: false,
  boardOpen: false,
  nearby: DARK,
  pretendOffline: false,
  toasts: [],
  hasPin: false,
  protection: 'device-key',
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  persisted: false,
};

const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function getState(): State {
  return state;
}

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  setGate(state.settings.localOnly);
  listeners.forEach((l) => l());
  if (!saveTimer) saveTimer = setTimeout(save, 250);
}

/** Calls `l` after every change. Components use useStore instead. */
export function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Subscribes a component to a slice of the state. Keep selectors cheap and stable. */
export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

/** Updates one chain's data for one burner. */
export function patchChain(accountId: string, chain: ChainId, patch: Partial<ChainData>): void {
  setState((s) => ({
    data: { ...s.data, [accountId]: { ...s.data[accountId], [chain]: { ...(s.data[accountId]?.[chain] ?? EMPTY_CHAIN), ...patch } } },
  }));
}

export function chainData(s: State, accountId: string | null, chain: ChainId): ChainData {
  return (accountId && s.data[accountId]?.[chain]) || EMPTY_CHAIN;
}

export function activeAccount(s: State): Account | null {
  return s.accounts.find((a) => a.id === s.activeId) ?? null;
}

/**
 * An offer of a burner that somebody could still take: on the board, or taken
 * down while the coin has not moved. The demo and the real wallet never see
 * each other's.
 */
export function isOpenOffer(s: State, l: OwnListing, accountId = s.activeId): boolean {
  return l.accountId === accountId && (l.server === 'demo') === s.settings.demo && (l.state === 'active' || l.state === 'hidden');
}
/** The same, and still on the board. */
export const isOnBoard = (s: State, l: OwnListing, accountId = s.activeId): boolean => l.state === 'active' && isOpenOffer(s, l, accountId);

/** Mints of a burner that are not in a block yet. Like offers, the demo's and the real ones never mix. */
export const isOwnMint = (s: State, m: OwnMint, accountId = s.activeId): boolean => m.accountId === accountId && m.demo === s.settings.demo;

/** The person behind a wallet key, if they are within reach right now. */
export function personByKey(s: State, key: string): Person | null {
  return Object.values(s.nearby.people).filter((p) => p.key === key).sort((a, b) => b.lastSeen - a.lastSeen)[0] ?? null;
}

/** The owner wants no connections: local mode, or the demo's made-up outage. */
export function quiet(): boolean {
  return state.settings.localOnly || state.pretendOffline;
}

/** Whether requests to servers can be expected to work. */
export function reachable(): boolean {
  return state.online && !quiet();
}

/* ---------------- persistence ---------------- */

function ls(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function save(): void {
  saveTimer = null;
  const store = ls();
  if (!store || state.phase === 'loading') return;
  const { accounts, activeId, settings, events, pending, sessions, notes, recents, scanned, exchanges, held, pools, pledges, listings, mints } = state;
  try {
    store.setItem(STATE_KEY, JSON.stringify({ accounts, activeId, settings, events: events.slice(0, 300), pending, sessions, notes: notes.slice(0, 500), recents: recents.slice(0, 30), scanned: scanned.slice(-400), exchanges: exchanges.slice(0, 400), held, pools, pledges, listings: listings.slice(0, 200), mints: mints.filter((m) => !m.demo) }));
    // The cache is only for a fast first paint; drop transient flags and keep it small.
    const cache: State['data'] = {};
    for (const a of accounts) {
      cache[a.id] = {};
      for (const c of ['bsty', 'btc'] as ChainId[]) {
        const d = state.data[a.id]?.[c];
        if (d) cache[a.id]![c] = { ...d, loading: false, error: null, history: d.history.slice(0, 60), inscriptions: d.inscriptions.slice(0, 200) };
      }
    }
    store.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* storage full or blocked: the vault is separate, so nothing critical is lost */
  }
}

export function flushSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  save();
}

export function loadPersisted(): void {
  const store = ls();
  if (!store) return;
  try {
    const raw = store.getItem(STATE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<State>;
      state = {
        ...state,
        accounts: p.accounts ?? [],
        activeId: p.activeId ?? null,
        settings: { ...DEFAULT_SETTINGS, ...p.settings, endpoints: { ...DEFAULT_ENDPOINTS, ...p.settings?.endpoints }, safeLine: { ...DEFAULT_SETTINGS.safeLine, ...p.settings?.safeLine }, cold: { ...DEFAULT_SETTINGS.cold, ...p.settings?.cold }, nearby: { ...DEFAULT_SETTINGS.nearby, ...p.settings?.nearby } },
        events: p.events ?? [],
        pending: p.pending ?? [],
        sessions: p.sessions ?? [],
        notes: p.notes ?? [],
        recents: p.recents ?? [],
        scanned: p.scanned ?? [],
        exchanges: p.exchanges ?? [],
        held: p.held ?? [],
        pools: p.pools ?? [],
        pledges: p.pledges ?? [],
        listings: p.listings ?? [],
        mints: p.mints ?? [],
      };
      if (DEMO_BUILD) state.settings.demo = true;
    }
    const cache = store.getItem(CACHE_KEY);
    if (cache && !state.settings.demo) state = { ...state, data: JSON.parse(cache) as State['data'] };
  } catch {
    /* start clean */
  }
  setGate(state.settings.localOnly);
}

/* ---------------- small shared helpers ---------------- */

export function uid(): string {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 14);
}

export function toast(text: string, kind: Toast['kind'] = 'info'): void {
  const t: Toast = { id: uid(), kind, text };
  setState((s) => ({ toasts: [...s.toasts.slice(-2), t] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) })), kind === 'error' ? 6500 : 3600);
}

export function logEvent(e: Omit<LocalEvent, 'id' | 'time'> & { time?: number }): void {
  const ev: LocalEvent = { id: uid(), time: Math.floor(Date.now() / 1000), ...e };
  setState((s) => ({ events: [ev, ...s.events].slice(0, 300) }));
}
