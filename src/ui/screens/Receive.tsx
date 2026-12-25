/** Receive: the animated QR and address, and payment requests with an amount and a memo. */
import { useMemo, useState } from 'react';
import { Link2, Share2 } from 'lucide-react';
import { parseCoin } from '../../core/format';
import { ADDR_TYPE_LABEL, CHAINS, type AddrType, type ChainId } from '../../core/networks';
import { buildBip21, buildPayLink } from '../../core/uri';
import { ChainTabs } from '../components/inputs';
import { QR } from '../components/QR';
import { Banner, copyText, CopyRow, Field, PageHead, Segmented, shareOrCopy } from '../components/ui';
import { useStore } from '../../state/store';
import { useAccount, useAddresses } from '../hooks';
import { useRoute } from '../router';

export function Receive() {
  const route = useRoute();
  const [chain, setChain] = useState<ChainId>(route.query.get('c') === 'btc' ? 'btc' : 'bsty');
  const [type, setType] = useState<AddrType>('tr');
  const [amount, setAmount] = useState('');
  const [memo, setMemo] = useState('');
  const account = useAccount();
  const addrs = useAddresses(chain);
  const demo = useStore((s) => s.settings.demo);
  const c = CHAINS[chain];
  const address = addrs?.[type] ?? '';
  const units = amount ? parseCoin(amount) : null;
  const request = useMemo(() => ({ chain, address, amount: units ?? undefined, memo: memo.trim() || undefined }), [chain, address, units, memo]);
  const isRequest = !!request.amount || !!request.memo;
  const uri = isRequest ? buildBip21(request) : address;
  if (!account || !addrs) return null;

  return (
    <div className="stack">
      <PageHead title="Receive" />
      <ChainTabs value={chain} onChange={setChain} />
      {demo && <Banner kind="warn"><b>Demo data is on.</b> Do not send real coins to this address from here: this view does not show real balances.</Banner>}
      <QR value={uri} />
      <div className="center small muted">
        {isRequest ? `Payment request${units ? ` for ${amount} ${c.ticker}` : ''}` : `${account.name} on ${c.name}`}
      </div>
      <CopyRow value={address} label="Address" />
      <Segmented<AddrType> label="Address type" value={type} onChange={setType} options={(['tr', 'wpkh', 'pkh'] as const).map((t) => [t, ADDR_TYPE_LABEL[t]])} />
      <p className="small faint">
        {type === 'tr'
          ? `Taproot is the default and the right address for ${c.ordinalsName}.`
          : type === 'wpkh'
            ? 'SegWit, for wallets that cannot pay Taproot yet. Same burner, same key.'
            : 'Legacy, for exchanges and older wallets. Same burner, same key.'}
      </p>
      {type !== 'tr' && <Banner kind="warn">Ask for inscriptions on the Taproot address. Other address types are for {c.ticker} only.</Banner>}

      <section className="card stack">
        <h2 className="h2">Request an amount</h2>
        <Field label={`Amount in ${c.ticker}`} error={amount && units === null ? 'Enter a number with up to 8 decimals.' : null}>
          <input className="input" inputMode="decimal" placeholder="Optional" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
        </Field>
        <Field label="Memo" hint="Shown to the person paying. Not private.">
          <input className="input" placeholder="What it is for" maxLength={120} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </Field>
        <div className="row wrap">
          <button className="btn primary grow" onClick={() => void shareOrCopy({ title: 'GlobalBoost Burner request', text: memo || `Pay ${account.name}`, url: buildPayLink(request) }, 'Request link copied')}>
            <Share2 size={18} /> Share request link
          </button>
          <button className="btn" onClick={() => void copyText(uri, isRequest ? 'Payment URI copied' : 'Address copied')} aria-label="Copy payment URI">
            <Link2 size={18} /> Copy URI
          </button>
        </div>
        <p className="small faint">The link opens GlobalBoost Burner with everything filled in. The QR above works with any {c.name} wallet.</p>
      </section>
    </div>
  );
}
