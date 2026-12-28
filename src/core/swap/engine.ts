/**
 * What to do next in a swap.
 *
 * One pure function: the terms, which role this wallet plays, what the two
 * chains show right now, and the clock go in; exactly one step comes out. It
 * keeps no state of its own, so a reload, a second device with the same burner
 * or a week of silence all lead to the same answer.
 *
 * The rules that keep a swap atomic are all here, and each is a line a reader
 * can check:
 *
 *   1. The taker locks only after seeing the maker's lock on chain, matching
 *      the terms, with enough confirmations.
 *   2. The maker shows the secret only while the taker's lock still has
 *      `revealMargin` to run. Shown later, the taker could refund and then use
 *      the secret anyway.
 *   3. The maker's refund time is at least `minGap` after the taker's, so once
 *      the secret is out the taker has that long to collect.
 *   4. A side that has been paid never takes its own lock back.
 *   5. Whoever sees the secret on one chain uses it on the other at once.
 *   6. A chain that cannot be read is 'unknown', never "no lock". Each side is
 *      judged by itself: trouble on one chain never delays a collect or a
 *      refund that the other chain already allows, and never starts a lock.
 *
 * What it cannot do is press the button for someone who is away. If the taker
 * stays offline from the moment the secret is shown until the maker's refund
 * time, the maker can end up with both assets. The gap is what the taker has;
 * the interface says so before anything is locked.
 */
import { NETS, type NetId } from '../assets';
import { POLICY, type Policy, type Side, type SwapTerms } from './terms';

export type Role = 'maker' | 'taker';

/** What a chain shows about one of the two locks. */
export interface LockView {
  /** 'none': no such lock (yet). 'unknown': the chain could not be read just now. */
  state: 'none' | 'open' | 'redeemed' | 'refunded' | 'unknown';
  /** An open lock that is exactly what the terms say. Never act on one that is not. */
  ok: boolean;
  /** Why it is not ok, or could not be read, in words. */
  problem?: string;
  confirmations: number;
  /** The secret, readable by anyone once the lock was collected. */
  secret?: Uint8Array;
}

export interface SwapView {
  give: LockView;
  want: LockView;
}

export const NO_LOCK: LockView = { state: 'none', ok: false, confirmations: 0 };
export const unreadLock = (problem: string): LockView => ({ state: 'unknown', ok: false, confirmations: 0, problem });

/**
 * What this wallet's own record says it has already done. The chains decide;
 * this only fills in for the one that cannot be read. Left out, nothing is
 * assumed.
 */
export interface Done {
  /** It sent its lock. */
  locked?: boolean;
  /** It sent the transaction that collects the other side's lock. */
  collected?: boolean;
  /** It has seen the secret on a chain before. */
  secret?: boolean;
}

export type Outcome =
  /** Both sides got what they agreed on. */
  | 'swapped'
  /** Nothing changed hands; what was locked went back. */
  | 'refunded'
  /** It ended before this wallet locked anything. */
  | 'expired'
  /** The other side holds both assets. Only possible by staying away past a refund time. */
  | 'lost';

export type Step =
  | { do: 'lock'; side: Side; text: string }
  | { do: 'redeem'; side: Side; urgent: boolean; text: string }
  | { do: 'refund'; side: Side; text: string }
  | { do: 'wait'; until?: number; text: string }
  | { do: 'stop'; outcome: Outcome; text: string };

const need = (net: NetId, policy: Policy) => policy.confirmations[net] ?? 6;

/** "Dogecoin cannot be read right now (the server took too long to answer)." */
const unread = (net: NetId, l: LockView) => `${NETS[net].name} cannot be read right now${l.problem ? ` (${l.problem.replace(/\.$/, '')})` : ''}.`;

export function nextStep(role: Role, t: SwapTerms, view: SwapView, now: number, policy: Policy = POLICY, done: Done = {}): Step {
  const { give: g, want: w } = view;
  return role === 'maker' ? makerStep(t, g, w, now, policy, done) : takerStep(t, g, w, now, policy, done);
}

function makerStep(t: SwapTerms, g: LockView, w: LockView, now: number, p: Policy, done: Done): Step {
  // Rule 4: paid means done, once it is in a block.
  if (w.state === 'redeemed' && w.confirmations < 1) return { do: 'wait', text: `Yours is collected. Waiting for ${NETS[t.want.net].name} to put it in a block.` };
  if (w.state === 'redeemed') return { do: 'stop', outcome: 'swapped', text: 'Done. You collected your side, and the other side can collect theirs.' };
  if (g.state === 'refunded' && g.confirmations < 1) return { do: 'wait', text: `Your lock is on its way back. Waiting for ${NETS[t.give.net].name} to put it in a block.` };
  if (g.state === 'refunded') return { do: 'stop', outcome: 'refunded', text: 'Your lock came back to you. Nothing was swapped.' };
  if (g.state === 'redeemed') {
    // Our lock was collected, so the secret is public. Rule 5.
    if (w.state === 'open' && w.ok) return { do: 'redeem', side: 'want', urgent: true, text: 'The other side has collected. Collecting yours now.' };
    if (w.state === 'unknown') return { do: 'wait', text: `The other side has collected. ${unread(t.want.net, w)} Trying again until yours can be collected.` };
    return { do: 'stop', outcome: 'lost', text: 'The other side collected your lock, and theirs is no longer there to collect.' };
  }
  const starting = g.state === 'none' || (g.state === 'unknown' && !done.locked);
  if (starting && w.state !== 'open') {
    // Starting only makes sense while there is room for the whole dance.
    if (now + p.minTakerWindow >= t.takerRefund) return { do: 'stop', outcome: 'expired', text: 'This swap was not started in time. Nothing was locked.' };
    // Rule 6: a swap is only started while both chains answer.
    if (g.state === 'unknown') return { do: 'wait', text: `${unread(t.give.net, g)} Nothing is locked yet. Trying again.` };
    if (w.state === 'unknown') return { do: 'wait', text: `${unread(t.want.net, w)} Nothing is locked yet, and nothing should be until both chains answer. Trying again.` };
  }
  if (g.state === 'none') {
    if (now + p.minTakerWindow >= t.takerRefund) return { do: 'stop', outcome: 'expired', text: 'This swap was not started in time. Nothing was locked.' };
    return { do: 'lock', side: 'give', text: 'Lock your side. It comes back to you if the other side does not follow.' };
  }
  // Our lock is open, or its chain is out of reach. It takes nothing from our own lock to collect the other one.
  if (g.state === 'open' && now >= t.makerRefund) {
    // Rule 4 again: a collect was sent and its chain cannot be asked. Find out first.
    if (w.state === 'unknown' && done.collected) return { do: 'wait', text: `Yours was collected, but ${unread(t.want.net, w)} Checking that it arrived.` };
    return { do: 'refund', side: 'give', text: 'The swap did not complete. Taking your lock back.' };
  }
  if (w.state === 'open') {
    if (!w.ok) return { do: 'wait', until: t.makerRefund, text: `The other side's lock is not what was agreed (${w.problem ?? 'it differs from the terms'}). Yours comes back at the refund time.` };
    if (!(w.confirmations >= need(t.want.net, p))) return { do: 'wait', text: `The other side has locked. Waiting for ${need(t.want.net, p)} confirmations.` };
    // Rule 2.
    if (now + p.revealMargin <= t.takerRefund) return { do: 'redeem', side: 'want', urgent: false, text: 'Both sides are locked. Collecting yours.' };
    return { do: 'wait', until: t.makerRefund, text: 'It is too close to the other side\'s refund time to collect safely. Your lock comes back at the refund time.' };
  }
  if (g.state === 'unknown') return { do: 'wait', text: `Your side is locked, but ${unread(t.give.net, g)} Trying again.${now >= t.makerRefund ? ' Your lock can be taken back as soon as it answers.' : ''}` };
  if (w.state === 'refunded') return { do: 'wait', until: t.makerRefund, text: 'The other side took their lock back. Yours comes back at the refund time.' };
  if (w.state === 'unknown') return { do: 'wait', text: `Your side is locked. ${unread(t.want.net, w)} Trying again. Yours comes back at the refund time either way.` };
  return { do: 'wait', until: t.makerRefund, text: `Your side is locked. Waiting for the other side to lock theirs${w.problem ? ` (${w.problem})` : ''}.` };
}

function takerStep(t: SwapTerms, g: LockView, w: LockView, now: number, p: Policy, done: Done): Step {
  if (g.state === 'redeemed' && w.state !== 'none' && g.confirmations < 1) return { do: 'wait', text: `Yours is collected. Waiting for ${NETS[t.give.net].name} to put it in a block.` };
  if (g.state === 'redeemed' && w.state !== 'none') return { do: 'stop', outcome: 'swapped', text: 'Done. Both sides collected.' };
  // A secret seen once stays known, even while the chain that showed it is out of reach. Rule 5.
  if (w.state === 'redeemed' || (w.state === 'unknown' && done.secret)) {
    if (g.state === 'open') return { do: 'redeem', side: 'give', urgent: true, text: 'The other side has collected, which shows the secret. Collecting yours now.' };
    if (g.state === 'unknown') return { do: 'wait', text: `The other side has collected, which shows the secret. ${unread(t.give.net, g)} Trying again: keep this open until yours is collected.` };
    if (w.state === 'redeemed') return { do: 'stop', outcome: 'lost', text: 'The other side collected your lock, and took theirs back after its refund time passed.' };
  }
  if (w.state === 'refunded' && w.confirmations < 1) return { do: 'wait', text: `Your lock is on its way back. Waiting for ${NETS[t.want.net].name} to put it in a block.` };
  if (w.state === 'refunded') return { do: 'stop', outcome: 'refunded', text: 'Your lock came back to you. Nothing was swapped.' };
  if (w.state === 'none' || (w.state === 'unknown' && !done.locked)) {
    if (g.state === 'refunded' || g.state === 'redeemed') return { do: 'stop', outcome: 'expired', text: "The other side's lock is gone. Nothing of yours was locked." };
    // Rule 3, checked again where it matters.
    if (t.makerRefund - t.takerRefund < p.minGap) return { do: 'stop', outcome: 'expired', text: 'The refund times are too close together to be safe. Nothing was locked.' };
    if (now + p.minTakerWindow > t.takerRefund) return { do: 'stop', outcome: 'expired', text: 'There is not enough time left to complete this swap safely. Nothing was locked.' };
    // Rule 6.
    if (g.state === 'unknown') return { do: 'wait', text: `${unread(t.give.net, g)} Nothing of yours is locked. Trying again.` };
    if (w.state === 'unknown') return { do: 'wait', text: `${unread(t.want.net, w)} Nothing of yours is locked. Trying again.` };
    if (g.state === 'none') return { do: 'wait', until: t.takerRefund - p.minTakerWindow, text: `Waiting for the other side to lock first${g.problem ? ` (${g.problem})` : ''}.` };
    // Rule 1.
    if (!g.ok) return { do: 'wait', until: t.takerRefund - p.minTakerWindow, text: `The other side's lock is not what was agreed (${g.problem ?? 'it differs from the terms'}). Nothing of yours is locked.` };
    if (!(g.confirmations >= need(t.give.net, p))) return { do: 'wait', text: `The other side has locked. Waiting for ${need(t.give.net, p)} confirmations before locking yours.` };
    return { do: 'lock', side: 'want', text: 'The other side is locked and checked. Lock yours.' };
  }
  if (w.state === 'unknown') return { do: 'wait', text: `Your side is locked, but ${unread(t.want.net, w)} Trying again: the secret you need shows there when the other side collects.` };
  // Our lock is open and the secret has not been shown.
  if (now >= t.takerRefund) return { do: 'refund', side: 'want', text: 'The other side did not collect in time. Taking your lock back.' };
  return { do: 'wait', until: t.takerRefund, text: 'Both sides are locked. Waiting for the other side to collect, which shows the secret you need.' };
}

/** The moment by which this wallet has to be open again, or null when nothing is at stake. */
export function comeBackBy(role: Role, t: SwapTerms, view: SwapView): number | null {
  const mine = role === 'maker' ? view.give : view.want;
  if (mine.state !== 'open' && mine.state !== 'unknown') return null;
  // The maker must collect before the taker's refund; the taker must collect before the maker's.
  return role === 'maker' ? t.takerRefund : t.makerRefund;
}
