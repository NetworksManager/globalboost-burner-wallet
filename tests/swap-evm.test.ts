import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { codeHash, compile, type Compiled } from '../scripts/compile-contracts.mjs';
import { abiEncode, abiWords, callData, contractAddress, erc20, erc721, erc1155, evmAddressOf, signEvmTx, unhex, wordToAddress, wordToBig, type AbiValue } from '../src/core/evm';
import { HTLC_BYTECODE, HTLC_CODE_HASH } from '../src/core/swap/htlc-artifact';
import { deployData, evmLockId, isBurnerHtlc, lockCalls, lockProblem, parseLock, readLockCall, redeemCall, refundCall, ZERO_ADDRESS, type EvmCall, type EvmLock } from '../src/core/swap/htlc-evm';
import { EvmChain } from './helpers/evm-chain';

/**
 * The contract runs here in a real EVM (ethereumjs), and every transaction is
 * the raw signed bytes the wallet would broadcast.
 */
const key = (name: string) => sha256(new TextEncoder().encode(name));
const alice = key('alice evm');
const bob = key('bob evm');
const relayer = key('a neighbour with gas');
const A = evmAddressOf(alice);
const B = evmAddressOf(bob);
const R = evmAddressOf(relayer);
const ETH = 10n ** 18n;
const secret = key('the secret');
const hash = sha256(secret);

let chain: EvmChain;
let built: Record<string, Compiled>;
let htlc: string;

async function send(priv: Uint8Array, call: EvmCall | { to: null; value: bigint; data: Uint8Array }, gas = 400_000n) {
  const tx = signEvmTx({ chainId: chain.chainId, nonce: await chain.nonce(evmAddressOf(priv)), to: call.to, value: call.value, data: call.data, gas, maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }, priv);
  return chain.send(tx.raw);
}
async function deploy(priv: Uint8Array, bytecode: string | Uint8Array): Promise<string> {
  const from = evmAddressOf(priv);
  const expected = contractAddress(from, await chain.nonce(from));
  const r = await send(priv, { to: null, value: 0n, data: typeof bytecode === 'string' ? unhex(bytecode) : bytecode }, 3_000_000n);
  expect(r.ok).toBe(true);
  expect(r.created?.toLowerCase()).toBe(expected.toLowerCase());
  return expected;
}
const call = (to: string, signature: string, args: AbiValue[] = []) => chain.call(to, callData(signature, args));
const lockState = async (id: string) => parseLock(await chain.call(htlc, readLockCall(id)));
const terms = (over: Partial<EvmLock> = {}): EvmLock => ({ chainId: chain.chainId, contract: htlc, sender: A, recipient: B, kind: 'native', token: ZERO_ADDRESS, tokenId: 0n, amount: ETH, hash, timelock: chain.now + 3600, ...over });
async function lock(l: EvmLock, priv = alice) {
  for (const c of lockCalls(l)) expect((await send(priv, c)).ok).toBe(true);
  return evmLockId(l);
}

beforeAll(async () => {
  built = compile(true);
  chain = await EvmChain.start(1);
  for (const who of [A, B, R]) await chain.fund(who, 100n * ETH);
  htlc = await deploy(relayer, deployData());
}, 60_000);

describe('the contract the wallet ships', () => {
  it('is exactly what the source compiles to', () => {
    expect(built.BurnerHTLC.bytecode).toBe(HTLC_BYTECODE);
    expect(codeHash(built.BurnerHTLC.runtime)).toBe(HTLC_CODE_HASH);
    const json = JSON.parse(readFileSync(new URL('../contracts/BurnerHTLC.json', import.meta.url), 'utf8')) as { bytecode: string; codeHash: string };
    expect(json.bytecode).toBe(HTLC_BYTECODE);
    expect(json.codeHash).toBe(HTLC_CODE_HASH);
  });

  it('is recognised on chain by its code, and nothing else is', async () => {
    expect(isBurnerHtlc(await chain.code(htlc))).toBe(true);
    const other = await deploy(relayer, built.TestToken.bytecode);
    expect(isBurnerHtlc(await chain.code(other))).toBe(false);
    expect(isBurnerHtlc('0x')).toBe(false);
  });
});

describe('locking a coin', () => {
  it('pays the recipient when anyone shows the secret, exactly once', async () => {
    const l = terms();
    const id = await lock(l);
    const open = await lockState(id);
    expect(open.state).toBe('open');
    expect(lockProblem(open, l)).toBeNull();
    expect(open.secret).toBeNull();

    const before = await chain.balance(B);
    // A neighbour pays the fee. The money still goes to Bob: the caller decides nothing.
    expect((await send(relayer, redeemCall(htlc, id, secret))).ok).toBe(true);
    expect((await chain.balance(B)) - before).toBe(ETH);

    const done = await lockState(id);
    expect(done.state).toBe('redeemed');
    expect(done.secret).toEqual(secret);
    expect((await send(relayer, redeemCall(htlc, id, secret))).reason).toBe('not open');
    chain.now += 7200;
    expect((await send(alice, refundCall(htlc, id))).reason).toBe('not open');
    chain.now -= 7200;
  });

  it('refuses a wrong secret, and a lock that differs from the terms is a different lock', async () => {
    const l = terms({ amount: 2n * ETH });
    const id = await lock(l);
    expect((await send(bob, redeemCall(htlc, id, key('a guess')))).reason).toBe('wrong secret');
    // One wei less, another recipient, another time: none of them is this lock.
    for (const other of [terms({ amount: 2n * ETH - 1n }), terms({ amount: 2n * ETH, recipient: R }), terms({ amount: 2n * ETH, timelock: l.timelock + 1 })]) {
      expect((await lockState(evmLockId(other))).state).toBe('none');
      expect(lockProblem(await lockState(evmLockId(other)), other)).toBe('There is no such lock on the chain.');
    }
    expect(lockProblem(await lockState(id), { ...l, recipient: R })).toBe('The lock pays to another address.');
    expect(lockProblem(await lockState(id), { ...l, amount: 1n })).toBe('The lock holds a different amount.');
  });

  it('gives it back to the sender after the refund time, and not before', async () => {
    const l = terms({ amount: 3n * ETH });
    const id = await lock(l);
    expect((await send(alice, refundCall(htlc, id))).reason).toBe('too early');
    chain.now = l.timelock;
    // From the refund time on the secret no longer works, so the sender's refund cannot be raced.
    expect((await send(bob, redeemCall(htlc, id, secret))).reason).toBe('expired');
    const before = await chain.balance(A);
    expect((await send(relayer, refundCall(htlc, id))).ok).toBe(true);
    expect((await chain.balance(A)) - before).toBe(3n * ETH);
    expect((await lockState(id)).state).toBe('refunded');
    expect((await send(relayer, refundCall(htlc, id))).reason).toBe('not open');
  });

  it('refuses locks that could never work', async () => {
    const bad = async (l: EvmLock) => (await send(alice, lockCalls(l)[0])).reason;
    expect(await bad(terms({ timelock: chain.now }))).toBe('timelock passed');
    expect(await bad(terms({ recipient: ZERO_ADDRESS }))).toBe('bad party');
    expect(await bad(terms({ recipient: htlc }))).toBe('bad party');
    expect(() => lockCalls(terms({ amount: 0n }))).toThrow();
    const twice = terms({ amount: 4n * ETH });
    await lock(twice);
    expect(await bad(twice)).toBe('lock exists');
  });

  it('cannot be re-entered while it pays', async () => {
    const trap = await deploy(relayer, built.Reenterer.bytecode);
    const l = terms({ recipient: trap, amount: 5n * ETH });
    const id = await lock(l);
    expect((await send(relayer, { to: trap, value: 0n, data: callData('arm(address,bytes32)', [htlc, id]) })).ok).toBe(true);
    expect((await send(relayer, redeemCall(htlc, id, secret))).ok).toBe(true);
    // The trap was paid, and its attempt to call back in was turned away.
    expect(await chain.balance(trap)).toBe(5n * ETH);
    expect(wordToBig(abiWords(await call(trap, 'blocked()'))[0])).toBe(1n);
    expect((await lockState(id)).state).toBe('redeemed');
  });
});

describe('locking tokens', () => {
  const balanceOf = async (token: string, who: string) => wordToBig(abiWords(await chain.call(token, erc20.balanceOf(who)))[0]);

  it('locks and pays an ordinary ERC-20', async () => {
    const token = await deploy(relayer, built.TestToken.bytecode);
    await send(relayer, { to: token, value: 0n, data: callData('mint(address,uint256)', [A, 1000n]) });
    const l = terms({ kind: 'erc20', token, amount: 600n });
    expect(lockCalls(l)).toHaveLength(2);
    const id = await lock(l);
    expect(await balanceOf(token, htlc)).toBe(600n);
    expect(lockProblem(await lockState(id), l)).toBeNull();
    expect((await send(bob, redeemCall(htlc, id, secret))).ok).toBe(true);
    expect(await balanceOf(token, B)).toBe(600n);
    expect(await balanceOf(token, htlc)).toBe(0n);
  });

  it('works with tokens that return nothing and refuse to change an approval, like USDT on Ethereum', async () => {
    const token = await deploy(relayer, built.SilentToken.bytecode);
    await send(relayer, { to: token, value: 0n, data: callData('mint(address,uint256)', [A, 1000n]) });
    // An old approval is in the way.
    await send(alice, { to: token, value: 0n, data: erc20.approve(htlc, 5n) });
    const l = terms({ kind: 'erc20', token, amount: 700n });
    const calls = lockCalls(l, 5n);
    expect(calls).toHaveLength(3); // clear, approve, lock
    for (const c of calls) expect((await send(alice, c)).ok).toBe(true);
    const id = evmLockId(l);
    chain.now = l.timelock + 1;
    expect((await send(alice, refundCall(htlc, id))).ok).toBe(true);
    expect(await balanceOf(token, A)).toBe(1000n);
  });

  it('refuses a token that keeps part of every transfer', async () => {
    const token = await deploy(relayer, built.FeeToken.bytecode);
    await send(relayer, { to: token, value: 0n, data: callData('mint(address,uint256)', [A, 1000n]) });
    const calls = lockCalls(terms({ kind: 'erc20', token, amount: 500n }));
    expect((await send(alice, calls[0])).ok).toBe(true);
    expect((await send(alice, calls[1])).reason).toBe('token changed the amount');
    expect(await balanceOf(token, A)).toBe(1000n);
  });
});

describe('locking NFTs', () => {
  const ownerOf = async (nft: string, id: bigint) => wordToAddress(abiWords(await chain.call(nft, erc721.ownerOf(id)))[0]);

  it('locks an ERC-721 in one transaction with no approval, then hands it to the recipient', async () => {
    const nft = await deploy(relayer, built.TestNFT.bytecode);
    await send(relayer, { to: nft, value: 0n, data: callData('mint(address,uint256)', [A, 7n]) });
    const l = terms({ kind: 'erc721', token: nft, tokenId: 7n, amount: 1n });
    expect(lockCalls(l)).toHaveLength(1);
    const id = await lock(l);
    expect((await ownerOf(nft, 7n)).toLowerCase()).toBe(htlc.toLowerCase());
    expect(lockProblem(await lockState(id), l)).toBeNull();
    expect((await send(relayer, redeemCall(htlc, id, secret))).ok).toBe(true);
    expect(await ownerOf(nft, 7n)).toBe(B);
  });

  it('returns an ERC-721 to its owner after the refund time', async () => {
    const nft = await deploy(relayer, built.TestNFT.bytecode);
    await send(relayer, { to: nft, value: 0n, data: callData('mint(address,uint256)', [A, 8n]) });
    const l = terms({ kind: 'erc721', token: nft, tokenId: 8n, amount: 1n });
    const id = await lock(l);
    chain.now = l.timelock;
    expect((await send(bob, refundCall(htlc, id))).ok).toBe(true);
    expect(await ownerOf(nft, 8n)).toBe(A);
  });

  it('locks and pays ERC-1155 tokens', async () => {
    const multi = await deploy(relayer, built.TestMulti.bytecode);
    await send(relayer, { to: multi, value: 0n, data: callData('mint(address,uint256,uint256)', [A, 3n, 50n]) });
    const l = terms({ kind: 'erc1155', token: multi, tokenId: 3n, amount: 20n });
    const id = await lock(l);
    expect(lockProblem(await lockState(id), l)).toBeNull();
    expect((await send(bob, redeemCall(htlc, id, secret))).ok).toBe(true);
    expect(wordToBig(abiWords(await chain.call(multi, erc1155.balanceOf(B, 3n)))[0])).toBe(20n);
    expect(wordToBig(abiWords(await chain.call(multi, erc1155.balanceOf(A, 3n)))[0])).toBe(30n);
  });

  it('is not fooled by someone who only claims to have sent an NFT', async () => {
    const nft = await deploy(relayer, built.TestNFT.bytecode);
    await send(relayer, { to: nft, value: 0n, data: callData('mint(address,uint256)', [A, 9n]) });
    const l = terms({ kind: 'erc721', token: nft, tokenId: 9n, amount: 1n });
    // Bob calls the hook himself, pretending the token contract did. The contract records him as the "token".
    const fake = callData('onERC721Received(address,address,uint256,bytes)', [B, A, 9n, abiEncode(['address', 'bytes32', 'uint64'], [B, hash, BigInt(l.timelock)])]);
    expect((await send(bob, { to: htlc, value: 0n, data: fake })).ok).toBe(true);
    // The lock Alice's terms describe does not exist, and the NFT never moved.
    expect((await lockState(evmLockId(l))).state).toBe('none');
    expect(await ownerOf(nft, 9n)).toBe(A);
    // What Bob made names himself as the token contract, which no agreed terms ever would.
    expect((await lockState(evmLockId({ ...l, token: B }))).state).toBe('open');
  });
});
