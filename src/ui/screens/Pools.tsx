/** Energy pools: fund one goal together. Nobody holds the money, and it only moves when the goal is met. */
import { useEffect, useMemo, useState } from 'react';
import { Check, Droplets, Undo2 } from 'lucide-react';
import { durationLabel, formatCoin, inUnits, parseCoin, shortAddr, withTicker } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { CHAINS } from '../../core/networks';
import { baseFee, coinFor, gathered, target, weight, type Pool } from '../../energy/pool';
import { chipIn, hidePool, pledgesOf, poolOf, startPool, takeBack } from '../../state/energy';
import { nameOf } from '../../state/nearby';
import { toast, useStore, type PoolRecord } from '../../state/store';
import { AddressInput } from '../components/inputs';
import { Banner, copyText, Empty, Field, HoldButton, PageHead, Segmented, Sheet, Spinner } from '../components/ui';
import { useTotals } from '../hooks';
import { go } from '../router';

function usePool(record: PoolRecord | undefined) {
  const pledges = useStore((s) => s.pledges);
  const activeId = useStore((s) => s.activeId);
  return useMemo(() => {
    const pool = record && poolOf(record);
    if (!record || !pool) return null;
    const all = pledgesOf(pool.id);
    const sum = gathered(pool, all.map((x) => x.pledge));
    const mine = all.filter((x) => x.record.accountId === activeId);
    const own = gathered(pool, mine.map((x) => x.pledge));
    const goal = target(pool);
    return { record, pool, all, mine, own, sum, share: Math.min(1, sum / goal), ownShare: Math.min(1, own / goal), left: Math.max(0, goal - sum), ended: Date.now() / 1000 > pool.deadline };
  }, [record, pledges, activeId]);
}

function Vessel({ share, own, full }: { share: number; own: number; full: boolean }) {
  return (
    <div className={`vessel ${full ? 'full' : ''}`} role="img" aria-label={`${Math.round(share * 100)} percent`}>
      <i style={{ width: `${share * 100}%` }} />
      {!full && own > 0 && <i className="mine" style={{ width: `${own * 100}%` }} />}
    </div>
  );
}

export function PoolCard({ record }: { record: PoolRecord }) {
  const p = usePool(record);
  if (!p) return null;
  return (
    <button className="card stack tight" style={{ textAlign: 'left', width: '100%' }} onClick={() => go(`/pools/${record.id}`)}>
      <span className="row between">
        <span className="clip" style={{ fontWeight: 700 }}>{p.pool.title}</span>
        <span className="small faint" style={{ whiteSpace: 'nowrap' }}>{record.txid ? 'Done' : p.ended ? 'Ended' : durationLabel(p.pool.deadline * 1000 - Date.now())}</span>
      </span>
      <Vessel share={record.txid ? 1 : p.share} own={p.ownShare} full={!!record.txid} />
      <span className="small muted">
        {record.txid ? `${withTicker(p.pool.goal, p.pool.chain)} paid` : `${formatCoin(Math.min(p.sum, p.pool.goal), { max: 2 })} of ${withTicker(p.pool.goal, p.pool.chain)}, ${p.all.length} pledge${p.all.length === 1 ? '' : 's'}`}
        {p.own > 0 && !record.txid ? `, ${formatCoin(p.own, { max: 2 })} yours` : ''}
      </span>
    </button>
  );
}

export function Pools() {
  const pools = useStore((s) => s.pools);
  const [open, setOpen] = useState(false);
  const shown = pools.filter((p) => !p.hidden);
  return (
    <div className="stack">
      <PageHead title="Pools" onBack={() => go('/nearby', true)} />
      <Banner>
        <b>All or nothing, and nobody holds the money.</b> Everyone signs a coin of their own toward one goal. It stays in their wallet until enough people have joined. Then the whole goal is paid in a single transaction. If it never fills, nothing moves.
      </Banner>
      <button className="btn primary block" onClick={() => setOpen(true)}><Droplets size={18} /> Start a pool</button>
      {shown.length === 0 ? <div className="card"><Empty title="No pools yet"><p className="small">Pools that people around you start show up here too.</p></Empty></div> : shown.map((p) => <PoolCard key={p.id} record={p} />)}
      {open && <StartPool onClose={() => setOpen(false)} />}
    </div>
  );
}

export function StartPool({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [goal, setGoal] = useState('');
  const [hours, setHours] = useState('6');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const units = parseCoin(goal);
  const badAddress = !!to.trim() && !parseAddress(to.trim(), 'bsty');
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await startPool({ title, goal: units!, hours: Number(hours), to });
      onClose();
      go(`/pools/${p.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Sheet title="Start a pool" onClose={onClose}>
      <div className="stack">
        <Field label="What is it for"><input className="input" autoFocus maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Water for the first aid tent" /></Field>
        <div className="amount">
          <input inputMode="decimal" placeholder="0" value={goal} onChange={(e) => setGoal(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} aria-label="Goal in BSTY" />
          <span className="h2 muted">BSTY</span>
        </div>
        <div className="field">
          <span className="label">Open for</span>
          <Segmented label="Open for" value={hours} onChange={setHours} options={[['1', '1 h'], ['6', '6 h'], ['24', '1 day'], ['168', '1 week']]} />
        </div>
        <AddressInput chain="bsty" value={to} onChange={setTo} label="Pay to (leave empty for this burner)" recents={false} />
        {error && <Banner kind="bad">{error}</Banner>}
        <button className="btn primary block" disabled={!title.trim() || !units || badAddress || busy} onClick={() => void start()}>{busy && <Spinner />} Start and tell everyone here</button>
      </div>
    </Sheet>
  );
}

export function PoolPage({ id }: { id: string }) {
  const record = useStore((s) => s.pools.find((p) => p.id === id));
  const p = usePool(record);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 20_000);
    return () => clearInterval(t);
  }, []);
  const totals = useTotals(p?.pool.chain ?? 'bsty');
  if (!p) return <div className="stack"><PageHead title="Pool" onBack={() => go('/pools', true)} /><Empty title="This pool is not here" /></div>;
  const { pool } = p;
  const c = CHAINS[pool.chain];
  const done = !!record!.txid;
  const amount = parseCoin(text);
  // Whoever fills it also covers the shared part of the fee, a few units. No need to type those.
  const shared = Math.min(baseFee(pool), p.left);
  const a = amount ? (amount >= p.left - shared ? p.left : amount) : 0;

  const run = async (f: () => Promise<void>, ok: string) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      toast(ok, 'success');
      setText('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <PageHead title="Pool" onBack={() => go('/pools', true)} />
      <section className="card pad-lg stack">
        <h2 className="h2">{pool.title}</h2>
        <div>
          <span className="num" style={{ fontSize: 'var(--t-2xl)' }}>{formatCoin(done ? pool.goal : Math.min(p.sum, pool.goal), { max: 2 })}</span>
          <span className="muted"> of {withTicker(pool.goal, pool.chain)}</span>
        </div>
        <Vessel share={done ? 1 : p.share} own={p.ownShare} full={done} />
        <dl className="kv">
          <dt>Goes to</dt>
          <dd><button className="linkbtn mono" onClick={() => void copyText(pool.to, 'Address copied')}>{shortAddr(pool.to)}</button></dd>
          <dt>Started by</dt>
          <dd>{nameOf(pool.steward)}</dd>
          <dt>Pledges</dt>
          <dd>{p.all.length}</dd>
          {!done && (<><dt>Open for</dt><dd>{p.ended ? 'ended' : durationLabel(pool.deadline * 1000 - Date.now())}</dd></>)}
        </dl>
        {done && <div className="row tight ok" style={{ fontWeight: 650 }}><Check size={18} /> Filled and paid in one transaction</div>}
      </section>

      {!done && !p.ended && p.left > 0 && (
        <section className="card stack">
          <h2 className="h2">Chip in</h2>
          <div className="amount">
            <input inputMode="decimal" placeholder="0" value={text} onChange={(e) => setText(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} aria-label={`Amount in ${c.ticker}`} />
            <span className="h2 muted">{c.ticker}</span>
            <button type="button" className="btn sm" onClick={() => setText(formatCoin(p.left - shared, { group: false }))}>The rest</button>
          </div>
          <p className="small muted">
            {a && amount ? `${formatCoin(Math.min(amount, a))} ${c.ticker} is set aside in this burner and signed over to the goal, plus ${inUnits(coinFor(pool, a) - Math.min(amount, a), pool.chain)} toward the final fee. ` : ''}
            It stays yours until the pool is full, and you can take it back any time before that.
          </p>
          {error && <Banner kind="bad">{error}</Banner>}
          <HoldButton disabled={!a || a > totals.spendable || busy} onConfirm={() => void run(() => chipIn(pool, a), 'Pledged')}>
            {busy && <Spinner />} {a > totals.spendable ? `Only ${formatCoin(totals.spendable, { max: 2 })} ${c.ticker} to give` : `Hold to pledge${a && amount ? ` ${formatCoin(Math.min(amount, a))} ${c.ticker}` : ''}`}
          </HoldButton>
        </section>
      )}

      {!done && p.mine.length > 0 && (
        <section className="card stack">
          <h2 className="h2">Your part</h2>
          {p.mine.map(({ record: r, pledge }) => (
            <div className="row between" key={r.id}>
              <span>{withTicker(weight(pool, pledge), pool.chain)}</span>
              <button className="btn sm" disabled={busy} onClick={() => void run(() => takeBack(r), 'Taken back')}><Undo2 size={15} /> Take back</button>
            </div>
          ))}
          <p className="small faint">Taking back moves the coin within your wallet, which voids the signature. It costs a small network fee.{p.ended ? ' This pool has ended, but a signature only stops working once its coin has moved.' : ''}</p>
        </section>
      )}
      {(done || p.ended) && p.mine.length === 0 && <button className="btn quiet" onClick={() => (hidePool(id), go('/pools', true))}>Hide this pool</button>}
    </div>
  );
}

export type { Pool };
