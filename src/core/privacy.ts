/**
 * Who can see what, in plain words. The wallet knows its own situation exactly
 * (is it talking to servers, is it visible to people nearby, what is signed but
 * not public yet), so it can say it instead of leaving people to guess. No
 * network, no React: everything here is worked out from the app's state.
 */
import type { HeatLevel } from './heat';

/* ---------------- one payment ---------------- */

/**
 * How far a payment has got. 'hand': signed, and known only to the people who
 * hold it. 'way': public, waiting for a block. 'settled': in a block for good.
 */
export type Settlement = 'hand' | 'way' | 'settled';

export const SETTLEMENT: Record<Settlement, { label: string; text: string }> = {
  hand: { label: 'In hand', text: 'Not online yet. Only the people who hold it know about it.' },
  way: { label: 'Going online', text: 'Public now, waiting for the next block.' },
  settled: { label: 'Settled', text: 'In a block. Nobody can undo it, and anybody can see it.' },
};

export function settlementOf(p: { confirmed: boolean; held: boolean }): Settlement {
  return p.confirmed ? 'settled' : p.held ? 'hand' : 'way';
}

/* ---------------- the whole wallet ---------------- */

export interface Situation {
  /** Local mode is on. */
  localOnly: boolean;
  /** The device has a connection. */
  online: boolean;
  /** Visible to people nearby. */
  visible: boolean;
  /** Burners who know this one's address, met during this visit. */
  met: number;
  /** Signed payments that have not gone online. */
  held: number;
  /** Payments that are public and wait for a block. */
  waiting: number;
  /** Something of this burner has settled on a chain. */
  history: boolean;
  /** Offers that name this burner's address in public. */
  offers: number;
  /** Relays for people who are away are switched on. */
  far: boolean;
  demo: boolean;
}

/** 'local': nothing leaves. 'offline': nothing can leave, but it will. 'online': servers are asked. 'public': on show besides. */
export type Reach = 'local' | 'offline' | 'online' | 'public';

export interface Fact {
  id: 'servers' | 'nearby' | 'payments' | 'market' | 'relays';
  label: string;
  text: string;
  /** Somebody besides the owner can see something here. */
  open: boolean;
}

export interface PrivacyStatus {
  reach: Reach;
  label: string;
  text: string;
  facts: Fact[];
}

const n = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;

export function privacyStatus(s: Situation): PrivacyStatus {
  const reach: Reach = s.localOnly ? 'local' : !s.online ? 'offline' : s.offers > 0 ? 'public' : 'online';
  const label = { local: 'Local only', offline: 'No connection', online: 'Online', public: 'Online, with an offer in public' }[reach];
  const text = {
    local: s.held > 0 ? `${n(s.held, 'payment')} in hand. Nothing goes online until you say so.` : 'Nothing leaves this device. Nearby still works.',
    offline: s.held > 0 ? `${n(s.held, 'payment')} in hand. ${s.held === 1 ? 'It goes' : 'They go'} online when there is a connection.` : 'Nothing can leave right now. Nearby still works.',
    online: 'Your Ordpool, Bitcoin, Litecoin and Dogecoin servers can see which addresses you ask about.',
    public: `${n(s.offers, 'offer')} on Ordpool ${s.offers === 1 ? 'shows' : 'show'} this burner's address to everybody.`,
  }[reach];
  const facts: Fact[] = [
    s.localOnly
      ? { id: 'servers', label: 'Servers', text: 'None. No balances are loaded and nothing is sent.', open: false }
      : { id: 'servers', label: 'Servers', text: s.demo ? 'None. The demo has no network.' : s.online ? 'They see your internet address and which burner addresses you ask about. They never see a key.' : 'Out of reach. They are asked again when there is a connection.', open: s.online && !s.demo },
    { id: 'nearby', label: 'People nearby', text: !s.visible ? 'Nobody. You are invisible to them.' : s.met > 0 ? `You are visible. ${n(s.met, 'burner')} you met can look up what this one holds.` : 'You are visible by name. Nobody has your address yet.', open: s.visible },
    {
      id: 'payments', label: 'Payments',
      text: s.held + s.waiting === 0 ? (s.history ? 'None on their way. What has settled is public for good.' : 'None yet.') : [s.held > 0 && `${s.held} in hand, not online`, s.waiting > 0 && `${s.waiting} online, waiting for a block`].filter(Boolean).join('. ') + '.',
      open: s.waiting > 0 || s.history,
    },
    { id: 'market', label: 'Market', text: s.offers ? `${n(s.offers, 'offer')} open, on the market or the swap board. The address and what is asked for it are public.` : 'You have nothing on it.', open: s.offers > 0 },
  ];
  if (s.far && !s.demo) facts.push({ id: 'relays', label: 'Relays', text: s.localOnly ? 'Hung up while local mode is on.' : 'Connected, to reach people who are away. They see sealed messages, not your address.', open: !s.localOnly });
  return { reach, label, text, facts };
}

/** What nobody is ever asked for or told about. Only things that are true of the code in this repository. */
export const NEVER = ['No account, no email, no phone number', 'No analytics, no cookies, no ads', 'No server behind this app: it asks the ones in Settings, and you can use your own', 'No copy of your key anywhere, unless you make one'];

/* ---------------- the life of a burner ---------------- */

export const LIFE = ['Light', 'Use', 'Sweep', 'Burn'] as const;
export type Life = (typeof LIFE)[number];

/** Where a burner is in its short life, and the next sensible step. */
export function lifeOf(b: { used: boolean; empty: boolean; heat: HeatLevel }): { at: Life; next: string } {
  if (!b.used) return { at: 'Light', next: b.empty ? 'Put in what you need for today, and no more.' : 'Ready. Use it like cash in a pocket.' };
  if (b.empty) return { at: 'Burn', next: 'It is empty. Burn it and light a new one.' };
  if (b.heat === 'hot' || b.heat === 'blazing') return { at: 'Sweep', next: 'It has a long trail. Move what is left to your own wallet.' };
  return { at: 'Use', next: 'In use. Sweep it when you are done with the day.' };
}
