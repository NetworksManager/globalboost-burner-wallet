/** What a chain shows about a coin set aside for an offer (core/swap/setaside.ts). Read from raw transactions, like a swap lock. */
import { findSetAside, spendsCoin, type SetAside } from '../core/swap/setaside';
import type { SetAsideView } from '../core/swap/listing';
import type { UtxoChainId } from '../core/networks';
import { HttpError } from './http';
import type { ChainProvider } from './types';

/** How long the chain may take to answer. */
const PATIENCE = 30_000;

/**
 * Looks the coin up. Never throws: a chain that fails or takes too long is
 * 'unknown'. A coin that is not what the offer says counts as not there.
 */
export async function readSetAside<C extends UtxoChainId>(provider: ChainProvider<C>, s: SetAside, coin: { txid: string; vout: number; value: number }): Promise<SetAsideView> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SetAsideView>((done) => (timer = setTimeout(() => done({ state: 'unknown', confirmations: 0, problem: 'the server took too long to answer' }), PATIENCE)));
  try {
    return await Promise.race([read(provider, s, coin), late]);
  } catch (e) {
    return { state: 'unknown', confirmations: 0, problem: (e as Error).message || 'the server did not answer' };
  } finally {
    clearTimeout(timer);
  }
}

async function read<C extends UtxoChainId>(provider: ChainProvider<C>, s: SetAside, coin: { txid: string; vout: number; value: number }): Promise<SetAsideView> {
  const missing = (e: unknown): null => {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  };
  const tip = await provider.getTipHeight();
  if (!Number.isSafeInteger(tip) || tip <= 0) throw new HttpError('the server did not say how tall the chain is', 502);
  const look = async (txid: string) => {
    const [raw, tx] = await Promise.all([provider.getRawTx(txid), provider.getTx(txid)]);
    return { raw, confirmations: tx.confirmed && tx.height ? Math.max(1, tip - tx.height + 1) : 0 };
  };
  const made = await look(coin.txid).catch(missing);
  if (!made) return { state: 'none', confirmations: 0 };
  const held = findSetAside(made.raw, s, coin.vout);
  // The id is worked out from the bytes, so a server cannot pass off one transaction as another.
  if (!held || held.txid !== coin.txid || held.value < coin.value) return { state: 'none', confirmations: 0, problem: 'that coin is not set aside for this offer' };
  const by = await provider.getOutspend(coin.txid, coin.vout);
  if (!by) return { state: 'there', confirmations: made.confirmations };
  const spend = await look(by).catch(missing);
  if (spend && !spendsCoin(spend.raw, coin)) throw new HttpError('the server named the wrong transaction', 502);
  return { state: 'spent', confirmations: spend?.confirmations ?? 0, ...(spend ? { by: spend.raw } : {}) };
}
