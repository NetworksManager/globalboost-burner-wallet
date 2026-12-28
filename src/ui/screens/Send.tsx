/** Send: recipient, amount, an optional private note, fee, then a full preview before anything is signed away. */
import { useEffect, useMemo, useState } from 'react';
import { MessageSquareLock } from 'lucide-react';
import { text as utf8 } from '../../core/crypto';
import { formatCoin, parseCoin } from '../../core/format';
import { taprootKeyOfAddress } from '../../core/keys';
import { MAX_PAYMENT_NOTE_BYTES } from '../../core/messaging';
import { CHAINS, type ChainId } from '../../core/networks';
import type { TxPlan } from '../../core/tx';
import { planPayment, sendPlan } from '../../state/actions';
import { toast, useStore, type Settings } from '../../state/store';
import { AddressInput, AmountInput, ChainTabs, FeePicker, rateOf } from '../components/inputs';
import { TxPreview } from '../components/TxPreview';
import { Banner, Field, PageHead, Spinner } from '../components/ui';
import { useChain, useTotals } from '../hooks';
import { go, useRoute } from '../router';

export function Send() {
  const route = useRoute();
  const q = route.query;
  const [chain, setChain] = useState<ChainId>(q.get('c') === 'btc' ? 'btc' : 'bsty');
  const [to, setTo] = useState(q.get('to') ?? '');
  const [amount, setAmount] = useState(q.get('a') ?? '');
  const [memo] = useState(q.get('m') ?? '');
  const [note, setNote] = useState('');
  const [fee, setFee] = useState<Settings['feePreset']>(useStore((s) => s.settings.feePreset));
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const totals = useTotals(chain);
  const data = useChain(chain);
  const c = CHAINS[chain];
  const toCold = q.get('cold') === '1';

  // A request link can arrive while this screen is open.
  useEffect(() => {
    if (q.get('to')) {
      setChain(q.get('c') === 'btc' ? 'btc' : 'bsty');
      setTo(q.get('to') ?? '');
      setAmount(q.get('a') ?? '');
    }
  }, [q]);

  const units = amount === 'max' ? 'max' : amount ? parseCoin(amount) : null;
  const canNote = useMemo(() => !!taprootKeyOfAddress(to.trim()), [to]);
  const noteBytes = utf8.enc(note.trim()).length;
  const ready = !!to.trim() && units !== null && (!note.trim() || (canNote && noteBytes <= MAX_PAYMENT_NOTE_BYTES));

  const review = async () => {
    if (units === null) return;
    setBusy(true);
    setError(null);
    try {
      setPlan(await planPayment({ chain, to, amount: units, feeRate: rateOf(data.fees, fee, chain), noteText: canNote ? note : undefined }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <PageHead title={toCold ? 'Move to cold wallet' : 'Send'} />
      <ChainTabs value={chain} onChange={(v) => (setChain(v), setTo(''), setError(null))} />
      {memo && <Banner>Request: {memo}</Banner>}
      <AddressInput
        chain={chain}
        value={to}
        onChange={(v) => (setTo(v), setError(null))}
        onRequest={(r) => {
          setChain(r.chain);
          setTo(r.address);
          if (r.amount) setAmount(formatCoin(r.amount, { group: false }));
          toast('Payment request filled in', 'success');
        }}
      />
      <AmountInput chain={chain} value={amount} onChange={(v) => (setAmount(v), setError(null))} max={totals.spendable} />
      <div className="small muted" style={{ marginTop: -8 }}>
        {formatCoin(totals.spendable)} {c.ticker} to spend
        {totals.held > 0 ? '. Coins that carry inscriptions are never used for payments.' : ''}
      </div>

      {canNote && (
        <Field
          label="Private note"
          hint={
            <span className="row tight">
              <MessageSquareLock size={14} className="arc" /> Encrypted to the recipient's key and sent with the payment. {noteBytes}/{MAX_PAYMENT_NOTE_BYTES}
            </span>
          }
          error={noteBytes > MAX_PAYMENT_NOTE_BYTES ? `Keep it under ${MAX_PAYMENT_NOTE_BYTES} characters, or write a longer note in Notes.` : null}
        >
          <input className="input" placeholder="Optional, only they can read it" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}

      <FeePicker chain={chain} value={fee} onChange={setFee} />
      {error && <Banner kind="bad">{error}</Banner>}
      <button className="btn primary block" disabled={!ready || busy} onClick={() => void review()}>
        {busy ? <Spinner /> : null} Review
      </button>

      {plan && (
        <TxPreview
          plan={plan}
          spendableBefore={totals.spendable}
          holdable
          noteText={canNote && note.trim() ? note.trim() : undefined}
          onSend={() => sendPlan(plan, { label: toCold ? 'Moved to cold wallet' : memo || undefined, kind: toCold ? 'swept' : 'sent', holdIfOffline: true })}
          onClose={(sent) => (setPlan(null), sent && go('/', true))}
        />
      )}
    </div>
  );
}
