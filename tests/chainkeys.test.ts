import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex } from '@scure/base';
import { evmAddress, parseEvmAddress, parseSolanaAddress, parseStellarAddress, parseTronAddress, parseXrpAddress, tronFromEvm } from '../src/core/addresses';
import { asset, ASSETS, assetsOn, formatUnits, NET_IDS, NETS, parseUnits } from '../src/core/assets';
import { exportChainKey, publicProfile } from '../src/core/chainkeys';
import { deriveBytes, deriveEd, deriveMonero, deriveSecp, deriveXrp } from '../src/core/derive';
import { addressesFor, parseAddress, publicKey, watchList } from '../src/core/keys';

/**
 * The expected values in this file were not produced by this code. For one fixed
 * secret, every address and every exported key below was computed a second time
 * with the chain's own reference software and only then written down:
 * ethers 6 (EVM, Tron), @solana/web3.js 1 (Solana, NEAR), @stellar/stellar-base,
 * ripple-keypairs, @mysten/sui, the Python monero library, and for Litecoin,
 * Dogecoin and Zcash a separate Base58Check and BIP173 implementation.
 */
const root = sha256(new TextEncoder().encode('burner test key'));
const profile = publicProfile(root);

describe('one secret, many chains', () => {
  it('leaves GlobalBoost and Bitcoin exactly where they were', () => {
    const pub = publicKey(root);
    expect(profile.addresses.bsty).toBe(addressesFor(pub, 'bsty').tr);
    expect(profile.addresses.btc).toBe(addressesFor(pub, 'btc').tr);
  });

  it('gives the address the reference software gives, on every network', () => {
    expect(profile.addresses).toEqual(ADDRESSES);
  });

  it('uses one address on every EVM network', () => {
    const a = profile.addresses;
    expect(new Set([a.eth, a.bsc, a.avax, a.hyper, a.hedera]).size).toBe(1);
  });

  it('exports each key in the form that chain imports', () => {
    for (const [net, values] of Object.entries(EXPORTS)) expect(exportChainKey(root, net as keyof typeof EXPORTS).map((e) => e.value)).toEqual(values);
    // Monero wallets restore from the address and the two private keys.
    const xmr = exportChainKey(root, 'xmr');
    expect(xmr.map((e) => e.value)).toEqual(XMR);
    expect(exportChainKey(root, 'bsty')[0].value).toMatch(/^[KL]/);
  });

  it('derives keys that are valid and that differ from the root and from each other', () => {
    const keys = [root, deriveSecp(root, 'evm'), deriveSecp(root, 'tron'), deriveEd(root, 'sol'), deriveEd(root, 'near'), deriveEd(root, 'sui'), deriveEd(root, 'xlm')].map((k) => hex.encode(k));
    expect(new Set(keys).size).toBe(keys.length);
    expect(secp256k1.utils.isValidSecretKey(deriveSecp(root, 'evm'))).toBe(true);
    expect(deriveBytes(root, 'evm', 48)).toHaveLength(48);
    expect(() => deriveBytes(new Uint8Array(31), 'evm', 32)).toThrow();
  });

  it('is deterministic, and a different secret gives different keys everywhere', () => {
    expect(publicProfile(root)).toEqual(profile);
    const other = publicProfile(sha256(new TextEncoder().encode('someone else'))).addresses;
    for (const net of NET_IDS) expect(other[net]).not.toBe(profile.addresses[net]);
  });

  it('follows the XRP Ledger and Monero derivations', () => {
    const x = deriveXrp(root);
    expect(x.pub[0]).toBe(0xed);
    expect(hex.encode(x.pub.slice(1))).toBe(hex.encode(ed25519.getPublicKey(x.priv)));
    const m = deriveMonero(root);
    // Both scalars are below the group order, so they are valid as they are.
    const le = (b: Uint8Array) => BigInt('0x' + hex.encode(Uint8Array.from(b).reverse()));
    expect(le(m.spend) < ed25519.Point.Fn.ORDER && le(m.view) < ed25519.Point.Fn.ORDER).toBe(true);
    expect(hex.encode(m.pubSpend)).toBe(hex.encode(ed25519.Point.BASE.multiply(le(m.spend)).toBytes()));
  });
});

describe('addresses', () => {
  it('matches the well-known address of private key 1', () => {
    const one = new Uint8Array(32);
    one[31] = 1;
    expect(evmAddress(secp256k1.getPublicKey(one, true))).toBe('0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf');
    expect(tronFromEvm('0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf')).toBe('TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC');
  });

  it('catches a mistyped EVM address by its capital letters', () => {
    const good = profile.addresses.eth;
    expect(parseEvmAddress(good)).toBe(good);
    expect(parseEvmAddress(good.toLowerCase())).toBe(good);
    const flipped = good.replace(/[a-f]/, (c) => c.toUpperCase()).replace(/[A-F](?=[^A-F]*$)/, (c) => c.toLowerCase());
    expect(flipped).not.toBe(good);
    expect(parseEvmAddress(flipped)).toBeNull();
    expect(parseEvmAddress('0x1234')).toBeNull();
  });

  it('reads back what it writes, and refuses a changed character', () => {
    const a = profile.addresses;
    expect(parseTronAddress(a.tron)).toBe(evmAddress(secp256k1.getPublicKey(deriveSecp(root, 'tron'), false)));
    expect(hex.encode(parseSolanaAddress(a.sol)!)).toBe(hex.encode(ed25519.getPublicKey(deriveEd(root, 'sol'))));
    expect(hex.encode(parseStellarAddress(a.xlm)!)).toBe(hex.encode(ed25519.getPublicKey(deriveEd(root, 'xlm'))));
    expect(parseXrpAddress(a.xrp)).toHaveLength(20);
    const bump = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
    expect(parseTronAddress(bump(a.tron, 10))).toBeNull();
    expect(parseStellarAddress(bump(a.xlm, 10))).toBeNull();
    expect(parseXrpAddress(bump(a.xrp, 10))).toBeNull();
    expect(parseSolanaAddress('not base58 0OIl')).toBeNull();
  });

  it('knows Litecoin and Dogecoin addresses, and that Dogecoin has only one kind', () => {
    const pub = publicKey(root);
    expect(watchList(pub, 'ltc').map((w) => w.type)).toEqual(['tr', 'wpkh', 'pkh']);
    expect(watchList(pub, 'doge').map((w) => w.type)).toEqual(['pkh']);
    expect(parseAddress(profile.addresses.ltc, 'ltc')?.type).toBe('wpkh');
    expect(parseAddress(profile.addresses.doge, 'doge')?.type).toBe('pkh');
    // A Litecoin address is not a Bitcoin address, and a made-up "doge1..." is nothing at all.
    expect(parseAddress(profile.addresses.ltc, 'btc')).toBeNull();
    expect(parseAddress(addressesFor(pub, 'doge').wpkh, 'doge')).toBeNull();
    // The home pair still watches the same three addresses in the same order.
    expect(watchList(pub, 'bsty').map((w) => w.type)).toEqual(['tr', 'wpkh', 'pkh']);
  });
});

describe('asset registry', () => {
  it('has a coin for every network and unique ids', () => {
    for (const net of NET_IDS) expect(asset(net)?.kind).toBe('native');
    expect(new Set(ASSETS.map((a) => a.id)).size).toBe(ASSETS.length);
  });

  it('lists every asset this wallet was asked to hold', () => {
    const tickers = new Set(ASSETS.map((a) => a.ticker));
    for (const t of ['BSTY', 'BTC', 'LTC', 'DOGE', 'BNB', 'USDT', 'ETH', 'SOL', 'TRX', 'XMR', 'ZEC', 'HYPE', 'LINK', 'SUI', 'PEPE', 'UNI', 'USDC', 'NEAR', 'SHIB', 'XRP', 'CAKE', 'HBAR', 'XLM', 'AAVE', 'AVAX']) expect(tickers.has(t), t).toBe(true);
  });

  it('holds only token contracts that are well-formed for their chain', () => {
    for (const a of ASSETS.filter((x) => x.kind === 'token')) {
      const family = NETS[a.net].family;
      if (family === 'evm') expect(parseEvmAddress(a.contract!), a.id).toBe(a.contract);
      else if (family === 'tron') expect(parseTronAddress(a.contract!), a.id).not.toBeNull();
      else if (family === 'solana') expect(parseSolanaAddress(a.contract!), a.id).not.toBeNull();
      else throw new Error('a token on a network without a check: ' + a.id);
    }
    expect(assetsOn('eth').map((a) => a.ticker)).toContain('USDT');
  });

  it('never calls a network full unless it can also swap there', () => {
    for (const n of Object.values(NETS)) if (n.level === 'full') expect(n.swap === 'script' || n.swap === 'contract', n.id).toBe(true);
    expect(NETS.xmr.swap).toBe('adaptor');
  });

  it('formats and reads amounts with many decimals exactly', () => {
    expect(formatUnits(1234567890123456789012n, 18)).toBe('1,234.567890123456789012');
    expect(formatUnits(1500000n, 6)).toBe('1.5');
    expect(formatUnits(1n, 18, 6)).toBe('0');
    expect(parseUnits('1.5', 6)).toBe(1500000n);
    expect(parseUnits('0.000000000000000001', 18)).toBe(1n);
    expect(parseUnits('1,000', 6)).toBe(1000000000n);
    expect(parseUnits('1.1234567', 6)).toBeNull();
    expect(parseUnits('abc', 6)).toBeNull();
    expect(parseUnits('', 6)).toBeNull();
  });
});

const ADDRESSES = {
  "bsty": "gb1pw0cxqrghl0zltvjcky98z9puerc7g7yy7xadquh6wdza4gffdn9qp8meh4",
  "btc": "bc1pw0cxqrghl0zltvjcky98z9puerc7g7yy7xadquh6wdza4gffdn9q9649lk",
  "ltc": "ltc1qgjj6gsgw43ysap72fvfrzwx98nvqtej0xzzch3",
  "doge": "DBQ4vHSYSbi9bvNUEtRoSBX5ioyXQKanDf",
  "zec": "t1Q8aPMv37WbTfZEmSjFN2ETQ6LSJs3LdrJ",
  "eth": "0x1898484eaAA2aE952dAf9f4b9b91Af19B4A22C42",
  "bsc": "0x1898484eaAA2aE952dAf9f4b9b91Af19B4A22C42",
  "avax": "0x1898484eaAA2aE952dAf9f4b9b91Af19B4A22C42",
  "hyper": "0x1898484eaAA2aE952dAf9f4b9b91Af19B4A22C42",
  "hedera": "0x1898484eaAA2aE952dAf9f4b9b91Af19B4A22C42",
  "tron": "TPBJZWDzPjot7zMxDxL41YpPZBc1L13xMr",
  "sol": "Dtq1aMhW2T2TX5BH1Lq9AswGWf5tAjGNiftwfa4pcRWF",
  "near": "fec238fd4b43d308e8a475718c4146bc3dad8b0792779a5631f13a3700ed013d",
  "sui": "0xfe4cc3689f47b99f2e7231b93d6e44d9e586bb0ac0ac09238bb474ab53ba30be",
  "xlm": "GA67GRLRZXGEH3NSZBLPZWAOHI3D5PMAPM6Z2XOUKL7HD3NHZDTI7NXH",
  "xrp": "r9ESvDE6uHBfv9QcGeHpZvDXt1owbR2oL1",
  "xmr": "46QUvbFe5vkLzmUw4RyKqGccujEUYjhzpBy7TfHKC2ivUG9TvbMp9Q2PQzTZNfussp8hYH2fAah7xZ5UZrLvCH9n1tT4AsE"
};

const EXPORTS = {
  "ltc": [
    "T5gWn3Ri1qGnWsGod8tCcVL2tDzRaUqX2VBu2vaDoa3sEyKCvXAa"
  ],
  "doge": [
    "QRFAV8wWs4nJyZ2yfmn8HMdGQQNgYwxS6XyYxkLWxxV4B1gFQTsM"
  ],
  "eth": [
    "0x869d2487fa87763b7a85c62331a70452f6263e855e0a05e97df892b4096fe7ce"
  ],
  "tron": [
    "8c15a29e1bbcc8a365ce25c4c145b88eca974509bee083d9aedd621a4734c250"
  ],
  "sol": [
    "45NvANZ1w5T59yZzKeY8LXxjvXsP91wQ43r8zFJ1Kkw5tJ6EXzmcrrb4geg6R1d51HFWjWoJJAxYE9Cout7VKTyZ"
  ],
  "near": [
    "ed25519:5jLCKXV9Sef1JnUcqMFBSgY2QmgBBk5zqLz53GLGzS9QD4hKgQ6Gk82dPnNtPtybedoFr72ZvdivZrweZUL5XcbE"
  ],
  "sui": [
    "suiprivkey1qz07nd4s4dtranec80z4ywfn96tfuz7rcqjelvvl2xpgld2rw8ce50q7339"
  ],
  "xlm": [
    "SAOPNIEQ554B2VBVAHLPVGKLBUPIFL3VQF3UDBNGZKE3A5E7CAF7EZHL"
  ],
  "xrp": [
    "sEdVcd6x75xz5W4xRLpYedb5BSNcnxX"
  ]
} as const;

const XMR = [
  "46QUvbFe5vkLzmUw4RyKqGccujEUYjhzpBy7TfHKC2ivUG9TvbMp9Q2PQzTZNfussp8hYH2fAah7xZ5UZrLvCH9n1tT4AsE",
  "035df0f2ed601b64c407624c59aa3dcaf46d8d79fe0bb2dc05933ff0281f9d03",
  "d81a721553d2c031a397c678bb5fd1ba47bf76fac589a2893dc61bfa77dc3a0e"
];
