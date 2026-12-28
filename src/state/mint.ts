/**
 * Creating inscriptions, as this wallet does it: working one out from what the
 * burner holds, sending it, and seeing it through.
 *
 * Two transactions make an inscription, and the first sets money aside for the
 * second. So everything is signed and put away on this device before the first
 * one leaves. If the connection breaks between them, the wallet finishes by
 * itself as soon as it can, also after a restart, and if the network refuses
 * the second one the money can be taken back with the burner's key.
 *
 * Nothing is sent that was not reviewed and agreed to with one hold.
 */
import { providerFor } from '../chain';
import { HttpError } from '../chain/http';
import type { InscriptionCard } from '../chain/types';
import { withTicker } from '../core/format';
import { kindOf } from '../core/inscriptions';
import { addressesFor } from '../core/keys';
import type { OfferDraft } from '../core/market/offer';
import { metadataOf, type Content } from '../core/mint/content';
import type { Inscription } from '../core/mint/envelope';
import { buildMint, buildMintRefund, estimateMint, type MintEstimate, type MintParent, type MintPlan } from '../core/mint/mint';
import { TxError, type TxPlan, type Utxo } from '../core/tx';
import { haptic } from '../ui/haptics';
import { ensureFresh, feeRateFor, recordSent, refresh, requireActive, withKey } from './actions';
import { listOffer, planOffer } from './market';
import { fetchBox, putAway, throwOut, tidy } from './mintbox';
import { chainData, flushSave, getState, isOpenOffer, isOwnMint, logEvent, quiet, reachable, setState, subscribe, toast, type OwnMint } from './store';

/** What somebody put together on the first two screens. */
export interface MintDraft {
  content: Content;
  title: string;
  description: string;
  metaprotocol?: string;
  /** Empty: this burner. */
  to: string;
  /** Id of an inscription of this burner that becomes the parent. */
  parent: string | null;
  feeRate: number;
}

const nowS = () => Math.floor(Date.now() / 1000);
const coins = (accountId: string): Utxo[] => chainData(getState(), accountId, 'bsty').utxos;
const find = (id: string): OwnMint | undefined => getState().mints.find((m) => m.id === id);
const patch = (id: string, p: Partial<OwnMint>) => setState((s) => ({ mints: s.mints.map((m) => (m.id === id ? { ...m, ...p } : m)) }));
/** What to call it where a title would stand. */
export const nameOf = (m: Pick<OwnMint, 'title'>): string => m.title ?? 'Your inscription';

/* ---------------- working it out ---------------- */

const inscriptionOf = (d: MintDraft): Omit<Inscription, 'parents'> => ({ contentType: d.content.type, body: d.content.bytes, metadata: metadataOf(d), metaprotocol: d.metaprotocol?.trim() || null });

function parentOf(accountId: string, id: string | null): MintParent | undefined {
  if (!id) return undefined;
  const coin = coins(accountId).find((u) => u.inscriptions.some((i) => i.id === id));
  if (!coin) throw new TxError('The parent inscription is not in this burner any more.');
  if (!coin.confirmed) throw new TxError('The parent inscription is still on its way. It can have children once it is in a block.');
  return { id, coin };
}

/** What it will cost, as somebody types. Asks nobody and touches no key. */
export function mintCost(d: MintDraft): MintEstimate {
  const { id } = requireActive();
  let parent: MintParent | undefined;
  try {
    parent = parentOf(id, d.parent);
  } catch {
    /* said when it is reviewed */
  }
  return estimateMint({ utxos: coins(id), inscription: inscriptionOf(d), to: d.to || undefined, feeRate: d.feeRate, parent });
}

/** Builds and signs everything, for the review. Nothing is sent until `mint`. */
export async function planMint(d: MintDraft): Promise<MintPlan> {
  const account = requireActive();
  await ensureFresh(account.id, 'bsty', 20_000);
  const parent = parentOf(account.id, d.parent);
  const plan = await withKey(account.id, (key) =>
    buildMint({ key, utxos: coins(account.id), inscription: inscriptionOf(d), to: d.to.trim() || addressesFor(key.pub, 'bsty').tr, feeRate: d.feeRate, goingRate: feeRateFor('bsty', 'fast'), parent, getRawTx: providerFor('bsty').getRawTx }),
  );
  const s = getState();
  if (parent && s.listings.some((l) => isOpenOffer(s, l) && parent.coin.inscriptions.some((i) => i.id === l.inscriptionId))) plan.warnings.push('The parent is on the market. Creating a child moves it to a new coin, which cancels that offer.');
  return plan;
}

/* ---------------- sending it ---------------- */

/** The network looked at a transaction and said no. */
class Refused extends Error {}

const saidNo = (e: unknown) => e instanceof HttpError && ![408, 425, 429].includes(e.status) && ((e.status >= 400 && e.status < 500) || /node error/i.test(e.message));
const known = (txid: string): Promise<{ confirmed: boolean } | false | null> => providerFor('bsty').getTx(txid).then((t) => ({ confirmed: t.confirmed }), (e: unknown) => (e instanceof HttpError && e.status === 404 ? false : null));

/** Hands a transaction to the network. An answer that got lost is not a no, so the network is asked what it has. */
async function push(t: TxPlan): Promise<'in' | 'unsure'> {
  try {
    await providerFor('bsty').broadcast(t.hex);
    return 'in';
  } catch (e) {
    if (await known(t.txid)) return 'in';
    if (saidNo(e)) throw new Refused((e as Error).message.replace(/^node error:\s*/i, ''));
    return 'unsure';
  }
}

/** Sends a mint exactly as reviewed. 'waiting': the money is set aside, or may be, and the wallet carries on by itself. */
export async function mint(plan: MintPlan, what: { content: Content; title: string }): Promise<'sent' | 'waiting'> {
  const account = requireActive();
  const s = getState();
  if (s.settings.localOnly) throw new Error('Local mode is on. Turn it off to create this.');
  if (!reachable()) throw new Error('There is no connection right now. Nothing was sent.');
  await ensureFresh(account.id, 'bsty', 20_000);
  const free = new Map(coins(account.id).map((u) => [`${u.txid}:${u.vout}`, u]));
  const moved = plan.commit.inputs.some((i) => !free.has(`${i.txid}:${i.vout}`) || free.get(`${i.txid}:${i.vout}`)!.hold) || plan.reveal.inputs.some((i) => !i.foreign && i.txid !== plan.commit.txid && !free.has(`${i.txid}:${i.vout}`));
  if (moved) throw new TxError('Your coins have moved in the meantime. Go back and review it again.');
  const kind = kindOf(what.content.type);
  const m: OwnMint = {
    id: plan.id, accountId: account.id, demo: s.settings.demo, title: what.title.trim() || null, contentType: what.content.type, kind, size: plan.size,
    to: plan.to, mine: plan.mine, postage: plan.postage, parent: plan.parent, lock: plan.lock, createdAt: nowS(), stage: 'commit', tries: 0, nextTry: 0,
  };
  // On disk before the first boost moves: from here on it can be finished, or undone, after any interruption.
  await putAway(plan.id, { commit: plan.commit, reveal: plan.reveal }, m.demo);
  setState((st) => ({ mints: [m, ...st.mints] }));
  flushSave();
  return carry(m.id);
}

/** One run per mint at a time: the hold, the block feed and a reconnect may all want to carry on at once. */
const running = new Map<string, Promise<'sent' | 'waiting'>>();
function carry(id: string): Promise<'sent' | 'waiting'> {
  const now = running.get(id);
  if (now) return now;
  const job = finish(id).finally(() => running.delete(id));
  running.set(id, job);
  return job;
}

/** Waits longer after every try: 12 seconds at first, about 25 minutes at most. A new connection starts over. */
const later = (m: OwnMint, error?: string) => {
  patch(m.id, { tries: m.tries + 1, nextTry: Date.now() + 12_000 * 2 ** Math.min(m.tries, 7), error });
  flushSave();
  return 'waiting' as const;
};

async function finish(id: string): Promise<'sent' | 'waiting'> {
  let m = find(id);
  const box = m && (await fetchBox(id));
  if (!m) return 'waiting';
  if (!box) return later(m, 'This browser has lost the second half of it. What was set aside can be taken back.');
  const { commit, reveal } = box;

  if (m.stage === 'commit') {
    let got: 'in' | 'unsure';
    try {
      got = await push(commit);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      await drop(m);
      setState((s) => ({ pending: s.pending.filter((p) => p.txid !== commit.txid) }));
      void refresh(m.accountId, ['bsty'], { force: true });
      throw new TxError(`The network did not take it: ${e.message}. Nothing was spent.`);
    }
    if (!getState().pending.some((p) => p.txid === commit.txid)) recordSent(commit, { accountId: m.accountId, kind: 'minted', label: `Set aside for ${nameOf(m)}` });
    // While nobody knows whether it arrived, the coins it spends stay reserved.
    setState((s) => ({ pending: s.pending.map((p) => (p.txid === commit.txid ? { ...p, held: got === 'unsure', time: nowS() } : p)) }));
    if (got === 'unsure') return later(m);
    patch(id, { stage: 'reveal' });
    flushSave();
    m = find(id)!;
  }

  if (m.stage === 'reveal') {
    try {
      if ((await push(reveal)) === 'unsure') return later(m);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      // It spends the first one. If the network dropped that, both have to go again.
      if ((await known(commit.txid)) === false) patch(id, { stage: 'commit' });
      return later(find(id)!, e.message);
    }
    arrived(m, reveal);
    patch(id, { stage: 'sent', error: undefined, tries: 0, nextTry: 0 });
    flushSave();
  }
  return 'sent';
}

/** The network has the second one: the inscription exists, and shows up in the gallery before any index knows it. */
function arrived(m: OwnMint, reveal: TxPlan<'bsty'>): void {
  if (getState().pending.some((p) => p.txid === reveal.txid)) return;
  const label = `Created ${m.title ?? 'an inscription'}`;
  const touchesUs = reveal.inputs.some((i) => !i.foreign) || reveal.outputs.some((o) => o.mine);
  if (touchesUs) recordSent(reveal, { accountId: m.accountId, kind: 'minted', label, arriving: m.mine ? [cardOf(m)] : [] });
  else logEvent({ accountId: m.accountId, kind: 'minted', chain: 'bsty', txid: reveal.txid, text: label });
}

/** A new inscription as the gallery shows it. It gets its number with the block. */
export const cardOf = (m: OwnMint): InscriptionCard => ({
  chain: 'bsty', id: m.id, number: null, contentType: m.contentType, kind: m.kind, contentLength: m.size, genesisHeight: null, genesisTime: null,
  location: { txid: m.id.slice(0, 64), vout: 0, offset: 0 }, outputValue: m.postage, address: m.to, title: m.title,
});

async function drop(m: OwnMint): Promise<void> {
  setState((s) => ({ mints: s.mints.filter((x) => x.id !== m.id) }));
  flushSave();
  await throwOut(m.id);
}

/* ---------------- seeing it through ---------------- */

/** Tries again right now, whatever the clock says. */
export async function retryMint(id: string): Promise<'sent' | 'waiting'> {
  if (!reachable()) throw new Error('There is no connection right now.');
  const out = await carry(id);
  if (out === 'waiting' && find(id)?.error) throw new Error(find(id)!.error);
  return out;
}

/** Undoes a mint whose second half never made it: the money comes back, and the content never shows up anywhere. */
export async function takeBack(id: string): Promise<void> {
  const m = find(id);
  if (!m) return;
  if (!reachable()) throw new Error('There is no connection right now.');
  // It may have made it after all.
  if (await known(id.slice(0, 64))) {
    patch(id, { stage: 'reveal' });
    await carry(id);
    throw new Error('It has arrived after all. Your inscription is on its way.');
  }
  const first = await known(m.lock.txid);
  if (first === null) throw new Error('The network cannot be asked right now. Try again in a moment.');
  if (first === false) {
    // Nothing was ever set aside, so there is nothing to take back but the plan.
    setState((s) => ({ pending: s.pending.filter((p) => p.txid !== m.lock.txid) }));
    await drop(m);
    void refresh(m.accountId, ['bsty'], { force: true });
    return;
  }
  const plan = await withKey(m.accountId, (key) => buildMintRefund(key, m.lock, feeRateFor('bsty', 'normal', m.accountId)));
  let got: 'in' | 'unsure';
  try {
    got = await push(plan);
  } catch (e) {
    throw new Error(`The network did not take it: ${(e as Error).message}`);
  }
  if (got === 'unsure') throw new Error('The connection broke. Try again: it cannot be taken back twice.');
  recordSent(plan, { accountId: m.accountId, kind: 'minted', label: `Took back what was set aside for ${nameOf(m)}` });
  await drop(m);
}

/** Puts it on the market as soon as it is in a block, at the price and to the address that were agreed to. */
export function sellWhenReady(id: string, draft: OfferDraft): void {
  patch(id, { sell: { price: draft.price, payout: draft.payout }, tries: 0, nextTry: 0 });
  flushSave();
}
export function keepIt(id: string): void {
  patch(id, { sell: undefined });
  flushSave();
}

let following = false;
/** Carries on with whatever is not finished. Asks nobody anything while nothing is. */
export async function followMints(): Promise<void> {
  if (following || quiet() || getState().phase !== 'ready' || !getState().online) return;
  following = true;
  try {
    for (const { id } of getState().mints) {
      const s = getState();
      const m = find(id);
      if (!m || running.has(id) || m.demo !== s.settings.demo || !s.accounts.some((a) => a.id === m.accountId) || m.nextTry > Date.now()) continue;
      if (m.stage !== 'sent') {
        const out = await carry(id).catch((e: Error) => void toast(`${nameOf(m)} was not created. ${e.message}`, 'error'));
        if (out === 'sent') {
          toast(`${nameOf(m)} is on its way`, 'success');
          haptic('success');
        }
        continue;
      }
      await settle(m);
    }
  } finally {
    following = false;
  }
}

/** Looks whether a sent mint is in a block yet, from what is on this device where possible. */
async function settle(m: OwnMint): Promise<void> {
  const txid = m.id.slice(0, 64);
  const d = chainData(getState(), m.accountId, 'bsty');
  let mined = d.history.some((h) => h.txid === txid && h.confirmed) || d.utxos.some((u) => u.confirmed && u.inscriptions.some((i) => i.id === m.id));
  if (!mined) {
    const waiting = getState().pending.some((p) => p.txid === txid);
    if (m.mine && waiting) return;
    const t = await known(txid);
    if (t === null) {
      later(m);
      return;
    }
    if (t === false) {
      // The network had it and let it go. Both go again.
      patch(m.id, { stage: 'commit', nextTry: 0 });
      return;
    }
    mined = t.confirmed;
    if (!mined) {
      const box = await fetchBox(m.id);
      if (box) arrived(m, box.reveal);
      patch(m.id, { nextTry: Date.now() + 60_000 });
      return;
    }
  }
  if (!m.sell) {
    toast(`${nameOf(m)} is in a block`, 'success');
    return drop(m);
  }
  // The market needs the block, and the offer needs this burner to be the one in use.
  if (getState().activeId !== m.accountId) return;
  const card = d.inscriptions.find((i) => i.id === m.id) ?? cardOf(m);
  try {
    await listOffer(planOffer(m.id, m.sell.price, m.sell.payout), card);
    toast(`${nameOf(m)} is on the market for ${withTicker(m.sell.price, 'bsty')}`, 'success');
    haptic('success');
    await drop(m);
  } catch (e) {
    const out = getState().listings.some((l) => l.inscriptionId === m.id && isOpenOffer(getState(), l));
    if (!out && m.tries < 3) {
      later(m);
      return;
    }
    toast(out ? (e as Error).message : `${nameOf(m)} could not be listed. ${(e as Error).message}`, 'error');
    await drop(m);
  }
}

/** Mints of the active burner that need a hand, newest first. */
export const unfinishedMints = (): OwnMint[] => getState().mints.filter((m) => isOwnMint(getState(), m) && m.stage !== 'sent');

let started = false;
export function startMint(): void {
  if (started) return;
  started = true;
  void tidy(new Set(getState().mints.map((m) => m.id)));
  // Pictures of what is still on its way are on this device. Bring them back after a restart.
  for (const m of getState().mints) void fetchBox(m.id).then(() => setState((s) => ({ mints: [...s.mints] })));
  let seen = '';
  let connected = reachable();
  const look = () => {
    const s = getState();
    const back = !connected && reachable();
    connected = reachable();
    if (!s.mints.length) return;
    if (back) setState((x) => ({ mints: x.mints.map((m) => (m.nextTry ? { ...m, nextTry: 0 } : m)) }));
    const mark = `${s.online}${s.settings.localOnly}${s.pretendOffline}${s.phase}${s.activeId}${Math.max(0, ...s.accounts.map((a) => chainData(s, a.id, 'bsty').updatedAt))}`;
    if (mark === seen) return;
    seen = mark;
    setTimeout(() => void followMints(), 60);
  };
  subscribe(look);
  // A retry can fall due while nothing else changes.
  setInterval(() => getState().mints.some((m) => m.nextTry && m.nextTry <= Date.now()) && void followMints(), 5_000);
  void followMints();
}
