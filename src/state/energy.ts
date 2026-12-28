/**
 * Giving, asking, tabs and pools: what moves between two burners and what it
 * does to this wallet.
 *
 * The rule behind all of it: a signed payment is the message. A give hands the
 * other side the finished transaction. With a connection it is already on the
 * network when it arrives. Without one, both sides keep it, neighbours who
 * agreed to help carry it too, and whoever gets a connection first puts it on
 * the network for everybody.
 */
import { providerFor } from '../chain';
import { HttpError } from '../chain/http';
import { sha256 } from '@noble/hashes/sha2.js';
import { b64url, randomBytes, text } from '../core/crypto';
import { formatCoin, withTicker } from '../core/format';
import { addressesFor, bytesToHex, hexToBytes, taprootOutputKey } from '../core/keys';
import { sealLinkNote } from '../core/messaging';
import { CHAINS, type ChainId } from '../core/networks';
import { sessionActive, type Session } from '../core/sessions';
import { buildPayment, moneyCoins, type TxPlan, type Utxo } from '../core/tx';
import { buildNoteLink } from '../core/uri';
import { assemble, checkPledge, completes, coinFor, createPool, decodePledge, decodePool, encodePledge, encodePool, gathered, makePledge, minPledge, remaining, target, type Pledge, type Pool } from '../energy/pool';
import { readHandedTx } from '../energy/promise';
import { MAX_TX_BYTES } from '../energy/protocol';
import { haptic } from '../ui/haptics';
import { addNote, burnBurner, createGiftBurner, createSession, endSession, feeRateFor, giftLink, isUnreachable, planPayment, reapplyHolds, refresh, requireActive, sendPlan, spendUnderSession, updateSettings, withKey } from './actions';
import { followWallet, joinLink, nameOf, onEnergy, onMeet, reach, reachAll, refreshWarmth, sendChat, spark, startNearby, type From, type Route } from './nearby';
import { chainData, flushSave, getState, logEvent, patchChain, reachable, setState, subscribe, toast, type Account, type Exchange, type HeldTx, type PledgeRecord, type PoolRecord } from './store';
import * as btc from '@scure/btc-signer';

const newId = () => bytesToHex(randomBytes(8));
const nowS = () => Math.floor(Date.now() / 1000);

/** The Taproot address behind an output key. */
export function addressOf(key: string, chain: ChainId = 'bsty'): string {
  return btc.Address(CHAINS[chain].net).encode({ type: 'tr', pubkey: hexToBytes(key) });
}
const ownKey = (a: Account) => bytesToHex(taprootOutputKey(hexToBytes(a.pub)));

/* ---------------- exchanges ---------------- */

type Ref = Pick<Exchange, 'id' | 'kind' | 'peer'>;
const same = (a: Ref, b: Ref) => a.id === b.id && a.kind === b.kind && a.peer === b.peer;

function putExchange(x: Exchange): void {
  setState((s) => ({ exchanges: [x, ...s.exchanges.filter((y) => !same(x, y))].slice(0, 400) }));
  refreshWarmth();
}
function patchExchange(ref: Ref, p: Partial<Exchange>): void {
  setState((s) => ({ exchanges: s.exchanges.map((x) => (same(x, ref) ? { ...x, ...p } : x)) }));
}
const findExchange = (id: string, kind: Exchange['kind'], peer: string) => getState().exchanges.find((x) => x.id === id && x.kind === kind && x.peer === peer);

/* ---------------- giving ---------------- */

/** Builds and signs a give. Nothing leaves this device until `give`. */
export function planGive(key: string, amount: number, chain: ChainId = 'bsty'): Promise<TxPlan> {
  return planPayment({ chain, to: addressOf(key, chain), amount, feeRate: feeRateFor(chain, 'normal') });
}

export interface GiveOptions {
  words?: string;
  /** The ask this answers. */
  askId?: string;
  accountId?: string;
}

/** Hands over a signed payment: puts it on the network when there is one, and gives the other side the payment itself either way. */
export async function give(plan: TxPlan, key: string, o: GiveOptions = {}): Promise<Exchange> {
  const account = getState().accounts.find((a) => a.id === o.accountId) ?? requireActive();
  const name = nameOf(key);
  const id = o.askId ?? newId();
  const words = o.words?.trim();
  const sealed = words ? await withKey(account.id, (k) => sealLinkNote(k.priv, k.pub, hexToBytes(key), words)) : undefined;
  const txid = await sendPlan(plan, { accountId: account.id, label: `To ${name}`, holdIfOffline: true, exchange: id });
  const promised = getState().held.some((h) => h.txid === txid);
  const x: Exchange = { id, accountId: account.id, peer: key, peerName: name, kind: 'give', direction: 'out', chain: plan.chain, amount: plan.sent, state: promised ? 'promised' : 'sent', txid, sealed, route: null, time: nowS(), read: true };
  putExchange(x);
  if (o.askId) patchExchange({ id: o.askId, kind: 'ask', peer: key }, { state: 'done' });
  spark({ key, direction: 'out', amount: plan.sent });
  const tx = hexToBytes(plan.hex);
  if (tx.length <= MAX_TX_BYTES) {
    x.route = reach(key, { kind: 'give', id, chain: plan.chain, amount: plan.sent, tx, sent: !promised, ...(sealed ? { sealed: b64url.dec(sealed) } : {}) });
    patchExchange(x, { route: x.route });
    // Two or three neighbours get a copy as well: one of them may reach the internet before either of us.
    if (promised) reachAll({ kind: 'carry', chain: plan.chain, tx }, { except: [key], limit: 3 });
  }
  flushSave();
  return x;
}

/** The allowance for pouring: a session made by hand, for BSTY, not tied to one person. */
export function pourAllowance(): Session | undefined {
  const s = getState();
  return s.sessions.find((x) => x.accountId === s.activeId && x.origin === null && x.chain === 'bsty' && !x.near && sessionActive(x));
}

/** Gives inside a session, without another prompt. */
export function giveUnder(session: Session, key: string, amount: number, o: GiveOptions = {}): Promise<Exchange> {
  return spendUnderSession(session.id, addressOf(key, session.chain), amount, null, (plan, s) => give(plan, key, { ...o, accountId: s.accountId }));
}

/* ---------------- payments waiting for a connection ---------------- */

/** The network already has it. A conflict is the opposite: another payment spent the same coins first. */
const isKnown = (message: string) => /already/i.test(message) && !/conflict|spent/i.test(message);
let settling = false;

/** Puts waiting payments on the network, oldest first. Safe to call at any time. */
export async function settleHeld(): Promise<void> {
  if (settling || !reachable() || getState().held.length === 0) return;
  settling = true;
  try {
    for (const h of [...getState().held].sort((a, b) => a.addedAt - b.addedAt)) {
      if (h.nextTry > Date.now()) continue;
      const provider = providerFor(h.chain);
      try {
        await provider.broadcast(h.hex);
      } catch (e) {
        if (isUnreachable(e)) return; // no connection after all
        const there = isKnown((e as Error).message) || (await provider.getTx(h.txid).then((t) => t.txid === h.txid, () => false));
        if (!there) {
          refused(h);
          continue;
        }
      }
      settled(h);
    }
  } finally {
    settling = false;
  }
}

const dropHeld = (txid: string) => setState((s) => ({ held: s.held.filter((h) => h.txid !== txid) }));

function settled(h: HeldTx): void {
  dropHeld(h.txid);
  setState((s) => ({ pending: s.pending.map((p) => (p.txid === h.txid ? { ...p, held: false, time: nowS() } : p)) }));
  const x = getState().exchanges.find((e) => e.txid === h.txid && e.kind === 'give');
  if (x) {
    // Worth a word only when it took a while. Otherwise it would repeat what was just said.
    if (x.state === 'promised' && nowS() - x.time > 15) toast(x.direction === 'in' ? `${withTicker(x.amount, x.chain)} from ${x.peerName} has settled` : `Your ${withTicker(x.amount, x.chain)} for ${x.peerName} has settled`, 'success');
    patchExchange(x, { state: 'sent' });
    reach(x.peer, { kind: 'receipt', id: x.id, status: 'settled' });
  }
  if (h.accountId) setTimeout(() => void refresh(h.accountId, [h.chain]), 2500);
}

/** The network said no. It may only be missing an earlier payment, so it gets a few tries. */
function refused(h: HeldTx): void {
  if (h.tries < 4) {
    setState((s) => ({ held: s.held.map((y) => (y.txid === h.txid ? { ...y, tries: y.tries + 1, nextTry: Date.now() + 20_000 * 2 ** y.tries } : y)) }));
    return;
  }
  dropHeld(h.txid);
  const x = getState().exchanges.find((e) => e.txid === h.txid && e.kind === 'give');
  if (h.role === 'mine' && h.accountId) {
    // Our coins are free again.
    setState((s) => ({ pending: s.pending.filter((p) => p.txid !== h.txid) }));
    void refresh(h.accountId, [h.chain], { force: true });
  }
  if (!x) return;
  patchExchange(x, { state: 'failed' });
  reach(x.peer, { kind: 'receipt', id: x.id, status: 'failed' });
  toast(x.direction === 'in' ? `The ${withTicker(x.amount, x.chain)} from ${x.peerName} did not go through. The coins behind it were already spent.` : `Your ${withTicker(x.amount, x.chain)} for ${x.peerName} did not go through. You still have it.`, 'error');
}

/* ---------------- asking ---------------- */

export async function ask(key: string, amount: number, words?: string, chain: ChainId = 'bsty'): Promise<Route | null> {
  const account = requireActive();
  const w = words?.trim();
  const sealed = w ? await withKey(account.id, (k) => sealLinkNote(k.priv, k.pub, hexToBytes(key), w)) : undefined;
  const id = newId();
  const route = reach(key, { kind: 'ask', id, chain, amount, ...(sealed ? { sealed: b64url.dec(sealed) } : {}) });
  if (route) putExchange({ id, accountId: account.id, peer: key, peerName: nameOf(key), kind: 'ask', direction: 'out', chain, amount, state: 'open', sealed, route, time: nowS(), read: true });
  return route;
}

export function decline(x: Exchange): void {
  patchExchange(x, { state: 'declined', read: true });
  reach(x.peer, { kind: 'receipt', id: x.id, status: 'declined' });
}

/* ---------------- words ---------------- */

/** Seals a note and sends it whichever way works. `link` is set when nothing did and it has to be shared by hand. */
export async function say(key: string, words: string): Promise<{ route: Route | null; link?: string }> {
  const account = requireActive();
  const w = words.trim();
  if (!w) throw new Error('Write something first.');
  const sealed = await withKey(account.id, (k) => sealLinkNote(k.priv, k.pub, hexToBytes(key), w));
  const route = reach(key, { kind: 'note', sealed: b64url.dec(sealed) });
  addNote({ accountId: account.id, peer: key, direction: 'out', via: route ?? 'link', sealed, time: nowS(), read: true });
  return route ? { route } : { route: null, link: buildNoteLink(sealed) };
}

/* ---------------- tabs: sessions that need both to be there ---------------- */

export function openTab(key: string, budget: number, perPayment: number, minutes: number, chain: ChainId = 'bsty'): Session {
  const name = nameOf(key);
  const s = createSession({ label: `Tab with ${name}`, chain, budget, perPayment, durationMs: minutes * 60_000, allow: [addressOf(key, chain)], origin: null, near: { key, name } });
  tellTab(s, true);
  return s;
}
function tellTab(s: Session, open: boolean): void {
  if (s.near) reach(s.near.key, { kind: 'tab', id: bytesToHex(sha256(text.enc(s.id)).slice(0, 8)), chain: s.chain, budget: s.budget, perPayment: s.perPayment, until: s.expiresAt, open }, { nearOnly: true });
}
export function closeTab(s: Session): void {
  endSession(s.id);
  tellTab(s, false);
}
export function tabWith(key: string): Session | undefined {
  const s = getState();
  return s.sessions.find((x) => x.accountId === s.activeId && x.near?.key === key && sessionActive(x));
}

/* ---------------- pools ---------------- */

const poolCache = new Map<string, Pool | null>();
export function poolOf(r: PoolRecord): Pool | null {
  if (!poolCache.has(r.wire)) poolCache.set(r.wire, decodePool(b64url.dec(r.wire), r.addedAt / 1000));
  return poolCache.get(r.wire)!;
}
const pledgeCache = new Map<string, Pledge | null>();
export function pledgeOf(r: PledgeRecord): Pledge | null {
  if (!pledgeCache.has(r.wire)) pledgeCache.set(r.wire, decodePledge(b64url.dec(r.wire)));
  return pledgeCache.get(r.wire)!;
}
export function pledgesOf(poolId: string): { record: PledgeRecord; pledge: Pledge }[] {
  return getState().pledges.filter((r) => r.poolId === poolId && !r.gone).flatMap((record) => {
    const pledge = pledgeOf(record);
    return pledge ? [{ record, pledge }] : [];
  });
}

export async function startPool(input: { title: string; goal: number; to?: string; hours: number; chain?: ChainId }): Promise<Pool> {
  const account = requireActive();
  const chain = input.chain ?? 'bsty';
  const to = input.to?.trim() || addressesFor(hexToBytes(account.pub), chain).tr;
  const pool = await withKey(account.id, (k) => createPool(k, { chain, title: input.title, to, goal: input.goal, feeRate: feeRateFor(chain, 'normal'), deadline: nowS() + Math.round(input.hours * 3600) }));
  addPool(pool);
  logEvent({ accountId: account.id, kind: 'pool', chain, text: `Pool started: ${pool.title}` });
  reachAll({ kind: 'pool', body: encodePool(pool) });
  return pool;
}

function addPool(p: Pool): boolean {
  const s = getState();
  if (s.pools.some((x) => x.id === p.id)) return false;
  // One steward cannot fill the list, and the list cannot fill the storage.
  if (s.pools.filter((x) => !x.txid && poolOf(x)?.steward === p.steward).length >= 5) return false;
  const keep = s.pools.filter((x) => x.txid || (poolOf(x)?.deadline ?? 0) > nowS() - 7 * 86400 || s.pledges.some((y) => y.poolId === x.id && y.accountId));
  if (keep.length >= 40) return false;
  setState({ pools: [{ id: p.id, wire: b64url.enc(encodePool(p)), addedAt: Date.now() }, ...keep] });
  return true;
}

function addPledge(p: Pledge, accountId: string | null): boolean {
  const s = getState();
  const record = s.pools.find((x) => x.id === p.poolId);
  const pool = record && poolOf(record);
  if (!pool || nowS() > pool.deadline) return false; // an ended pool must not fill up after all
  if (s.pledges.some((x) => x.id === p.id) || s.pledges.filter((x) => x.poolId === p.poolId).length >= 200 || !checkPledge(pool, p)) return false;
  setState({ pledges: [...s.pledges, { id: p.id, poolId: p.poolId, wire: b64url.enc(encodePledge(p)), accountId }] });
  return true;
}

/**
 * Pledges `amount`: sets a coin of the right size aside in this burner and
 * signs it over to the goal. The coin stays here, spendable, until the pool
 * is full.
 */
export async function chipIn(pool: Pool, amount: number): Promise<void> {
  const account = requireActive();
  const have = pledgesOf(pool.id).map((x) => x.pledge);
  const left = remaining(pool, have);
  if (left === 0) throw new Error('This pool is already full.');
  const a = Math.min(amount, left);
  if (a < minPledge(pool)) throw new Error(`The smallest pledge here is ${formatCoin(minPledge(pool))} ${CHAINS[pool.chain].ticker}.`);
  if (nowS() > pool.deadline) throw new Error('This pool has ended.');
  const value = coinFor(pool, a);
  const own = addressOf(ownKey(account), pool.chain);
  const ready = moneyCoins(chainData(getState(), account.id, pool.chain).utxos).find((u) => u.value === value && u.type === 'tr' && u.confirmed);
  let coin: Pick<Utxo, 'txid' | 'vout' | 'value'>;
  let parent: Uint8Array | undefined;
  if (ready) coin = ready;
  else {
    const plan = await planPayment({ chain: pool.chain, to: own, amount: value, feeRate: feeRateFor(pool.chain, 'normal') });
    await sendPlan(plan, { accountId: account.id, label: `Set aside for ${pool.title}`, holdIfOffline: true });
    coin = { txid: plan.txid, vout: 0, value };
    parent = hexToBytes(plan.hex);
    if (parent.length > MAX_TX_BYTES) parent = undefined;
  }
  const pledge = await withKey(account.id, (k) => makePledge(k, pool, coin, parent));
  addPledge(pledge, account.id);
  reapplyHolds(account.id);
  logEvent({ accountId: account.id, kind: 'pool', chain: pool.chain, amount: a, text: `Pledged to ${pool.title}` });
  haptic('success');
  if (reachAll({ kind: 'pledge', body: encodePledge(pledge) }) === 0) reach(pool.steward, { kind: 'pledge', body: encodePledge(pledge) });
  flushSave();
  void completePools();
}

/** Takes a pledge back by moving its coin, which voids the signature everybody else holds. */
export async function takeBack(record: PledgeRecord): Promise<void> {
  const pledge = pledgeOf(record);
  const pool = getState().pools.map(poolOf).find((p) => p?.id === record.poolId);
  const account = getState().accounts.find((a) => a.id === record.accountId);
  if (!pledge || !pool || !account) throw new Error('This pledge is not yours to take back.');
  const own = addressOf(ownKey(account), pool.chain);
  const coin: Utxo = { txid: pledge.txid, vout: pledge.vout, value: pledge.value, address: own, type: 'tr', confirmed: true, inscriptions: [] };
  const plan = await withKey(account.id, (key) => buildPayment({ chain: pool.chain, key, utxos: [coin], to: own, amount: 'max', feeRate: feeRateFor(pool.chain, 'normal'), getRawTx: providerFor(pool.chain).getRawTx }));
  await sendPlan(plan, { accountId: account.id, label: `Taken back from ${pool.title}`, holdIfOffline: true });
  reapplyHolds(account.id);
}

export function hidePool(id: string): void {
  setState((s) => ({ pools: s.pools.map((p) => (p.id === id ? { ...p, hidden: true } : p)) }));
}

const completing = new Set<string>();
/** Sends every pool that has reached its goal. Any participant's wallet can do this, and the network keeps the first. */
export async function completePools(): Promise<void> {
  if (!reachable()) return;
  for (const record of getState().pools) {
    const pool = poolOf(record);
    if (!pool || record.txid || completing.has(record.id)) continue;
    if (gathered(pool, pledgesOf(pool.id).map((x) => x.pledge)) < target(pool)) continue;
    completing.add(record.id);
    try {
      await completePool(record, pool);
    } catch (e) {
      if (!isUnreachable(e)) toast(`"${pool.title}" is full but could not be sent yet: ${(e as Error).message}`, 'error');
    } finally {
      setTimeout(() => completing.delete(record.id), 30_000);
    }
  }
}

async function completePool(record: PoolRecord, pool: Pool): Promise<void> {
  const provider = providerFor(pool.chain);
  // Someone with the same pledges may have sent it already. Then its coins are spent, and rightly so.
  const same = assemble(pool, pledgesOf(pool.id).map((x) => x.pledge));
  if (same && (await provider.getTx(same.txid).then((t) => t.inputs.length > 0 && t.txid === same.txid, () => false))) return poolSent(record.id, pool, same.txid);
  // A pledge is only as good as its coin. Look before joining them.
  const checked: Pledge[] = [];
  for (const { record: r, pledge } of pledgesOf(pool.id)) {
    if (await coinIsThere(pool, pledge)) checked.push(pledge);
    else {
      setState((s) => ({ pledges: s.pledges.map((x) => (x.id === r.id ? { ...x, gone: true } : x)) }));
      if (r.accountId) reapplyHolds(r.accountId);
    }
  }
  const done = assemble(pool, checked);
  if (!done) return;
  let txid = done.txid;
  try {
    txid = (await provider.broadcast(done.hex)) || done.txid;
  } catch (e) {
    // Somebody else was faster: the goal has been paid.
    if (isUnreachable(e) || !isKnown((e as Error).message)) throw e;
  }
  poolSent(record.id, pool, txid);
  // Show the others the finished transaction, so they do not take the spent coins for broken pledges.
  const tx = hexToBytes(done.hex);
  if (tx.length <= MAX_TX_BYTES) reachAll({ kind: 'carry', chain: pool.chain, tx });
}

function poolSent(id: string, pool: Pool, txid: string): void {
  setState((s) => ({ pools: s.pools.map((p) => (p.id === id ? { ...p, txid } : p)) }));
  toast(`"${pool.title}" is full. ${withTicker(pool.goal, pool.chain)} is on its way.`, 'success');
  haptic('success');
  const mine = new Set(getState().pledges.filter((p) => p.poolId === id && p.accountId).map((p) => p.accountId!));
  for (const a of mine) {
    // The coins are spent now: take them out of the balance without waiting for the server.
    const spent = new Set(pledgesOf(id).filter((x) => x.record.accountId === a).map((x) => `${x.pledge.txid}:${x.pledge.vout}`));
    const d = getState().data[a]?.[pool.chain];
    if (d) patchChain(a, pool.chain, { utxos: d.utxos.filter((u) => !spent.has(`${u.txid}:${u.vout}`)) });
    setTimeout(() => void refresh(a, [pool.chain]), 2500);
  }
  flushSave();
}

async function coinIsThere(pool: Pool, p: Pledge): Promise<boolean> {
  const provider = providerFor(pool.chain);
  const address = addressOf(p.key, pool.chain);
  const look = async () => (await provider.getUtxos([{ address, type: 'tr' }], new Set([p.txid]))).utxos.find((u) => u.txid === p.txid && u.vout === p.vout && u.value === p.value);
  let coin = await look();
  if (!coin && p.parent) {
    await provider.broadcast(bytesToHex(p.parent)).catch((e) => {
      if (isUnreachable(e)) throw e;
    });
    coin = await look();
  }
  // Never sweep an inscription into a pool by accident. While the index cannot say, the pledge stands and the pool waits.
  if (coin?.confirmed && coin.hold === 'unchecked') throw new HttpError('The index has not checked a pledged coin yet.', 0);
  return !!coin && coin.inscriptions.length === 0 && coin.hold !== 'runes';
}

/* ---------------- gifts for people on plain Bitchat ---------------- */

/**
 * Bitchat phones have no address to pay. So the value goes into a fresh burner
 * and its link travels as a private message: they tap it and hold a wallet.
 */
export async function planGift(name: string, amount: number): Promise<{ plan: TxPlan; send: (meshId: string) => Promise<void>; cancel: () => void }> {
  // A short name: it travels in the link, and a Bitchat message holds 255 bytes.
  const made = await createGiftBurner(`For ${name}`.slice(0, 16));
  // Nothing is in it yet, so it can go as quietly as it came.
  const cancel = () => void burnBurner(made.account.id);
  const plan = await planPayment({ chain: 'bsty', to: made.addresses.bsty, amount, feeRate: feeRateFor('bsty', 'normal') }).catch((e) => {
    cancel();
    throw e;
  });
  return {
    plan,
    cancel,
    send: async (meshId) => {
      const link = await giftLink(made.account.id, 'bsty', amount);
      if (!sendChat(meshId, `${formatCoin(amount)} BSTY for you: ${link}`)) throw new Error('They are out of reach. The gift is still in your list of burners.');
    },
  };
}

/* ---------------- what others send ---------------- */

const recent = new Map<string, number[]>();
/** At most `max` messages of a kind per minute from one burner. */
function tooMany(key: string, max: number): boolean {
  const t = Date.now();
  const list = (recent.get(key) ?? []).filter((x) => t - x < 60_000);
  list.push(t);
  recent.set(key, list);
  return list.length > max;
}

function handle(from: From, m: Parameters<Parameters<typeof onEnergy>[0]>[1]): void {
  const s = getState();
  const account = s.accounts.find((a) => a.id === s.activeId);
  if (!account || s.phase !== 'ready' || from.key === ownKey(account)) return;
  if (tooMany(`${from.key}:${m.kind}`, m.kind === 'pledge' || m.kind === 'pool' ? 80 : 20)) return;
  // Closed: people still see us, but nothing new comes in. Receipts for what is under way do.
  const closed = from.route === 'near' && !s.nearby.open;

  switch (m.kind) {
    case 'note': {
      if (closed) return;
      const sealed = b64url.enc(m.sealed);
      if (s.notes.some((n) => n.sealed === sealed)) return;
      addNote({ accountId: account.id, peer: from.key, direction: 'in', via: from.route, sealed, time: nowS(), read: false });
      toast(`${from.name} sent you a note`);
      haptic('tap');
      return;
    }
    case 'give':
      return received(account, from, m);
    case 'ask': {
      if (closed || findExchange(m.id, 'ask', from.key)) return;
      if (s.exchanges.filter((x) => x.kind === 'ask' && x.direction === 'in' && x.state === 'open' && x.peer === from.key).length >= 3) return;
      const x: Exchange = { id: m.id, accountId: account.id, peer: from.key, peerName: from.name, kind: 'ask', direction: 'in', chain: m.chain, amount: m.amount, state: 'open', sealed: m.sealed && b64url.enc(m.sealed), route: from.route, time: nowS(), read: false };
      putExchange(x);
      const tab = tabWith(from.key);
      if (tab && tab.chain === m.chain && from.route === 'near') {
        void giveUnder(tab, from.key, m.amount, { askId: m.id }).then(
          () => toast(`Tab: ${withTicker(m.amount, m.chain)} to ${from.name}`, 'success'),
          (e: Error) => toast(`${from.name} asks for ${withTicker(m.amount, m.chain)}. ${e.message}`),
        );
        return;
      }
      toast(s.settings.privacy ? `${from.name} asks you for something` : `${from.name} asks for ${withTicker(m.amount, m.chain)}`);
      haptic('tap');
      return;
    }
    case 'receipt': {
      const given = findExchange(m.id, 'give', from.key);
      const asked = findExchange(m.id, 'ask', from.key);
      if (given?.direction === 'out') {
        if (m.status === 'received') patchExchange(given, { delivered: true });
        // They got it out first. Our own copy settles as "already known" on the next round.
        if (m.status === 'settled') (patchExchange(given, { delivered: true }), void settleHeld());
      }
      if (asked?.direction === 'out' && asked.state === 'open' && m.status === 'declined') {
        patchExchange(asked, { state: 'declined' });
        toast(`${from.name} passed on your ask`);
      }
      return;
    }
    case 'carry': {
      for (const r of s.pools) {
        const pool = r.txid ? null : poolOf(r);
        const paid = pool && pool.chain === m.chain && completes(pool, s.pledges.filter((p) => p.poolId === r.id).flatMap((p) => pledgeOf(p) ?? []), m.tx);
        if (pool && paid) {
          poolSent(r.id, pool, paid);
          reachAll(m, { except: [from.key] });
        }
      }
      if (!s.settings.nearby.carry || from.route !== 'near' || s.held.filter((h) => h.role === 'carried').length >= 20) return;
      const t = readHandedTx(m.tx, null, m.chain);
      if (!t || s.held.some((h) => h.txid === t.txid)) return;
      setState((st) => ({ held: [...st.held, { txid: t.txid, hex: t.hex, chain: m.chain, role: 'carried', accountId: null, addedAt: Date.now(), tries: 0, nextTry: 0 }] }));
      void settleHeld();
      return;
    }
    case 'tab':
      if (from.route === 'near' && !closed) {
        const { [from.key]: _old, ...rest } = s.nearby.tabs;
        setState((st) => ({ nearby: { ...st.nearby, tabs: m.open ? { ...rest, [from.key]: { id: m.id, chain: m.chain, budget: m.budget, perPayment: m.perPayment, until: m.until } } : rest } }));
        toast(m.open ? `${from.name} opened a tab with you` : `${from.name} closed the tab`);
      }
      return;
    case 'pool': {
      const pool = decodePool(m.body);
      if (!pool || !addPool(pool)) return;
      toast(`New pool nearby: ${pool.title}`);
      reachAll(m, { except: [from.key] });
      return;
    }
    case 'pledge': {
      const p = decodePledge(m.body);
      if (!p || !addPledge(p, null)) return;
      reachAll(m, { except: [from.key] });
      // Give the others a moment too: one of us will be first, and it does not matter who.
      setTimeout(() => void completePools(), 400 + Math.random() * 2500);
      return;
    }
    case 'have': {
      // Send what they are missing, a little at a time.
      const theirs = new Set([...m.pools, ...m.pledges]);
      const missing = [
        ...s.pools.filter((p) => !theirs.has(p.id) && !p.txid && (poolOf(p)?.deadline ?? 0) > nowS()).map((p) => ({ kind: 'pool' as const, body: b64url.dec(p.wire) })),
        ...s.pledges.filter((p) => !theirs.has(p.id) && !p.gone && s.pools.some((q) => q.id === p.poolId && !q.txid)).map((p) => ({ kind: 'pledge' as const, body: b64url.dec(p.wire) })),
      ];
      missing.slice(0, 40).forEach((x, i) => setTimeout(() => reach(from.key, x, { nearOnly: true }), i * 120));
      return;
    }
  }
}

/** A payment was handed to us. What counts is what the transaction pays, not what the message says. */
function received(account: Account, from: From, m: Extract<Parameters<typeof handle>[1], { kind: 'give' }>): void {
  if (findExchange(m.id, 'give', from.key)) return void reach(from.key, { kind: 'receipt', id: m.id, status: 'received' }); // sent twice: say so again
  const t = readHandedTx(m.tx, hexToBytes(account.pub), m.chain);
  if (!t || t.paid === 0) return void reach(from.key, { kind: 'receipt', id: m.id, status: 'failed' });
  if (getState().exchanges.some((x) => x.txid === t.txid)) return; // the same payment under another name
  putExchange({ id: m.id, accountId: account.id, peer: from.key, peerName: from.name, kind: 'give', direction: 'in', chain: m.chain, amount: t.paid, state: 'promised', txid: t.txid, sealed: m.sealed && b64url.enc(m.sealed), route: from.route, time: nowS(), read: false });
  const asked = findExchange(m.id, 'ask', from.key);
  if (asked?.direction === 'out') patchExchange(asked, { state: 'done' });
  setState((s) => ({ held: [...s.held.filter((h) => h.txid !== t.txid), { txid: t.txid, hex: t.hex, chain: m.chain, role: 'theirs', accountId: account.id, exchange: m.id, addedAt: Date.now(), tries: 0, nextTry: 0 }] }));
  reach(from.key, { kind: 'receipt', id: m.id, status: 'received' });
  spark({ key: from.key, direction: 'in', amount: t.paid });
  haptic('success');
  toast(getState().settings.privacy ? `${from.name} gave you something` : `${withTicker(t.paid, m.chain)} from ${from.name}`, 'success');
  logEvent({ accountId: account.id, kind: 'received', chain: m.chain, txid: t.txid, amount: t.paid, text: `From ${from.name}` });
  // Put it on the network ourselves, whatever they told us. Our own server's answer is the only one worth trusting.
  void settleHeld();
}

/** What this wallet still owes attention: unread notes and gives, and open asks. */
export function unreadOf(accountId: string | null): number {
  const s = getState();
  return s.notes.filter((n) => !n.read && n.accountId === accountId).length + s.exchanges.filter((x) => x.accountId === accountId && x.direction === 'in' && (!x.read || (x.kind === 'ask' && x.state === 'open'))).length;
}

/* ---------------- start ---------------- */

let started = false;
export function startEnergy(): void {
  if (started) return;
  started = true;
  onEnergy(handle);
  onMeet((key) => {
    const s = getState();
    if (s.pools.length || s.pledges.length) reach(key, { kind: 'have', pools: s.pools.map((p) => p.id).slice(0, 60), pledges: s.pledges.map((p) => p.id).slice(-60) }, { nearOnly: true });
    else reach(key, { kind: 'have', pools: [], pledges: [] }, { nearOnly: true });
    const tab = tabWith(key);
    if (tab) tellTab(tab, true);
  });
  startNearby();
  subscribe(followWallet);
  subscribe(() => {
    if (room && !getState().nearby.on) (room.leave(), (room = null));
  });
  followWallet();
  const round = () => {
    // Carried payments are a favour, not a duty: let go of them after a day.
    if (getState().held.some((h) => h.role === 'carried' && Date.now() - h.addedAt > 86_400_000)) setState((s) => ({ held: s.held.filter((h) => h.role !== 'carried' || Date.now() - h.addedAt <= 86_400_000) }));
    void settleHeld();
    void completePools();
  };
  setInterval(round, 20_000);
  window.addEventListener('online', () => setTimeout(round, 800));
  round();
}

let room: { leave(): void } | null = null;
/** Demo only: walks into a room of made-up people who run the real protocol. */
export async function joinDemoRoom(): Promise<void> {
  const { openRoom } = await import('../demo/neighbours');
  room?.leave();
  const r = openRoom((key) => addressOf(key));
  room = r;
  joinLink(r.link);
}

/**
 * Local mode. On: no server hears from this wallet, whatever screen is open,
 * and signed payments pass from phone to phone and wait. Off: what waited goes
 * out and balances load. It stays as it was set, also after a restart.
 */
export function setLocalMode(on: boolean): void {
  updateSettings({ localOnly: on });
  flushSave();
  if (!on) (void settleHeld(), void completePools(), void refresh());
}

/** Demo only: turns the made-up internet off and on. */
export function pretendOffline(off: boolean): void {
  setState({ pretendOffline: off });
  if (!off) (void settleHeld(), void completePools(), void refresh());
}
