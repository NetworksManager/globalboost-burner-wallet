/**
 * Being around: owns the mesh node, its links and the far mailbox, and keeps
 * `state.nearby` in step with who is there.
 *
 * It decides how a message travels, never what it means: messages from proven
 * burners go to the handler energy.ts registers. Every time a burner becomes
 * visible it gets a new radio identity, and when it goes dark (by hand, by
 * locking, by switching burners or after a while without a touch) that identity
 * is wiped.
 */
import { text } from '../core/crypto';
import { bytesToHex, hexToBytes, taprootOutputKey } from '../core/keys';
import { checkCard, signCard, warmthOf } from '../energy/card';
import { mailboxesToWatch, RelayClient, unwrap, wrapFor, type NostrEvent } from '../energy/nostr';
import { decodeEnergy, encodeEnergy, ENERGY_TYPE, type Energy } from '../energy/protocol';
import type { MeshLink } from '../mesh/link';
import { connectBluetooth } from '../mesh/links/bluetooth';
import { companionLink } from '../mesh/links/companion';
import { MeshNode } from '../mesh/node';
import { decodeTlv, encodeTlv } from '../mesh/tlv';
import { withKey } from './actions';
import { activeAccount, DARK, getState, personByKey, reachable, setState, toast, uid, type Account, type ChatLine, type Person } from './store';

export type Route = 'near' | 'far';
export interface From {
  key: string;
  name: string;
  route: Route;
}

let node: MeshNode | null = null;
let relays: RelayClient | null = null;
let relayKey = '';
let handler: (from: From, m: Energy) => void = () => undefined;
let greeter: (key: string) => void = () => undefined;
/** Cards proven in the current sessions, by mesh ID. */
const cards = new Map<string, { key: string; name: string; hue: number; warmth: number }>();
let lastTouch = Date.now();
let demoAtStart = false;

export function onEnergy(h: typeof handler): void {
  handler = h;
}
/** Called once per session when a burner has proven which wallet it is. */
export function onMeet(h: typeof greeter): void {
  greeter = h;
}

/** Things worth showing on the field as they happen. */
export interface Spark {
  key: string;
  direction: 'in' | 'out';
  amount: number;
}
const sparkListeners = new Set<(s: Spark) => void>();
export function onSpark(l: (s: Spark) => void): () => void {
  sparkListeners.add(l);
  return () => sparkListeners.delete(l);
}
export function spark(s: Spark): void {
  sparkListeners.forEach((l) => l(s));
}

/* ---------------- becoming visible ---------------- */

const patch = (p: Partial<ReturnType<typeof getState>['nearby']>) => setState((s) => ({ nearby: { ...s.nearby, ...p } }));

function start(): MeshNode {
  if (node) return node;
  const account = activeAccount(getState());
  if (!account) throw new Error('Create a burner first.');
  cards.clear();
  lastTouch = Date.now();
  demoAtStart = getState().settings.demo;
  const n = new MeshNode({
    nickname: account.name,
    burner: { open: getState().nearby.open },
    onPeers: refreshPeople,
    onLinks: refreshLinks,
    onSession: (id, open) => (open ? void present(id, account) : cards.delete(id)),
    onPayload: (id, type, body) => receive(id, type, body, account),
  });
  node = n;
  patch({ on: true, since: Date.now(), accountId: account.id, links: [], people: {}, tabs: {}, chats: {} });
  return n;
}

/** Joins with whatever a companion app offers. Returns false when there is none. */
export function joinCompanion(): boolean {
  const link = companionLink();
  if (!link) return false;
  start().addLink(link);
  return true;
}

/** Shows the browser's device list and joins through the phone that is picked. False: the list was closed. */
export async function joinBluetooth(): Promise<boolean> {
  let id = '';
  const link = await connectBluetooth((state) => {
    if (id && state !== 'connecting') setLinkState(id, state);
  });
  if (!link) return false;
  id = link.id;
  start().addLink(link);
  return true;
}

export function joinLink(link: MeshLink): void {
  start().addLink(link);
}

/** Stops being visible: says goodbye, closes every link and forgets the radio identity. */
export function goDark(why?: string): void {
  if (!node) return;
  node.stop();
  node = null;
  cards.clear();
  setState((s) => ({ nearby: { ...DARK, open: s.nearby.open, relays: s.nearby.relays } }));
  if (why) toast(why);
}

/** Visible either way; closed means nobody can hand over or ask for anything. */
export function setOpen(open: boolean): void {
  patch({ open });
  node?.setBurner({ open });
}

export function dropLink(id: string): void {
  node?.removeLink(id);
}

export function greet(meshId: string): void {
  node?.greet(meshId);
}

function setLinkState(id: string, state: 'open' | 'reconnecting'): void {
  setState((s) => ({ nearby: { ...s.nearby, links: s.nearby.links.map((l) => (l.id === id ? { ...l, state } : l)) } }));
}

function refreshLinks(): void {
  if (!node) return;
  const before = new Map(getState().nearby.links.map((l) => [l.id, l.state]));
  patch({ links: node.linkList().map((l) => ({ id: l.id, kind: l.kind, state: before.get(l.id) ?? 'open' })) });
}

function refreshPeople(): void {
  if (!node) return;
  const people: Record<string, Person> = {};
  for (const p of node.list()) {
    const card = cards.get(p.id);
    people[p.id] = {
      id: p.id, key: card?.key ?? null, name: card?.name ?? p.nickname, hue: card?.hue ?? parseInt(p.id.slice(0, 4), 16) % 360,
      burner: !!p.burner, open: p.burner?.open ?? false, warmth: card?.warmth ?? 0, hops: p.hops, via: p.linkKind, lastSeen: p.lastSeen, session: p.session,
    };
  }
  patch({ people });
}

/* ---------------- cards ---------------- */

function myWarmth(account: Account): number {
  const s = getState();
  return s.settings.nearby.warmth ? warmthOf(s.exchanges.filter((x) => x.accountId === account.id && x.kind === 'give').map((x) => x.time)) : 0;
}

/** Shows a burner our card, signed for the session we share with it. */
async function present(meshId: string, account: Account): Promise<void> {
  const n = node;
  const hash = n?.sessionHash(meshId);
  if (!n || !hash || !n.list().find((p) => p.id === meshId)?.burner) return;
  try {
    const sig = await withKey(account.id, (k) => signCard(k, hash, n.me.noisePub));
    n.send(meshId, ENERGY_TYPE, encodeEnergy({ kind: 'card', key: bytesToHex(taprootOutputKey(hexToBytes(account.pub))), name: account.name, hue: account.hue, warmth: myWarmth(account), sig }));
  } catch {
    /* locked: goDark follows */
  }
}

let warmthShown = 0;
/** Tells the people around when our warmth moved up or down a step. */
export function refreshWarmth(): void {
  const account = activeAccount(getState());
  if (!node || !account || myWarmth(account) === warmthShown) return;
  warmthShown = myWarmth(account);
  for (const id of cards.keys()) void present(id, account);
}

/* ---------------- receiving ---------------- */

function receive(meshId: string, type: number, body: Uint8Array, account: Account): void {
  if (type !== ENERGY_TYPE) return receiveChat(meshId, type, body);
  const m = decodeEnergy(body);
  if (!m || !node) return;
  if (m.kind === 'card') {
    const hash = node.sessionHash(meshId);
    const radio = node.noiseKeyOf(meshId);
    if (!hash || !radio || !checkCard(m.key, m.sig, hash, radio) || m.key === bytesToHex(taprootOutputKey(hexToBytes(account.pub)))) return;
    const known = cards.get(meshId)?.key;
    if (known && known !== m.key) return; // one session, one wallet
    cards.set(meshId, { key: m.key, name: m.name, hue: m.hue, warmth: m.warmth });
    refreshPeople();
    if (!known) greeter(m.key);
    return;
  }
  const card = cards.get(meshId);
  if (card) handler({ key: card.key, name: card.name, route: 'near' }, m);
}

/* ---------------- sending ---------------- */

function meshIdOf(key: string): string | null {
  return personByKey(getState(), key)?.id ?? null;
}

/** Sends over the mesh when they are around, else through a relay when that is allowed. Null: no way to reach them now. */
export function reach(key: string, m: Energy, opts: { nearOnly?: boolean } = {}): Route | null {
  const id = meshIdOf(key);
  if (id && node?.send(id, ENERGY_TYPE, encodeEnergy(m))) return 'near';
  if (opts.nearOnly || !relays || relays.connected === 0 || !reachable()) return null;
  void sendFar(key, m).then((ok) => !ok && toast(`No relay took the message for ${nameOf(key)}. Try again in a moment.`, 'error'));
  return 'far';
}

/** Sends to every burner we have a proven session with, or to at most `limit` of them. */
export function reachAll(m: Energy, opts: { except?: string[]; limit?: number } = {}): number {
  const data = encodeEnergy(m);
  let sent = 0;
  for (const [id, card] of cards) {
    if (opts.except?.includes(card.key) || (opts.limit !== undefined && sent >= opts.limit)) continue;
    if (node?.send(id, ENERGY_TYPE, data)) sent++;
  }
  return sent;
}

/* ---------------- far: Nostr relays ---------------- */

async function sendFar(key: string, m: Energy): Promise<boolean> {
  const account = activeAccount(getState());
  if (!relays || !account) return false;
  const event = await withKey(account.id, (k) => wrapFor(k, hexToBytes(key), encodeEnergy(m)));
  return relays.publish(event);
}

async function receiveFar(e: NostrEvent, accountId: string): Promise<void> {
  const opened = await withKey(accountId, (k) => unwrap(k, e)).catch(() => null);
  const m = opened && decodeEnergy(opened.body);
  if (!m || getState().activeId !== accountId) return;
  // Only what makes sense hours later. Presence, tabs and pools belong to the room.
  if (!['note', 'give', 'ask', 'receipt', 'pledge', 'pool'].includes(m.kind)) return;
  const key = bytesToHex(opened.senderKey);
  handler({ key, name: nameOf(key), route: 'far' }, m);
}

/** What we call someone: from the room, from earlier exchanges, or a short form of their key. */
export function nameOf(key: string): string {
  const s = getState();
  return personByKey(s, key)?.name ?? s.exchanges.find((x) => x.peer === key)?.peerName ?? `Burner ${key.slice(0, 4)}`;
}

function syncRelays(): void {
  const s = getState();
  const account = activeAccount(s);
  const want = s.settings.nearby.far && !s.settings.demo && !s.settings.localOnly && s.phase === 'ready' && account && s.online ? `${account.id}|${s.settings.nearby.relays.join()}` : '';
  if (want === relayKey) return;
  relayKey = want;
  relays?.close();
  relays = null;
  if (want && account) {
    const mine = taprootOutputKey(hexToBytes(account.pub));
    relays = new RelayClient(s.settings.nearby.relays, () => mailboxesToWatch(mine), (e) => void receiveFar(e, account.id), (n) => patch({ relays: n }));
  } else patch({ relays: 0 });
}

/* ---------------- talking to plain Bitchat phones ---------------- */

/** Bitchat's limit for one private message. */
export const MAX_CHAT_BYTES = 255;

function chatLine(meshId: string, line: ChatLine): void {
  setState((s) => ({ nearby: { ...s.nearby, chats: { ...s.nearby.chats, [meshId]: [...(s.nearby.chats[meshId] ?? []), line].slice(-100) } } }));
}

/** Sends a private message any Bitchat user can read. */
export function sendChat(meshId: string, message: string): boolean {
  const body = text.enc(message.trim());
  if (!node || !body.length || body.length > MAX_CHAT_BYTES) return false;
  const id = uid();
  if (!node.send(meshId, 0x01, encodeTlv([[0, text.enc(id)], [1, body]], 1))) return false;
  chatLine(meshId, { id, out: true, text: message.trim(), time: Date.now() });
  return true;
}

function receiveChat(meshId: string, type: number, body: Uint8Array): void {
  try {
    if (type === 0x01) {
      const r = decodeTlv(body, 1);
      const id = r?.find(([t]) => t === 0)?.[1];
      const words = r?.find(([t]) => t === 1)?.[1];
      if (!id || !words) return;
      const key = text.dec(id);
      if (getState().nearby.chats[meshId]?.some((l) => l.id === key && !l.out)) return;
      chatLine(meshId, { id: key, out: false, text: text.dec(words), time: Date.now() });
      node?.send(meshId, 0x03, id); // delivered
      toast(`${getState().nearby.people[meshId]?.name ?? 'Someone'} wrote to you`);
    } else if (type === 0x02 || type === 0x03) {
      const id = text.dec(body);
      setState((s) => ({ nearby: { ...s.nearby, chats: { ...s.nearby.chats, [meshId]: (s.nearby.chats[meshId] ?? []).map((l) => (l.out && l.id === id ? { ...l, delivered: true } : l)) } } }));
    }
  } catch {
    /* not text: ignore */
  }
}

/* ---------------- lifecycle ---------------- */

let started = false;
/** Watches the wallet: going dark with it is as much a part of being visible as showing up. */
export function startNearby(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => (lastTouch = Date.now()), { passive: true });
  window.addEventListener('pagehide', () => goDark());
  window.addEventListener('globalboost-mesh', () => node && joinCompanion());
  let day = Math.floor(Date.now() / 86_400_000);
  setInterval(() => {
    const s = getState();
    const off = s.settings.nearby.autoOffMin;
    // An open tab is a promise to be around: it keeps the burner visible.
    const tab = s.sessions.some((x) => x.near && !x.revoked && Date.now() < x.expiresAt);
    if (node && off > 0 && !tab && Date.now() - lastTouch > off * 60_000) goDark('You are no longer visible. It switches off by itself when you are away.');
    refreshWarmth();
    if (day !== (day = Math.floor(Date.now() / 86_400_000))) relays?.renew();
  }, 20_000);
}

/** Called on every change of the wallet's state (see energy.ts). */
export function followWallet(): void {
  const s = getState();
  if (node && (s.phase !== 'ready' || s.settings.demo !== demoAtStart)) goDark();
  else if (node && s.nearby.accountId !== s.activeId) goDark('You switched burners, so you are no longer visible. Go visible again as this one.');
  syncRelays();
}
