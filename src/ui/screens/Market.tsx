/**
 * The market: GlobalBoost Ordinals other people sell, straight from their
 * wallets. Nothing is asked of the market before the person has agreed to go
 * there, and nothing is signed before the wallet has checked it.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, ExternalLink, Globe, Search, ShieldCheck, Store, X } from 'lucide-react';
import { marketFor } from '../../chain';
import type { MarketItem, MarketPage, MarketSort } from '../../chain/market';
import { formatCoin, inUnits, shortAddr, shortId, timeAgo } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { payingAddresses } from '../../core/market/coins';
import { ADDR_TYPE_LABEL } from '../../core/networks';
import type { TxPlan } from '../../core/tx';
import { sendPlan } from '../../state/actions';
import { buy, canPay, loadListing, marketProblem, openMarket, planPurchase, planSpareCoins, type CheckedListing } from '../../state/market';
import { isOnBoard, useStore, type Settings } from '../../state/store';
import { AddressInput, FeePicker, rateOf } from '../components/inputs';
import { ChainMark, InscriptionThumb, InscriptionViewer, KIND_LABEL } from '../components/Media';
import { LocalMode } from '../components/Privacy';
import { InscriptionLine, OwnOffers } from '../components/SellSheet';
import { TxPreview } from '../components/TxPreview';
import { Amount, Banner, copyText, Empty, PageHead, Sheet, Spinner } from '../components/ui';
import { useAccount, useAddresses, useChain, useTotals } from '../hooks';
import { go } from '../router';

const SORTS: [MarketSort, string][] = [['newest', 'Newest'], ['price_asc', 'Price, low first'], ['price_desc', 'Price, high first'], ['number', 'Oldest inscription']];

/** The door. Says what the market gets to see, once per visit, before the first request. */
function Door() {
  const local = useStore((s) => s.settings.localOnly);
  const server = marketFor().server;
  if (local) {
    return (
      <div className="stack">
        <Banner>The market is online. You are not: local mode is on, so nothing has been asked of it.</Banner>
        <LocalMode />
      </div>
    );
  }
  return (
    <section className="card stack">
      <h2 className="h2 row tight"><Globe size={20} className="arc" /> The market is online</h2>
      <p className="muted small">
        {server === 'demo' ? 'In the real wallet it runs on the' : <>It runs on <span className="mono">{server.replace(/^https?:\/\//, '')}</span>, the</>} same server your BSTY balance comes from. It sees which inscriptions you look at, and your internet address, like any website. It never holds your money, your inscriptions or a key.
      </p>
      <p className="muted small">Looking is not signing. Before anything of yours moves you see all of it, and hold a button.</p>
      <button className="btn primary block" onClick={openMarket}><Store size={18} /> Go to the market</button>
    </section>
  );
}

export function Market() {
  const open = useStore((s) => s.marketOpen && !s.settings.localOnly);
  const demo = useStore((s) => s.settings.demo);
  const server = useStore((s) => s.settings.endpoints.ordpool);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<MarketSort>('newest');
  const [data, setData] = useState<MarketPage | null>(null);
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    (n: number, live: () => boolean) => {
      setBusy(true);
      setError(null);
      marketFor()
        .browse({ q, sort, page: n })
        .then((r) => {
          if (!live()) return;
          setPage(n);
          setData((was) => (n > 0 && was ? { ...r, items: [...was.items, ...r.items.filter((i) => !was.items.some((x) => x.id === i.id))] } : r));
        })
        .catch((e) => live() && setError(marketProblem(e)))
        .finally(() => live() && setBusy(false));
    },
    // The server is part of what is being asked, even though marketFor() reads it by itself.
    [q, sort, server, demo],
  );
  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => load(0, () => live), q ? 350 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, load, q]);

  return (
    <div className="stack">
      <PageHead title="Market" right={<ChainMark chain="bsty" />} onBack={() => go('/ordinals')} />
      <OwnOffers />
      {!open ? (
        <Door />
      ) : (
        <>
          <div className="input-wrap">
            <input className="input" style={{ paddingLeft: 42, paddingRight: 14 }} placeholder="Search by title" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the market" />
            <span style={{ position: 'absolute', left: 14, color: 'var(--text-3)' }}>{busy ? <Spinner /> : <Search size={18} />}</span>
          </div>
          <div className="row between">
            <span className="small muted">{data ? <>{data.total} for sale{data.floor !== null && <>, from <Amount units={data.floor} /> BSTY</>}</> : 'Loading'}</span>
            <select className="select sm" value={sort} onChange={(e) => setSort(e.target.value as MarketSort)} aria-label="Order">
              {SORTS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
          {error && <Banner kind="bad">{error} <button className="linkbtn" onClick={() => load(0, () => true)}>Try again</button></Banner>}
          {data && data.items.length === 0 && (
            <div className="card"><Empty title={q ? 'Nothing matches' : 'Nothing for sale yet'}><p className="small">{q ? 'Try another word.' : 'Yours could be the first. Open one of your inscriptions and tap Sell.'}</p></Empty></div>
          )}
          {data && data.items.length > 0 && (
            <div className="grid">
              {data.items.map((l) => <ForSale key={l.id} l={l} />)}
            </div>
          )}
          {data && data.items.length < data.total && <button className="btn block" disabled={busy} onClick={() => load(page + 1, () => true)}>{busy && <Spinner />} Show more</button>}
          {demo && <p className="tiny faint center">Made-up sellers, real signatures. Nothing here is on a chain.</p>}
        </>
      )}
    </div>
  );
}

function ForSale({ l }: { l: MarketItem }) {
  const own = useStore((s) => s.listings.some((x) => x.id === l.id && isOnBoard(s, x)));
  if (!l.card) return null;
  return <InscriptionThumb card={l.card} price={l.price} tag={own ? 'Yours' : l.pending ? 'Being bought' : undefined} onOpen={() => go(`/market/${l.id}`)} />;
}

/* ---------------- one listing ---------------- */

export function ListingPage({ id }: { id: number }) {
  const open = useStore((s) => s.marketOpen && !s.settings.localOnly);
  const demo = useStore((s) => s.settings.demo);
  const own = useStore((s) => s.listings.find((x) => x.id === id && x.server === marketFor().server && x.accountId === s.activeId));
  const mine = useAddresses('bsty');
  const [l, setL] = useState<CheckedListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [buying, setBuying] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setL(null);
    setError(null);
    loadListing(id).then((x) => live && setL(x), (e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [id, open]);

  const head = <PageHead title={l?.card?.title ?? 'For sale'} right={<ChainMark chain="bsty" />} onBack={() => go('/market')} />;
  if (!open) return <div className="stack">{head}<Door /></div>;
  if (!l?.card) return <div className="stack">{head}{error || l ? <Banner kind="bad">{error ?? 'The explorer does not know this inscription.'}</Banner> : <div className="empty"><Spinner size={22} /></div>}</div>;

  const yours = !!own || !!(mine && Object.values(mine).includes(l.coin.address));
  const extra = l.onCoin.filter((c) => c.id !== l.card!.id);
  return (
    <div className="stack">
      {head}
      <InscriptionViewer card={l.card} />
      <div className="row between" style={{ alignItems: 'baseline' }}>
        <span className="num" style={{ fontSize: 'var(--t-2xl)' }}>{formatCoin(l.price)} <span className="ticker muted" style={{ fontSize: 'var(--t-lg)' }}>BSTY</span></span>
        <span className="small faint">{l.createdAt ? `listed ${timeAgo(l.createdAt)}` : ''}</span>
      </div>
      {yours ? (
        <Banner>This is your own offer. <button className="linkbtn" onClick={() => go('/market')}>See your offers</button></Banner>
      ) : l.problem ? (
        <Banner kind="bad"><b>Not for sale any more, or not safe to buy.</b> {l.problem}</Banner>
      ) : (
        <button className="btn primary block" onClick={() => setBuying(true)}>Buy</button>
      )}

      {extra.length > 0 && (
        <section className="card stack tight">
          <h2 className="h2">Also on the same coin</h2>
          <p className="small muted">You get {extra.length === 1 ? 'this one' : 'these'} too, for the same price.</p>
          {extra.map((c) => <InscriptionLine key={c.id} card={c} />)}
        </section>
      )}

      <section className="card">
        <h2 className="h2 row tight" style={{ marginBottom: 12 }}><ShieldCheck size={19} className={l.problem ? 'faint' : 'ok'} /> Checked on this device</h2>
        <ul className="checks">
          <Checked ok={!l.problem} text="The owner of the inscription signed this offer" />
          <Checked ok={!l.problem} text="The price and the seller's address are the ones they signed" />
          <Checked ok={l.onCoin.some((c) => c.id === l.card!.id)} text="The inscription is on the coin for sale, says Ordpool" note="This is the one thing the wallet cannot check by itself." />
          <Checked ok text="The seller is paid in the same transaction that brings you the inscription. Both happen, or neither." />
        </ul>
      </section>

      <section className="card">
        <h2 className="h2" style={{ marginBottom: 12 }}>Details</h2>
        <dl className="kv">
          <dt>Number</dt><dd>#{l.card.number?.toLocaleString('en-US') ?? 'new'}</dd>
          <dt>Type</dt><dd>{KIND_LABEL[l.card.kind]}</dd>
          <dt>Comes with</dt><dd>{inUnits(l.coin.value, 'bsty')}</dd>
          <dt>Seller</dt><dd className="mono">{shortAddr(l.coin.address)}</dd>
          <dt>Paid to</dt><dd>{l.payout === l.coin.address ? 'the same address' : <span className="mono">{shortAddr(l.payout)}</span>}</dd>
          <dt>Id</dt><dd><button className="linkbtn mono" onClick={() => void copyText(l.card!.id, 'Inscription id copied')}>{shortId(l.card.id)}</button></dd>
        </dl>
        {!demo && <a className="btn sm" style={{ marginTop: 12 }} href={marketFor().pageUrl(l.id)} target="_blank" rel="noreferrer noopener"><ExternalLink size={15} /> See it on Ordpool</a>}
      </section>
      {buying && <BuySheet l={l} onClose={(done) => (setBuying(false), done && go('/ordinals'))} />}
    </div>
  );
}

function Checked({ ok, text, note }: { ok: boolean; text: string; note?: string }) {
  return (
    <li>
      {ok ? <Check size={17} className="ok" /> : <X size={17} style={{ color: 'var(--bad)' }} />}
      <span>{text}{note && <span className="small faint" style={{ display: 'block' }}>{note}</span>}</span>
    </li>
  );
}

/* ---------------- buying ---------------- */

function BuySheet({ l, onClose }: { l: CheckedListing; onClose: (done?: boolean) => void }) {
  const account = useAccount();
  const mine = useAddresses('bsty');
  const data = useChain('bsty');
  const totals = useTotals('bsty');
  const [fee, setFee] = useState<Settings['feePreset']>('normal');
  const [receive, setReceive] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [split, setSplit] = useState<TxPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cold = useStore((s) => s.settings.cold.bsty);
  const rate = rateOf(data.fees, fee, 'bsty');
  // Follows the balance, so it moves on by itself once the small coins are in a block.
  const ready = useMemo(() => canPay(l.price, rate), [l.price, rate, data.utxos]);
  const purses = useMemo(() => payingAddresses(data.utxos).filter((a) => a.coins.length >= 3), [data.utxos]);
  const payFrom = from ?? (ready.ok ? ready.address : '');
  const to = receive ?? mine?.tr ?? '';

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (plan) {
    return (
      <TxPreview plan={plan} title="Review purchase" onSend={() => buy(plan, l)} onClose={(sent) => (sent ? onClose(true) : setPlan(null))}>
        <div style={{ marginBottom: 'var(--s-4)' }}><InscriptionLine card={l.card!} right={<span className="chip okc">You get</span>} /></div>
      </TxPreview>
    );
  }
  if (split) return <TxPreview plan={split} title="Make small coins" onSend={() => sendPlan(split, { label: 'Made small coins for the market' })} onClose={() => setSplit(null)} />;

  return (
    <Sheet title="Buy" onClose={() => !busy && onClose()}>
      <div className="stack">
        <InscriptionLine card={l.card!} right={<span className="num" style={{ fontSize: 'var(--t-lg)' }}>{formatCoin(l.price)}</span>} />
        {!ready.ok ? (
          <Needs ready={ready} price={l.price} busy={busy} onMake={() => void run(async () => setSplit(await planSpareCoins()))} />
        ) : (
          <>
            <div className="paid-to">
              <div className="label">Paid from</div>
              {purses.length > 1 ? (
                <select className="select" value={payFrom} onChange={(e) => setFrom(e.target.value)} aria-label="Paid from">
                  {purses.map((p) => <option key={p.address} value={p.address}>{ADDR_TYPE_LABEL[p.coins[0].type]} {shortAddr(p.address)}: {formatCoin(p.total)} BSTY</option>)}
                </select>
              ) : (
                <>
                  <div style={{ fontWeight: 650 }}>{account?.name}</div>
                  <div className="small faint">{formatCoin(totals.spendable)} BSTY to spend</div>
                </>
              )}
            </div>
            {receive === null ? (
              <div className="row between paid-to">
                <div style={{ minWidth: 0 }}>
                  <div className="label">Inscription goes to</div>
                  <div style={{ fontWeight: 650 }}>This burner</div>
                  <div className="small faint mono clip">{shortAddr(to)}</div>
                </div>
                <span className="row tight">
                  {cold && <button className="btn sm" onClick={() => setReceive(cold)}>My cold wallet</button>}
                  <button className="btn sm" onClick={() => setReceive('')}>Change</button>
                </span>
              </div>
            ) : (
              <>
                <AddressInput chain="bsty" value={receive} onChange={setReceive} onRequest={(r) => r.chain === 'bsty' && setReceive(r.address)} label="Inscription goes to" />
                {parseAddress(receive.trim(), 'bsty') && parseAddress(receive.trim(), 'bsty')!.type !== 'tr' && <Banner kind="warn">That is not a Taproot address (gb1p…). Some wallets only show inscriptions there, and one that does not know about them may spend it by accident.</Banner>}
                <button className="linkbtn small" style={{ alignSelf: 'flex-start', marginTop: -8 }} onClick={() => setReceive(null)}>Send it to this burner instead</button>
              </>
            )}
            <FeePicker chain="bsty" value={fee} onChange={setFee} />
            {error && <Banner kind="bad">{error}</Banner>}
            <p className="goes small"><Globe size={15} /> The market sees both addresses when you review. Nothing is signed or paid yet.</p>
            <button className="btn primary block" disabled={busy || !parseAddress(to.trim(), 'bsty')} onClick={() => void run(async () => setPlan(await planPurchase(l, { payFrom, receive: to, feeRate: rate })))}>{busy && <Spinner />} Review</button>
          </>
        )}
        {!ready.ok && error && <Banner kind="bad">{error}</Banner>}
      </div>
    </Sheet>
  );
}

/** What is missing before this burner can buy, and the way to it. */
function Needs({ ready, price, busy, onMake }: { ready: Extract<ReturnType<typeof canPay>, { ok: false }>; price: number; busy: boolean; onMake: () => void }) {
  if (ready.why === 'funds') {
    return (
      <>
        <Banner kind="warn">
          <b>Not enough BSTY.</b> {formatCoin(price)} for the seller and a little for the network come to about {formatCoin(ready.need, { max: 4 })}. This burner has {formatCoin(ready.have, { max: 4 })}.
        </Banner>
        <button className="btn primary block" onClick={() => go('/fund')}>Add funds</button>
      </>
    );
  }
  if (ready.why === 'waiting') {
    return <Banner><b>Your small coins are on their way.</b> You can buy as soon as the next block is in. This page notices by itself.</Banner>;
  }
  return (
    <>
      <div>
        <h3 className="h2" style={{ fontSize: 'var(--t-md)' }}>One small step first</h3>
        <p className="muted small" style={{ marginTop: 6 }}>
          You have enough, but in too few pieces. A purchase needs three separate coins: two small ones that keep the inscription exactly in its place and come straight back to you, and one that pays.
        </p>
      </div>
      <div className="pieces" aria-hidden><i className="s" /><i className="s" /><i className="b" /></div>
      <button className="btn primary block" disabled={busy} onClick={onMake}>{busy && <Spinner />} Make small coins</button>
      <p className="small faint">You pay yourself, so only the network fee is spent. It is good for this purchase and two more.</p>
    </>
  );
}
