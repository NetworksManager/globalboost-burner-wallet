/**
 * Everything the interface can ask the wallet to do. This is the only module
 * that touches the vault. A private key is decrypted inside `withKey`, used
 * for one job and wiped from memory right after. energy.ts and nearby.ts build
 * on this one and borrow a key the same way, one job at a time.
 */
import { providerFor } from '../chain';
import { demoFaucet, resetDemo } from '../chain/demo';
import { resetDemoMarket } from '../chain/demo-market';
import { LOCAL_MESSAGE } from '../chain/gate';
import { HttpError } from '../chain/http';
import type { HistoryItem, InscriptionCard } from '../chain/types';
import { b64url, keyFromPassphrase, randomBytes, seal, text, unseal, wipe } from '../core/crypto';
import { addressesFor, bytesToHex, generatePrivateKey, hexToBytes, parsePrivateKey, publicKey, taprootKeyOfAddress, taprootOutputKey, toWif, watchList } from '../core/keys';
import { dataOfScript, MAX_PAYMENT_NOTE_BYTES, openLinkNote, openPaymentNote, outputKeyOfScript, readLinkNote, sealLinkNote, sealPaymentNote } from '../core/messaging';
import { burnerHue, burnerName } from '../core/names';
import { CHAIN_IDS, CHAINS, type AddrType, type ChainId } from '../core/networks';
import { checkSession, recordSessionSpend, type Session } from '../core/sessions';
import { buildInscriptionTransfer, buildPayment, buildSweep, carriesOrMay, moneyCoins, TxError, type KeyPair, type TxPlan, type Utxo } from '../core/tx';
import { buildClaimLink, buildNoteLink } from '../core/uri';
import { makeBackup, readBackup, Vault, type BackupBurner, type BackupFile } from '../core/vault';
import { formatCoin, withTicker } from '../core/format';
import { decodePledge } from '../energy/pool';
import { activeAccount, chainData, DEMO_BUILD, EMPTY_CHAIN, flushSave, getState, loadPersisted, logEvent, patchChain, personByKey, quiet, reachable, setState, toast, uid, type Account, type Note, type Pending, type Settings } from './store';
import { haptic } from '../ui/haptics';

let vault: Vault;

/** Real offers outlive a look at the demo or a change of server: they stay signed whatever this wallet shows. */
const withoutDemo = () => getState().listings.filter((l) => l.server !== 'demo');
const realMints = () => getState().mints.filter((m) => !m.demo);

/* ---------------- start-up ---------------- */

export async function boot(): Promise<void> {
  loadPersisted();
  // Demo coins live in memory only, so nothing from an earlier visit can still be pending.
  if (getState().settings.demo) setState({ pending: [], data: {}, held: [], exchanges: [], pools: [], pledges: [], listings: withoutDemo(), mints: realMints() });
  vault = await Vault.open();
  const ids = new Set(await vault.ids());
  // A burner whose key is gone cannot be used: drop it from the list.
  let accounts = getState().accounts.filter((a) => ids.has(a.id));
  setState({ accounts, hasPin: vault.hasPin, protection: vault.protection });
  if (!vault.locked) accounts = await adoptOrphans();
  if (accounts.length === 0 && ids.size === 0) {
    // First visit: a burner is ready before anything is asked.
    await createBurner({ quiet: true });
  }
  const s = getState();
  setState({ activeId: s.accounts.find((a) => a.id === s.activeId)?.id ?? s.accounts[0]?.id ?? null, phase: vault.locked ? 'locked' : 'ready' });
  // Ask the browser not to evict this origin's storage under pressure.
  try {
    if (navigator.storage?.persist) setState({ persisted: (await navigator.storage.persisted()) || (await navigator.storage.persist()) });
  } catch {
    /* not supported */
  }
}

/** Keys that exist in the vault without a list entry (state was cleared) get one again. */
async function adoptOrphans(): Promise<Account[]> {
  const known = new Set(getState().accounts.map((a) => a.id));
  const accounts = [...getState().accounts];
  for (const id of await vault.ids()) {
    if (known.has(id)) continue;
    try {
      const priv = await vault.get(id);
      const pub = publicKey(priv);
      wipe(priv);
      accounts.push({ id, name: burnerName(pub), hue: burnerHue(pub), pub: bytesToHex(pub), createdAt: Date.now() });
    } catch {
      /* unreadable on this device: leave it in the vault */
    }
  }
  setState({ accounts });
  return accounts;
}

export async function withKey<T>(accountId: string, fn: (key: KeyPair) => Promise<T> | T): Promise<T> {
  const account = getState().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error('That burner is not in this browser.');
  const priv = await vault.get(accountId);
  try {
    return await fn({ priv, pub: hexToBytes(account.pub) });
  } finally {
    wipe(priv);
  }
}

export function requireActive(): Account {
  const a = activeAccount(getState());
  if (!a) throw new Error('Create a burner first.');
  return a;
}

/* ---------------- burners ---------------- */

export async function createBurner(opts: { name?: string; quiet?: boolean; activate?: boolean } = {}): Promise<Account> {
  const priv = generatePrivateKey();
  const account = await addKey(priv, opts.name, 'created', opts.activate ?? true);
  wipe(priv);
  if (!opts.quiet) toast(`${account.name} is ready`, 'success');
  return account;
}

export async function importBurner(keyText: string, name?: string): Promise<Account> {
  const priv = parsePrivateKey(keyText);
  const pubHex = bytesToHex(publicKey(priv));
  const existing = getState().accounts.find((a) => a.pub === pubHex);
  if (existing) {
    wipe(priv);
    setState({ activeId: existing.id });
    toast('That key is already one of your burners.');
    return existing;
  }
  const account = await addKey(priv, name, 'imported', true);
  wipe(priv);
  toast(`${account.name} imported`, 'success');
  void refresh(account.id, CHAIN_IDS, { force: true });
  return account;
}

async function addKey(priv: Uint8Array, name: string | undefined, kind: 'created' | 'imported', activate: boolean): Promise<Account> {
  const pub = publicKey(priv);
  const account: Account = { id: uid(), name: name?.trim() || burnerName(pub), hue: burnerHue(pub), pub: bytesToHex(pub), createdAt: Date.now() };
  await vault.put(account.id, priv);
  setState((s) => ({ accounts: [...s.accounts, account], activeId: activate || !s.activeId ? account.id : s.activeId }));
  logEvent({ accountId: account.id, kind, text: kind === 'created' ? 'Burner created in this browser' : 'Burner imported from a key' });
  flushSave();
  return account;
}

export function renameBurner(id: string, name: string): void {
  const clean = name.trim().slice(0, 40);
  if (!clean) return;
  setState((s) => ({ accounts: s.accounts.map((a) => (a.id === id ? { ...a, name: clean } : a)) }));
}

export function switchBurner(id: string): void {
  if (getState().accounts.some((a) => a.id === id)) {
    setState({ activeId: id });
    void refresh(id);
  }
}

/** The private key as WIF and hex, for the export screen. The caller shows it and forgets it. */
export async function exportKey(accountId: string): Promise<{ wif: string; hex: string }> {
  return withKey(accountId, ({ priv }) => {
    logEvent({ accountId, kind: 'security', text: 'Private key shown' });
    return { wif: toWif(priv), hex: bytesToHex(priv) };
  });
}

/** Destroys a burner: the key is removed from the vault and every trace of it from the app. */
export async function burnBurner(accountId: string): Promise<void> {
  await vault.remove(accountId);
  setState((s) => {
    const accounts = s.accounts.filter((a) => a.id !== accountId);
    const data = { ...s.data };
    delete data[accountId];
    return {
      accounts,
      data,
      activeId: s.activeId === accountId ? (accounts[0]?.id ?? null) : s.activeId,
      events: s.events.filter((e) => e.accountId !== accountId),
      pending: s.pending.filter((p) => p.accountId !== accountId),
      sessions: s.sessions.filter((x) => x.accountId !== accountId),
      notes: s.notes.filter((n) => n.accountId !== accountId),
      exchanges: s.exchanges.filter((x) => x.accountId !== accountId),
      // Payments it already signed can still settle: they no longer need the key.
      held: s.held.map((h) => (h.accountId === accountId ? { ...h, accountId: null, role: 'carried' as const } : h)),
      pledges: s.pledges.map((p) => (p.accountId === accountId ? { ...p, accountId: null } : p)),
      listings: s.listings.filter((l) => l.accountId !== accountId),
      mints: s.mints.filter((m) => m.accountId !== accountId),
    };
  });
  flushSave();
}

/* ---------------- PIN and locking ---------------- */

export async function setPin(pin: string | null): Promise<void> {
  await vault.setPin(pin);
  setState({ hasPin: vault.hasPin });
  const a = activeAccount(getState());
  if (a) logEvent({ accountId: a.id, kind: 'security', text: pin ? 'PIN turned on' : 'PIN turned off' });
  toast(pin ? 'PIN is on. The wallet locks when idle.' : 'PIN removed', 'success');
}

export function lock(): void {
  if (!vault.hasPin) return;
  vault.lock();
  setState({ phase: 'locked' });
}

export async function unlock(pin: string): Promise<boolean> {
  const ok = await vault.unlock(pin);
  if (ok) {
    await adoptOrphans();
    setState((s) => ({ phase: 'ready', activeId: s.activeId ?? s.accounts[0]?.id ?? null }));
    void refresh();
  }
  return ok;
}

/* ---------------- settings ---------------- */

export function updateSettings(patch: Partial<Settings>): void {
  const before = getState().settings;
  setState({ settings: { ...before, ...patch } });
  const endpointsChanged = patch.endpoints && JSON.stringify(patch.endpoints) !== JSON.stringify(before.endpoints);
  if ((patch.demo !== undefined && patch.demo !== before.demo) || endpointsChanged) {
    // Different data source: forget what the old one said.
    resetDemo();
    resetDemoMarket();
    setState({ data: {}, pending: [], held: [], exchanges: [], pools: [], pledges: [], listings: withoutDemo(), mints: realMints(), marketOpen: false, boardOpen: false });
    void refresh(undefined, CHAIN_IDS, { force: true });
  }
}

/* ---------------- reading the chain ---------------- */

/** Refreshes that are running, so a second caller waits for the same one instead of starting another. */
const inFlight = new Map<string, Promise<void>>();
const lastInscriptions = new Map<string, number>();

function typeOfOwn(account: Account, chain: ChainId, address: string): AddrType {
  const a = addressesFor(hexToBytes(account.pub), chain);
  return address === a.wpkh ? 'wpkh' : address === a.pkh ? 'pkh' : 'tr';
}

/** Overlays this wallet's own unconfirmed transactions on what the server reports. */
function applyPending(accountId: string, chain: ChainId, utxos: Utxo[], pending = getState().pending): Utxo[] {
  return markPledged(accountId, overlayPending(accountId, chain, utxos, pending));
}

/** Coins promised to a pool stay in the wallet but are not spent as money. */
function markPledged(accountId: string, utxos: Utxo[]): Utxo[] {
  const promised = new Set(getState().pledges.filter((p) => p.accountId === accountId && !p.gone).map((p) => decodePledge(b64url.dec(p.wire))).map((p) => (p ? `${p.txid}:${p.vout}` : '')));
  if (promised.size === 0 && !utxos.some((u) => u.hold === 'pledged')) return utxos;
  return utxos.map((u) => (promised.has(`${u.txid}:${u.vout}`) ? { ...u, hold: 'pledged' as const } : u.hold === 'pledged' ? { ...u, hold: undefined } : u));
}

/** Call after pledges changed, so balances follow at once. */
export function reapplyHolds(accountId: string): void {
  for (const c of CHAIN_IDS) {
    const d = getState().data[accountId]?.[c];
    if (d) patchChain(accountId, c, { utxos: markPledged(accountId, d.utxos) });
  }
}

function overlayPending(accountId: string, chain: ChainId, utxos: Utxo[], pending: Pending[]): Utxo[] {
  const mine = pending.filter((p) => p.accountId === accountId && p.chain === chain);
  if (mine.length === 0) return utxos;
  const spent = new Set(mine.flatMap((p) => p.spent));
  const have = new Set(utxos.map((u) => `${u.txid}:${u.vout}`));
  // An index only knows coins that are in a block. For change that is not, this wallet knows better than any index what it put there.
  const made = new Map(mine.flatMap((p) => p.change).map((c) => [`${c.txid}:${c.vout}`, c]));
  const out = utxos
    .filter((u) => !spent.has(`${u.txid}:${u.vout}`))
    .map((u) => {
      const own = !u.confirmed && (u.hold === 'unchecked' || u.hold === 'small') ? made.get(`${u.txid}:${u.vout}`) : undefined;
      return own ? { ...u, hold: own.hold, inscriptions: own.inscriptions } : u;
    });
  for (const p of mine) {
    for (const c of p.change) {
      const k = `${c.txid}:${c.vout}`;
      if (!have.has(k) && !spent.has(k)) out.push(c);
    }
  }
  return out;
}

function mergeHistory(accountId: string, chain: ChainId, fromServer: HistoryItem[]): HistoryItem[] {
  const ids = new Set(fromServer.map((h) => h.txid));
  const local = getState().pending.filter((p) => p.accountId === accountId && p.chain === chain && !ids.has(p.txid)).map((p) => p.item);
  const t = (h: HistoryItem) => (h.confirmed ? (h.time ?? 0) : Number.MAX_SAFE_INTEGER - (h.time ? 0 : 1));
  return [...local, ...fromServer].sort((a, b) => t(b) - t(a) || (b.time ?? 0) - (a.time ?? 0));
}

export interface RefreshOpts {
  /** Reload everything, including inscriptions. */
  force?: boolean;
}

/** Loads balances, coins, history, fees and inscriptions for a burner. Safe to call often. */
export async function refresh(accountId?: string | null, chains: ChainId[] = CHAIN_IDS, opts: RefreshOpts = {}): Promise<void> {
  const account = getState().accounts.find((a) => a.id === (accountId ?? getState().activeId));
  if (!account || getState().phase !== 'ready' || quiet()) return;
  await Promise.all(chains.map((c) => refreshChain(account, c, opts)));
}

function refreshChain(account: Account, chain: ChainId, opts: RefreshOpts): Promise<void> {
  const key = `${account.id}:${chain}`;
  const running = inFlight.get(key);
  if (running) return running;
  const job = loadChain(account, chain, opts, key).finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

/** Makes sure a chain's coins were loaded recently before a transaction is built from them. */
export async function ensureFresh(accountId: string, chain: ChainId, maxAgeMs = 60_000): Promise<void> {
  const d = chainData(getState(), accountId, chain);
  // Without a connection the last known coins are the best there is. Payments built on them say so.
  if (!reachable() && d.updatedAt > 0) return;
  if (d.updatedAt === 0 || Date.now() - d.updatedAt > maxAgeMs) await refresh(accountId, [chain]);
}

async function loadChain(account: Account, chain: ChainId, opts: RefreshOpts, key: string): Promise<void> {
  const before = chainData(getState(), account.id, chain);
  const outAtStart = new Map(getState().pending.map((p) => [p.txid, !p.held]));
  patchChain(account.id, chain, { loading: true });
  try {
    const provider = providerFor(chain);
    const watch = watchList(hexToBytes(account.pub), chain);
    const [balances, fees] = await Promise.all([provider.getBalances(watch), provider.getFees().catch(() => before.fees)]);
    // Only addresses that have ever been used need their coins and history loaded.
    const active = watch.filter((w) => balances.some((b) => b.address === w.address && (b.txCount > 0 || b.confirmed > 0 || b.pending !== 0 || (b.inscriptionCount ?? 0) > 0)));
    const ownPending = new Set(getState().pending.filter((p) => p.accountId === account.id && p.chain === chain).map((p) => p.txid));
    let utxos: Utxo[] = [];
    let status = before.status;
    let history: HistoryItem[] = [];
    if (active.length > 0) {
      const [u, h] = await Promise.all([provider.getUtxos(active, ownPending), provider.getHistory(active)]);
      utxos = u.utxos;
      status = u.status;
      history = h;
    } else {
      status = { ordinalsOk: true };
    }

    const confirmed = new Set(history.filter((h) => h.confirmed).map((h) => h.txid));
    const reported = new Set(history.map((h) => h.txid));
    // A broadcast the server still does not know after two minutes was dropped: stop counting on its change.
    const nowS = Date.now() / 1000;
    for (const p of getState().pending.filter((x) => x.accountId === account.id && x.chain === chain && !x.seen && !x.held && !reported.has(x.txid) && nowS - x.time > 120)) {
      const known = await provider.getTx(p.txid).then(() => true, (e: { status?: number }) => (e?.status === 404 ? false : true));
      if (!known) {
        setState((s) => ({ pending: s.pending.filter((x) => x.txid !== p.txid) }));
        toast('A payment was not accepted by the network and has been cancelled. Your coins are back.', 'error');
      }
    }

    const merged = mergeHistory(account.id, chain, history);
    announceIncoming(account, chain, before.history, merged, before.updatedAt > 0);

    // Inscriptions: on first load, when asked, when the set of inscribed coins changed, or every few minutes.
    const inscribedNow = utxos.filter((u) => u.inscriptions.length).map((u) => `${u.txid}:${u.vout}`).sort().join();
    const inscribedBefore = before.utxos.filter((u) => u.inscriptions.length).map((u) => `${u.txid}:${u.vout}`).sort().join();
    // Something made or bought here has just reached a block: only now does the index know its number.
    const landed = getState().pending.some((p) => p.accountId === account.id && p.chain === chain && !!p.arriving?.length && confirmed.has(p.txid));
    const due = landed || Date.now() - (lastInscriptions.get(key) ?? 0) > 5 * 60_000;
    let inscriptions = before.inscriptions;
    if (active.length === 0) inscriptions = [];
    else if (opts.force || before.updatedAt === 0 || inscribedNow !== inscribedBefore || due) {
      try {
        inscriptions = await provider.getInscriptions(active);
        lastInscriptions.set(key, Date.now());
      } catch {
        /* keep the last known list, and ask again next time when something new should be on it */
        if (landed) lastInscriptions.delete(key);
      }
    }
    // What a purchase is bringing in is ours already, even though the index only sees it once it is in a block.
    const listed = new Set(inscriptions.map((i) => i.id));
    const arriving = getState().pending.filter((p) => p.accountId === account.id && p.chain === chain && !confirmed.has(p.txid)).flatMap((p) => p.arriving ?? []).filter((c) => !listed.has(c.id));
    if (arriving.length) inscriptions = [...arriving, ...inscriptions];

    // Balance and pending entries change in one step, so a payment is never counted twice or not at all in between.
    setState((s) => {
      const cutoff = Date.now() / 1000 - 3 * 86400;
      const mine = (p: Pending) => p.accountId === account.id && p.chain === chain;
      const pending = s.pending
        // The chain has them, or three days have passed.
        .filter((p) => !(mine(p) && (confirmed.has(p.txid) || (p.time < cutoff && !p.held))))
        // Entries the server now reports are already counted in its balance. Not so for one that went out while
        // this was loading: the balance was read before it, the history after it. The next load has both.
        .map((p) => (mine(p) && !p.seen && reported.has(p.txid) && outAtStart.get(p.txid) === !p.held ? { ...p, seen: true } : p));
      const data = { ...EMPTY_CHAIN, ...s.data[account.id]?.[chain], balances, utxos: applyPending(account.id, chain, utxos, pending), history: merged, inscriptions, fees: fees ?? null, status, updatedAt: Date.now(), error: null, loading: false };
      return { pending, data: { ...s.data, [account.id]: { ...s.data[account.id], [chain]: data } } };
    });
    void scanForNotes(account, chain, merged);
  } catch (e) {
    patchChain(account.id, chain, { loading: false, error: (e as Error).message || 'Could not load data.' });
  }
}

/** Whether a transaction is a buyer completing one of this burner's offers. Before it is in a block, only the amount gives it away. */
function isSale(accountId: string, h: HistoryItem): boolean {
  return h.chain === 'bsty' && getState().listings.some((l) => l.accountId === accountId && l.payoutMine && l.state !== 'moved' && (l.server === 'demo') === getState().settings.demo && (h.confirmed ? h.inscriptions.some((i) => i.id === l.inscriptionId) : h.delta === l.price - l.postage));
}

function announceIncoming(account: Account, chain: ChainId, before: HistoryItem[], after: HistoryItem[], loadedBefore: boolean): void {
  if (!loadedBefore) return;
  const known = new Set(before.map((h) => h.txid));
  const ours = new Set(getState().pending.map((p) => p.txid));
  for (const h of after) {
    if (known.has(h.txid) || ours.has(h.txid) || h.delta <= 0) continue;
    // Somebody took an offer of ours. The market tells that story itself (see market.ts).
    if (isSale(account.id, h)) continue;
    const withOrdinal = h.inscriptions.length > 0;
    logEvent({ accountId: account.id, kind: withOrdinal ? 'ordinal-received' : 'received', chain, txid: h.txid, amount: h.delta, text: withOrdinal ? 'Inscription received' : 'Payment received' });
    if (account.id === getState().activeId) {
      // Privacy mode keeps amounts off the screen, pop-ups included.
      toast(withOrdinal ? `Inscription received on ${CHAINS[chain].name}` : getState().settings.privacy ? `Payment received on ${CHAINS[chain].name}` : `Received ${withTicker(h.delta, chain)}`, 'success');
      haptic('success');
    }
  }
}

/* ---------------- balances, as the interface shows them ---------------- */

export interface Totals {
  /** Everything at the burner's addresses, confirmed and arriving. */
  total: number;
  /** What can be sent right now. */
  spendable: number;
  /** Value sitting under inscriptions and other held coins. */
  held: number;
  /** Arriving or leaving, not yet in a block. */
  pending: number;
}

export function totalsOf(d = EMPTY_CHAIN, pending: Pending[] = [], accountId?: string, chain?: ChainId): Totals {
  // Our own broadcasts that the server has not reported yet.
  const optimistic = pending.filter((p) => p.accountId === accountId && p.chain === chain && !p.seen).reduce((n, p) => n + p.item.delta, 0);
  const confirmed = d.balances.reduce((n, b) => n + b.confirmed, 0);
  const pend = d.balances.reduce((n, b) => n + b.pending, 0);
  const held = d.utxos.filter(carriesOrMay).reduce((n, u) => n + u.value, 0);
  return { total: Math.max(0, confirmed + pend + optimistic), spendable: moneyCoins(d.utxos).reduce((n, u) => n + u.value, 0), held, pending: pend + optimistic };
}

export function feeRateFor(chain: ChainId, preset: Settings['feePreset'] = getState().settings.feePreset, accountId: string | null = getState().activeId): number {
  const fees = chainData(getState(), accountId, chain).fees;
  if (!fees) return CHAINS[chain].minFeeRate;
  return Math.max(CHAINS[chain].minFeeRate, fees[preset]);
}

/* ---------------- sending ---------------- */

export interface PaymentArgs {
  chain: ChainId;
  to: string;
  amount: number | 'max';
  feeRate: number;
  /** A short private note for the recipient, encrypted to their Taproot address. */
  noteText?: string;
  accountId?: string;
}

/** Builds and signs a payment. Nothing is sent until `sendPlan`. */
export async function planPayment(a: PaymentArgs): Promise<TxPlan> {
  const account = getState().accounts.find((x) => x.id === (a.accountId ?? getState().activeId)) ?? requireActive();
  const provider = providerFor(a.chain);
  await ensureFresh(account.id, a.chain);
  let utxos = chainData(getState(), account.id, a.chain).utxos;
  return withKey(account.id, async (key) => {
    let note: Uint8Array | undefined;
    if (a.noteText?.trim()) {
      const their = taprootKeyOfAddress(a.to);
      if (!their) throw new TxError('Private notes can only go to Taproot addresses (gb1p... or bc1p...).', 'address');
      if (text.enc(a.noteText.trim()).length > MAX_PAYMENT_NOTE_BYTES) throw new TxError(`A note sent with a payment can be up to ${MAX_PAYMENT_NOTE_BYTES} characters.`, 'amount');
      note = sealPaymentNote(key.priv, key.pub, their, a.noteText.trim());
      // The recipient learns who wrote the note from the first input, so it must be a Taproot coin.
      utxos = utxos.filter((u) => u.type === 'tr' || u.hold);
    }
    return buildPayment({ chain: a.chain, key, utxos, to: a.to.trim(), amount: a.amount, feeRate: a.feeRate, note, getRawTx: provider.getRawTx });
  });
}

export async function planInscriptionSend(chain: ChainId, inscriptionId: string, to: string, feeRate: number): Promise<TxPlan> {
  const account = requireActive();
  const provider = providerFor(chain);
  await ensureFresh(account.id, chain);
  const utxos = chainData(getState(), account.id, chain).utxos;
  const coin = utxos.find((u) => u.inscriptions.some((i) => i.id === inscriptionId));
  if (!coin) throw new TxError('The coin that carries this inscription is not in this burner right now. Refresh and try again.');
  return withKey(account.id, (key) => buildInscriptionTransfer({ chain, key, utxos, coin, to: to.trim(), feeRate, getRawTx: provider.getRawTx }));
}

export async function planSweep(chain: ChainId, to: string, ordinalsTo: string | undefined, includeHeld: boolean, feeRate: number, accountId?: string): Promise<TxPlan> {
  const account = getState().accounts.find((x) => x.id === accountId) ?? requireActive();
  const provider = providerFor(chain);
  // A sweep must see every coin: always read the chain right before building it.
  await ensureFresh(account.id, chain, 5_000);
  // Coins promised to a pool go too: moving them is how a pledge is taken back.
  const utxos = chainData(getState(), account.id, chain).utxos.map((u) => (u.hold === 'pledged' ? { ...u, hold: undefined } : u));
  return withKey(account.id, (key) => buildSweep({ chain, key, utxos, to: to.trim(), ordinalsTo: ordinalsTo?.trim() || undefined, includeHeld, feeRate, getRawTx: provider.getRawTx }));
}

export interface SendMeta {
  accountId?: string;
  /** Shown in the activity log. */
  label?: string;
  kind?: 'sent' | 'ordinal-sent' | 'swept' | 'shared' | 'bought' | 'minted';
  /** Without a connection, keep the signed payment and send it when there is one, instead of failing. */
  holdIfOffline?: boolean;
  /** Exchange this payment belongs to. */
  exchange?: string;
  /** Another way to the network than the chain's own server. */
  broadcast?: (hex: string) => Promise<string>;
  /** What a purchase or a mint brings in, for the gallery. */
  arriving?: InscriptionCard[];
}

/** True when a request failed because nothing answered, rather than because the answer was no. */
export function isUnreachable(e: unknown): boolean {
  return e instanceof HttpError ? e.status === 0 : e instanceof TypeError;
}

/** Broadcasts a plan exactly as previewed and records it locally. Returns the transaction id. */
export async function sendPlan(plan: TxPlan, meta: SendMeta = {}): Promise<string> {
  const account = getState().accounts.find((x) => x.id === (meta.accountId ?? getState().activeId)) ?? requireActive();
  const provider = providerFor(plan.chain);
  let txid = plan.txid;
  let held = false;
  // Something that cannot wait in hand (an inscription, a sweep, a purchase) does not leave in local mode at all.
  if (getState().settings.localOnly && !meta.holdIfOffline) throw new Error(`${LOCAL_MESSAGE} Turn it off to send this.`);
  try {
    if (!reachable() && meta.holdIfOffline) throw new HttpError('No connection.', 0);
    txid = (await (meta.broadcast ?? provider.broadcast)(plan.hex)) || plan.txid;
  } catch (e) {
    if (!meta.holdIfOffline || !isUnreachable(e)) throw e;
    held = true;
  }
  return recordSent(plan, { ...meta, accountId: account.id }, { txid, held });
}

/** Writes down a transaction that is on its way: the balance, the gallery and the activity list follow at once. */
export function recordSent(plan: TxPlan, meta: SendMeta = {}, { txid = plan.txid, held = false }: { txid?: string; held?: boolean } = {}): string {
  const account = getState().accounts.find((x) => x.id === (meta.accountId ?? getState().activeId)) ?? requireActive();
  const nowS = Math.floor(Date.now() / 1000);
  const recipients = plan.outputs.filter((o) => !o.mine && o.address).map((o) => o.address!);
  const moved = plan.outputs.filter((o) => !o.mine).flatMap((o) => o.inscriptions);
  const own = plan.inputs.filter((i) => !i.foreign);
  const item: HistoryItem = {
    chain: plan.chain, txid, time: nowS, height: null, confirmed: false,
    // What this burner's own coins lose: the same sum the explorer makes. A purchase brings in the seller's coin.
    delta: plan.outputs.filter((o) => o.mine).reduce((n, o) => n + o.value, 0) - own.reduce((n, i) => n + i.value, 0),
    fee: plan.fee, others: [...new Set(recipients)].slice(0, 4),
    inscriptions: (plan.kind === 'purchase' ? plan.outputs.flatMap((o) => o.inscriptions) : plan.kind === 'reveal' ? plan.outputs[0].inscriptions : moved).map((id) => ({ id, kind: meta.arriving?.find((c) => c.id === id)?.kind })), hasData: plan.outputs.some((o) => o.role === 'note'),
  };
  const pending: Pending = {
    accountId: account.id, chain: plan.chain, txid, time: nowS,
    spent: own.map((i) => `${i.txid}:${i.vout}`),
    change: plan.outputs.flatMap((o, vout): Utxo[] =>
      o.mine && o.address
        ? [{ txid, vout, value: o.value, address: o.address, type: typeOfOwn(account, plan.chain, o.address), confirmed: false, height: null, inscriptions: o.inscriptions.map((id) => ({ id })), hold: o.inscriptions.length ? 'inscription' : o.role === 'inscription' ? 'unchecked' : undefined }]
        : [],
    ),
    item,
    ...(held ? { held } : {}),
    ...(meta.arriving?.length ? { arriving: meta.arriving } : {}),
  };
  if (held) setState((s) => ({ held: [...s.held, { txid, hex: plan.hex, chain: plan.chain, role: 'mine', accountId: account.id, exchange: meta.exchange, addedAt: Date.now(), tries: 0, nextTry: 0 }] }));
  const kind = meta.kind ?? (plan.kind === 'inscription' ? 'ordinal-sent' : plan.kind === 'sweep' ? 'swept' : plan.kind === 'purchase' ? 'bought' : 'sent');
  setState((s) => {
    // The address of a lock, or of coins set aside, is for that once. Nobody should be offered it to pay to.
    const recents = [...recipients.map((address) => ({ chain: plan.chain, address, label: meta.label, lastUsed: Date.now() })), ...s.recents.filter((r) => !(r.chain === plan.chain && recipients.includes(r.address)))].slice(0, 30);
    // Spending a pledged coin voids the pledge.
    const gone = new Set(pending.spent);
    const pledges = s.pledges.filter((p) => {
      const d = p.accountId === account.id ? decodePledge(b64url.dec(p.wire)) : null;
      return !d || !gone.has(`${d.txid}:${d.vout}`);
    });
    return { pledges, pending: [pending, ...s.pending], recents: kind === 'swept' || kind === 'shared' || kind === 'bought' || kind === 'minted' || plan.kind === 'split' || plan.kind === 'lock' || plan.kind === 'commit' ? s.recents : recents };
  });
  logEvent({
    accountId: account.id, kind, chain: plan.chain, txid, amount: plan.sent,
    text: meta.label ?? (kind === 'ordinal-sent' ? 'Inscription sent' : kind === 'swept' ? 'Swept to another wallet' : 'Payment sent'),
  });
  const noteOut = plan.outputs.find((o) => o.role === 'note');
  if (noteOut?.data && recipients[0]) {
    // Keep our own sealed copy so the conversation shows what was written.
    const their = taprootKeyOfAddress(recipients[0]);
    if (their) addNote({ accountId: account.id, peer: bytesToHex(their), direction: 'out', via: 'payment', sealed: noteOut.data, time: nowS, chain: plan.chain, txid, amount: plan.sent, read: true });
  }
  // Show the new state at once, then let the server catch up.
  const d = chainData(getState(), account.id, plan.chain);
  const gone = new Set(moved);
  patchChain(account.id, plan.chain, {
    utxos: applyPending(account.id, plan.chain, d.utxos),
    history: mergeHistory(account.id, plan.chain, d.history.filter((h) => h.txid !== txid)),
    inscriptions: [...(meta.arriving ?? []), ...(gone.size ? d.inscriptions.filter((i) => !gone.has(i.id)) : d.inscriptions)],
  });
  // Re-read the gallery from the server on the next refresh.
  lastInscriptions.delete(`${account.id}:${plan.chain}`);
  flushSave();
  setTimeout(() => void refresh(account.id, [plan.chain]), 2500);
  return txid;
}

/* ---------------- sessions ---------------- */

export function createSession(input: { label: string; chain: ChainId; budget: number; perPayment: number; durationMs: number; allow: string[]; origin: string | null; near?: Session['near'] }): Session {
  const account = requireActive();
  const s: Session = {
    id: uid(), accountId: account.id, label: input.label.trim().slice(0, 60) || 'Session', origin: input.origin, chain: input.chain,
    createdAt: Date.now(), expiresAt: Date.now() + input.durationMs, budget: input.budget, spent: 0, perPayment: Math.min(input.perPayment, input.budget),
    allow: input.allow.map((a) => a.trim()).filter(Boolean), revoked: false, payments: 0, ...(input.near ? { near: input.near } : {}),
  };
  setState((st) => ({ sessions: [s, ...st.sessions].slice(0, 40) }));
  logEvent({ accountId: account.id, kind: 'session', chain: s.chain, text: `Session started: ${s.label}` });
  return s;
}

export function endSession(id: string): void {
  setState((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, revoked: true } : x)) }));
}

/**
 * Pays under a session without asking. Throws with the reason when the payment
 * is outside the session's scope; the caller then falls back to the normal flow.
 */
export async function payWithSession(sessionId: string, to: string, amount: number, origin: string | null): Promise<string> {
  return spendUnderSession(sessionId, to, amount, origin, (plan, s) => sendPlan(plan, { accountId: s.accountId, label: `${s.label} (session)` }));
}

/** Builds a payment, checks it against a session and hands the signed plan to `send`. Gives the budget back when that fails. */
export async function spendUnderSession<T>(sessionId: string, to: string, amount: number, origin: string | null, send: (plan: TxPlan, s: Session) => Promise<T>): Promise<T> {
  const s = getState().sessions.find((x) => x.id === sessionId);
  if (!s) throw new Error('That session does not exist.');
  const request = () => ({ chain: s.chain, to, amount, origin, present: !!s.near && !!personByKey(getState(), s.near.key) });
  const early = checkSession(s, request(), 0);
  if (!early.ok) throw new Error(early.reason);
  await ensureFresh(s.accountId, s.chain);
  const plan = await planPayment({ chain: s.chain, to, amount, feeRate: feeRateFor(s.chain, 'normal', s.accountId), accountId: s.accountId });
  // Check again with the real fee, against the freshest copy of the session.
  const fresh = getState().sessions.find((x) => x.id === sessionId)!;
  const verdict = checkSession(fresh, request(), plan.fee);
  if (!verdict.ok) throw new Error(verdict.reason);
  setState((st) => ({ sessions: st.sessions.map((x) => (x.id === sessionId ? recordSessionSpend(x, amount, plan.fee) : x)) }));
  try {
    return await send(plan, s);
  } catch (e) {
    // Not sent: give the budget back.
    setState((st) => ({ sessions: st.sessions.map((x) => (x.id === sessionId ? { ...x, spent: Math.max(0, x.spent - amount - plan.fee), payments: Math.max(0, x.payments - 1) } : x)) }));
    throw e;
  }
}

/* ---------------- encrypted notes ---------------- */

export function addNote(n: Omit<Note, 'id'>): void {
  setState((s) => {
    if (s.notes.some((x) => x.sealed === n.sealed && x.accountId === n.accountId)) return {};
    return { notes: [{ ...n, id: uid() }, ...s.notes].slice(0, 500) };
  });
}

/** Seals a note to another burner's Taproot address and returns a link to share. */
export async function writeLinkNote(peerAddress: string, message: string): Promise<string> {
  const account = requireActive();
  const their = taprootKeyOfAddress(peerAddress.trim());
  if (!their) throw new Error('Notes go to Taproot addresses (gb1p... or bc1p...). Ask for the address shown on their Receive screen.');
  if (!message.trim()) throw new Error('Write a note first.');
  const sealed = await withKey(account.id, (k) => sealLinkNote(k.priv, k.pub, their, message.trim()));
  addNote({ accountId: account.id, peer: bytesToHex(their), direction: 'out', via: 'link', sealed, time: Math.floor(Date.now() / 1000), read: true });
  logEvent({ accountId: account.id, kind: 'note', text: 'Encrypted note written' });
  return buildNoteLink(sealed);
}

/** Opens a note link with whichever burner it was written for. Returns where to find it, or null. */
export async function receiveLinkNote(payload: string): Promise<{ accountId: string; peer: string } | null> {
  for (const account of getState().accounts) {
    const opened = await withKey(account.id, (k) => openLinkNote(k.priv, k.pub, payload));
    if (opened) {
      const peer = bytesToHex(opened.senderKey);
      // Our own note opened on the device that wrote it: nothing new to store.
      if (peer !== bytesToHex(taprootOutputKey(hexToBytes(account.pub)))) {
        addNote({ accountId: account.id, peer, direction: 'in', via: 'link', sealed: payload.trim(), time: Math.floor(Date.now() / 1000), read: false });
        logEvent({ accountId: account.id, kind: 'note', text: 'Encrypted note received' });
      }
      return { accountId: account.id, peer };
    }
  }
  return null;
}

/** Decrypts the words of one conversation for display: notes by their id, exchanges as "give:<id>" or "ask:<id>". */
export async function openThread(accountId: string, peer: string): Promise<Record<string, string>> {
  const notes = getState().notes.filter((n) => n.accountId === accountId && n.peer === peer);
  const exchanges = getState().exchanges.filter((x) => x.accountId === accountId && x.peer === peer);
  const peerKey = hexToBytes(peer);
  const out: Record<string, string> = {};
  await withKey(accountId, (k) => {
    for (const n of notes) {
      const plain = n.via === 'payment' ? openPaymentNote(k.priv, k.pub, peerKey, hexToBytes(n.sealed)) : readLinkNote(k.priv, k.pub, peerKey, n.sealed);
      out[n.id] = plain ?? '(this note could not be opened)';
    }
    // Words that came with a payment or a request.
    for (const x of exchanges) if (x.sealed) out[`${x.kind}:${x.id}`] = readLinkNote(k.priv, k.pub, peerKey, x.sealed) ?? '';
  });
  const mine = (n: { accountId: string; peer: string }) => n.accountId === accountId && n.peer === peer;
  if (notes.some((n) => !n.read) || exchanges.some((x) => !x.read)) {
    setState((s) => ({ notes: s.notes.map((n) => (mine(n) && !n.read ? { ...n, read: true } : n)), exchanges: s.exchanges.map((x) => (mine(x) && !x.read ? { ...x, read: true } : x)) }));
  }
  return out;
}

/** Looks inside payments that carry data for notes written to (or by) this burner. */
async function scanForNotes(account: Account, chain: ChainId, history: HistoryItem[]): Promise<void> {
  const scanned = new Set(getState().scanned);
  const todo = history.filter((h) => h.hasData && !scanned.has(h.txid)).slice(0, 8);
  if (todo.length === 0 || vault.locked) return;
  const provider = providerFor(chain);
  const mine = new Set(Object.values(addressesFor(hexToBytes(account.pub), chain)));
  for (const h of todo) {
    try {
      const tx = await provider.getTx(h.txid);
      const data = tx.outputs.map((o) => dataOfScript(o.scriptHex)).find((d) => d && d.length >= 32);
      if (data) {
        // Incoming: the writer is the first input. Outgoing: the reader is the first Taproot output that is not ours.
        const incoming = h.delta > 0;
        const otherScript = incoming ? tx.inputs[0]?.scriptHex : tx.outputs.find((o) => o.address && !mine.has(o.address) && outputKeyOfScript(o.scriptHex))?.scriptHex;
        const other = otherScript ? outputKeyOfScript(otherScript) : null;
        if (other) {
          const plain = await withKey(account.id, (k) => openPaymentNote(k.priv, k.pub, other, data));
          if (plain !== null) {
            addNote({ accountId: account.id, peer: bytesToHex(other), direction: incoming ? 'in' : 'out', via: 'payment', sealed: bytesToHex(data), time: h.time ?? Math.floor(Date.now() / 1000), chain, txid: h.txid, amount: Math.abs(h.delta), read: !incoming });
            if (incoming) toast('A private note arrived with a payment', 'success');
          }
        }
      }
      if (h.confirmed) setState((s) => ({ scanned: [...s.scanned, h.txid].slice(-400) }));
    } catch {
      /* try again on the next refresh */
    }
  }
}

/* ---------------- sharing a temporary burner ---------------- */

export interface GiftPayload {
  v: 1;
  /** WIF private key of the temporary burner. */
  k: string;
  n: string;
  c: ChainId;
  /** Units it was funded with, for display only. */
  a: number;
}

/**
 * Makes a brand-new burner to hand to someone else. It is also kept in this
 * wallet's list, so an unclaimed gift can be swept back.
 */
export async function createGiftBurner(name: string): Promise<{ account: Account; addresses: Record<ChainId, string> }> {
  const account = await createBurner({ name: name.trim() || undefined, quiet: true, activate: false });
  const pub = hexToBytes(account.pub);
  return { account, addresses: { bsty: addressesFor(pub, 'bsty').tr, btc: addressesFor(pub, 'btc').tr } };
}

/** The link that carries the temporary burner. With a passphrase the key inside is encrypted. */
export async function giftLink(accountId: string, chain: ChainId, amount: number, passphrase?: string): Promise<string> {
  const account = getState().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error('That burner is gone.');
  const payload: GiftPayload = await withKey(accountId, ({ priv }) => ({ v: 1, k: toWif(priv), n: account.name, c: chain, a: amount }));
  const json = text.enc(JSON.stringify(payload));
  if (passphrase) {
    const salt = randomBytes(16);
    const key = await keyFromPassphrase(passphrase, salt);
    const sealed = await seal(key, json);
    const all = new Uint8Array(16 + sealed.length);
    all.set(salt);
    all.set(sealed, 16);
    return buildClaimLink('p' + b64url.enc(all));
  }
  return buildClaimLink('o' + b64url.enc(json));
}

export function giftNeedsPassphrase(payload: string): boolean {
  return payload.startsWith('p');
}

export async function readGift(payload: string, passphrase?: string): Promise<GiftPayload> {
  try {
    let json: Uint8Array;
    if (payload.startsWith('p')) {
      const all = b64url.dec(payload.slice(1));
      const key = await keyFromPassphrase(passphrase ?? '', all.slice(0, 16));
      json = await unseal(key, all.slice(16));
    } else if (payload.startsWith('o')) json = b64url.dec(payload.slice(1));
    else throw new Error('bad');
    const p = JSON.parse(text.dec(json)) as GiftPayload;
    if (p.v !== 1 || typeof p.k !== 'string') throw new Error('bad');
    parsePrivateKey(p.k);
    return p;
  } catch {
    throw new Error(payload.startsWith('p') ? 'Wrong passphrase, or the link is damaged.' : 'This link is damaged.');
  }
}

/** What a key holds right now, without importing it. */
export async function inspectKey(wif: string): Promise<Record<ChainId, { total: number; utxos: Utxo[]; inscriptions: number; error?: string }>> {
  const priv = parsePrivateKey(wif);
  const pub = publicKey(priv);
  wipe(priv);
  const out = {} as Record<ChainId, { total: number; utxos: Utxo[]; inscriptions: number; error?: string }>;
  await Promise.all(
    CHAIN_IDS.map(async (chain) => {
      try {
        const watch = watchList(pub, chain);
        const provider = providerFor(chain);
        const balances = await provider.getBalances(watch);
        const active = watch.filter((w) => balances.some((b) => b.address === w.address && (b.confirmed > 0 || b.pending !== 0 || b.txCount > 0)));
        const utxos = active.length ? (await provider.getUtxos(active, new Set())).utxos : [];
        out[chain] = { total: balances.reduce((n, b) => n + b.confirmed + b.pending, 0), utxos, inscriptions: utxos.reduce((n, u) => n + u.inscriptions.length, 0) };
      } catch (e) {
        out[chain] = { total: 0, utxos: [], inscriptions: 0, error: (e as Error).message };
      }
    }),
  );
  return out;
}

/** Moves everything a foreign key holds on one chain into the active burner. */
export async function sweepKeyIntoActive(wif: string, chain: ChainId, utxos: Utxo[]): Promise<TxPlan> {
  const account = requireActive();
  const priv = parsePrivateKey(wif);
  try {
    const to = addressesFor(hexToBytes(account.pub), chain).tr;
    const provider = providerFor(chain);
    // Unconfirmed coins of a claimed burner are still safe to move: they are being claimed whole.
    const usable = utxos.map((u) => (u.hold === 'unconfirmed' ? { ...u, hold: undefined } : u));
    const plan = await buildSweep({ chain, key: { priv, pub: publicKey(priv) }, utxos: usable, to, includeHeld: true, feeRate: feeRateFor(chain, 'normal'), getRawTx: provider.getRawTx });
    await provider.broadcast(plan.hex);
    logEvent({ accountId: account.id, kind: 'claimed', chain, txid: plan.txid, amount: plan.sent, text: 'Claimed from a shared burner' });
    setTimeout(() => void refresh(account.id, [chain], { force: true }), 2000);
    return plan;
  } finally {
    wipe(priv);
  }
}

/* ---------------- backup ---------------- */

export async function exportBackup(passphrase: string): Promise<BackupFile> {
  const burners: BackupBurner[] = [];
  for (const a of getState().accounts) burners.push(await withKey(a.id, ({ priv }) => ({ name: a.name, wif: toWif(priv), createdAt: a.createdAt })));
  const file = await makeBackup(burners, passphrase);
  const active = activeAccount(getState());
  if (active) logEvent({ accountId: active.id, kind: 'backup', text: `Encrypted backup made (${burners.length} burner${burners.length === 1 ? '' : 's'})` });
  return file;
}

export async function importBackup(file: unknown, passphrase: string): Promise<number> {
  const burners = await readBackup(file, passphrase);
  let added = 0;
  for (const b of burners) {
    const priv = parsePrivateKey(b.wif);
    const pubHex = bytesToHex(publicKey(priv));
    if (!getState().accounts.some((a) => a.pub === pubHex)) {
      await addKey(priv, b.name, 'imported', false);
      added++;
    }
    wipe(priv);
  }
  void refresh();
  return added;
}

/* ---------------- demo helpers ---------------- */

export function dropDemoCoins(chain: ChainId): void {
  const account = requireActive();
  if (!getState().settings.demo) return;
  const value = chain === 'bsty' ? 250_00000000 : 60_000;
  demoFaucet(chain, addressesFor(hexToBytes(account.pub), chain).tr, value);
  toast(`Demo: ${formatCoin(value)} ${CHAINS[chain].ticker} on its way`);
  void refresh(account.id, [chain]);
}

export const isDemoBuild = DEMO_BUILD;
