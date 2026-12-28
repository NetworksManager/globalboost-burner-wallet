/** The two questions a swap lock needs answered, for every server that speaks the Esplora API (Bitcoin and Litecoin use them alike). */
import { getJson, HttpError } from './http';
import type { ChainProvider } from './types';

export const esploraLocks = (api: string): Pick<ChainProvider, 'getUnspent' | 'getOutspend'> => ({
  async getUnspent(address) {
    const rows = await getJson<{ txid: string; vout: number; value: number; status: { confirmed: boolean; block_height?: number } }[]>(`${api}/address/${address}/utxo`, { retry: 1 });
    return rows.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value, height: u.status.confirmed ? (u.status.block_height ?? null) : null }));
  },
  async getOutspend(txid, vout) {
    const s = await getJson<{ spent: boolean; txid?: string }>(`${api}/tx/${txid}/outspend/${vout}`, { retry: 1 });
    if (s.spent && !s.txid) throw new HttpError('The server did not say what spent the lock.', 502);
    return s.spent ? s.txid! : null;
  },
});
