/**
 * Who this browser is on the mesh, and how it says so.
 *
 * Bitchat names a device by the first 8 bytes of the SHA-256 of its Noise key,
 * and announces nickname, Noise key and signing key in a signed packet that
 * everyone in range can read. That name never changes in Bitchat, so a listener
 * can follow a phone from place to place (their whitepaper says so in section
 * 8). A burner makes new keys every time it becomes visible and forgets them
 * when it stops: yesterday's burner cannot be recognised today by its radio.
 */
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes, text } from '../core/crypto';
import { bytesToHex } from '../core/keys';
import { decodeTlv, encodeTlv, type Tlv } from './tlv';

export interface MeshIdentity {
  noisePriv: Uint8Array;
  noisePub: Uint8Array;
  signPriv: Uint8Array;
  signPub: Uint8Array;
  id: Uint8Array;
  /** `id` as 16 hex characters. */
  peerId: string;
}

export function peerIdOf(noisePub: Uint8Array): Uint8Array {
  return sha256(noisePub).slice(0, 8);
}

export function newIdentity(seed?: { noise: Uint8Array; sign: Uint8Array }): MeshIdentity {
  const noisePriv = seed?.noise ?? randomBytes(32);
  const signPriv = seed?.sign ?? randomBytes(32);
  const noisePub = x25519.getPublicKey(noisePriv);
  const id = peerIdOf(noisePub);
  return { noisePriv, noisePub, signPriv, signPub: ed25519.getPublicKey(signPriv), id, peerId: bytesToHex(id) };
}

/** What a burner adds to its announce so other burners notice it. Bitchat skips records it does not know. */
export interface BurnerHint {
  /** False while the person has gone quiet: visible, but not taking anything. */
  open: boolean;
}

export interface Announce {
  nickname: string;
  noisePub: Uint8Array;
  signPub: Uint8Array;
  neighbors: string[];
  /** Null for plain Bitchat devices. */
  burner: BurnerHint | null;
}

const T = { nickname: 0x01, noise: 0x02, sign: 0x03, neighbors: 0x04, capabilities: 0x05, burner: 0x47 };
const HINT_VERSION = 1;

export function encodeAnnounce(a: Announce): Uint8Array {
  const records: Tlv[] = [
    [T.nickname, text.enc(a.nickname).slice(0, 60)],
    [T.noise, a.noisePub],
    [T.sign, a.signPub],
  ];
  if (a.neighbors.length) records.push([T.neighbors, Uint8Array.from(a.neighbors.slice(0, 10).flatMap((n) => n.match(/../g)!.map((h) => parseInt(h, 16))))]);
  if (a.burner) records.push([T.burner, new Uint8Array([HINT_VERSION, a.burner.open ? 1 : 0])]);
  return encodeTlv(records, 1);
}

export function decodeAnnounce(d: Uint8Array): Announce | null {
  const records = decodeTlv(d, 1);
  if (!records) return null;
  const get = (type: number) => records.find(([t]) => t === type)?.[1];
  const nickname = get(T.nickname);
  const noisePub = get(T.noise);
  const signPub = get(T.sign);
  if (!nickname || noisePub?.length !== 32 || signPub?.length !== 32) return null;
  const near = get(T.neighbors);
  const hint = get(T.burner);
  return {
    nickname: cleanName(nickname),
    noisePub,
    signPub,
    neighbors: near && near.length % 8 === 0 ? Array.from({ length: near.length / 8 }, (_, i) => bytesToHex(near.slice(i * 8, i * 8 + 8))) : [],
    burner: hint && hint[0] === HINT_VERSION ? { open: (hint[1] & 1) === 1 } : null,
  };
}

/** Names come from strangers: no control or direction-changing characters, and a length that fits on a coin. */
export function cleanName(raw: Uint8Array | string): string {
  const s = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  const clean = s.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, '').trim();
  return [...clean].slice(0, 28).join('') || 'Someone';
}

/** Noise payload 0x21: capabilities (none) and signing key, now proven by the session itself. */
export function encodePeerState(signPub: Uint8Array): Uint8Array {
  return Uint8Array.from([1, ...encodeTlv([[1, new Uint8Array([0])], [2, signPub]], 1)]);
}
