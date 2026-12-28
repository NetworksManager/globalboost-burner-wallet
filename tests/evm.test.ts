import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex, utf8 } from '@scure/base';
import { deriveSecp } from '../src/core/derive';
import { abiEncode, abiString, abiWords, bigToBytes, callData, contractAddress, erc20, erc721, evmAddressOf, hex0x, rlpEncode, selector, signEvmTx, unhex, wordToAddress, wordToBig } from '../src/core/evm';

/**
 * Signed transactions and ABI encodings below were produced with ethers 6 from
 * the same key and the same fields. ECDSA signing is deterministic (RFC 6979),
 * so the bytes must match exactly.
 */
const priv = deriveSecp(sha256(new TextEncoder().encode('burner test key')), 'evm');
const ONE = '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf';

describe('RLP', () => {
  const enc = (x: Parameters<typeof rlpEncode>[0]) => hex.encode(rlpEncode(x));
  const str = (s: string) => utf8.decode(s);
  it('encodes the examples from the Ethereum documentation', () => {
    expect(enc(str('dog'))).toBe('83646f67');
    expect(enc([str('cat'), str('dog')])).toBe('c88363617483646f67');
    expect(enc(new Uint8Array())).toBe('80');
    expect(enc([])).toBe('c0');
    expect(enc(bigToBytes(0n))).toBe('80');
    expect(enc(bigToBytes(15n))).toBe('0f');
    expect(enc(bigToBytes(1024n))).toBe('820400');
    expect(enc([[], [[]], [[], [[]]]])).toBe('c7c0c1c0c3c0c1c0');
    expect(enc(str('Lorem ipsum dolor sit amet, consectetur adipisicing elit'))).toBe('b838' + hex.encode(str('Lorem ipsum dolor sit amet, consectetur adipisicing elit')));
  });
});

describe('EVM transactions', () => {
  it('signs an EIP-1559 payment to the same bytes as ethers', () => {
    const tx = signEvmTx({ chainId: 1, nonce: 7, to: ONE, value: 1234567890123456789n, data: new Uint8Array(), gas: 21000n, maxFeePerGas: 30_000_000_000n, maxPriorityFeePerGas: 1_500_000_000n }, priv);
    expect(tx.raw).toBe(VECTORS.t2.raw);
    expect(tx.hash).toBe(VECTORS.t2.hash);
    expect(tx.maxFee).toBe(21000n * 30_000_000_000n);
  });

  it('signs a legacy token transfer with replay protection to the same bytes as ethers', () => {
    const tx = signEvmTx({ chainId: 56, nonce: 0, to: '0x55d398326f99059fF775485246999027B3197955', value: 0n, data: erc20.transfer(ONE, 5_000_000n), gas: 90000n, gasPrice: 3_000_000_000n }, priv);
    expect(tx.raw).toBe(VECTORS.t0.raw);
    expect(tx.hash).toBe(VECTORS.t0.hash);
  });

  it('signs a contract creation, and knows where the contract lands', () => {
    const tx = signEvmTx({ chainId: 43114, nonce: 1, to: null, value: 0n, data: unhex('0x6001600155'), gas: 100000n, maxFeePerGas: 50_000_000_000n, maxPriorityFeePerGas: 2_000_000_000n }, priv);
    expect(tx.raw).toBe(VECTORS.tc.raw);
    expect(contractAddress(evmAddressOf(priv), 3)).toBe(VECTORS.create);
  });

  it('refuses a transaction that is missing what makes it safe to send', () => {
    const base = { chainId: 1, nonce: 0, to: ONE, value: 1n, data: new Uint8Array(), gas: 21000n, maxFeePerGas: 2n, maxPriorityFeePerGas: 1n };
    expect(() => signEvmTx({ ...base, chainId: 0 }, priv)).toThrow();
    expect(() => signEvmTx({ ...base, gas: 0n }, priv)).toThrow();
    expect(() => signEvmTx({ ...base, value: -1n }, priv)).toThrow();
    expect(() => signEvmTx({ ...base, maxPriorityFeePerGas: 3n }, priv)).toThrow();
    expect(() => signEvmTx({ ...base, maxFeePerGas: undefined, maxPriorityFeePerGas: undefined }, priv)).toThrow();
    expect(() => signEvmTx({ ...base, to: '0x7e5F4552091A69125d5DfCb7b8C2659029395Bd' }, priv)).toThrow();
  });
});

describe('ABI', () => {
  it('knows the standard selectors', () => {
    expect(hex.encode(selector('transfer(address,uint256)'))).toBe('a9059cbb');
    expect(hex.encode(selector('transferFrom(address,address,uint256)'))).toBe('23b872dd');
    expect(hex.encode(selector('balanceOf(address)'))).toBe('70a08231');
    expect(hex.encode(selector('safeTransferFrom(address,address,uint256,bytes)'))).toBe('b88d4fde');
    expect(hex.encode(selector('safeTransferFrom(address,address,uint256,uint256,bytes)'))).toBe('f242432a');
    expect(hex.encode(selector('onERC721Received(address,address,uint256,bytes)'))).toBe('150b7a02');
    expect(hex.encode(selector('onERC1155Received(address,address,uint256,uint256,bytes)'))).toBe('f23a6e61');
  });

  it('encodes fixed and dynamic values like ethers', () => {
    expect(hex0x(abiEncode(['address', 'uint256', 'bytes', 'bytes32', 'uint64', 'bool'], [ONE, 12345n, unhex('0x0102030405'), unhex('0x' + '11'.repeat(32)), 1800000000n, true]))).toBe(VECTORS.abi);
    expect(hex0x(erc721.safeTransferFrom(evmAddressOf(priv), ONE, 42n, unhex('0x' + 'ab'.repeat(40))))).toBe(VECTORS.safe);
  });

  it('reads return values, and refuses numbers that do not fit', () => {
    const words = abiWords(abiEncode(['address', 'uint256'], [ONE, 99n]));
    expect(wordToAddress(words[0])).toBe(ONE);
    expect(wordToBig(words[1])).toBe(99n);
    expect(abiString(abiEncode(['bytes'], [utf8.decode('ipfs://bafy/1.json')]))).toBe('ipfs://bafy/1.json');
    expect(abiString('0x')).toBe('');
    expect(() => abiEncode(['uint64'], [1n << 64n])).toThrow();
    expect(() => abiEncode(['uint256'], [-1n])).toThrow();
    expect(() => callData('transfer(address,uint256)', [ONE])).toThrow();
  });
});

const VECTORS = {
  "t2": {
    "raw": "0x02f87301078459682f008506fc23ac00825208947e5f4552091a69125d5dfcb7b8c2659029395bdf88112210f47de9811580c080a031c6417f181cf538a03c43714e46d6569c372abbc711833b14e37daf166fc755a0402b8b0daebd844a721d1f3f5a67feaf14411a395d01dca45fba27857cbd7c13",
    "hash": "0xe2b78f47ddff1494363571bd2303f3e052d6ced520065a5c31c1eab46f2f44dc"
  },
  "t0": {
    "raw": "0xf8aa8084b2d05e0083015f909455d398326f99059ff775485246999027b319795580b844a9059cbb0000000000000000000000007e5f4552091a69125d5dfcb7b8c2659029395bdf00000000000000000000000000000000000000000000000000000000004c4b408194a0a45cba1509a28fc61c76233b52c107af2ae9162c696d1363b04adfdb49ee8d07a0580436af23c0c41eae3e35c96686721494f7fcbf76a252a74f92091a20ad860b",
    "hash": "0xc2da99565b1148123ce7f22676331372f97071da91d1012504e1b366d49dad8e"
  },
  "tc": {
    "raw": "0x02f85f82a86a018477359400850ba43b7400830186a08080856001600155c080a037f22df192bbaf73294ffc8be249a703071ea558c1ca12536f43bfc25575ae7fa0462943fdb2b7d48973bb894126010579b8856650ee5e7f957e4e07769c56a45d",
    "hash": "0x6e44475fc66da928ba67192083c43c168f86d8b6d029f04a8a954fd55bea1382"
  },
  "abi": "0x0000000000000000000000007e5f4552091a69125d5dfcb7b8c2659029395bdf000000000000000000000000000000000000000000000000000000000000303900000000000000000000000000000000000000000000000000000000000000c01111111111111111111111111111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000006b49d200000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000050102030405000000000000000000000000000000000000000000000000000000",
  "safe": "0xb88d4fde0000000000000000000000001898484eaaa2ae952daf9f4b9b91af19b4a22c420000000000000000000000007e5f4552091a69125d5dfcb7b8c2659029395bdf000000000000000000000000000000000000000000000000000000000000002a00000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000000000000000000000000000000000000028abababababababababababababababababababababababababababababababababababababababab000000000000000000000000000000000000000000000000",
  "create": "0x7cBb5b17aAe3bDE91Ff459eCEA46b57eaf0b5E49"
};
