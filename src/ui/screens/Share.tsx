/**
 * Share a burner: make a fresh one for someone else, optionally put a little
 * in it, and hand it over as a link or QR. Claim: what the person on the
 * other end sees when they open that link.
 */
import { useEffect, useState } from 'react';
import { Gift, Link2, ShieldAlert } from 'lucide-react';
import { formatCoin, parseCoin } from '../../core/format';
import { CHAIN_IDS, CHAINS, type ChainId } from '../../core/networks';
import type { TxPlan, Utxo } from '../../core/tx';
import { createGiftBurner, giftLink, giftNeedsPassphrase, importBurner, inspectKey, planPayment, readGift, sendPlan, sweepKeyIntoActive, feeRateFor, type GiftPayload } from '../../state/actions';
import { toast, type Account } from '../../state/store';
import { AmountInput, ChainTabs } from '../components/inputs';
import { QR } from '../components/QR';
import { TxPreview } from '../components/TxPreview';
import { Banner, Field, PageHead, shareOrCopy, Spinner } from '../components/ui';
import { useTotals } from '../hooks';
import { go } from '../router';

export function Share() {
  const [chain, setChain] = useState<ChainId>('bsty');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gift, setGift] = useState<{ account: Account; address: string } | null>(null);
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const totals = useTotals(chain);
  const c = CHAINS[chain];
  const units = amount ? parseCoin(amount) : 0;

  const finish = async (account: Account, funded: number) => {
    setLink(await giftLink(account.id, chain, funded, pass || undefined));
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      let g = gift;
      if (!g) {
        const made = await createGiftBurner(name || 'Shared burner');
        g = { account: made.account, address: made.addresses[chain] };
        setGift(g);
      }
      if (units && units > 0) setPlan(await planPayment({ chain, to: g.address, amount: units, feeRate: feeRateFor(chain, 'normal') }));
      else await finish(g.account, 0);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (link && gift) {
    return (
      <div className="stack">
        <PageHead title="Ready to share" onBack={() => go('/more', true)} />
        <QR value={link} logo={false} />
        <p className="muted center">
          {gift.account.name}{units ? ` with ${formatCoin(units)} ${c.ticker}` : ''}. Whoever opens this link gets the burner{pass ? ' after entering the passphrase' : ''}.
        </p>
        <button className="btn primary block" onClick={() => void shareOrCopy({ title: 'A GlobalBoost Burner for you', url: link }, 'Link copied')}><Link2 size={18} /> Share link</button>
        <Banner kind="warn">
          The link is the key. Send it only to the person it is for. It also stays in your list of burners as "{gift.account.name}", so you can take back anything that is never claimed.
        </Banner>
        <button className="btn block" onClick={() => go('/', true)}>Done</button>
      </div>
    );
  }

  return (
    <div className="stack">
      <PageHead title="Share a burner" />
      <p className="muted">Hand someone a working wallet in one link: for a first tip, a prize, or a guest at your table. No app and no sign-up on their side.</p>
      <Field label="Name for the burner"><input className="input" placeholder="Welcome burner" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} disabled={!!gift} /></Field>
      <ChainTabs value={chain} onChange={(v) => !gift && setChain(v)} />
      <AmountInput chain={chain} value={amount} onChange={setAmount} label="Put something in it (optional)" />
      <div className="small muted" style={{ marginTop: -8 }}>{formatCoin(totals.spendable)} {c.ticker} to spend</div>
      <Field label="Passphrase (optional)" hint="Encrypts the key inside the link. Tell them the passphrase another way.">
        <input className="input" type="text" autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Leave empty for an open link" />
      </Field>
      {error && <Banner kind="bad">{error}</Banner>}
      <button className="btn primary block" disabled={busy || (amount !== '' && !units)} onClick={() => void create()}>
        {busy ? <Spinner /> : <Gift size={18} />} {units ? 'Review funding' : 'Create link'}
      </button>
      {plan && gift && (
        <TxPreview
          plan={plan}
          title="Fund the shared burner"
          spendableBefore={totals.spendable}
          onSend={() => sendPlan(plan, { label: `Funded ${gift.account.name}`, kind: 'shared' })}
          onClose={(sent) => {
            setPlan(null);
            if (sent) void finish(gift.account, units ?? 0);
          }}
        />
      )}
    </div>
  );
}

/* ---------------- the receiving side ---------------- */

type Holdings = Record<ChainId, { total: number; utxos: Utxo[]; inscriptions: number; error?: string }>;

export function Claim({ payload }: { payload: string }) {
  const [pass, setPass] = useState('');
  const [gift, setGift] = useState<GiftPayload | null>(null);
  const [holdings, setHoldings] = useState<Holdings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const locked = giftNeedsPassphrase(payload);

  const open = async (passphrase?: string) => {
    setBusy(true);
    setError(null);
    try {
      const g = await readGift(payload, passphrase);
      setGift(g);
      setHoldings(await inspectKey(g.k));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!locked) void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payload]);

  const sweep = async () => {
    if (!gift || !holdings) return;
    setBusy(true);
    setError(null);
    try {
      let moved = 0;
      for (const chain of CHAIN_IDS) {
        const h = holdings[chain];
        if (h.utxos.length === 0) continue;
        await sweepKeyIntoActive(gift.k, chain, h.utxos);
        moved++;
      }
      setDone(moved ? 'Moved into your own burner. It shows up after the next block.' : 'There was nothing in it to move.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const keep = async () => {
    if (!gift) return;
    await importBurner(gift.k, gift.n);
    toast('Added to your burners', 'success');
    go('/', true);
  };

  const empty = holdings && CHAIN_IDS.every((c) => holdings[c].total === 0 && holdings[c].utxos.length === 0);
  return (
    <div className="stack">
      <PageHead title="A burner for you" onBack={() => go('/', true)} />
      {done ? (
        <>
          <Banner><b className="ok">Claimed.</b> {done}</Banner>
          <button className="btn primary block" onClick={() => go('/', true)}>Go to my burner</button>
        </>
      ) : !gift ? (
        locked ? (
          <>
            <p className="muted">This shared burner is protected. Enter the passphrase you were given.</p>
            <Field label="Passphrase" error={error}><input className="input" autoFocus value={pass} onChange={(e) => setPass(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void open(pass)} /></Field>
            <button className="btn primary block" disabled={busy || !pass} onClick={() => void open(pass)}>{busy ? <Spinner /> : null} Open</button>
          </>
        ) : error ? (
          <Banner kind="bad">{error}</Banner>
        ) : (
          <div className="empty"><Spinner size={22} /></div>
        )
      ) : (
        <>
          <section className="card stack tight">
            <div className="row tight"><Gift size={20} className="ember" /><h2 className="h2">{gift.n}</h2></div>
            {!holdings ? (
              <Spinner />
            ) : (
              CHAIN_IDS.map((c) => (
                <div className="row between" key={c}>
                  <span className="muted">{CHAINS[c].name}</span>
                  <span style={{ fontWeight: 700 }}>
                    {holdings[c].error ? 'could not check' : `${formatCoin(holdings[c].total)} ${CHAINS[c].ticker}`}
                    {holdings[c].inscriptions ? ` and ${holdings[c].inscriptions} inscription${holdings[c].inscriptions === 1 ? '' : 's'}` : ''}
                  </span>
                </div>
              ))
            )}
          </section>
          <Banner kind="warn">
            <span className="row tight"><ShieldAlert size={16} /> <b>The sender still knows this key.</b></span>
            Moving it into your own burner makes it yours alone. Keeping it as it is works too, but treat it as shared.
          </Banner>
          {error && <Banner kind="bad">{error}</Banner>}
          <button className="btn primary block" disabled={busy || !holdings || !!empty} onClick={() => void sweep()}>{busy ? <Spinner /> : null} Move it into my burner</button>
          <button className="btn block" disabled={busy} onClick={() => void keep()}>Keep it as its own burner</button>
          {empty && <p className="small faint center">It is empty right now. If it was just funded, wait a moment and open the link again.</p>}
        </>
      )}
    </div>
  );
}
