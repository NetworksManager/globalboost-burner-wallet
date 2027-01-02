/**
 * What two burners agree on before either one locks anything.
 *
 * A swap has a maker and a taker. The maker picks a secret and publishes an
 * offer with its SHA-256. The taker answers with their own keys and addresses,
 * which turns the offer into terms: two locks, one hash, two refund times.
 *
 *   maker locks `give`   refundable to the maker after makerRefund   (the later time)
 *   taker locks `want`   refundable to the taker after takerRefund   (the earlier time)
 *   maker collects `want` with the secret, which shows it to the taker
 *   taker collects `give` with the same secret
 *
 * Everything after the terms is read from the chains. No message has to arrive
 * for a swap to finish or to be refunded, so it survives a closed tab.
 *
 * Offers and terms come from strangers. Every field is checked when they are
 * read, and the wallet builds both locks itself from the terms: it never signs
 * a transaction somebody else described.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad, hex, utf8 } from '@scure/base';
import { parseEvmAddress } from '../addresses';
import { coinAmountProblem, isEvm, isUtxo, NETS, type EvmNetId, type NetId } from '../assets';
import type { UtxoChainId } from '../networks';
import { ZERO_ADDRESS, type EvmLock } from './htlc-evm';
import { minReserve, type UtxoHtlc } from './htlc-utxo';

/** One side of a swap: the thing that gets locked. */
export type SwapItem =
  /** The network's own coin. */
  | { kind: 'coin'; net: NetId; amount: bigint }
  /** An ERC-20 token. */
  | { kind: 'token'; net: EvmNetId; contract: string; amount: bigint }
  /**
   * An inscription, with the coin that carries it right now. `reserve` is added
   * behind that coin in the lock and pays the fee to move it out again.
   */
  | { kind: 'inscription'; net: UtxoChainId; id: string; coin: { txid: string; vout: number; value: number }; reserve: number }
  /** An ERC-721 token. */
  | { kind: 'nft'; net: EvmNetId; contract: string; tokenId: bigint }
  /** ERC-1155 tokens. */
  | { kind: 'multi'; net: EvmNetId; contract: string; tokenId: bigint; amount: bigint };

/**
 * Who a person is on the two networks of a swap: a compressed public key (hex)
 * on a Bitcoin-style chain, an address on an EVM chain.
 */
export interface Party {
  /** On the network of `give`. */
  give: string;
  /** On the network of `want`. */
  want: string;
}

export interface SwapOffer {
  v: 1;
  /** SHA-256 of the maker's secret, hex. It names the swap. */
  hash: string;
  /** What the maker locks. */
  give: SwapItem;
  /** What the maker asks for, and the taker locks. */
  want: SwapItem;
  maker: Party;
  /** The BurnerHTLC contract on each EVM network involved. */
  contracts: Partial<Record<EvmNetId, string>>;
  /** Seconds the taker's lock runs from the moment of accepting. */
  takerWindow: number;
  /** Seconds between the taker's refund time and the maker's. */
  gap: number;
  /** Unix seconds. The offer cannot be accepted after this. */
  expires: number;
  /**
   * The coin the maker has set aside on chain for this offer (setaside.ts), if
   * they did. Anybody can check that it is there. It is not a lock: the maker
   * can take it back, so it never stands in for one. A taker's answer repeats
   * it like everything else in the offer.
   */
  setAside?: { txid: string; vout: number; value: number };
}

export interface SwapTerms extends Omit<SwapOffer, 'expires'> {
  taker: Party;
  /** Unix seconds. From here the taker can take `want` back. */
  takerRefund: number;
  /** Unix seconds. From here the maker can take `give` back. Always the later one. */
  makerRefund: number;
}

export type Side = 'give' | 'want';

export const POLICY = {
  /** Blocks a lock needs before the other side acts on it. More would be right for large amounts; these are burner amounts. */
  confirmations: { bsty: 3, btc: 1, ltc: 2, doge: 6, eth: 3, bsc: 10, avax: 2, hyper: 2, hedera: 1 } as Partial<Record<NetId, number>>,
  /** The maker only shows the secret while the taker's lock still runs at least this long. */
  revealMargin: 2 * 3600,
  /** The shortest time between the two refund times: how long the taker has to collect once the secret is out. */
  minGap: 6 * 3600,
  /** The taker only locks while their own refund is at least this far away. */
  minTakerWindow: 3 * 3600,
  /** No lock runs longer than this. */
  maxTotal: 7 * 86400,
  defaultTakerWindow: 12 * 3600,
  defaultGap: 12 * 3600,
};
export type Policy = typeof POLICY;

/* ---------------- checking ---------------- */

const HEX64 = /^[0-9a-f]{64}$/;

function pubkeyOk(h: string): boolean {
  if (!/^0[23][0-9a-f]{64}$/.test(h)) return false;
  try {
    secp256k1.Point.fromBytes(hex.decode(h));
    return true;
  } catch {
    return false;
  }
}

/** Whether a string is a valid identity on a network that can take part in a swap. */
export function identityOk(net: NetId, id: string): boolean {
  if (isUtxo(net)) return pubkeyOk(id);
  if (isEvm(net)) return parseEvmAddress(id) === id;
  return false;
}

function itemProblem(i: SwapItem): string | null {
  const net = NETS[i.net as NetId];
  if (!net) return 'An unknown network.';
  if (net.swap !== 'script' && net.swap !== 'contract') return `${net.name} cannot take part in a swap yet.`;
  const positive = (n: bigint) => typeof n === 'bigint' && n > 0n && n < 1n << 255n;
  switch (i.kind) {
    case 'coin':
      if (!positive(i.amount)) return 'An amount is missing.';
      // Bitcoin-style amounts are plain numbers in the builders: stay inside what a number holds exactly.
      if (isUtxo(i.net) && i.amount > BigInt(Number.MAX_SAFE_INTEGER)) return 'An amount is out of range.';
      // An amount the chain cannot hold exactly would be cut on the way in, and the lock would never match the terms.
      return coinAmountProblem(i.net, i.amount);
    case 'token':
    case 'nft':
    case 'multi':
      if (!isEvm(i.net)) return 'Tokens and NFTs are swapped on EVM networks.';
      if (parseEvmAddress(i.contract) !== i.contract || i.contract === ZERO_ADDRESS) return 'A token contract address is not valid.';
      if (i.kind !== 'nft' && !positive(i.amount)) return 'An amount is missing.';
      if (i.kind !== 'token' && (typeof i.tokenId !== 'bigint' || i.tokenId < 0n || i.tokenId >= 1n << 256n)) return 'A token id is not valid.';
      return null;
    case 'inscription':
      if (!isUtxo(i.net)) return 'Inscriptions live on Bitcoin-style chains.';
      if (!/^[0-9a-f]{64}i\d{1,10}$/.test(i.id)) return 'An inscription id is not valid.';
      if (!HEX64.test(i.coin.txid) || !Number.isSafeInteger(i.coin.vout) || i.coin.vout < 0 || !Number.isSafeInteger(i.coin.value) || i.coin.value <= 0) return 'The coin that carries the inscription is not described.';
      if (!Number.isSafeInteger(i.reserve) || i.reserve <= 0) return 'The lock needs a reserve to pay for moving the inscription.';
      if (i.reserve < minReserve(i.net)) return 'The reserve is too small to move the inscription out of the lock again.';
      return null;
    default:
      return 'An unknown kind of asset.';
  }
}

/** What is wrong with an offer, in words that can be shown, or null. */
export function offerProblem(o: SwapOffer, now: number, policy: Policy = POLICY): string | null {
  if (o.v !== 1) return 'This offer was made by a newer version of the wallet.';
  if (!HEX64.test(o.hash)) return 'The offer has no valid hash.';
  const problem = itemProblem(o.give) ?? itemProblem(o.want);
  if (problem) return problem;
  if (!identityOk(o.give.net, o.maker.give) || !identityOk(o.want.net, o.maker.want)) return "The maker's keys or addresses are not valid.";
  for (const net of [o.give.net, o.want.net]) {
    if (isEvm(net) && parseEvmAddress(o.contracts[net] ?? '') !== o.contracts[net]) return `The offer does not say which lock contract to use on ${NETS[net].name}.`;
  }
  if (!Number.isSafeInteger(o.takerWindow) || !Number.isSafeInteger(o.gap)) return 'The offer has no valid times.';
  if (o.takerWindow < policy.minTakerWindow + 3600) return 'The offer leaves the taker too little time.';
  if (o.gap < policy.minGap) return 'The refund times are too close together to be safe.';
  if (o.takerWindow + o.gap > policy.maxTotal) return 'The offer would lock assets for too long.';
  if (!Number.isSafeInteger(o.expires) || o.expires <= now) return 'This offer has expired.';
  return setAsideProblem(o);
}

/** An offer that says coins are set aside for it has to say which, and that they are enough. Whether they are there is a question for the chain. */
function setAsideProblem({ setAside: s, give }: SwapOffer): string | null {
  if (s === undefined) return null;
  if (!s || typeof s !== 'object' || give.kind !== 'coin' || !isUtxo(give.net)) return 'The offer does not say clearly what is set aside for it.';
  if (typeof s.txid !== 'string' || !HEX64.test(s.txid) || !Number.isSafeInteger(s.vout) || s.vout < 0 || !Number.isSafeInteger(s.value)) return 'The offer does not say clearly what is set aside for it.';
  return BigInt(s.value) < give.amount ? 'Less is set aside for this offer than it gives.' : null;
}

/** What is wrong with terms, or null. Both sides run this before they lock. */
export function termsProblem(t: SwapTerms, now: number, policy: Policy = POLICY): string | null {
  const asOffer = offerProblem({ ...t, expires: now + 1 }, now, policy);
  if (asOffer) return asOffer;
  if (!identityOk(t.give.net, t.taker.give) || !identityOk(t.want.net, t.taker.want)) return "The taker's keys or addresses are not valid.";
  if (!Number.isSafeInteger(t.takerRefund) || !Number.isSafeInteger(t.makerRefund)) return 'The refund times are not valid.';
  if (t.makerRefund - t.takerRefund !== t.gap) return 'The refund times do not match the offer.';
  if (t.takerRefund > now + t.takerWindow + 900) return 'The refund times lie further ahead than the offer allows.';
  if (t.makerRefund > 0xffffffff) return 'The refund times are out of range.';
  // The same key on both ends of one lock would make it a lock nobody else can open: not a swap.
  if (t.maker.give === t.taker.give || t.maker.want === t.taker.want) return 'Both sides of a lock are the same key.';
  return null;
}

/**
 * The taker's answer to an offer. The refund times start now. (When the maker
 * asks for an inscription, the offer already names the coin that carries it:
 * that is public, and the maker read it from the index.)
 */
export function acceptOffer(o: SwapOffer, taker: Party, now: number): SwapTerms {
  const problem = offerProblem(o, now);
  if (problem) throw new Error(problem);
  const { expires: _expires, ...rest } = o;
  const takerRefund = now + o.takerWindow;
  const terms: SwapTerms = { ...rest, taker, takerRefund, makerRefund: takerRefund + o.gap };
  const bad = termsProblem(terms, now);
  if (bad) throw new Error(bad);
  return terms;
}

/** True when terms are this offer, completed by a taker, with nothing else changed. The maker checks this before locking. */
export function termsMatchOffer(t: SwapTerms, o: SwapOffer): boolean {
  const { taker: _taker, takerRefund: _a, makerRefund: _b, ...rest } = t;
  const { expires: _expires, ...offered } = o;
  return canonical(rest) === canonical(offered);
}

/* ---------------- the two locks ---------------- */

const netOf = (t: Pick<SwapTerms, 'give' | 'want'>, side: Side): NetId => t[side].net;

/** The lock on a Bitcoin-style chain for one side of the terms. */
export function utxoLock(t: SwapTerms, side: Side): UtxoHtlc {
  const net = netOf(t, side);
  if (!isUtxo(net)) throw new Error('That side is not on a Bitcoin-style chain.');
  const [sender, recipient] = side === 'give' ? [t.maker.give, t.taker.give] : [t.taker.want, t.maker.want];
  return { chain: net, hash: hex.decode(t.hash), sender: hex.decode(sender), recipient: hex.decode(recipient), locktime: side === 'give' ? t.makerRefund : t.takerRefund };
}

/** Units that lock must hold, and how many of them (from the front) must arrive untouched. */
export function utxoLockValue(item: SwapItem): { value: number; keep: number } {
  if (item.kind === 'coin') return { value: Number(item.amount), keep: 0 };
  if (item.kind === 'inscription') return { value: item.coin.value + item.reserve, keep: item.coin.value };
  throw new Error('That asset does not live on a Bitcoin-style chain.');
}

/** The lock on an EVM chain for one side of the terms. */
export function evmLock(t: SwapTerms, side: Side): EvmLock {
  const item = t[side];
  const net = item.net;
  if (!isEvm(net)) throw new Error('That side is not on an EVM chain.');
  const [sender, recipient] = side === 'give' ? [t.maker.give, t.taker.give] : [t.taker.want, t.maker.want];
  const base = { chainId: NETS[net].chainId!, contract: t.contracts[net]!, sender, recipient, hash: hex.decode(t.hash), timelock: side === 'give' ? t.makerRefund : t.takerRefund };
  switch (item.kind) {
    case 'coin': {
      // The contract records, hashes and pays out what it was sent in the chain's own unit. On Hedera that is not the relay's.
      const coinScale = NETS[net].coinUnit;
      return { ...base, kind: 'native', token: ZERO_ADDRESS, tokenId: 0n, ...(coinScale ? { amount: item.amount / coinScale, coinScale } : { amount: item.amount }) };
    }
    case 'token':
      return { ...base, kind: 'erc20', token: item.contract, tokenId: 0n, amount: item.amount };
    case 'nft':
      return { ...base, kind: 'erc721', token: item.contract, tokenId: item.tokenId, amount: 1n };
    case 'multi':
      return { ...base, kind: 'erc1155', token: item.contract, tokenId: item.tokenId, amount: item.amount };
    default:
      throw new Error('That asset does not live on an EVM chain.');
  }
}

/* ---------------- the wire ---------------- */

/** JSON with keys in a fixed order and big numbers as strings: the same terms always give the same text. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => {
    if (typeof x === 'bigint') return { $n: x.toString() };
    if (x && typeof x === 'object' && !Array.isArray(x)) return Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)));
    return x;
  });
}

function revive(text: string): unknown {
  return JSON.parse(text, (_k, x: unknown) => {
    if (x && typeof x === 'object' && '$n' in (x as object)) {
      const n = (x as { $n: unknown }).$n;
      if (typeof n !== 'string' || !/^\d{1,78}$/.test(n)) throw new Error('bad number');
      return BigInt(n);
    }
    return x;
  });
}

const MAX_WIRE = 4_000;

/** An offer as text for a link, a QR code or a message. */
export const encodeOffer = (o: SwapOffer): string => 'o' + base64urlnopad.encode(utf8.decode(canonical(o)));
/** Terms as text. */
export const encodeTerms = (t: SwapTerms): string => 't' + base64urlnopad.encode(utf8.decode(canonical(t)));

function decode(text: string, tag: string): unknown {
  const s = text.trim();
  if (s[0] !== tag || s.length > MAX_WIRE) throw new Error('unreadable');
  return revive(utf8.encode(base64urlnopad.decode(s.slice(1))));
}

/** Reads an offer somebody sent. Returns the offer, or throws with a message that can be shown. */
export function decodeOffer(text: string, now: number): SwapOffer {
  let o: SwapOffer;
  try {
    o = decode(text, 'o') as SwapOffer;
    if (!o || typeof o !== 'object' || !o.give || !o.want || !o.maker || !o.contracts) throw new Error('unreadable');
  } catch {
    throw new Error('That is not a swap offer.');
  }
  const problem = offerProblem(o, now);
  if (problem) throw new Error(problem);
  return o;
}

/** Reads terms somebody sent. */
export function decodeTerms(text: string, now: number): SwapTerms {
  let t: SwapTerms;
  try {
    t = decode(text, 't') as SwapTerms;
    if (!t || typeof t !== 'object' || !t.give || !t.want || !t.maker || !t.taker || !t.contracts) throw new Error('unreadable');
  } catch {
    throw new Error('That is not an accepted swap.');
  }
  const problem = termsProblem(t, now);
  if (problem) throw new Error(problem);
  return t;
}

/**
 * Reads back an offer or terms this wallet stored after checking them once.
 * The checks about the clock are left out: they were about the moment the
 * offer was read or accepted, and a stored swap must still open a week later.
 */
export function storedOffer(text: string): SwapOffer {
  const o = decode(text, 'o') as SwapOffer;
  const problem = offerProblem(o, 0);
  if (problem) throw new Error(problem);
  return o;
}
export function storedTerms(text: string): SwapTerms {
  const t = decode(text, 't') as SwapTerms;
  const problem = termsProblem(t, t.takerRefund - t.takerWindow);
  if (problem) throw new Error(problem);
  return t;
}

/** The hash that names a swap, from its secret. */
export const hashOfSecret = (secret: Uint8Array): string => hex.encode(sha256(secret));
