/**
 * Creating inscriptions: the envelope byte for byte against the library
 * Ordpool's own tool writes with, the result read by Ordpool's own parser, and
 * every signature checked by the independent Taproot machine in
 * helpers/script.ts. Then the ways it could go wrong.
 */
import { describe, expect, it } from 'vitest';
import { hex } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { p2tr_ord_reveal } from 'micro-ordinals';
import { CBOR } from 'micro-ordinals/cbor.js';
import { decodeCbor, encodeCbor } from '../src/core/cbor';
import { addressesFor, parseAddress, publicKey } from '../src/core/keys';
import { carriesHidden, isAnimated, MAX_CONTENT, metadataOf, quietPage, startWith, textContent, typeOf, whyNotMetadata, whyNotMintable } from '../src/core/mint/content';
import { fieldToId, idToField, readEnvelopes, writeEnvelope, type Inscription } from '../src/core/mint/envelope';
import { buildMint, buildMintRefund, estimateMint, POSTAGE, revealWeight, type MintRequest } from '../src/core/mint/mint';
import { fitBytes, fitEdge } from '../src/core/mint/resize';
import { moneyCoins, type KeyPair, type Utxo } from '../src/core/tx';
import { decodeCbor as ordpoolCbor, ordCurse, parseInscriptions } from './helpers/ordpool-inscription';
import { parseTx } from './helpers/script';
import { UtxoChain } from './helpers/utxo-chain';

const utf8 = (s: string) => new TextEncoder().encode(s);
const person = (seed: string): KeyPair & { at: ReturnType<typeof addressesFor> } => {
  const priv = sha256(utf8(seed));
  const pub = publicKey(priv);
  return { priv, pub, at: addressesFor(pub, 'bsty') };
};
const me = person('minting burner');
const other = person('somebody else');
const COIN = 100_000_000;
const script = (a: string) => parseAddress(a, 'bsty')!.script;
const noise = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7919 + (i >> 8) * 31) & 255);

/** A ledger with coins of ours on it, as the wallet would list them. */
function world(values: number[] = [5 * COIN, 40_000], type: Utxo['type'] = 'tr') {
  const chain = new UtxoChain();
  const coin = (value: number, at = type, extra: Partial<Utxo> = {}): Utxo => ({ ...chain.fund(script(me.at[at]), value), value, address: me.at[at], type: at, confirmed: true, inscriptions: [], ...extra });
  const utxos = values.map((v) => coin(v));
  const req = (o: Partial<MintRequest> = {}): MintRequest => ({ key: me, utxos, inscription: { contentType: 'text/plain;charset=utf-8', body: utf8('Ownership. Liberty. Privacy.') }, to: me.at.tr, feeRate: 1, getRawTx: async (t) => chain.getRawTx(t), ...o });
  return { chain, utxos, coin, req };
}
/** What the explorer reads in a transaction. */
const read = (raw: string) => parseInscriptions(parseTx(raw).inputs.map((i) => i.witness.map((w) => hex.encode(w))));
/** First in, first out: which output, and where in it, the boost at (input, offset) ends up. */
function lands(chain: UtxoChain, raw: string, input: number, offset = 0): [number, number] {
  const tx = parseTx(raw);
  let pos = offset + tx.inputs.slice(0, input).reduce((n, i) => n + Number(parseTx(chain.getRawTx(i.txid)).outputs[i.vout].value), 0);
  const out = tx.outputs.findIndex((o) => (pos < Number(o.value) ? true : ((pos -= Number(o.value)), false)));
  return [out, pos];
}

describe('the envelope', () => {
  const key = me.pub.slice(1);
  const parent = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0';

  it('is byte for byte what the library behind Ordpool writes', () => {
    for (const body of [utf8('hi'), new Uint8Array([5]), noise(520), noise(521), noise(75), noise(76), noise(255), noise(256), noise(3000)]) {
      const meta = { title: 'Sunset', description: 'From the bridge' };
      const theirs = (tags: object) => p2tr_ord_reveal(key, [{ tags: { contentType: 'image/webp', ...tags }, body } as never]).script;
      expect(hex.encode(writeEnvelope(key, { contentType: 'image/webp', body }))).toBe(hex.encode(theirs({})));
      expect(hex.encode(writeEnvelope(key, { contentType: 'image/webp', body, metadata: metadataOf(meta) }))).toBe(hex.encode(theirs({ metadata: meta })));
    }
  });

  it('writes metadata like that library too, and reads it back', () => {
    for (const m of [{ title: 'Ü 🎉' }, { title: 'a'.repeat(23), description: 'b'.repeat(24) }, { title: 'a'.repeat(255), description: 'b'.repeat(256) }, { n: 1, neg: -70000, list: [true, false, null, { deep: 'x' }], big: 4_000_000_000 }]) {
      expect(hex.encode(encodeCbor(m))).toBe(hex.encode(CBOR.encode(m)));
      expect(decodeCbor(encodeCbor(m))).toEqual(m);
      expect(ordpoolCbor(encodeCbor(m))).toEqual(m);
    }
    expect(metadataOf({ title: '  ', description: '' })).toBeNull();
    expect(decodeCbor(metadataOf({ title: ' Sunset ' })!)).toEqual({ title: 'Sunset' });
    expect(whyNotMetadata(metadataOf({ title: 'a'.repeat(80), description: 'b'.repeat(500) }))).toMatch(/too long/);
    expect(whyNotMetadata(metadataOf({ title: 'a'.repeat(80), description: 'b'.repeat(400) }))).toBeNull();
  });

  it('comes back whole, every field of it', () => {
    const i: Inscription = { contentType: 'text/html;charset=utf-8', body: noise(1234), metadata: encodeCbor({ title: 'x'.repeat(900) }), metaprotocol: 'My collection', parents: [parent, parent.replace('i0', 'i300')], delegate: null };
    expect(readEnvelopes(writeEnvelope(key, i))).toEqual([i]);
    const d: Inscription = { contentType: null, body: null, metadata: null, metaprotocol: null, parents: [], delegate: parent };
    expect(readEnvelopes(writeEnvelope(key, d))).toEqual([d]);
    // A push that promises more than there is: nothing in the script counts.
    expect(readEnvelopes(writeEnvelope(key, i).slice(0, -5))).toEqual([]);
    for (const id of [parent, parent.replace('i0', 'i255'), parent.replace('i0', 'i256'), parent.replace('i0', 'i70000')]) expect(fieldToId(idToField(id))).toBe(id);
    expect(idToField(parent)).toHaveLength(32);
    expect(() => idToField('nonsense')).toThrow(/looks like/);
    expect(() => writeEnvelope(key, { contentType: 'text/plain', body: null })).toThrow(/needs content/);
  });
});

describe('creating', () => {
  it('makes two transactions the network takes, and Ordpool reads exactly what was put in', async () => {
    const { chain, req } = world();
    const body = noise(90_000);
    const m = await buildMint(req({ inscription: { contentType: 'image/webp', body, metadata: metadataOf({ title: 'Sunset', description: 'From the bridge' }), metaprotocol: 'Bridges' } }));
    expect(chain.broadcast(m.commit.hex)).toBe(m.lock.txid);
    expect(chain.broadcast(m.reveal.hex)).toBe(m.id.slice(0, 64));

    const [it, ...more] = read(m.reveal.hex);
    expect(more).toHaveLength(0);
    expect(it).toMatchObject({ input: 0, offset: 0, contentType: 'image/webp', contentEncoding: null, pointer: null, parents: [], delegate: null, metaprotocol: 'Bridges', flags: [] });
    expect(hex.encode(it.body!)).toBe(hex.encode(body));
    expect(ordpoolCbor(it.metadata!)).toEqual({ title: 'Sunset', description: 'From the bridge' });
    // An ordinary number on ord-globalboost: nothing about it is "cursed".
    expect(ordCurse({ flags: it.flags, metadataBytes: it.metadata!.length, parentCount: 0, inputIndex: it.input, envelopeIndex: 0, hasPointer: false, existingOnBoost: 0, initialCursed: false })).toBeNull();

    // It sits on the very first boost of our own coin, with the usual postage.
    expect(lands(chain, m.reveal.hex, 0)).toEqual([0, 0]);
    expect(m.reveal.outputs).toMatchObject([{ address: me.at.tr, value: POSTAGE, mine: true, inscriptions: [m.id] }]);
    expect(m).toMatchObject({ mine: true, postage: POSTAGE, size: 90_000, warnings: [] });
    expect(m.fee).toBe(m.commit.fee + m.reveal.fee);
    // Both meet the rate, and neither pays more than it.
    for (const t of [m.commit, m.reveal]) expect(t.fee).toBe(Math.ceil(t.vsize));
  });

  it('is estimated to the boost before anything is signed', async () => {
    for (const n of [1, 74, 75, 76, 250, 520, 521, 5_000, 140_000]) {
      for (const feeRate of [1, 2.5, 40]) {
        const { utxos, req } = world();
        const inscription = { contentType: 'image/jpeg', body: noise(n), metadata: metadataOf({ title: 'T'.repeat(n % 80) }) };
        const e = estimateMint({ utxos, inscription, feeRate });
        const m = await buildMint(req({ inscription, feeRate }));
        expect(Math.abs(e.fee - m.fee)).toBeLessThanOrEqual(feeRate);
        expect(e).toMatchObject({ enough: true, need: POSTAGE + e.fee, have: 5 * COIN + 40_000 });
      }
    }
    expect(revealWeight(100, 34)).toBe(4 * 94 + 2 + 1 + 65 + 1 + 100 + 34);
    expect(estimateMint({ utxos: [], inscription: { contentType: 'text/plain', body: utf8('x') }, feeRate: 1 })).toMatchObject({ enough: false, have: 0 });
  });

  it('works from coins on every kind of address, and to any address', async () => {
    for (const type of ['tr', 'wpkh', 'pkh'] as const) {
      const { chain, req } = world([30_000, 30_000], type);
      const m = await buildMint(req({ to: other.at.tr }));
      chain.broadcast(m.commit.hex);
      chain.broadcast(m.reveal.hex);
      expect(m.mine).toBe(false);
      expect(m.warnings[0]).toMatch(/outside this burner/);
      expect(chain.coin(m.id.slice(0, 64), 0)).toMatchObject({ value: POSTAGE });
    }
    const { req } = world();
    expect((await buildMint(req({ to: other.at.pkh }))).warnings.join()).toMatch(/not a Taproot address/);
    await expect(buildMint(req({ to: addressesFor(me.pub, 'btc').tr }))).rejects.toThrow(/not a GlobalBoost address/);
  });

  it('takes the largest content allowed, and nothing larger', async () => {
    const { chain, req } = world();
    const m = await buildMint(req({ inscription: { contentType: 'image/webp', body: noise(MAX_CONTENT), metadata: metadataOf({ title: 'x'.repeat(80), description: 'y'.repeat(400) }) } }));
    chain.broadcast(m.commit.hex);
    chain.broadcast(m.reveal.hex);
    expect(read(m.reveal.hex)[0].body).toHaveLength(MAX_CONTENT);
    expect(m.reveal.vsize).toBeLessThan(100_000);
    // Ordpool takes up to 2 MiB of hex.
    expect(m.reveal.hex.length).toBeLessThan(2 * 1024 * 1024);
    expect(m.warnings.join()).toMatch(/This is large/);
    await expect(buildMint(req({ inscription: { contentType: 'image/webp', body: noise(MAX_CONTENT + 1) } }))).rejects.toThrow(/can hold up to/);
    await expect(buildMint(req({ inscription: { contentType: 'image/webp', body: new Uint8Array() } }))).rejects.toThrow(/first/);
  });

  it('never pays with a coin that carries, or may carry, an inscription', async () => {
    const w = world([20_000]);
    const held = [
      w.coin(9 * COIN, 'tr', { hold: 'inscription', inscriptions: [{ id: 'ab'.repeat(32) + 'i0', offset: 0 }] }),
      w.coin(8 * COIN, 'tr', { hold: 'unchecked' }),
      w.coin(7 * COIN, 'tr', { hold: 'pledged' }),
    ];
    const m = await buildMint(w.req({ utxos: [...held, ...w.utxos] }));
    expect(m.commit.inputs.map((i) => i.txid)).toEqual([w.utxos[0].txid]);
    await expect(buildMint(w.req({ utxos: held }))).rejects.toThrow(/no BSTY it can spend/);
    await expect(buildMint(w.req({ inscription: { contentType: 'image/webp', body: noise(60_000) } }))).rejects.toThrow(/Not enough BSTY/);
  });

  it('says when it is expensive', async () => {
    const { req } = world([100_000]);
    expect((await buildMint(req({ goingRate: 1 }))).warnings).toEqual([]);
    expect((await buildMint(req({ feeRate: 20, goingRate: 1 }))).warnings).toEqual([expect.stringMatching(/20 times what the network asks/)]);
    expect((await buildMint(req({ inscription: { contentType: 'image/webp', body: noise(99_000) } }))).warnings).toEqual([expect.stringMatching(/more than a quarter/)]);
    await expect(buildMint(req({ feeRate: 0.2 }))).rejects.toThrow(/at least 1/);
    await expect(buildMint(req({ feeRate: 90_000 }))).rejects.toThrow(/far too high/);
  });
});

describe('a child of an inscription of ours', () => {
  const parentId = 'cd'.repeat(32) + 'i0';

  it('leaves the parent exactly where it was on its coin, whatever address it was on', async () => {
    for (const type of ['tr', 'wpkh', 'pkh'] as const) {
      for (const feeRate of [1, 9]) {
        const w = world();
        const coin = w.coin(25_000, type, { hold: 'inscription', inscriptions: [{ id: parentId, offset: 777 }] });
        const m = await buildMint(w.req({ utxos: [...w.utxos, coin], parent: { id: parentId, coin }, feeRate }));
        w.chain.broadcast(m.commit.hex);
        w.chain.broadcast(m.reveal.hex);
        const [it] = read(m.reveal.hex);
        expect(it).toMatchObject({ input: 0, parents: [parentId], flags: [] });
        expect(ordCurse({ flags: it.flags, metadataBytes: 0, parentCount: 1, inputIndex: 0, envelopeIndex: 0, hasPointer: false, existingOnBoost: 0, initialCursed: false })).toBeNull();
        expect(lands(w.chain, m.reveal.hex, 0)).toEqual([0, 0]);
        expect(lands(w.chain, m.reveal.hex, 1, 777)).toEqual([1, 777]);
        expect(m.reveal.outputs[1]).toMatchObject({ address: me.at.tr, value: 25_000, mine: true, inscriptions: [parentId] });
        expect(m.commit.inputs.some((i) => i.txid === coin.txid)).toBe(false);
        expect(m.reveal.fee).toBeGreaterThanOrEqual(m.reveal.vsize * feeRate);
        const e = estimateMint({ utxos: w.utxos, inscription: w.req().inscription, feeRate, parent: { id: parentId, coin } });
        expect(Math.abs(e.fee - m.fee)).toBeLessThanOrEqual(2 * feeRate);
      }
    }
  });

  it('refuses a parent that is not on that coin', async () => {
    const w = world();
    await expect(buildMint(w.req({ parent: { id: parentId, coin: w.utxos[0] } }))).rejects.toThrow(/not on that coin/);
  });
});

describe('what it gives away, and what it cannot lose', () => {
  it("never shows the burner's own public key, which would connect its addresses on other chains", async () => {
    const w = world();
    const mine = hex.encode(me.pub.slice(1));
    const coin = w.coin(10_000, 'tr', { hold: 'inscription', inscriptions: [{ id: 'cd'.repeat(32) + 'i0', offset: 0 }] });
    for (const parent of [undefined, { id: 'cd'.repeat(32) + 'i0', coin }]) {
      const m = await buildMint(w.req({ parent }));
      expect(m.commit.hex).not.toContain(mine);
      expect(m.reveal.hex).not.toContain(mine);
      expect(JSON.stringify(m.lock)).not.toContain(mine);
    }
    // Two inscriptions of one burner share no key with each other either.
    const [a, b] = [await buildMint(w.req()), await buildMint(w.req({ utxos: [w.utxos[1]] }))];
    const keys = (m: typeof a) => parseTx(m.reveal.hex).inputs[0].witness.slice(1).map((x) => hex.encode(x.slice(1, 33)));
    expect(new Set([...keys(a), ...keys(b)]).size).toBe(4);
  });

  it('gets the money back with the burner key alone, once and only instead of the inscription', async () => {
    const { chain, req } = world();
    const m = await buildMint(req());
    chain.broadcast(m.commit.hex);
    // As after a restart: only the key and the public facts are left.
    const back = buildMintRefund({ priv: me.priv, pub: me.pub }, JSON.parse(JSON.stringify(m.lock)), 2);
    expect(back).toMatchObject({ kind: 'refund', fee: back.vsize * 2 });
    chain.broadcast(back.hex);
    expect(chain.coin(back.txid, 0)).toMatchObject({ value: m.lock.value - back.fee });
    expect(read(back.hex)).toEqual([]);
    expect(() => chain.broadcast(m.reveal.hex)).toThrow(/already spent/);
    // Somebody else's key does not open it.
    const w2 = world();
    const m2 = await buildMint(w2.req());
    w2.chain.broadcast(m2.commit.hex);
    expect(() => w2.chain.broadcast(buildMintRefund(other, m2.lock, 1).hex)).toThrow(/does not hold/);
    expect(() => buildMintRefund(me, m.lock, 200)).toThrow(/smaller than the fee/);
  });

  it('cannot be changed on the way: any other output breaks the signature', async () => {
    const { chain, req } = world();
    const m = await buildMint(req());
    chain.broadcast(m.commit.hex);
    const stolen = m.reveal.hex.replace(hex.encode(script(me.at.tr)), hex.encode(script(other.at.tr)));
    expect(stolen).not.toBe(m.reveal.hex);
    expect(() => chain.broadcast(stolen)).toThrow(/does not hold/);
    const edited = m.reveal.hex.replace(hex.encode(utf8('Liberty')), hex.encode(utf8('Loyalty')));
    expect(() => chain.broadcast(edited)).toThrow(/does not belong to this output/);
    expect(moneyCoins([])).toEqual([]);
  });
});

describe('files and pictures', () => {
  const jpeg = (...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xda, 0, 2, 0xff, 0xe1]);
  const app = (marker: number, n = 6) => [0xff, marker, 0, n + 2, ...new Array<number>(n).fill(1)];
  const png = (...chunks: string[]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...chunks.flatMap((c) => [0, 0, 0, 2, ...utf8(c), 1, 2, 0, 0, 0, 0])]);
  const webp = (...chunks: string[]) => new Uint8Array([...utf8('RIFF'), 0, 0, 0, 0, ...utf8('WEBP'), ...chunks.flatMap((c) => [...utf8(c), 3, 0, 0, 0, 1, 2, 3, 0])]);
  const gif = (frames: number) => new Uint8Array([...utf8('GIF89a'), 1, 0, 1, 0, 0, 0, 0, ...Array.from({ length: frames }, () => [0x21, 0xf9, 4, 0, 5, 0, 0, 0, 0x2c, 0, 0]).flat(), 0x3b, 0, 0, 0, 0, 0, 0, 0]);

  it('finds what a camera wrote next to the picture', () => {
    expect(carriesHidden(jpeg(app(0xe0), app(0xe1)))).toBe(true);
    expect(carriesHidden(jpeg(app(0xe0), app(0xed)))).toBe(true);
    expect(carriesHidden(jpeg(app(0xe0), app(0xdb)))).toBe(false); // the E1 inside the picture data is not a segment
    expect(carriesHidden(png('IHDR', 'IDAT'))).toBe(false);
    expect(carriesHidden(png('IHDR', 'eXIf', 'IDAT'))).toBe(true);
    expect(carriesHidden(webp('VP8X', 'VP8 ', 'EXIF'))).toBe(true);
    expect(carriesHidden(webp('VP8 '))).toBe(false);
  });

  it('leaves drawings and animations alone, and draws photos again', () => {
    const c = (type: string, bytes: Uint8Array) => ({ type, bytes });
    expect(isAnimated(gif(1))).toBe(false);
    expect(isAnimated(gif(3))).toBe(true);
    expect(isAnimated(png('IHDR', 'acTL', 'IDAT'))).toBe(true);
    expect(isAnimated(webp('VP8X', 'ANIM'))).toBe(true);
    expect(startWith(c('image/svg+xml', utf8('<svg/>')), 10)).toBe('keep');
    expect(startWith(c('image/gif', gif(3)), 10)).toBe('keep');
    expect(startWith(c('image/png', png('IHDR', 'IDAT')), 1000)).toBe('keep');
    expect(startWith(c('image/png', png('IHDR', 'tEXt', 'IDAT')), 1000)).toBe('redraw');
    expect(startWith(c('image/png', png('IHDR', 'IDAT')), 10)).toBe('redraw');
    expect(startWith(c('image/jpeg', jpeg(app(0xe0))), 1000)).toBe('redraw');
  });

  it('knows what a file is', () => {
    expect(typeOf('a.webp', '')).toBe('image/webp');
    expect(typeOf('NOTE.MD', '')).toBe('text/markdown;charset=utf-8');
    expect(typeOf('page.html', 'text/html')).toBe('text/html;charset=utf-8');
    expect(typeOf('mystery', '')).toBe('application/octet-stream');
    expect(whyNotMintable({ bytes: utf8('x'), type: 'nonsense' })).toMatch(/content type/);
    expect(whyNotMintable(textContent('gm'))).toBeNull();
  });

  it('shows a page before it is minted without letting it do anything', () => {
    const page = quietPage({ type: 'text/html', bytes: utf8('<h1>hi</h1>') });
    expect(page).toMatch(/default-src 'none'/);
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<h1>'));
  });

  it('finds the best picture under a limit', async () => {
    expect(fitEdge({ width: 4000, height: 3000 }, 1200)).toEqual({ width: 1200, height: 900 });
    expect(fitEdge({ width: 300, height: 200 }, 1200)).toEqual({ width: 300, height: 200 });
    // A made-up encoder: bytes follow pixels and quality.
    const encode = async (scale: number, quality: number) => ({ size: Math.round(1_000_000 * scale * scale * quality) });
    expect(await fitBytes(encode, { quality: 0.8, lossy: true, maxBytes: 900_000 })).toMatchObject({ fits: true, scale: 1, quality: 0.8 });
    const lower = await fitBytes(encode, { quality: 0.8, lossy: true, maxBytes: 600_000 });
    expect(lower).toMatchObject({ fits: true, scale: 1 });
    expect(lower.quality).toBeGreaterThan(0.55);
    const smaller = await fitBytes(encode, { quality: 0.8, lossy: true, maxBytes: 60_000 });
    expect(smaller.fits).toBe(true);
    expect(smaller.result.size).toBeLessThanOrEqual(60_000);
    expect((await fitBytes(encode, { quality: 1, lossy: false, maxBytes: 60_000 })).fits).toBe(true);
    expect((await fitBytes(async () => ({ size: 99 }), { quality: 0.8, lossy: true, maxBytes: 10 })).fits).toBe(false);
  });
});
