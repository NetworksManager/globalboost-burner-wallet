import { describe, expect, it } from 'vitest';
import { hex } from '@scure/base';
import { makeBackup, MemoryKV, readBackup, Vault, type StorageLike } from '../src/core/vault';

class FakeStorage implements StorageLike {
  m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const secret = () => crypto.getRandomValues(new Uint8Array(32));

describe('vault', () => {
  it('stores keys encrypted and reads them back', async () => {
    const kv = new MemoryKV();
    const mirror = new FakeStorage();
    const v = await Vault.open({ kv, mirror });
    const priv = secret();
    await v.put('a', priv);
    expect(hex.encode(await v.get('a'))).toBe(hex.encode(priv));
    // Nothing in either store contains the key in the clear.
    const stored = JSON.stringify(await kv.get('secret:a')) + [...mirror.m.values()].join('');
    expect(stored).not.toContain(hex.encode(priv));
    expect(stored).not.toContain(Buffer.from(priv).toString('base64'));
    // The device key cannot be exported.
    const dk = (await kv.get<CryptoKey>('deviceKey'))!;
    expect(dk.extractable).toBe(false);
  });

  it('reopens with the same device key and repairs a store from the mirror', async () => {
    const kv = new MemoryKV();
    const mirror = new FakeStorage();
    const v = await Vault.open({ kv, mirror });
    const priv = secret();
    await v.put('a', priv);
    await kv.del('secret:a'); // IndexedDB lost the record, localStorage still has it
    const again = await Vault.open({ kv, mirror });
    expect(hex.encode(await again.get('a'))).toBe(hex.encode(priv));
  });

  it('a copy of the mirror is useless without the device key', async () => {
    const mirror = new FakeStorage();
    const v = await Vault.open({ kv: new MemoryKV(), mirror });
    await v.put('a', secret());
    const thief = await Vault.open({ kv: new MemoryKV(), mirror }); // new browser profile, copied localStorage
    await expect(thief.get('a')).rejects.toThrow(/another browser profile/);
  });

  it('locks with a PIN: keys are unreadable until the right PIN is entered', async () => {
    const kv = new MemoryKV();
    const mirror = new FakeStorage();
    const v = await Vault.open({ kv, mirror });
    const priv = secret();
    await v.put('a', priv);
    await v.setPin('482915');
    expect(v.hasPin).toBe(true);
    v.lock();
    expect(v.locked).toBe(true);
    await expect(v.get('a')).rejects.toThrow(/Unlock/);
    expect(await v.unlock('000000')).toBe(false);
    expect(await v.unlock('482915')).toBe(true);
    expect(hex.encode(await v.get('a'))).toBe(hex.encode(priv));
    // A fresh start is locked and remembers that a PIN exists.
    const again = await Vault.open({ kv, mirror });
    expect(again.locked).toBe(true);
    expect(await again.unlock('482915')).toBe(true);
    // Removing the PIN keeps the keys.
    await again.setPin(null);
    expect(again.hasPin).toBe(false);
    expect(hex.encode(await again.get('a'))).toBe(hex.encode(priv));
  }, 30_000);

  it('burning removes the key from both stores', async () => {
    const kv = new MemoryKV();
    const mirror = new FakeStorage();
    const v = await Vault.open({ kv, mirror });
    await v.put('a', secret());
    await v.remove('a');
    expect(await v.ids()).toEqual([]);
    expect([...mirror.m.keys()].filter((k) => k.includes('secret'))).toEqual([]);
    await expect(v.get('a')).rejects.toThrow(/not in this browser/);
  });

  it('makes and reads an encrypted backup file', async () => {
    const burners = [{ name: 'Ember Falcon', wif: 'KyRv5iFPHG7iB5E4CqvMzH3WFJVhbfYK4VY7XAedd9Ys69mEsPLQ', createdAt: 1 }];
    const file = await makeBackup(burners, 'correct horse battery');
    expect(JSON.stringify(file)).not.toContain('KyRv5');
    expect(await readBackup(JSON.parse(JSON.stringify(file)), 'correct horse battery')).toEqual(burners);
    await expect(readBackup(file, 'wrong passphrase')).rejects.toThrow(/Wrong passphrase/);
    await expect(readBackup({ nope: true }, 'x')).rejects.toThrow(/not a GlobalBoost Burner backup/);
    await expect(makeBackup(burners, 'short')).rejects.toThrow(/at least 8/);
  }, 30_000);
});
