/**
 * From the burner's root secret to a key and an address on every network.
 *
 * Nothing here is stored. The state layer calls `publicProfile` once while the
 * key is unlocked and keeps the result, which is public: addresses, and the one
 * public key a swap needs. Signing keys are derived again inside withKey() for
 * each job and wiped after it, like the root always was.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { base58, bech32, hex } from '@scure/base';
import { evmAddress, moneroAddress, nearAddress, solanaAddress, stellarAddress, stellarSecret, suiAddress, tronAddress, xrpAddress, xrpSeedString, zcashAddress } from './addresses';
import { NETS, type NetId } from './assets';
import { deriveEd, deriveMonero, deriveSecp, deriveXrp } from './derive';
import { defaultAddress, toWif } from './keys';
import type { UtxoChainId } from './networks';

export interface PublicProfile {
  /** The address the burner shows on each network. */
  addresses: Record<NetId, string>;
}

const wipe = (...parts: Uint8Array[]) => parts.forEach((p) => p.fill(0));

/** Everything public about a burner on every network. */
export function publicProfile(root: Uint8Array): PublicProfile {
  const pub = secp256k1.getPublicKey(root, true);
  const utxo = (c: UtxoChainId) => defaultAddress(pub, c).address;
  const evmPriv = deriveSecp(root, 'evm');
  const tronPriv = deriveSecp(root, 'tron');
  const ed = (label: 'sol' | 'near' | 'sui' | 'xlm') => {
    const seed = deriveEd(root, label);
    const p = ed25519.getPublicKey(seed);
    wipe(seed);
    return p;
  };
  const xrp = deriveXrp(root);
  const xmr = deriveMonero(root);
  try {
    const evm = evmAddress(secp256k1.getPublicKey(evmPriv, false));
    return {
      addresses: {
        bsty: utxo('bsty'), btc: utxo('btc'), ltc: utxo('ltc'), doge: utxo('doge'), zec: zcashAddress(pub),
        eth: evm, bsc: evm, avax: evm, hyper: evm, hedera: evm,
        tron: tronAddress(secp256k1.getPublicKey(tronPriv, false)),
        sol: solanaAddress(ed('sol')), near: nearAddress(ed('near')), sui: suiAddress(ed('sui')), xlm: stellarAddress(ed('xlm')),
        xrp: xrpAddress(xrp.pub),
        xmr: moneroAddress(xmr.pubSpend, xmr.pubView),
      },
    };
  } finally {
    wipe(evmPriv, tronPriv, xrp.seed, xrp.priv, xmr.spend, xmr.view);
  }
}

/** The private key that signs on EVM chains. The caller wipes it. */
export const evmPrivateKey = (root: Uint8Array): Uint8Array => deriveSecp(root, 'evm');

export interface ExportedKey {
  /** What to call it on screen. */
  label: string;
  value: string;
}

/**
 * The key for one network in the form that network's own wallets import, so
 * anything a burner receives can be moved with other software at any time.
 * Shown only on the export screen, after a hold, like the WIF always was.
 */
export function exportChainKey(root: Uint8Array, net: NetId): ExportedKey[] {
  const def = NETS[net];
  switch (def.family) {
    case 'utxo':
      return [{ label: `Private key (WIF) for ${def.name}`, value: net === 'zec' ? toWif(root, 'btc') : toWif(root, net as UtxoChainId) }];
    case 'evm':
    case 'tron': {
      const priv = deriveSecp(root, def.family === 'evm' ? 'evm' : 'tron');
      const out = [{ label: def.family === 'evm' ? 'Private key for every EVM network (MetaMask and others)' : 'Private key for Tron (TronLink and others)', value: (def.family === 'evm' ? '0x' : '') + hex.encode(priv) }];
      wipe(priv);
      return out;
    }
    case 'solana':
    case 'near': {
      const seed = deriveEd(root, def.family === 'solana' ? 'sol' : 'near');
      const pair = new Uint8Array(64);
      pair.set(seed);
      pair.set(ed25519.getPublicKey(seed), 32);
      const text = base58.encode(pair);
      wipe(seed, pair);
      return [def.family === 'solana' ? { label: 'Secret key for Solana (Phantom, Solflare)', value: text } : { label: 'Secret key for NEAR', value: 'ed25519:' + text }];
    }
    case 'sui': {
      const seed = deriveEd(root, 'sui');
      const flagged = new Uint8Array(33);
      flagged.set(seed, 1); // scheme byte 0x00: ed25519
      const text = bech32.encode('suiprivkey', bech32.toWords(flagged));
      wipe(seed, flagged);
      return [{ label: 'Private key for Sui', value: text }];
    }
    case 'stellar': {
      const seed = deriveEd(root, 'xlm');
      const text = stellarSecret(seed);
      wipe(seed);
      return [{ label: 'Secret key for Stellar', value: text }];
    }
    case 'xrp': {
      const k = deriveXrp(root);
      const text = xrpSeedString(k.seed);
      wipe(k.seed, k.priv);
      return [{ label: 'Family seed for the XRP Ledger (Xaman and others)', value: text }];
    }
    case 'monero': {
      const k = deriveMonero(root);
      const out = [
        { label: 'Monero address', value: moneroAddress(k.pubSpend, k.pubView) },
        { label: 'Private spend key', value: hex.encode(k.spend) },
        { label: 'Private view key', value: hex.encode(k.view) },
      ];
      wipe(k.spend, k.view);
      return out;
    }
  }
}
