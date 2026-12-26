/** Session keys: time-limited, amount-limited, address-limited permission to pay without asking. */
import { useEffect, useState } from 'react';
import { Gamepad2, Timer } from 'lucide-react';
import { durationLabel, formatCoin, parseCoin, timeAgo } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { CHAINS, type ChainId } from '../../core/networks';
import { SESSION_DURATIONS, sessionActive, sessionRemaining, type Session } from '../../core/sessions';
import { createSession, endSession } from '../../state/actions';
import { closeTab } from '../../state/energy';
import { toast, useStore } from '../../state/store';
import { ChainTabs } from '../components/inputs';
import { Banner, ChainChip, Empty, Field, PageHead, Segmented, Sheet } from '../components/ui';
import { useTotals } from '../hooks';

export function SessionCard({ s }: { s: Session }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);
  const live = sessionActive(s);
  const used = Math.min(1, s.spent / s.budget);
  const c = CHAINS[s.chain];
  return (
    <div className="card stack tight" style={live ? { borderColor: 'color-mix(in srgb, var(--ember) 50%, transparent)' } : { opacity: 0.7 }}>
      <div className="row between">
        <span className="row tight clip" style={{ fontWeight: 700 }}>
          {s.origin ? <Gamepad2 size={18} /> : <Timer size={18} />} <span className="clip">{s.label}</span>
        </span>
        <ChainChip chain={s.chain} />
      </div>
      {s.origin && <div className="small mono faint clip">{s.origin}</div>}
      {s.near && <div className="small faint">Only while {s.near.name} is nearby</div>}
      <div className="meter" style={{ margin: '6px 0 2px' }}>
        <div className="fill" style={{ width: `${used * 100}%`, background: 'var(--ember)' }} />
      </div>
      <div className="row between small">
        <span className="muted">{formatCoin(s.spent)} of {formatCoin(s.budget)} {c.ticker} used, {s.payments} payment{s.payments === 1 ? '' : 's'}</span>
      </div>
      <div className="row between small">
        <span className="faint">
          {live ? `Ends in ${durationLabel(s.expiresAt - Date.now())}` : s.revoked ? 'Ended by you' : Date.now() >= s.expiresAt ? `Expired ${timeAgo(s.expiresAt / 1000)}` : 'Budget used up'}
          {`. Up to ${formatCoin(s.perPayment)} per payment`}
          {s.allow.length ? `, ${s.allow.length} allowed address${s.allow.length === 1 ? '' : 'es'}` : ''}
        </span>
        {live && <button className="btn sm danger" onClick={() => ((s.near ? closeTab(s) : endSession(s.id)), toast('Session ended'))}>End</button>}
      </div>
      {live && <div className="tiny faint">{formatCoin(sessionRemaining(s))} {c.ticker} left in this session</div>}
    </div>
  );
}

export function Sessions() {
  const sessions = useStore((s) => s.sessions);
  const activeId = useStore((s) => s.activeId);
  const [open, setOpen] = useState(false);
  const mine = sessions.filter((s) => s.accountId === activeId);
  const live = mine.filter((s) => sessionActive(s));
  const past = mine.filter((s) => !sessionActive(s)).slice(0, 8);
  return (
    <div className="stack">
      <PageHead title="Session keys" />
      <Banner>
        <b>Permission with limits.</b> A session lets a game, an app or tip mode pay from this burner without asking each time, but only on one network, until a set time, up to a budget, and only to the addresses you list. Your key is never handed out, and you can end a session at any moment.
      </Banner>
      <button className="btn primary block" onClick={() => setOpen(true)}>Start a session</button>
      {live.length === 0 && past.length === 0 ? (
        <div className="card"><Empty title="No sessions"><p className="small">Apps that use Burner Connect ask for one here. You approve the limits first.</p></Empty></div>
      ) : (
        <>
          {live.map((s) => <SessionCard key={s.id} s={s} />)}
          {past.length > 0 && <h2 className="h2" style={{ marginTop: 8 }}>Earlier</h2>}
          {past.map((s) => <SessionCard key={s.id} s={s} />)}
        </>
      )}
      <details className="more small">
        <summary>For developers: Burner Connect</summary>
        <p className="muted">
          Open this wallet from your page with <span className="mono">sdk/burner-connect.js</span>, call <span className="mono">requestSession()</span> with the limits you need, then <span className="mono">pay()</span> inside them. The wallet shows the person your site's real address and enforces every limit itself. A working example is at{' '}
          {window.top === window.self ? <a href="./arcade.html" target="_blank" rel="noopener">arcade.html</a> : <span className="mono">arcade.html</span>}.
        </p>
      </details>
      {open && <NewSession onClose={() => setOpen(false)} />}
    </div>
  );
}

function NewSession({ onClose }: { onClose: () => void }) {
  const [chain, setChain] = useState<ChainId>('bsty');
  const [label, setLabel] = useState('');
  const [budget, setBudget] = useState('25');
  const [per, setPer] = useState('5');
  const [duration, setDuration] = useState(String(SESSION_DURATIONS[1].ms));
  const [allow, setAllow] = useState('');
  const totals = useTotals(chain);
  const c = CHAINS[chain];
  const b = parseCoin(budget);
  const p = parseCoin(per);
  const addresses = allow.split(/[\s,]+/).filter(Boolean);
  const bad = addresses.find((a) => !parseAddress(a, chain));
  const error = !b ? 'Enter a budget.' : !p ? 'Enter a limit for one payment.' : p > b ? 'One payment cannot be more than the whole budget.' : bad ? `Not a ${c.name} address: ${bad.slice(0, 18)}…` : null;

  return (
    <Sheet title="Start a session" onClose={onClose}>
      <div className="stack">
        <ChainTabs value={chain} onChange={(v) => (setChain(v), setBudget(v === 'bsty' ? '25' : '0.0002'), setPer(v === 'bsty' ? '5' : '0.00005'))} />
        <Field label="Name" hint="So you recognise it later."><input className="input" placeholder="Arcade night" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        <div className="row top">
          <div className="grow"><Field label={`Budget (${c.ticker})`}><input className="input" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} /></Field></div>
          <div className="grow"><Field label="Per payment"><input className="input" inputMode="decimal" value={per} onChange={(e) => setPer(e.target.value)} /></Field></div>
        </div>
        <div className="field">
          <span className="label">Ends after</span>
          <Segmented label="Ends after" value={duration} onChange={setDuration} options={SESSION_DURATIONS.map((d) => [String(d.ms), d.label.replace(' minutes', ' min').replace(' hours', ' h').replace(' hour', ' h')])} />
        </div>
        <Field label="Only these addresses" hint="Optional. One per line. Leave empty to allow any address.">
          <textarea className="input mono" rows={2} value={allow} onChange={(e) => setAllow(e.target.value)} placeholder={chain === 'bsty' ? 'gb1p…' : 'bc1p…'} />
        </Field>
        {b !== null && b > totals.spendable && <Banner kind="warn">The budget is more than this burner can spend right now ({formatCoin(totals.spendable)} {c.ticker}). Payments stop when the coins run out.</Banner>}
        <p className="small faint">Fees count against the budget. This session works inside this wallet (tip mode and request links). Sites get their own session when they ask.</p>
        <button
          className="btn primary block"
          disabled={!!error}
          onClick={() => {
            createSession({ label: label || 'My session', chain, budget: b!, perPayment: p!, durationMs: Number(duration), allow: addresses, origin: null });
            toast('Session started', 'success');
            onClose();
          }}
        >
          {error ?? 'Start session'}
        </button>
      </div>
    </Sheet>
  );
}
