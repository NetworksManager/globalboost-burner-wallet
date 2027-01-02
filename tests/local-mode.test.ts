/**
 * Local mode has to hold for code that has not been written yet. So besides
 * switching it on and asking everything for something, this reads the source
 * and fails when a file reaches for the network without going through the gate.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', Object.assign(new EventTarget(), { top: null, self: null }));
vi.stubGlobal('navigator', { onLine: true });
const asked: string[] = [];
vi.stubGlobal('fetch', async (url: string) => {
  asked.push(String(url));
  return new Response(JSON.stringify({ error: 'no' }), { status: 500 });
});
class Socket {
  constructor(url: string) {
    asked.push(url);
  }
  close() {}
}
vi.stubGlobal('WebSocket', Socket);

const { adapterFor, boardFor, marketFor, providerFor, utxoProviderFor } = await import('../src/chain');
const { gatedSocket, gatedUrl, isLocal } = await import('../src/chain/gate');
const { NET_IDS, NETS } = await import('../src/core/assets');
const { privacyStatus, lifeOf, settlementOf } = await import('../src/core/privacy');
const { computeHeat } = await import('../src/core/heat');
const { RelayClient } = await import('../src/energy/nostr');
const { getState, reachable, setState } = await import('../src/state/store');

const local = (on: boolean) => setState({ settings: { ...getState().settings, demo: false, localOnly: on } });
beforeEach(() => void (asked.length = 0));
afterAll(() => vi.unstubAllGlobals());

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));

describe('the gate', () => {
  it('lets nothing out while it is shut, whichever network is asked', async () => {
    local(true);
    expect(isLocal()).toBe(true);
    expect(reachable()).toBe(false);
    const watch = [{ address: 'gb1pq', type: 'tr' as const }];
    const tries = [
      ...(['bsty', 'btc'] as const).flatMap((c) => [() => providerFor(c).getBalances(watch), () => providerFor(c).getFees(), () => providerFor(c).broadcast('00'), () => providerFor(c).getInscriptions(watch)]),
      () => utxoProviderFor('ltc').broadcast('00'),
      () => utxoProviderFor('doge').getBalances(watch),
      () => marketFor().browse({}),
      () => marketFor().listing(1),
      () => marketFor().list('x', 'y'),
      () => marketFor().purchase(1, { payFrom: 'a', receive: 'b', feeRate: 1 }),
      () => marketFor().broadcast('00'),
      () => boardFor().browse({}),
      () => boardFor().put('o'),
      () => boardFor().answer(1, 't'),
      () => boardFor().answers(1, 'x'),
      () => boardFor().takeDown(1, 'x'),
      ...NET_IDS.filter((n) => NETS[n].level !== 'address').map((n) => async () => adapterFor(n, () => new Uint8Array(33)).getBalance('0x' + '1'.repeat(40), [], () => undefined)),
    ];
    // Some adapters report what they could not read instead of failing. What matters is that nobody was asked.
    for (const t of tries) await (async () => t())().catch(() => undefined);
    await expect(providerFor('bsty').broadcast('00')).rejects.toThrow(/Local mode is on/);
    await expect(marketFor().browse({})).rejects.toMatchObject({ status: 0 });
    expect(() => gatedSocket('wss://relay.example')).toThrow(/Local mode/);
    new RelayClient(['wss://relay.example'], () => [], () => undefined).close();
    expect(gatedUrl('https://ordpool.example/content/x')).toBeNull();
    expect(gatedUrl('data:image/png,x')).toBe('data:image/png,x');
    // The picture of an inscription made here, straight from this device.
    expect(gatedUrl('blob:https://burner.example/1')).toBe('blob:https://burner.example/1');
    expect(asked).toEqual([]);
  });

  it('opens again when it is switched off', async () => {
    local(false);
    await marketFor().browse({}).catch(() => undefined);
    expect(asked[0]).toMatch(/\/api\/v1\/market\/listings\?/);
    expect(gatedUrl('https://x.example')).toBe('https://x.example');
  });

  it('is the only way out: no other file opens a connection', () => {
    const src = join(import.meta.dirname, '../src');
    const loose = files(src)
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('chain/gate.ts'))
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').flatMap((line, i) => (/(?<![\w.])fetch\(|new (WebSocket|EventSource|XMLHttpRequest)\b|sendBeacon\(|importScripts\(/.test(line.replace(/\/\/.*|^\s*\*.*/, '')) ? [`${f.slice(src.length + 1)}:${i + 1}: ${line.trim()}`] : [])));
    expect(loose).toEqual([]);
    // Pictures and frames load by themselves, so their addresses have to come through the gate as well.
    const media = files(src).filter((f) => f.endsWith('.tsx') && /\.contentUrl\(/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(src.length + 1));
    expect(media).toEqual(['ui/components/Media.tsx']);
    expect(readFileSync(join(src, 'ui/components/Media.tsx'), 'utf8').match(/\.contentUrl\(/g)).toHaveLength(1);
  });
});

describe('the words', () => {
  const base = { localOnly: false, online: true, visible: false, met: 0, held: 0, waiting: 0, history: false, offers: 0, far: false, demo: false };
  const fact = (s: ReturnType<typeof privacyStatus>, id: string) => s.facts.find((f) => f.id === id)!;

  it('say how things stand', () => {
    expect(privacyStatus(base)).toMatchObject({ reach: 'online' });
    expect(privacyStatus({ ...base, localOnly: true, held: 2 })).toMatchObject({ reach: 'local', text: '2 payments in hand. Nothing goes online until you say so.' });
    expect(privacyStatus({ ...base, online: false, held: 1 }).text).toMatch(/^1 payment in hand\. It goes online/);
    expect(privacyStatus({ ...base, offers: 1 })).toMatchObject({ reach: 'public' });
    // Local mode wins: nobody is being asked anything, whatever hangs on the market.
    expect(privacyStatus({ ...base, offers: 1, localOnly: true }).reach).toBe('local');
    expect(fact(privacyStatus({ ...base, localOnly: true }), 'servers').open).toBe(false);
    expect(fact(privacyStatus({ ...base, visible: true, met: 1 }), 'nearby').text).toMatch(/1 burner you met/);
    expect(privacyStatus({ ...base, far: true }).facts.map((f) => f.id)).toContain('relays');
  });

  it('follow a payment and a burner through their lives', () => {
    expect(settlementOf({ confirmed: false, held: true })).toBe('hand');
    expect(settlementOf({ confirmed: false, held: false })).toBe('way');
    expect(settlementOf({ confirmed: true, held: false })).toBe('settled');
    expect(lifeOf({ used: false, empty: true, heat: 'cold' }).at).toBe('Light');
    expect(lifeOf({ used: true, empty: false, heat: 'warm' }).at).toBe('Use');
    expect(lifeOf({ used: true, empty: false, heat: 'hot' }).at).toBe('Sweep');
    expect(lifeOf({ used: true, empty: true, heat: 'blazing' }).at).toBe('Burn');
  });

  it('never call a burner with an open offer cold', () => {
    expect(computeHeat({ eventTimes: [], exposure: 0 }).level).toBe('cold');
    expect(computeHeat({ eventTimes: [], exposure: 0, offers: 1 })).toMatchObject({ level: 'warm', score: 22 });
    expect(computeHeat({ eventTimes: [], exposure: 0, offers: 1 }).advice).toMatch(/on the market/);
  });
});
