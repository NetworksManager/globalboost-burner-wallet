/**
 * Sweep and burn: send what is left to a cold wallet, then destroy the key.
 *
 * The burn asks for the burner's name every time. The wallet can never vouch
 * for an empty burner: Monero hides its balances from everyone, and any other
 * server may be down on the day. A network it could not read is shown as that,
 * never as empty.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Flame, Snowflake } from 'lucide-react';
import { formatCoin } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { CHAIN_IDS, CHAINS, type ChainId } from '../../core/networks';
import { carriesOrMay, type TxPlan } from '../../core/tx';
import { burnBurner, createBurner, feeRateFor, planSweep, refresh, sendPlan, updateSettings } from '../../state/actions';
import { useStore } from '../../state/store';
import { openOffers } from '../../state/market';
import { nameOf } from '../../state/mint';
import { BurnFx } from '../components/BurnFx';
import { AddressInput } from '../components/inputs';
import { TxPreview } from '../components/TxPreview';
import { Banner, ChainChip, HoldButton, PageHead, Spinner, Switch } from '../components/ui';
import { asset, NETS, type AssetDef } from '../../core/assets';
import { ensureProfile, refreshAllNets, unreadNets, useMulti, type Unread } from '../../state/multi';
import { useAccount, useChain, useTotals } from '../hooks';
import { go } from '../router';

function SweepChain({ chain, onSwept }: { chain: ChainId; onSwept: () => void }) {
  const totals = useTotals(chain);
  const data = useChain(chain);
  const cold = useStore((s) => s.settings.cold);
  const [to, setTo] = useState(cold[chain]);
  const [withHeld, setWithHeld] = useState(true);
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = CHAINS[chain];
  const held = data.utxos.filter(carriesOrMay);
  const unsure = held.some((u) => u.hold === 'small' || u.hold === 'unchecked');
  const waiting = data.utxos.filter((u) => u.hold === 'unconfirmed' || u.hold === 'immature');
  const pledged = data.utxos.filter((u) => u.hold === 'pledged');
  const nothing = totals.spendable === 0 && held.length === 0 && pledged.length === 0;
  // Empty is something the chain says. Before it has, or when it could not be asked, there is nothing to say yet.
  const known = data.updatedAt > 0 && !data.error;
  const valid = !!parseAddress(to.trim(), chain);

  const review = async () => {
    setBusy(true);
    setError(null);
    try {
      updateSettings({ cold: { ...cold, [chain]: to.trim() } });
      setPlan(await planSweep(chain, to, undefined, withHeld && held.length > 0, feeRateFor(chain, 'normal')));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack">
      <div className="row between">
        <ChainChip chain={chain} />
        <span className="num" style={{ fontSize: 'var(--t-lg)' }}>{known || totals.total > 0 ? `${formatCoin(totals.total)} ${c.ticker}` : 'Not known'}</span>
      </div>
      {nothing && !known ? (
        <p className="small muted">{data.loading ? `Checking ${c.name}…` : `${c.name} could not be read just now, so nobody can say whether anything is left there.`}</p>
      ) : nothing ? (
        <div className="row tight ok small"><Check size={16} /> Nothing left on {c.name}{waiting.length ? ', apart from coins still confirming' : ''}.</div>
      ) : (
        <>
          <AddressInput chain={chain} value={to} onChange={setTo} label={`Cold wallet (${c.name})`} recents={false} />
          {held.length > 0 && (
            <div className="row between">
              <span className="small">Also move {held.length} coin{held.length === 1 ? '' : 's'} that {unsure ? 'may carry' : held.length === 1 ? 'carries' : 'carry'} an inscription</span>
              <Switch checked={withHeld} onChange={setWithHeld} label="Also move inscriptions" />
            </div>
          )}
          {pledged.length > 0 && <p className="small muted">This also takes back {pledged.length} pledge{pledged.length === 1 ? '' : 's'} to a pool.</p>}
          {error && <Banner kind="bad">{error}</Banner>}
          <button className="btn block" disabled={!valid || busy} onClick={() => void review()}>{busy ? <Spinner /> : <Snowflake size={17} />} Review sweep</button>
        </>
      )}
      {waiting.length > 0 && <p className="small faint">{waiting.length} coin{waiting.length === 1 ? ' is' : 's are'} still confirming and cannot be swept yet. Wait for the next block before burning.</p>}
      {plan && <TxPreview plan={plan} title={`Sweep ${c.name}`} onSend={() => sendPlan(plan, { label: 'Swept before burning', kind: 'swept' })} onClose={(sent) => (setPlan(null), sent && onSwept())} />}
    </section>
  );
}

const names = (nets: Unread[]) => nets.map((u) => NETS[u.net].name).join(', ');

export function Burn() {
  const account = useAccount();
  const bsty = useTotals('bsty');
  const btc = useTotals('btc');
  const count = useStore((s) => s.accounts.length);
  const promised = useStore((s) => s.held.filter((h) => h.accountId === s.activeId).length);
  useStore((s) => s.listings);
  const offers = openOffers().filter((l) => l.payoutMine);
  const mints = useStore((s) => s.mints);
  const making = mints.filter((m) => m.accountId === account?.id && (m.mine || m.stage !== 'sent'));
  const [typed, setTyped] = useState('');
  const [burning, setBurning] = useState<string | null>(null);
  const [, bump] = useState(0);
  // The same key also holds whatever sits on the other networks, and is the only one that can finish an open swap.
  const held = useMulti((m) => (account ? m.balances[account.id] : undefined));
  const elsewhere = useMemo(() => Object.entries(held ?? {}).filter(([, b]) => BigInt(b.amount) > 0n).map(([id]) => asset(id)).filter((a): a is AssetDef => !!a), [held]);
  const nfts = useMulti((m) => (account ? (m.tracked[account.id]?.length ?? 0) : 0));
  // What the other networks say is only worth something fresh: ask all of them when the screen opens.
  const [checking, setChecking] = useState(false);
  const id = account?.id;
  const check = useCallback(() => {
    if (!id) return;
    setChecking(true);
    void ensureProfile(id).then(() => Promise.all([refreshAllNets(id), refresh(id)])).catch(() => undefined).finally(() => setChecking(false));
  }, [id]);
  useEffect(check, [check]);
  const multi = useMulti((m) => m);
  const home = useStore((s) => (id ? s.data[id] : undefined));
  const unread = useMemo(() => (id ? unreadNets(multi, id) : []), [multi, home, id]);
  const silent = unread.filter((u) => u.why !== 'hidden');
  const swapping = useMulti((m) => m.swaps.filter((r) => r.accountId === account?.id && r.last?.do !== 'stop' && r.txs.some((t) => t.what === 'lock')).length);
  if (!account && !burning) {
    return (
      <div className="empty" style={{ paddingTop: '16vh' }}>
        <h1 className="h1">Nothing to burn</h1>
        <p style={{ margin: '8px 0 20px' }}>There is no burner in this browser.</p>
        <button className="btn primary" onClick={() => void createBurner().then(() => go('/', true))}><Flame size={18} /> Light a new burner</button>
      </div>
    );
  }

  const left = bsty.total + btc.total;
  const nothingSeen = left === 0 && promised === 0 && elsewhere.length === 0 && nfts === 0 && swapping === 0;
  const unlocked = !!account && typed.trim().toLowerCase() === account.name.toLowerCase();

  const burn = async () => {
    if (!account) return;
    setBurning(account.name);
    await burnBurner(account.id);
  };

  if (burning) {
    return (
      <BurnFx name={burning}>
        <h1 className="h1" style={{ fontSize: 'var(--t-2xl)' }}>{burning} is gone</h1>
        <p style={{ opacity: 0.8, margin: '12px 0 24px' }}>Its key has been wiped from this browser. Nothing here can sign for it again.</p>
        <div className="stack tight">
          <button className="btn primary block" onClick={() => void createBurner().then(() => go('/', true))}><Flame size={18} /> Light a new burner</button>
          {count > 0 && <button className="btn block" onClick={() => go('/', true)}>Back to my other burners</button>}
        </div>
      </BurnFx>
    );
  }

  return (
    <div className="stack">
      <PageHead title="Sweep and burn" />
      <p className="muted">Send what is left to a wallet you keep offline, then destroy this burner's key. A burned burner cannot be brought back unless you exported its key first.</p>
      {CHAIN_IDS.map((c) => <SweepChain key={c} chain={c} onSwept={() => bump((n) => n + 1)} />)}

      <section className="card stack" style={{ borderColor: 'color-mix(in srgb, var(--ember) 45%, transparent)' }}>
        <h2 className="h2 row tight"><Flame size={20} className="ember" /> Burn {account!.name}</h2>
        {promised > 0 && (
          <Banner kind="bad">
            {promised} payment{promised === 1 ? ' is' : 's are'} still waiting for a connection. Anything on its way to this burner would arrive at a key that no longer exists. Go online and let {promised === 1 ? 'it' : 'them'} settle first.
          </Banner>
        )}
        {making.length > 0 && (
          <Banner kind="bad">
            {making.length === 1 ? <><b>{nameOf(making[0])} is still being created</b> by this burner.</> : <><b>{making.length} inscriptions are still being created</b> by this burner.</>} Only its key can take back what is set aside for {making.length === 1 ? 'it' : 'them'}, and an inscription that arrives after you burn it is lost. Wait for the next block and sweep first: <button className="linkbtn" onClick={() => go('/ordinals')}>see Ordinals</button>
          </Banner>
        )}
        {offers.length > 0 && (
          <Banner kind="bad">
            {offers.length === 1 ? <><b>{offers[0].title} is still on offer</b> for {formatCoin(offers[0].price)} BSTY, paid to this burner.</> : <><b>{offers.length} offers are still open</b>, paid to this burner.</>} If somebody buys after you burn it, the money arrives at a key that no longer exists. Sweeping with inscriptions cancels {offers.length === 1 ? 'it' : 'them'}, or <button className="linkbtn" onClick={() => go('/market')}>see your offers</button>.
          </Banner>
        )}
        {swapping > 0 && (
          <Banner kind="bad">
            {swapping === 1 ? 'A swap of this burner still has' : `${swapping} swaps of this burner still have`} something locked. Only this burner's key can collect it or take it back. Let {swapping === 1 ? 'it' : 'them'} end first: <button className="linkbtn" onClick={() => go('/swap')}>see swaps</button>
          </Banner>
        )}
        {elsewhere.length > 0 && (
          <Banner kind="bad">
            This burner also holds {[...new Set(elsewhere.map((a) => `${a.ticker} on ${NETS[a.net].name}`))].slice(0, 6).join(', ')}{elsewhere.length > 6 ? ' and more' : ''}. Burning destroys the key for those too. Move them out or save their keys first: <button className="linkbtn" onClick={() => go('/assets')}>all networks</button>
          </Banner>
        )}
        {nfts > 0 && (
          <Banner kind="bad">
            You added {nfts} NFT{nfts === 1 ? '' : 's'} to this burner. Unless {nfts === 1 ? 'it has' : 'they have'} moved since, burning loses {nfts === 1 ? 'it' : 'them'} too: <button className="linkbtn" onClick={() => go('/assets')}>all networks</button>
          </Banner>
        )}
        {silent.length > 0 && (
          <Banner kind="warn">
            {checking ? <>Checking {names(silent)}…</> : <><b>Not known: {names(silent)}.</b> {silent.length === 1 ? 'It could' : 'These could'} not be read just now, so this burner may still hold something there. <button className="linkbtn" onClick={check}>Check again</button></>}
          </Banner>
        )}
        {left > 0 && <Banner kind="bad">
          This burner still holds {bsty.total > 0 ? `${formatCoin(bsty.total)} BSTY` : ''}{bsty.total > 0 && btc.total > 0 ? ' and ' : ''}{btc.total > 0 ? `${formatCoin(btc.total)} BTC` : ''}. Burning now loses it for good. Sweep first, or wait for your sweep to confirm.
        </Banner>}
        <p className="small muted">
          {nothingSeen && silent.length === 0 && 'Every network this wallet can read is empty. '}
          {names(unread.filter((u) => u.why === 'hidden'))} hides balances by design, and a token or NFT this wallet does not list is not seen either. If this burner may have received either, <button className="linkbtn" onClick={() => go('/assets')}>save that key first</button>. Burning removes the key, history, sessions and notes from this browser.
        </p>
        <label className="field">
          <span className="label">{nothingSeen && silent.length === 0 ? "To burn, type the burner's name" : "To burn anyway, type the burner's name"}</span>
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={account!.name} autoComplete="off" />
        </label>
        <HoldButton disabled={!unlocked} onConfirm={() => void burn()} ms={1400}>
          <Flame size={18} /> Hold to burn
        </HoldButton>
      </section>
    </div>
  );
}
