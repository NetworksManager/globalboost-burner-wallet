/**
 * The vault: where burner private keys live in this browser.
 *
 * Layers
 * 1. Device key. An AES-256-GCM key made by WebCrypto as NON-EXTRACTABLE and
 *    kept in IndexedDB. Scripts can use it to decrypt but can never read its
 *    bytes, so a copy of localStorage or of an export is useless without this
 *    browser profile. Every private key is always encrypted with it.
 * 2. PIN (optional). When a PIN or passphrase is set, each private key is first
 *    encrypted with a key derived from it (PBKDF2-SHA256, 600,000 rounds) and
 *    only then with the device key. Locking forgets the derived key.
 *
 * Encrypted records are stored in IndexedDB and mirrored to localStorage, so a
 * record lost from one store is repaired from the other on the next start.
 * If IndexedDB is not available (some private windows), the device key falls
 * back to localStorage and `protection` reports 'basic'.
 *
 * What this does not protect against: code running on this page's origin, or
 * someone using this unlocked browser. A burner holds pocket money for that reason.
 */
import { b64, importAesKey, keyFromPassphrase, newAesKey, PBKDF2_ITERATIONS, randomBytes, seal, text, unseal } from './crypto';

/** Minimal async key-value store (IndexedDB in the browser, memory in tests). */
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface SecretRecord {
  v: 1;
  /** True when the inner layer is encrypted with the PIN key. */
  pin: boolean;
  /** base64 of the device-key layer. */
  data: string;
}

interface PinMeta {
  salt: string;
  iterations: number;
  /** A known value sealed with the PIN key, to check a PIN without touching any secret. */
  check: string;
}

const PIN_CHECK = 'globalboost-burner';
const MIRROR = 'gbb:secret:';

export class MemoryKV implements KV {
  private m = new Map<string, unknown>();
  async get<T>(key: string) {
    return this.m.get(key) as T | undefined;
  }
  async set(key: string, value: unknown) {
    this.m.set(key, value);
  }
  async del(key: string) {
    this.m.delete(key);
  }
  async keys() {
    return [...this.m.keys()];
  }
}

/** IndexedDB-backed store. One database, one object store. */
export class IdbKV implements KV {
  private constructor(private db: IDBDatabase) {}

  static open(name = 'globalboost-burner'): Promise<IdbKV> {
    return new Promise((resolve, reject) => {
      // Some private windows and sandboxed frames never answer: do not wait forever.
      setTimeout(() => reject(new Error('IndexedDB did not answer')), 4000);
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('vault');
      req.onsuccess = () => resolve(new IdbKV(req.result));
      req.onerror = () => reject(req.error ?? new Error('IndexedDB is not available'));
      req.onblocked = () => reject(new Error('IndexedDB is blocked'));
    });
  }

  private run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const req = fn(this.db.transaction('vault', mode).objectStore('vault'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  get<T>(key: string) {
    return this.run<T | undefined>('readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
  }
  async set(key: string, value: unknown) {
    await this.run('readwrite', (s) => s.put(value, key));
  }
  async del(key: string) {
    await this.run('readwrite', (s) => s.delete(key));
  }
  async keys() {
    return (await this.run('readonly', (s) => s.getAllKeys())).map(String);
  }
}

export class Vault {
  /** 'device-key': non-extractable key in IndexedDB. 'basic': fallback when IndexedDB is missing. */
  protection: 'device-key' | 'basic' = 'device-key';
  private deviceKey!: CryptoKey;
  private pinKey: CryptoKey | null = null;
  private pinMeta: PinMeta | null = null;

  private constructor(
    private kv: KV,
    private mirror: StorageLike | null,
  ) {}

  /** Opens the vault, creating the device key on first use. */
  static async open(opts: { kv?: KV; mirror?: StorageLike | null } = {}): Promise<Vault> {
    const mirror = opts.mirror === undefined ? safeLocalStorage() : opts.mirror;
    let kv = opts.kv;
    let basic = false;
    if (!kv) {
      try {
        kv = await IdbKV.open();
      } catch {
        kv = new MemoryKV();
        basic = true;
      }
    }
    const v = new Vault(kv, mirror);
    if (basic) {
      // No IndexedDB: keep a raw device key in localStorage so burners survive a reload.
      v.protection = 'basic';
      let raw = mirror?.getItem('gbb:dk');
      if (!raw) {
        raw = b64.enc(randomBytes(32));
        mirror?.setItem('gbb:dk', raw);
      }
      v.deviceKey = await importAesKey(b64.dec(raw));
    } else {
      const existing = await kv.get<CryptoKey>('deviceKey');
      if (existing) v.deviceKey = existing;
      else {
        v.deviceKey = await newAesKey(false);
        await kv.set('deviceKey', v.deviceKey);
      }
    }
    v.pinMeta = (await kv.get<PinMeta>('pin')) ?? readJson<PinMeta>(mirror, 'gbb:pin');
    await v.repair();
    return v;
  }

  /** Copies records that exist in only one of the two stores into the other. */
  private async repair(): Promise<void> {
    if (!this.mirror) return;
    const ids = new Set(await this.ids());
    for (const id of mirrorIds(this.mirror)) {
      if (!ids.has(id)) {
        const rec = readJson<SecretRecord>(this.mirror, MIRROR + id);
        if (rec) await this.kv.set('secret:' + id, rec);
      }
    }
    for (const id of ids) {
      if (!this.mirror.getItem(MIRROR + id)) {
        const rec = await this.kv.get<SecretRecord>('secret:' + id);
        if (rec) this.mirror.setItem(MIRROR + id, JSON.stringify(rec));
      }
    }
  }

  get hasPin(): boolean {
    return this.pinMeta !== null;
  }
  get locked(): boolean {
    return this.pinMeta !== null && this.pinKey === null;
  }

  async ids(): Promise<string[]> {
    return (await this.kv.keys()).filter((k) => k.startsWith('secret:')).map((k) => k.slice(7));
  }

  /** Tries a PIN. Returns false when it is wrong. */
  async unlock(pin: string): Promise<boolean> {
    if (!this.pinMeta) return true;
    const key = await keyFromPassphrase(pin, b64.dec(this.pinMeta.salt), this.pinMeta.iterations);
    try {
      if (text.dec(await unseal(key, b64.dec(this.pinMeta.check))) !== PIN_CHECK) return false;
    } catch {
      return false;
    }
    this.pinKey = key;
    return true;
  }

  lock(): void {
    this.pinKey = null;
  }

  /** Sets, changes or (with null) removes the PIN. The vault must be unlocked. */
  async setPin(pin: string | null): Promise<void> {
    if (this.locked) throw new Error('Unlock the wallet first.');
    const secrets = new Map<string, Uint8Array>();
    for (const id of await this.ids()) secrets.set(id, await this.get(id));
    if (pin === null) {
      this.pinMeta = null;
      this.pinKey = null;
      await this.kv.del('pin');
      this.mirror?.removeItem('gbb:pin');
    } else {
      const salt = randomBytes(16);
      const key = await keyFromPassphrase(pin, salt, PBKDF2_ITERATIONS);
      this.pinMeta = { salt: b64.enc(salt), iterations: PBKDF2_ITERATIONS, check: b64.enc(await seal(key, text.enc(PIN_CHECK))) };
      this.pinKey = key;
      await this.kv.set('pin', this.pinMeta);
      this.mirror?.setItem('gbb:pin', JSON.stringify(this.pinMeta));
    }
    for (const [id, priv] of secrets) {
      await this.put(id, priv);
      priv.fill(0);
    }
  }

  /** Encrypts and stores a private key. */
  async put(id: string, priv: Uint8Array): Promise<void> {
    if (this.locked) throw new Error('Unlock the wallet first.');
    const inner = this.pinKey ? await seal(this.pinKey, priv) : priv;
    const rec: SecretRecord = { v: 1, pin: this.pinKey !== null, data: b64.enc(await seal(this.deviceKey, inner)) };
    await this.kv.set('secret:' + id, rec);
    this.mirror?.setItem(MIRROR + id, JSON.stringify(rec));
  }

  /** Decrypts a private key. The caller wipes it after use. */
  async get(id: string): Promise<Uint8Array> {
    const rec = await this.kv.get<SecretRecord>('secret:' + id);
    if (!rec) throw new Error('The key for this burner is not in this browser.');
    let inner: Uint8Array;
    try {
      inner = await unseal(this.deviceKey, b64.dec(rec.data));
    } catch {
      throw new Error('This key was saved by another browser profile and cannot be read here. Restore it from a backup.');
    }
    if (!rec.pin) return inner;
    if (!this.pinKey) throw new Error('Unlock the wallet first.');
    return unseal(this.pinKey, inner);
  }

  /** Removes a key from both stores. This is the "burn". */
  async remove(id: string): Promise<void> {
    await this.kv.del('secret:' + id);
    this.mirror?.removeItem(MIRROR + id);
  }
}

/* ---------------- Encrypted backup file ---------------- */

export interface BackupBurner {
  name: string;
  wif: string;
  createdAt: number;
}

export interface BackupFile {
  format: 'globalboost-burner-backup';
  version: 1;
  created: string;
  kdf: { name: 'PBKDF2-SHA256'; iterations: number; salt: string };
  data: string;
}

/** Encrypts burners with a passphrase into a file that can be kept anywhere. */
export async function makeBackup(burners: BackupBurner[], passphrase: string): Promise<BackupFile> {
  if (passphrase.length < 8) throw new Error('Use a passphrase of at least 8 characters.');
  const salt = randomBytes(16);
  const key = await keyFromPassphrase(passphrase, salt);
  const data = await seal(key, text.enc(JSON.stringify({ burners })));
  return {
    format: 'globalboost-burner-backup',
    version: 1,
    created: new Date().toISOString(),
    kdf: { name: 'PBKDF2-SHA256', iterations: PBKDF2_ITERATIONS, salt: b64.enc(salt) },
    data: b64.enc(data),
  };
}

export async function readBackup(file: unknown, passphrase: string): Promise<BackupBurner[]> {
  const f = file as Partial<BackupFile> | null;
  if (!f || f.format !== 'globalboost-burner-backup' || f.version !== 1 || !f.kdf || typeof f.data !== 'string') {
    throw new Error('This is not a GlobalBoost Burner backup file.');
  }
  const iterations = Number(f.kdf.iterations);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000_000) throw new Error('This backup file is damaged.');
  const key = await keyFromPassphrase(passphrase, b64.dec(f.kdf.salt), iterations);
  let plain: Uint8Array;
  try {
    plain = await unseal(key, b64.dec(f.data));
  } catch {
    throw new Error('Wrong passphrase.');
  }
  const parsed = JSON.parse(text.dec(plain)) as { burners?: BackupBurner[] };
  if (!Array.isArray(parsed.burners)) throw new Error('This backup file is damaged.');
  return parsed.burners;
}

/* ---------------- helpers ---------------- */

function safeLocalStorage(): StorageLike | null {
  try {
    const ls = globalThis.localStorage;
    ls.setItem('gbb:probe', '1');
    ls.removeItem('gbb:probe');
    return ls;
  } catch {
    return null;
  }
}

function readJson<T>(s: StorageLike | null, key: string): T | null {
  try {
    const raw = s?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function mirrorIds(s: StorageLike): string[] {
  const out: string[] = [];
  const ls = s as unknown as Storage;
  if (typeof ls.length !== 'number' || typeof ls.key !== 'function') return out;
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k && k.startsWith(MIRROR)) out.push(k.slice(MIRROR.length));
  }
  return out;
}
