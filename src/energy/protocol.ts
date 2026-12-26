/**
 * What burners say to each other. One Bitchat Noise payload type (0x47, "G")
 * carries all of it, so Bitchat sees a single unknown type and ignores it.
 *
 *   0x47 | version(1) | kind(1) | records: type(1) length(2) value
 *
 * The same bytes travel inside a Noise session when people are near, and inside
 * a sealed envelope over Nostr when they are not. Everything read here comes
 * from a stranger: lengths, ranges and required fields are all checked, and
 * records this version does not know are skipped.
 */
import { concat, text } from '../core/crypto';
import { bytesToHex, hexToBytes } from '../core/keys';
import { CHAIN_IDS, type ChainId } from '../core/networks';
import { cleanName } from '../mesh/identity';
import { decodeTlv, encodeTlv, type Tlv } from '../mesh/tlv';

export const ENERGY_TYPE = 0x47;
const VERSION = 1;
/** A signed payment is a few hundred bytes. Anything near this is not one. */
export const MAX_TX_BYTES = 8_000;
const MAX_SEALED = 3_000;
const MAX_BODY = 12_000;

/** 'received': it is in their hands. 'settled': the network took it. */
export type ReceiptStatus = 'received' | 'settled' | 'failed' | 'declined';
const STATUSES: ReceiptStatus[] = ['received', 'settled', 'failed', 'declined'];

export type Energy =
  /** Who I am: my Taproot output key, signed together with this session. */
  | { kind: 'card'; key: string; name: string; hue: number; warmth: number; sig: Uint8Array }
  | { kind: 'note'; sealed: Uint8Array }
  /** A signed payment, handed over. `sent`: the giver already put it on the network. */
  | { kind: 'give'; id: string; chain: ChainId; amount: number; tx: Uint8Array; sent: boolean; sealed?: Uint8Array }
  | { kind: 'ask'; id: string; chain: ChainId; amount: number; sealed?: Uint8Array }
  | { kind: 'receipt'; id: string; status: ReceiptStatus }
  /** "Please put this on the network when you can." */
  | { kind: 'carry'; chain: ChainId; tx: Uint8Array }
  /** "Asks up to this much are paid without a prompt while we are both here." */
  | { kind: 'tab'; id: string; chain: ChainId; budget: number; perPayment: number; until: number; open: boolean }
  | { kind: 'pool'; body: Uint8Array }
  | { kind: 'pledge'; body: Uint8Array }
  /** Pools and pledges I already hold, so only what is missing gets sent. */
  | { kind: 'have'; pools: string[]; pledges: string[] };

const KINDS: Energy['kind'][] = ['card', 'note', 'give', 'ask', 'receipt', 'carry', 'tab', 'pool', 'pledge', 'have'];
const T = { id: 1, chain: 2, amount: 3, tx: 4, flag: 5, sealed: 6, key: 7, name: 8, hue: 9, warmth: 10, sig: 11, status: 12, budget: 13, perPayment: 14, until: 15, body: 16, pools: 17, pledges: 18 };

const u = (n: number, bytes: number): Uint8Array => {
  const out = new Uint8Array(bytes);
  for (let i = bytes - 1; i >= 0; i--, n = Math.floor(n / 256)) out[i] = n % 256;
  return out;
};
const list = (ids: string[]) => concat(...ids.slice(0, 60).map(hexToBytes));

export function encodeEnergy(m: Energy): Uint8Array {
  const r: Tlv[] = [];
  const add = (type: number, value?: Uint8Array) => value && r.push([type, value]);
  if ('id' in m) add(T.id, hexToBytes(m.id));
  if ('chain' in m) add(T.chain, u(CHAIN_IDS.indexOf(m.chain), 1));
  if ('amount' in m) add(T.amount, u(m.amount, 8));
  if ('tx' in m) add(T.tx, m.tx);
  if ('sealed' in m) add(T.sealed, m.sealed);
  if ('body' in m) add(T.body, m.body);
  if (m.kind === 'card') r.push([T.key, hexToBytes(m.key)], [T.name, text.enc(m.name)], [T.hue, u(m.hue, 2)], [T.warmth, u(m.warmth, 1)], [T.sig, m.sig]);
  if (m.kind === 'give') add(T.flag, u(m.sent ? 1 : 0, 1));
  if (m.kind === 'receipt') add(T.status, u(STATUSES.indexOf(m.status), 1));
  if (m.kind === 'tab') r.push([T.budget, u(m.budget, 8)], [T.perPayment, u(m.perPayment, 8)], [T.until, u(m.until, 8)], [T.flag, u(m.open ? 1 : 0, 1)]);
  if (m.kind === 'have') r.push([T.pools, list(m.pools)], [T.pledges, list(m.pledges)]);
  return concat(new Uint8Array([VERSION, KINDS.indexOf(m.kind)]), encodeTlv(r, 2));
}

export function decodeEnergy(d: Uint8Array): Energy | null {
  if (d.length < 2 || d[0] !== VERSION || d.length > MAX_BODY + 4_000) return null;
  const kind = KINDS[d[1]];
  const records = decodeTlv(d.subarray(2), 2);
  if (!kind || !records) return null;
  const get = (type: number) => records.find(([t]) => t === type)?.[1];
  const exact = (type: number, n: number) => {
    const v = get(type);
    return v?.length === n ? v : null;
  };
  const num = (type: number, n: number): number | null => {
    const v = exact(type, n);
    const x = v ? v.reduce((a, b) => a * 256 + b, 0) : null;
    return x !== null && Number.isSafeInteger(x) ? x : null;
  };
  const positive = (type: number) => num(type, 8) || null;
  const ids = (type: number, n: number): string[] | null => {
    const v = get(type);
    return v && v.length % n === 0 && v.length <= n * 60 ? Array.from({ length: v.length / n }, (_, i) => bytesToHex(v.slice(i * n, (i + 1) * n))) : null;
  };
  const idBytes = exact(T.id, 8);
  const id = idBytes && bytesToHex(idBytes);
  const chain = CHAIN_IDS[num(T.chain, 1) ?? -1] as ChainId | undefined;
  const amount = positive(T.amount);
  const tx = get(T.tx);
  const okTx = tx && tx.length >= 60 && tx.length <= MAX_TX_BYTES ? tx : null;
  const sealed = get(T.sealed);
  if (sealed && (sealed.length < 61 || sealed.length > MAX_SEALED)) return null;
  const withNote = sealed ? { sealed } : {};
  const body = get(T.body);

  switch (kind) {
    case 'card': {
      const key = exact(T.key, 32);
      const sig = exact(T.sig, 64);
      const name = get(T.name);
      return key && sig && name ? { kind, key: bytesToHex(key), name: cleanName(name), hue: (num(T.hue, 2) ?? 0) % 360, warmth: Math.min(3, num(T.warmth, 1) ?? 0), sig } : null;
    }
    case 'note':
      return sealed ? { kind, sealed } : null;
    case 'give':
      return id && chain && amount && okTx ? { kind, id, chain, amount, tx: okTx, sent: num(T.flag, 1) === 1, ...withNote } : null;
    case 'ask':
      return id && chain && amount ? { kind, id, chain, amount, ...withNote } : null;
    case 'receipt': {
      const status = STATUSES[num(T.status, 1) ?? -1];
      return id && status ? { kind, id, status } : null;
    }
    case 'carry':
      return chain && okTx ? { kind, chain, tx: okTx } : null;
    case 'tab': {
      const budget = positive(T.budget);
      const perPayment = positive(T.perPayment);
      const until = positive(T.until);
      return id && chain && budget && perPayment && until ? { kind, id, chain, budget, perPayment, until, open: num(T.flag, 1) === 1 } : null;
    }
    case 'pool':
    case 'pledge':
      return body && body.length <= MAX_BODY ? { kind, body } : null;
    case 'have': {
      const pools = ids(T.pools, 32);
      const pledges = ids(T.pledges, 32);
      return pools && pledges ? { kind, pools, pledges } : null;
    }
  }
}
