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
 *
 * What it cannot do is press the button for someone who is away. If the taker
 * stays offline from the moment the secret is shown until the maker's refund
 * time, the maker can end up with both assets. The gap is what the taker has;
 * the interface says so before anything is locked.
 */
import type { NetId } from '../assets';
import { POLICY, type Policy, type Side, type SwapTerms } from './terms';

export type Role = 'maker' | 'taker';

/** What a chain shows about one of the two locks. */
export interface LockView {
  /** 'none': no such lock (yet). */
  state: 'none' | 'open' | 'redeemed' | 'refunded';
  /** An open lock that is exactly what the terms say. Never act on one that is not. */
  ok: boolean;
  /** Why it is not ok, in words. */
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

export function nextStep(role: Role, t: SwapTerms, view: SwapView, now: number, policy: Policy = POLICY): Step {
  const { give: g, want: w } = view;
  return role === 'maker' ? makerStep(t, g, w, now, policy) : takerStep(t, g, w, now, policy);
}

function makerStep(t: SwapTerms, g: LockView, w: LockView, now: number, p: Policy): Step {
  // Rule 4: paid means done.
  if (w.state === 'redeemed') return { do: 'stop', outcome: 'swapped', text: 'Done. You collected your side, and the other side can collect theirs.' };
  if (g.state === 'refunded') return { do: 'stop', outcome: 'refunded', text: 'Your lock came back to you. Nothing was swapped.' };
  if (g.state === 'redeemed') {
    // Our lock was collected, so the secret is public. Rule 5.
    if (w.state === 'open' && w.ok) return { do: 'redeem', side: 'want', urgent: true, text: 'The other side has collected. Collecting yours now.' };
    return { do: 'stop', outcome: 'lost', text: 'The other side collected your lock, and theirs is no longer there to collect.' };
  }
  if (g.state === 'none') {
    // Starting only makes sense while there is room for the whole dance.
    if (now + p.minTakerWindow >= t.takerRefund) return { do: 'stop', outcome: 'expired', text: 'This swap was not started in time. Nothing was locked.' };
    return { do: 'lock', side: 'give', text: 'Lock your side. It comes back to you if the other side does not follow.' };
  }
  // Our lock is open.
  if (now >= t.makerRefund) return { do: 'refund', side: 'give', text: 'The swap did not complete. Taking your lock back.' };
  if (w.state === 'open') {
    if (!w.ok) return { do: 'wait', until: t.makerRefund, text: `The other side's lock is not what was agreed (${w.problem ?? 'it differs from the terms'}). Yours comes back at the refund time.` };
    if (w.confirmations < need(t.want.net, p)) return { do: 'wait', text: `The other side has locked. Waiting for ${need(t.want.net, p)} confirmations.` };
    // Rule 2.
    if (now + p.revealMargin <= t.takerRefund) return { do: 'redeem', side: 'want', urgent: false, text: 'Both sides are locked. Collecting yours.' };
    return { do: 'wait', until: t.makerRefund, text: 'It is too close to the other side\'s refund time to collect safely. Your lock comes back at the refund time.' };
  }
  if (w.state === 'refunded') return { do: 'wait', until: t.makerRefund, text: 'The other side took their lock back. Yours comes back at the refund time.' };
  return { do: 'wait', until: t.makerRefund, text: 'Your side is locked. Waiting for the other side to lock theirs.' };
}

function takerStep(t: SwapTerms, g: LockView, w: LockView, now: number, p: Policy): Step {
  if (g.state === 'redeemed' && w.state !== 'none') return { do: 'stop', outcome: 'swapped', text: 'Done. Both sides collected.' };
  if (w.state === 'redeemed') {
    // The maker collected ours, which shows the secret. Rule 5.
    if (g.state === 'open') return { do: 'redeem', side: 'give', urgent: true, text: 'The other side has collected, which shows the secret. Collecting yours now.' };
    return { do: 'stop', outcome: 'lost', text: 'The other side collected your lock, and took theirs back after its refund time passed.' };
  }
  if (w.state === 'refunded') return { do: 'stop', outcome: 'refunded', text: 'Your lock came back to you. Nothing was swapped.' };
  if (w.state === 'none') {
    if (g.state === 'refunded' || g.state === 'redeemed') return { do: 'stop', outcome: 'expired', text: "The other side's lock is gone. Nothing of yours was locked." };
    // Rule 3, checked again where it matters.
    if (t.makerRefund - t.takerRefund < p.minGap) return { do: 'stop', outcome: 'expired', text: 'The refund times are too close together to be safe. Nothing was locked.' };
    if (now + p.minTakerWindow > t.takerRefund) return { do: 'stop', outcome: 'expired', text: 'There is not enough time left to complete this swap safely. Nothing was locked.' };
    if (g.state === 'none') return { do: 'wait', until: t.takerRefund - p.minTakerWindow, text: 'Waiting for the other side to lock first.' };
    // Rule 1.
    if (!g.ok) return { do: 'wait', until: t.takerRefund - p.minTakerWindow, text: `The other side's lock is not what was agreed (${g.problem ?? 'it differs from the terms'}). Nothing of yours is locked.` };
    if (g.confirmations < need(t.give.net, p)) return { do: 'wait', text: `The other side has locked. Waiting for ${need(t.give.net, p)} confirmations before locking yours.` };
    return { do: 'lock', side: 'want', text: 'The other side is locked and checked. Lock yours.' };
  }
  // Our lock is open and the secret has not been shown.
  if (now >= t.takerRefund) return { do: 'refund', side: 'want', text: 'The other side did not collect in time. Taking your lock back.' };
  return { do: 'wait', until: t.takerRefund, text: 'Both sides are locked. Waiting for the other side to collect, which shows the secret you need.' };
}

/** The moment by which this wallet has to be open again, or null when nothing is at stake. */
export function comeBackBy(role: Role, t: SwapTerms, view: SwapView): number | null {
  const mine = role === 'maker' ? view.give : view.want;
  if (mine.state !== 'open') return null;
  // The maker must collect before the taker's refund; the taker must collect before the maker's.
  return role === 'maker' ? t.takerRefund : t.makerRefund;
}
