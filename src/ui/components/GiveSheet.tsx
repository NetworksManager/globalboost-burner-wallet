/**
 * Giving to a person: who, how much, a few words if you like, and one hold.
 * The payment is built and signed before the hold, so the fee and every detail
 * shown are those of exactly what will leave.
 */
import { useEffect, useState } from 'react';
import { Globe, WifiOff } from 'lucide-react';
import { formatCoin, inUnits, parseCoin } from '../../core/format';
import type { TxPlan } from '../../core/tx';
import { createSession } from '../../state/actions';
import { give, planGive, pourAllowance } from '../../state/energy';
import { reachable, useStore } from '../../state/store';
import { haptic } from '../haptics';
import { useTotals } from '../hooks';
import { useOnlineNote } from './Privacy';
import { Coin } from './Coin';
import { PlanFlow } from './TxPreview';
import { Banner, Field, HoldButton, Sheet, Spinner, Switch } from './ui';

export interface Recipient {
  key: string;
  name: string;
  hue: number;
}

interface Props {
  to: Recipient;
  amount?: number;
  /** The ask this answers. */
  askId?: string;
  /** Offers to stop asking, after a pour. */
  offerFree?: boolean;
  onClose: (given?: number) => void;
}

const FREE_BUDGET = 50_00000000;
const FREE_EACH = 25_00000000;

export function GiveSheet({ to, amount: initial, askId, offerFree, onClose }: Props) {
  const [text, setText] = useState(initial ? formatCoin(initial, { group: false }) : '');
  const [words, setWords] = useState('');
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [free, setFree] = useState(false);
  const online = useStore(reachable);
  const goes = useOnlineNote(true);
  const totals = useTotals('bsty');
  const presets = useStore((s) => s.settings.tipPresets);
  const amount = parseCoin(text);

  useEffect(() => {
    setPlan(null);
    setError(null);
    if (!amount) return;
    let live = true;
    const t = setTimeout(() => {
      planGive(to.key, amount).then((p) => live && setPlan(p), (e: Error) => live && setError(e.message));
    }, 160);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [to.key, amount]);

  const go = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      await give(plan, to.key, { words, askId });
      if (free) createSession({ label: 'Pouring freely', chain: 'bsty', budget: Math.min(FREE_BUDGET, Math.max(totals.spendable - plan.sent, 1_00000000)), perPayment: FREE_EACH, durationMs: 60 * 60_000, allow: [], origin: null });
      onClose(plan.sent);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      haptic('error');
    }
  };

  return (
    <Sheet title={askId ? 'They asked for' : 'Give'} onClose={() => !busy && onClose()}>
      <div className="stack">
        <div className="person-head">
          <Coin name={to.name} hue={to.hue} size={52} />
          <div className="grow">
            <div className="h2 clip">{to.name}</div>
            <div className="small faint">{formatCoin(totals.spendable, { max: 2 })} BSTY to give</div>
          </div>
        </div>
        <div className="amount">
          <input inputMode="decimal" autoFocus={!initial} placeholder="0" value={text} readOnly={!!askId} onChange={(e) => setText(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} aria-label="Amount in BSTY" />
          <span className="h2 muted">BSTY</span>
        </div>
        {!initial && (
          <div className="row tight wrap">
            {presets.slice(0, 5).map((p) => (
              <button key={p} className="chip" style={{ height: 32 }} onClick={() => (haptic('tap'), setText(formatCoin(p, { group: false })))}>{formatCoin(p)}</button>
            ))}
          </div>
        )}
        <Field label="A few words (optional)" hint="Sealed for them. They do not go on the chain.">
          <input className="input" maxLength={200} value={words} onChange={(e) => setWords(e.target.value)} placeholder="For the coffee" />
        </Field>
        {!online && (
          <Banner kind={goes.local ? 'info' : 'warn'}>
            <WifiOff size={15} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
            {goes.local ? <><b>Local mode.</b> They get your signed payment now, straight from this device. It settles when they are online, or when you leave local mode.</> : <><b>No internet here.</b> They get your signed payment now. It settles as soon as either of you, or someone nearby, is back online.</>}
          </Banner>
        )}
        {error && <Banner kind="bad">{error}</Banner>}
        {offerFree && !pourAllowance() && (
          <div className="row between">
            <div>
              <div style={{ fontWeight: 600 }}>Pour freely for an hour</div>
              <div className="small faint">Up to {formatCoin(FREE_EACH)} at a time and {formatCoin(FREE_BUDGET)} in all, with three seconds to undo instead of this screen.</div>
            </div>
            <Switch checked={free} onChange={setFree} label="Pour freely for an hour" />
          </div>
        )}
        {plan && (
          <details className="more small">
            <summary>What exactly leaves: {formatCoin(plan.sent)} BSTY and {inUnits(plan.fee, 'bsty')} fee</summary>
            <PlanFlow plan={plan} />
          </details>
        )}
        {online && <p className="goes small"><Globe size={15} /> Straight to them, and online at the same moment.</p>}
        <HoldButton disabled={!plan || busy} onConfirm={() => void go()}>
          {busy || (amount && !plan && !error) ? <Spinner /> : null} Hold to give{amount ? ` ${formatCoin(amount)} BSTY` : ''}
        </HoldButton>
      </div>
    </Sheet>
  );
}

/** Asking somebody for something. */
export function AskFor({ to, onAsk, onClose }: { to: Recipient; onAsk: (amount: number, words: string) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [words, setWords] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = parseCoin(text);
  return (
    <Sheet title={`Ask ${to.name}`} onClose={onClose}>
      <div className="stack">
        <div className="amount">
          <input inputMode="decimal" autoFocus placeholder="0" value={text} onChange={(e) => setText(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} aria-label="Amount in BSTY" />
          <span className="h2 muted">BSTY</span>
        </div>
        <Field label="What for" hint="Sealed: only they can read it.">
          <input className="input" maxLength={200} value={words} onChange={(e) => setWords(e.target.value)} placeholder="Your half of the pizza" />
        </Field>
        <button className="btn primary block" disabled={!amount || busy} onClick={() => (setBusy(true), void onAsk(amount!, words).finally(() => setBusy(false)))}>
          {busy && <Spinner />} Ask{amount ? ` for ${formatCoin(amount)} BSTY` : ''}
        </button>
      </div>
    </Sheet>
  );
}
