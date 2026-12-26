/**
 * Burner Connect: how a game or app asks this wallet for a session.
 *
 * The app opens the wallet in a tab or popup (…#/connect) and talks to it with
 * window.postMessage. The wallet answers only to the window that opened it,
 * shows the person exactly what is being asked together with the app's real
 * origin (taken from the browser, not from the request), and creates a session
 * only after they approve. From then on the app can ask for payments inside
 * that session's limits. It never receives a key and cannot ask for anything
 * a session does not cover. See public/sdk/burner-connect.js for the other side.
 */
import { addressesFor, bytesToHex, hexToBytes, parseAddress, taprootKeyOfAddress } from '../core/keys';
import { CHAIN_IDS, type ChainId } from '../core/networks';
import { sessionActive } from '../core/sessions';
import { createSession, payWithSession } from './actions';
import { nameOf } from './nearby';
import { activeAccount, getState } from './store';

export interface SessionAsk {
  id: string;
  origin: string;
  label: string;
  chain: ChainId;
  budget: number;
  perPayment: number;
  minutes: number;
  allow: string[];
  /** Only while this burner is nearby: its Taproot output key. */
  near?: { key: string; name: string };
}

type Listener = (ask: SessionAsk | null) => void;
let listener: Listener | null = null;
let current: { ask: SessionAsk; source: MessageEventSource } | null = null;

export function onSessionAsk(l: Listener): () => void {
  listener = l;
  l(current?.ask ?? null);
  return () => {
    if (listener === l) listener = null;
  };
}

function reply(source: MessageEventSource, origin: string, id: string, body: { result?: unknown; error?: string }): void {
  (source as Window).postMessage({ type: 'gbb:response', id, ...body }, origin);
}

/** The person's answer to a session request. */
export function answerSessionAsk(approve: boolean): void {
  if (!current) return;
  const { ask, source } = current;
  current = null;
  listener?.(null);
  if (!approve) return reply(source, ask.origin, ask.id, { error: 'The request was declined.' });
  const account = activeAccount(getState());
  if (!account) return reply(source, ask.origin, ask.id, { error: 'No burner.' });
  const s = createSession({ label: ask.label, chain: ask.chain, budget: ask.budget, perPayment: ask.perPayment, durationMs: ask.minutes * 60_000, allow: ask.allow, origin: ask.origin, near: ask.near });
  reply(source, ask.origin, ask.id, { result: { sessionId: s.id, address: addressesFor(hexToBytes(account.pub), ask.chain).tr, chain: ask.chain, expiresAt: s.expiresAt, budget: s.budget, perPayment: s.perPayment } });
}

const int = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= max ? v : null);

async function handle(ev: MessageEvent): Promise<void> {
  const m = ev.data as { type?: string; id?: string; method?: string; params?: Record<string, unknown> } | null;
  if (!m || m.type !== 'gbb:request' || typeof m.id !== 'string' || !ev.source) return;
  // Only the window that opened this wallet may talk to it, and only from a real web origin.
  if (ev.source !== window.opener || ev.origin === 'null') return;
  const source = ev.source;
  const origin = ev.origin;
  const p = m.params ?? {};
  try {
    if (getState().phase !== 'ready') throw new Error('The wallet is locked.');
    if (m.method === 'session') {
      const chain = CHAIN_IDS.find((c) => c === p.chain) ?? 'bsty';
      const budget = int(p.budget, 21e14);
      const perPayment = int(p.perPayment, 21e14) ?? budget;
      const minutes = int(p.minutes, 24 * 60) ?? 30;
      // "self" stands for this burner's own address (useful for demos and refunds).
      const account = activeAccount(getState());
      const own = account ? addressesFor(hexToBytes(account.pub), chain).tr : '';
      const asked = Array.isArray(p.allow) ? p.allow.map((a) => (a === 'self' ? own : a)) : [];
      const allow = asked.filter((a): a is string => typeof a === 'string' && !!parseAddress(a, chain)).slice(0, 20);
      if (!budget || !perPayment) throw new Error('A session needs a budget.');
      if (asked.length !== allow.length) throw new Error('The address list contains an address that is not valid.');
      // `near` ties the session to a person at the table: the Taproot address of their burner.
      const nearKey = typeof p.near === 'string' ? taprootKeyOfAddress(p.near) : null;
      if (p.near !== undefined && !nearKey) throw new Error('`near` has to be the Taproot address of a burner.');
      const near = nearKey ? { key: bytesToHex(nearKey), name: nameOf(bytesToHex(nearKey)) } : undefined;
      current = { ask: { id: m.id, origin, label: String(p.label ?? 'App').slice(0, 60), chain, budget, perPayment, minutes, allow, near }, source };
      listener?.(current.ask);
      return;
    }
    if (m.method === 'pay') {
      const amount = int(p.amount, 21e14);
      if (typeof p.sessionId !== 'string' || typeof p.to !== 'string' || !amount) throw new Error('A payment needs a session, an address and an amount.');
      const txid = await payWithSession(p.sessionId, p.to, amount, origin);
      return reply(source, origin, m.id, { result: { txid } });
    }
    if (m.method === 'status') {
      const s = getState().sessions.find((x) => x.id === p.sessionId && x.origin === origin);
      if (!s) throw new Error('No such session.');
      return reply(source, origin, m.id, { result: { active: sessionActive(s), spent: s.spent, budget: s.budget, expiresAt: s.expiresAt } });
    }
    throw new Error('Unknown request.');
  } catch (e) {
    reply(source, origin, m.id, { error: (e as Error).message });
  }
}

let started = false;
export function startConnect(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('message', (ev) => void handle(ev));
  // Tell the opener we are listening. Nothing private is in this message.
  if (window.opener) {
    try {
      (window.opener as Window).postMessage({ type: 'gbb:ready' }, '*');
    } catch {
      /* opener gone */
    }
  }
}
