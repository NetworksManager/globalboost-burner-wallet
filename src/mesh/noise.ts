/**
 * Noise_XX_25519_ChaChaPoly_SHA256, as Bitchat uses it: a three-message
 * handshake that proves both static keys and gives forward secrecy, then
 * transport messages with an explicit 4-byte counter in front so they may
 * arrive out of order.
 *
 *   -> e
 *   <- e, ee, s, es
 *   -> s, se
 *
 * Follows the Noise specification and NoiseProtocol.swift in
 * github.com/permissionlesstech/bitchat (public domain). Checked against the
 * published Noise vectors that project ships.
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concat, randomBytes, text, wipe } from '../core/crypto';

const NAME = text.enc('Noise_XX_25519_ChaChaPoly_SHA256'); // exactly 32 bytes: used as the first hash
const EMPTY = new Uint8Array();
const REPLAY_WINDOW = 1024;
const MAX_COUNTER = 0xffff_fffe;

function hkdf2(chain: Uint8Array, input: Uint8Array): [Uint8Array, Uint8Array] {
  const temp = hmac(sha256, chain, input);
  const a = hmac(sha256, temp, new Uint8Array([1]));
  const b = hmac(sha256, temp, concat(a, new Uint8Array([2])));
  wipe(temp);
  return [a, b];
}

function nonceOf(counter: number): Uint8Array {
  const n = new Uint8Array(12);
  new DataView(n.buffer).setUint32(4, counter, true);
  return n;
}

/** One finished session: two one-way keys and the hash both sides ended on. */
export class NoiseTransport {
  private sent = 0;
  private highest = -1;
  private seen = new Set<number>();

  constructor(
    private sendKey: Uint8Array,
    private receiveKey: Uint8Array,
    /** Same 32 bytes on both sides and different for every session. Used to tie a burner's card to this very session. */
    readonly hash: Uint8Array,
    readonly remoteStatic: Uint8Array,
  ) {}

  encrypt(plain: Uint8Array): Uint8Array {
    if (this.sent > MAX_COUNTER) throw new Error('This session is used up.');
    const counter = this.sent++;
    const head = new Uint8Array(4);
    new DataView(head.buffer).setUint32(0, counter);
    return concat(head, chacha20poly1305(this.sendKey, nonceOf(counter)).encrypt(plain));
  }

  /** Throws on a wrong key, a changed message or a replay. State only moves after the message proved genuine. */
  decrypt(d: Uint8Array): Uint8Array {
    if (d.length < 4 + 16) throw new Error('Too short.');
    const counter = new DataView(d.buffer, d.byteOffset, 4).getUint32(0);
    if (counter <= this.highest - REPLAY_WINDOW || this.seen.has(counter)) throw new Error('Replayed.');
    const plain = chacha20poly1305(this.receiveKey, nonceOf(counter)).decrypt(d.subarray(4));
    this.seen.add(counter);
    if (counter > this.highest) {
      this.highest = counter;
      if (this.seen.size > REPLAY_WINDOW * 2) for (const n of this.seen) if (n <= this.highest - REPLAY_WINDOW) this.seen.delete(n);
    }
    return plain;
  }

  destroy(): void {
    wipe(this.sendKey);
    wipe(this.receiveKey);
  }
}

export interface StaticKeys {
  priv: Uint8Array;
  pub: Uint8Array;
}

/** One side of one handshake. Feed it messages in turn; `finish()` once both sides are through. */
export class NoiseHandshake {
  private chain: Uint8Array = NAME.slice();
  private hash: Uint8Array = NAME.slice();
  private key: Uint8Array | null = null;
  private counter = 0;
  private ePriv: Uint8Array | null = null;
  private re: Uint8Array | null = null;
  private rs: Uint8Array | null = null;
  /** How many of the three messages are done. */
  step = 0;

  constructor(
    readonly initiator: boolean,
    private statics: StaticKeys,
    opts: { prologue?: Uint8Array; ephemeral?: Uint8Array } = {},
  ) {
    this.fixed = opts.ephemeral ?? null;
    this.mixHash(opts.prologue ?? EMPTY);
  }
  private fixed: Uint8Array | null;

  get done(): boolean {
    return this.step === 3;
  }
  get remoteStatic(): Uint8Array | null {
    return this.rs;
  }

  private mixHash(d: Uint8Array): void {
    this.hash = sha256(concat(this.hash, d));
  }
  private mixKey(priv: Uint8Array, pub: Uint8Array): void {
    // getSharedSecret refuses low-order points, so nobody can force a known secret.
    const secret = x25519.getSharedSecret(priv, pub);
    const [chain, key] = hkdf2(this.chain, secret);
    wipe(secret);
    this.chain = chain;
    this.key = key;
    this.counter = 0;
  }
  private seal(plain: Uint8Array): Uint8Array {
    const out = this.key ? chacha20poly1305(this.key, nonceOf(this.counter++), this.hash).encrypt(plain) : plain;
    this.mixHash(out);
    return out;
  }
  private open(sealed: Uint8Array): Uint8Array {
    const out = this.key ? chacha20poly1305(this.key, nonceOf(this.counter++), this.hash).decrypt(sealed) : sealed;
    this.mixHash(sealed);
    return out;
  }

  write(payload: Uint8Array = EMPTY): Uint8Array {
    if ((this.step % 2 === 0) !== this.initiator || this.done) throw new Error('Not our turn.');
    const parts: Uint8Array[] = [];
    if (this.step < 2) {
      this.ePriv = this.fixed ?? randomBytes(32);
      const e = x25519.getPublicKey(this.ePriv);
      parts.push(e);
      this.mixHash(e);
    }
    if (this.step === 1) {
      this.mixKey(this.ePriv!, this.re!); // ee
      parts.push(this.seal(this.statics.pub)); // s
      this.mixKey(this.statics.priv, this.re!); // es
    }
    if (this.step === 2) {
      parts.push(this.seal(this.statics.pub)); // s
      this.mixKey(this.statics.priv, this.re!); // se
    }
    parts.push(this.seal(payload));
    this.step++;
    return concat(...parts);
  }

  read(d: Uint8Array): Uint8Array {
    if ((this.step % 2 === 0) === this.initiator || this.done) throw new Error('Not their turn.');
    let at = 0;
    const take = (n: number) => {
      if (at + n > d.length) throw new Error('Handshake message is too short.');
      return d.slice(at, (at += n));
    };
    if (this.step < 2) {
      this.re = take(32);
      this.mixHash(this.re);
    }
    if (this.step === 1) {
      this.mixKey(this.ePriv!, this.re!); // ee
      this.rs = this.open(take(48)); // s
      this.mixKey(this.ePriv!, this.rs); // es
    }
    if (this.step === 2) {
      this.rs = this.open(take(48)); // s
      this.mixKey(this.ePriv!, this.rs); // se
    }
    const payload = this.open(d.slice(at));
    this.step++;
    return payload;
  }

  finish(): NoiseTransport {
    if (!this.done) throw new Error('The handshake is not finished.');
    const [a, b] = hkdf2(this.chain, EMPTY);
    const t = this.initiator ? new NoiseTransport(a, b, this.hash, this.rs!) : new NoiseTransport(b, a, this.hash, this.rs!);
    wipe(this.ePriv);
    wipe(this.chain);
    return t;
  }
}
