/**
 * Tip mode: preset BSTY amounts and one hold to send. With a tip session
 * running, a tap on an amount pays at once, inside the session's limits.
 */
import { useEffect, useMemo, useState } from 'react';
import { Timer, Zap } from 'lucide-react';
import { durationLabel, formatCoin, inUnits, parseCoin, shortAddr } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { sessionActive, sessionRemaining } from '../../core/sessions';
import type { TxPlan } from '../../core/tx';
import { createSession, endSession, feeRateFor, payWithSession, planPayment, sendPlan } from '../../state/actions';
import { toast, useStore } from '../../state/store';
import { AddressInput } from '../components/inputs';
import { Banner, HoldButton, PageHead, Spinner } from '../components/ui';
import { haptic } from '../haptics';
import { useTotals } from '../hooks';
import { useRoute } from '../router';

export function Tip() {
  const route = useRoute();
  const presets = useStore((s) => s.settings.tipPresets);
  const activeId = useStore((s) => s.activeId);
  const sessions = useStore((s) => s.sessions);
  const [to, setTo] = useState(route.query.get('to') ?? '');
  const [pick, setPick] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ amount: number; n: number } | null>(null);
  const totals = useTotals('bsty');
  const valid = !!parseAddress(to.trim(), 'bsty');
  const amount = pick ?? (custom ? parseCoin(custom) : null);
  // A session started from this screen: no site, BSTY, this burner.
  const session = useMemo(() => sessions.find((s) => s.accountId === activeId && s.origin === null && s.chain === 'bsty' && !s.near && sessionActive(s)), [sessions, activeId]);

  // Build the transaction as soon as there is an amount and a recipient, so the fee shows before the hold.
  useEffect(() => {
    setPlan(null);
    setError(null);
    if (!valid || !amount || session) return;
    let live = true;
    const t = setTimeout(() => {
      planPayment({ chain: 'bsty', to, amount, feeRate: feeRateFor('bsty', 'normal') })
        .then((p) => live && setPlan(p))
        .catch((e: Error) => live && setError(e.message));
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [to, amount, valid, session, totals.spendable]);

  const done = (value: number) => {
    setSent((s) => ({ amount: value, n: (s?.n ?? 0) + 1 }));
    setPick(null);
    setCustom('');
    haptic('success');
  };

  const instant = async (value: number) => {
    if (!session || !valid) return;
    setBusy(true);
    setError(null);
    try {
      await payWithSession(session.id, to.trim(), value, null);
      done(value);
    } catch (e) {
      setError((e as Error).message);
      haptic('error');
    } finally {
      setBusy(false);
    }
  };

  const hold = async () => {
    if (!plan || !amount) return;
    setBusy(true);
    try {
      await sendPlan(plan, { label: 'Tip', holdIfOffline: true });
      done(amount);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startSession = () => {
    const budget = Math.min(totals.spendable, 50_00000000);
    if (budget <= 0) return toast('Add BSTY first.', 'error');
    createSession({ label: 'Tip session', chain: 'bsty', budget, perPayment: Math.max(...presets.filter((p) => p <= budget), 1_00000000), durationMs: 30 * 60_000, allow: [], origin: null });
    toast('Tip session started: taps pay at once', 'success');
  };

  return (
    <div className="stack">
      <PageHead title="Tip BSTY" />
      <AddressInput chain="bsty" value={to} onChange={setTo} onRequest={(r) => r.chain === 'bsty' && setTo(r.address)} label="Tip to" />

      <div className="tips" role="group" aria-label="Tip amount">
        {presets.map((p) => (
          <button key={p} className="tipbtn" aria-pressed={pick === p} disabled={busy} onClick={() => (haptic('tap'), session && valid ? void instant(p) : (setPick(p), setCustom('')))}>
            <span className="num">{formatCoin(p)}</span>
            <span className="tiny faint">BSTY</span>
          </button>
        ))}
        <label className="tipbtn" style={{ padding: '0 10px' }}>
          <input
            className="num"
            style={{ width: '100%', textAlign: 'center', background: 'none', border: 0, outline: 'none', fontSize: 'var(--t-xl)' }}
            inputMode="decimal"
            placeholder="Other"
            value={custom}
            onChange={(e) => (setCustom(e.target.value.replace(/[^\d.]/g, '')), setPick(null))}
            aria-label="Other amount"
          />
          <span className="tiny faint">BSTY</span>
        </label>
      </div>

      {sent && (
        <Banner>
          <b className="ok">Tipped {formatCoin(sent.amount)} BSTY</b>
          {valid ? ` to ${shortAddr(to.trim())}` : ''}
          {sent.n > 1 ? `. ${sent.n} tips this visit.` : '.'}
        </Banner>
      )}
      {error && <Banner kind="bad">{error}</Banner>}

      {session ? (
        <section className="card stack tight">
          <div className="row between">
            <span className="row tight" style={{ fontWeight: 700 }}><Zap size={18} className="ember" /> Tip session is on</span>
            <button className="btn sm" onClick={() => endSession(session.id)}>End</button>
          </div>
          <p className="small muted">
            Taps pay at once, up to {formatCoin(session.perPayment)} BSTY each. {formatCoin(sessionRemaining(session), { max: 2 })} BSTY of the budget left.
          </p>
          <p className="small faint row tight"><Timer size={14} /> Ends in {durationLabel(session.expiresAt - Date.now())}</p>
          {custom && amount ? (
            <button className="btn primary" disabled={busy || !valid} onClick={() => void instant(amount)}>{busy ? <Spinner /> : null} Tip {formatCoin(amount)} BSTY now</button>
          ) : null}
        </section>
      ) : (
        <>
          <div className="small muted center" style={{ minHeight: 22 }}>
            {plan ? `${formatCoin(plan.sent)} BSTY plus ${inUnits(plan.fee, 'bsty')} fee, signed here and sent when you hold.` : valid && amount ? 'Working out the fee…' : `${formatCoin(totals.spendable)} BSTY to spend`}
          </div>
          <HoldButton disabled={!plan || busy} onConfirm={() => void hold()}>
            {busy ? <Spinner /> : null} Hold to tip{amount ? ` ${formatCoin(amount)} BSTY` : ''}
          </HoldButton>
          <button className="btn quiet sm" onClick={startSession}>
            <Zap size={16} /> Tipping a lot? Start a 30 minute tip session
          </button>
        </>
      )}
    </div>
  );
}
