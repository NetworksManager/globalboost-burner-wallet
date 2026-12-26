/**
 * Session keys: temporary, scoped permission to pay without a confirmation.
 *
 * A session never hands out the private key. It is a rule the wallet checks
 * before signing on its own: only this chain, only until this time, only up
 * to this much in total and per payment, and (optionally) only to these
 * addresses. Anything outside the rule falls back to the normal preview and
 * confirm flow. Games and apps ask for a session through the small SDK in
 * public/sdk/burner-connect.js; a person can also start one by hand for
 * rapid tipping.
 *
 * A session can also be tied to a person: then it only works while their
 * burner is within reach of the local mesh, and pauses by itself when either
 * side walks away. That makes it a running tab at a bar, a stall or a game.
 */
import type { ChainId } from './networks';

export interface Session {
  id: string;
  /** Burner this session belongs to. */
  accountId: string;
  label: string;
  /** Web origin that may use it. Null: only this wallet's own screens (tip mode, pay links). */
  origin: string | null;
  chain: ChainId;
  createdAt: number;
  expiresAt: number;
  /** Total the session may spend, fees included. */
  budget: number;
  spent: number;
  /** Most a single payment may send. */
  perPayment: number;
  /** If not empty, the only addresses that can be paid. */
  allow: string[];
  revoked: boolean;
  payments: number;
  /** Only while this burner is nearby. `key`: its Taproot output key, hex. */
  near?: { key: string; name: string };
}

export interface SpendRequest {
  chain: ChainId;
  to: string;
  amount: number;
  origin: string | null;
  /** Whether the burner a session is tied to is within reach right now. */
  present?: boolean;
}

export type SessionVerdict = { ok: true } | { ok: false; reason: string };

export function sessionActive(s: Session, now = Date.now()): boolean {
  return !s.revoked && now < s.expiresAt && s.spent < s.budget;
}

export function sessionRemaining(s: Session): number {
  return Math.max(0, s.budget - s.spent);
}

/** Decides whether a session covers a payment. `fee` is the fee of the built transaction. */
export function checkSession(s: Session, r: SpendRequest, fee: number, now = Date.now()): SessionVerdict {
  if (s.revoked) return { ok: false, reason: 'This session was ended.' };
  if (now >= s.expiresAt) return { ok: false, reason: 'This session has expired.' };
  if (s.near && !r.present) return { ok: false, reason: `This only works while ${s.near.name} is nearby.` };
  if (s.origin !== r.origin) return { ok: false, reason: 'This session belongs to another site.' };
  if (s.chain !== r.chain) return { ok: false, reason: 'This session is for another network.' };
  if (!Number.isSafeInteger(r.amount) || r.amount <= 0) return { ok: false, reason: 'The amount is not valid.' };
  if (r.amount > s.perPayment) return { ok: false, reason: 'The payment is above the session limit for one payment.' };
  if (s.spent + r.amount + fee > s.budget) return { ok: false, reason: 'The payment would go over the session budget.' };
  if (s.allow.length > 0 && !s.allow.includes(r.to)) return { ok: false, reason: 'This address is not on the session list.' };
  return { ok: true };
}

/** Returns the session after a payment was made under it. */
export function recordSessionSpend(s: Session, amount: number, fee: number): Session {
  return { ...s, spent: s.spent + amount + fee, payments: s.payments + 1 };
}

export const SESSION_DURATIONS: { label: string; ms: number }[] = [
  { label: '15 minutes', ms: 15 * 60_000 },
  { label: '1 hour', ms: 60 * 60_000 },
  { label: '4 hours', ms: 4 * 60 * 60_000 },
  { label: '24 hours', ms: 24 * 60 * 60_000 },
];
