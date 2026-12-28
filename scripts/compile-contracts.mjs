/**
 * Compiles contracts/BurnerHTLC.sol with a pinned compiler and fixed settings,
 * and writes what the wallet ships: contracts/BurnerHTLC.json (ABI and
 * bytecode, for anyone who wants to verify or deploy by other means) and
 * src/core/swap/htlc-artifact.ts (the same bytecode and the hash of the code
 * as it sits on a chain).
 *
 *   npm run contracts
 *
 * The output is deterministic: the same source gives the same bytes on any
 * machine, and tests/swap-evm.test.ts fails when the two drift apart.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { keccak_256 } from '@noble/hashes/sha3.js';

const require = createRequire(import.meta.url);
const solc = require('solc');
const root = fileURLToPath(new URL('..', import.meta.url));

export const SETTINGS = { optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris', metadata: { bytecodeHash: 'none' } };

/** Compiles the lock contract and, with `withMocks`, the test tokens. Returns name -> { abi, bytecode, runtime }. */
export function compile(withMocks = false) {
  const sources = { 'BurnerHTLC.sol': { content: readFileSync(root + 'contracts/BurnerHTLC.sol', 'utf8') } };
  if (withMocks) sources['Mocks.sol'] = { content: readFileSync(root + 'contracts/test/Mocks.sol', 'utf8') };
  const input = { language: 'Solidity', sources, settings: { ...SETTINGS, outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } } };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join('\n'));
  const result = {};
  for (const file of Object.keys(out.contracts)) {
    for (const [name, c] of Object.entries(out.contracts[file])) result[name] = { abi: c.abi, bytecode: '0x' + c.evm.bytecode.object, runtime: '0x' + c.evm.deployedBytecode.object };
  }
  return result;
}

export const compilerVersion = () => solc.version();
const fromHex = (h) => Uint8Array.from(Buffer.from(h.slice(2), 'hex'));
export const codeHash = (runtime) => '0x' + Buffer.from(keccak_256(fromHex(runtime))).toString('hex');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { BurnerHTLC } = compile();
  const hash = codeHash(BurnerHTLC.runtime);
  writeFileSync(root + 'contracts/BurnerHTLC.json', JSON.stringify({ contract: 'BurnerHTLC', compiler: compilerVersion(), settings: SETTINGS, codeHash: hash, abi: BurnerHTLC.abi, bytecode: BurnerHTLC.bytecode }, null, 2) + '\n');
  writeFileSync(
    root + 'src/core/swap/htlc-artifact.ts',
    `/**
 * Written by scripts/compile-contracts.mjs from contracts/BurnerHTLC.sol. Do not edit by hand.
 * Compiler ${compilerVersion()}, optimizer 200 runs, EVM version paris (no opcode newer than the Merge,
 * so the same bytes run on every chain this wallet knows).
 */

/** Keccak-256 of the contract's code as it sits on a chain. A lock is only trusted in a contract with exactly this code. */
export const HTLC_CODE_HASH = '${hash}';

/** The bytes that create the contract. Anyone may deploy it; it has no owner and no constructor arguments. */
export const HTLC_BYTECODE =
  '${BurnerHTLC.bytecode}';
`,
  );
  console.log(`BurnerHTLC: ${(BurnerHTLC.runtime.length - 2) / 2} bytes on chain, code hash ${hash}`);
}
