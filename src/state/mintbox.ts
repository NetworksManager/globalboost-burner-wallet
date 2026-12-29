/**
 * Where the finished transactions of a mint are kept until they are in a
 * block. A picture makes them up to 760,000 characters long, too much for the
 * state that is written to localStorage on every change, so they have a store
 * of their own. Nothing in it is secret: both transactions are signed already,
 * and meant to become public.
 *
 * It also shows the content of a new inscription before any server knows it.
 */
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { localUrl } from '../core/mint/content';
import { readEnvelopes, scriptOfWitness } from '../core/mint/envelope';
import type { TxPlan } from '../core/tx';
import { IdbKV, MemoryKV, type KV } from '../core/vault';

export interface MintBox {
  commit: TxPlan<'bsty'>;
  reveal: TxPlan<'bsty'>;
}

let opened: Promise<KV> | null = null;
const store = (): Promise<KV> => (opened ??= typeof indexedDB === 'undefined' ? Promise.resolve(new MemoryKV()) : IdbKV.open('globalboost-burner-mints').catch(() => new MemoryKV()));
/** Everything put away during this visit, so a slow or failing database costs nothing while the page is open. */
const here = new Map<string, MintBox>();
const urls = new Map<string, string>();

/** Puts a mint away. Waits until it is on disk, because the money leaves right after. */
export async function putAway(id: string, box: MintBox, demo: boolean): Promise<void> {
  here.set(id, box);
  show(id, box);
  if (!demo) await (await store()).set(id, box).catch(() => undefined);
}

export async function fetchBox(id: string): Promise<MintBox | null> {
  const box = here.get(id) ?? (await (await store()).get<MintBox>(id).catch(() => undefined)) ?? null;
  if (box) here.set(id, box);
  if (box && !urls.has(id)) show(id, box);
  return box;
}

export async function throwOut(id: string): Promise<void> {
  here.delete(id);
  const url = urls.get(id);
  urls.delete(id);
  // A picture on screen may still be drawing from it.
  if (url?.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(url), 60_000);
  await (await store()).del(id).catch(() => undefined);
}

/** Drops everything that no mint asks for any more. */
export async function tidy(keep: Set<string>): Promise<void> {
  const kv = await store();
  for (const id of await kv.keys().catch(() => [] as string[])) if (!keep.has(id)) await kv.del(id).catch(() => undefined);
}

function show(id: string, box: MintBox): void {
  const tx = btc.Transaction.fromRaw(hex.decode(box.reveal.hex), { allowUnknownOutputs: true });
  const script = scriptOfWitness(tx.getInput(0).finalScriptWitness);
  const it = script ? readEnvelopes(script)[0] : undefined;
  if (it?.body) urls.set(id, localUrl({ bytes: it.body, type: it.contentType ?? 'application/octet-stream' }));
}

/** The content of an inscription made here, while this device still has it. */
export const ownContent = (id: string): string | null => urls.get(id) ?? null;
