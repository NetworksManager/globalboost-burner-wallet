/**
 * Selling an inscription, in three short steps: what, how much, and one hold.
 * Everything up to the hold happens on this device. The hold signs the offer
 * that is on screen and puts it on the market.
 *
 * Something created here a moment ago can be priced right away. The market only
 * takes what is in a block, so the hold agrees to the offer, and the wallet
 * signs and lists it by itself when the block is there (see state/mint.ts).
 */
import { useMemo, useState } from 'react';
import { ArrowDown, ArrowRight, Check, Clock, ExternalLink, Globe, Store, TriangleAlert } from 'lucide-react';
import { marketFor } from '../../chain';
import type { InscriptionCard } from '../../chain/types';
import { formatCoin, inUnits, parseCoin, shortAddr, shortId } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { whyNotSellable, type OfferDraft } from '../../core/market/offer';
import type { TxPlan } from '../../core/tx';
import { sendPlan } from '../../state/actions';
import { checkUnsure, CheaperOffer, hideListing, listOffer, openOffers, planCancel, planOffer } from '../../state/market';
import { sellWhenReady } from '../../state/mint';
import { toast, useStore, type OwnListing } from '../../state/store';
import { haptic } from '../haptics';
import { useAddresses, useChain, useHeat } from '../hooks';
import { AddressInput } from './inputs';
import { InscriptionArt, KIND_LABEL } from './Media';
import { LocalMode } from './Privacy';
import { TxPreview } from './TxPreview';
import { Banner, CopyRow, HoldButton, Sheet, Spinner, Steps } from './ui';

/** An inscription in one line: picture, name, number. */
export function InscriptionLine({ card, right }: { card: Pick<InscriptionCard, 'chain' | 'id' | 'kind' | 'title' | 'number'>; right?: React.ReactNode }) {
  return (
    <div className="insline">
      <span className="pic"><InscriptionArt card={card} /></span>
      <span className="grow" style={{ minWidth: 0 }}>
        <span className="clip" style={{ display: 'block', fontWeight: 700 }}>{card.title ?? `GlobalBoost Ordinal`}</span>
        <span className="small faint clip" style={{ display: 'block' }}>#{card.number?.toLocaleString('en-US') ?? 'new'} · {KIND_LABEL[card.kind]}</span>
      </span>
      {right}
    </div>
  );
}

export function SellSheet({ card, onClose }: { card: InscriptionCard; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [text, setText] = useState('');
  const [payout, setPayout] = useState<string | null>(null);
  const [draft, setDraft] = useState<OfferDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cheaper, setCheaper] = useState<OwnListing | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<OwnListing | null>(null);
  const [moving, setMoving] = useState<TxPlan | null>(null);
  const [queued, setQueued] = useState(false);
  const data = useChain('bsty');
  const mine = useAddresses('bsty');
  const cold = useStore((s) => s.settings.cold.bsty);
  const local = useStore((s) => s.settings.localOnly);
  const demo = useStore((s) => s.settings.demo);
  const heat = useHeat();
  const coin = data.utxos.find((u) => u.inscriptions.some((i) => i.id === card.id));
  // Made here, and only waiting for its block: everything can be agreed to now.
  const fresh = useStore((s) => s.mints.some((m) => m.id === card.id && m.stage === 'sent' && m.accountId === s.activeId));
  const later = fresh && !!coin && !coin.confirmed && coin.type === 'tr';
  const why = later ? null : whyNotSellable(coin);
  const others = useMemo(() => (coin?.inscriptions ?? []).filter((i) => i.id !== card.id).map((i) => data.inscriptions.find((c) => c.id === i.id) ?? { chain: 'bsty' as const, id: i.id, kind: 'other' as const, title: null, number: i.number ?? null }), [coin, card.id, data.inscriptions]);
  const price = parseCoin(text);
  const to = payout ?? mine?.tr ?? '';

  const review = () => {
    setError(null);
    setCheaper(null);
    try {
      setDraft(planOffer(card.id, price ?? 0, to, later));
      setStep(2);
    } catch (e) {
      if (e instanceof CheaperOffer) setCheaper(e.earlier);
      else setError((e as Error).message);
      haptic('error');
    }
  };
  const list = async () => {
    if (!draft) return;
    if (later) {
      sellWhenReady(card.id, draft);
      haptic('success');
      return setQueued(true);
    }
    setBusy(true);
    setError(null);
    try {
      setDone(await listOffer(draft, card));
      haptic('success');
    } catch (e) {
      setError((e as Error).message);
      haptic('error');
    } finally {
      setBusy(false);
    }
  };
  const move = async () => {
    setBusy(true);
    try {
      setMoving(await planCancel(card.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (moving) return <TxPreview plan={moving} title="Move it to a new coin" onSend={() => sendPlan(moving, { label: `Moved ${card.title ?? 'an inscription'}` })} onClose={(sent) => (setMoving(null), sent && onClose())} />;
  if (queued && draft) return <Queued draft={draft} card={card} onClose={onClose} />;
  if (done) return <Listed listing={done} card={card} onClose={onClose} />;

  return (
    <Sheet title="Sell" onClose={() => !busy && onClose()}>
      <Steps at={step} names={['What', 'Price', 'Review']} />
      {step === 0 && (
        <div className="stack">
          <div className="showpiece"><InscriptionArt card={card} /></div>
          <div className="center">
            <div className="h2">{card.title ?? 'GlobalBoost Ordinal'}</div>
            <div className="small faint">#{card.number?.toLocaleString('en-US') ?? 'new'} · {KIND_LABEL[card.kind]}</div>
          </div>
          {others.length > 0 && (
            <Banner kind="warn">
              <b>{others.length === 1 ? 'Another inscription sits' : `${others.length} other inscriptions sit`} on the same coin.</b> They are sold together.
              <div className="stack tight" style={{ marginTop: 8 }}>{others.map((o) => <InscriptionLine key={o.id} card={o} />)}</div>
            </Banner>
          )}
          <dl className="kv">
            <dt>Where it is</dt>
            <dd>{coin ? <><span className="mono">{shortId(coin.txid)}:{coin.vout}</span>, in this burner</> : 'not in this burner'}</dd>
            <dt>Goes with it</dt>
            <dd>{coin ? `the ${inUnits(coin.value, 'bsty')} it sits on` : ''}</dd>
            <dt>Id</dt>
            <dd className="mono">{shortId(card.id)}</dd>
          </dl>
          {why && <Banner kind="warn">{why}</Banner>}
          {error && <Banner kind="bad">{error}</Banner>}
          {coin && why && coin.type !== 'tr' && coin.confirmed ? (
            <button className="btn primary block" disabled={busy} onClick={() => void move()}>{busy && <Spinner />} Move it to my Taproot address</button>
          ) : (
            <button className="btn primary block" disabled={!!why} onClick={() => setStep(1)}>Set a price <ArrowRight size={17} /></button>
          )}
        </div>
      )}

      {step === 1 && (
        <div className="stack">
          <InscriptionLine card={card} />
          <div className="amount">
            <input inputMode="decimal" autoFocus placeholder="0" value={text} onChange={(e) => (setText(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.')), setCheaper(null), setError(null))} onKeyDown={(e) => e.key === 'Enter' && price && review()} aria-label="Price in BSTY" />
            <span className="h2 muted">BSTY</span>
          </div>
          <p className="small muted" style={{ marginTop: -8 }}>{price ? `${inUnits(price, 'bsty')}. You get all of it: the market takes nothing, and the buyer pays the network fee.` : text ? 'Enter a number with up to 8 decimals.' : 'You get all of it. The market takes nothing, and the buyer pays the network fee.'}</p>

          {payout === null ? (
            <div className="row between paid-to">
              <div style={{ minWidth: 0 }}>
                <div className="label">Paid to</div>
                <div style={{ fontWeight: 650 }}>This burner</div>
                <div className="small faint mono clip">{shortAddr(to)}</div>
              </div>
              <span className="row tight">
                {cold && <button className="btn sm" onClick={() => setPayout(cold)}>My cold wallet</button>}
                <button className="btn sm" onClick={() => setPayout('')}>Change</button>
              </span>
            </div>
          ) : (
            <>
              <AddressInput chain="bsty" value={payout} onChange={setPayout} onRequest={(r) => r.chain === 'bsty' && setPayout(r.address)} label="Paid to" />
              <button className="linkbtn small" style={{ alignSelf: 'flex-start', marginTop: -8 }} onClick={() => setPayout(null)}>Pay this burner instead</button>
            </>
          )}
          {cheaper && (
            <Banner kind="warn">
              <b>There is an older offer at {formatCoin(cheaper.price)} BSTY.</b> You signed it, so anybody who kept a copy can still buy at that price. To ask for more, move the inscription first: that makes the old offer worthless.
              <button className="btn sm" style={{ marginTop: 10 }} disabled={busy} onClick={() => void move()}>{busy && <Spinner />} Move it to a new coin</button>
            </Banner>
          )}
          {error && <Banner kind="bad">{error}</Banner>}
          <div className="row">
            <button className="btn" onClick={() => setStep(0)}>Back</button>
            <button className="btn primary grow" disabled={!price || !parseAddress(to.trim(), 'bsty')} onClick={review}>Review <ArrowRight size={17} /></button>
          </div>
        </div>
      )}

      {step === 2 && draft && (
        <>
          <div className="summary">
            <div className="small muted">You sell {card.title ?? 'this inscription'} for</div>
            <div className="num" style={{ marginTop: 6 }}>{formatCoin(draft.price)} BSTY</div>
          </div>
          <div className="flow" aria-label="The offer you sign">
            <div className="io out-other">
              <span className="chip bsty">You give</span>
              <span className="mono faint clip">{shortId(draft.coin.txid)}:{draft.coin.vout}</span>
              <span className="v">{formatCoin(draft.coin.value)}</span>
            </div>
            <div className="arrow"><ArrowDown size={16} /></div>
            <div className="io out-mine">
              <span className="chip cool">{draft.payoutMine ? 'You get' : 'Paid to'}</span>
              <span className="mono clip">{shortAddr(draft.payout)}</span>
              <span className="v">{formatCoin(draft.price)}</span>
            </div>
          </div>
          <p className="small muted" style={{ margin: 'var(--s-3) 2px' }}>That is the whole offer. Anybody can complete it, and only by paying exactly this, exactly there. The coin stays in your burner until somebody does.</p>
          {draft.warnings.map((w) => <div className="banner warn" key={w} style={{ marginBottom: 8 }}><TriangleAlert size={18} /><div>{w}</div></div>)}
          <Banner>
            <b>Good to know.</b> {later ? 'It was made a moment ago, and the market takes it once the next block has it. The wallet then signs this offer and lists it by itself, while it is open. Until then you can stop it.' : 'Taking it down later hides the offer. Only moving the inscription cancels it for good.'}
          </Banner>
          {(heat.level === 'hot' || heat.level === 'blazing') && <div style={{ marginTop: 8 }}><Banner kind="warn"><b>This burner is hot.</b> The offer shows its address to everybody, and with it everything it did. For a quieter sale, send the inscription to a fresh burner and sell it from there.</Banner></div>}
          <details className="more small">
            <summary>Technical details</summary>
            <dl className="kv">
              <dt>In</dt><dd className="mono">{draft.coin.txid}:{draft.coin.vout}</dd>
              <dt>Out</dt><dd className="mono">{draft.payout}</dd>
              <dt>Signature</dt><dd className="mono">SINGLE|ANYONECANPAY</dd>
              <dt>Goes to</dt><dd className="mono">{marketFor().server}</dd>
            </dl>
          </details>
          {error && <div style={{ marginTop: 8 }}><Banner kind="bad">Not listed. {error}</Banner></div>}
          <div className="sheet-foot">
            {local ? (
              <LocalMode compact />
            ) : (
              <>
                <p className="goes small">{later ? <Clock size={15} /> : <Globe size={15} />} {later ? 'Goes online with the next block. Your address, the price and the inscription become public then.' : demo ? 'Would go online now. This is a demo, so it does not.' : 'This goes online. Your address, the price and the inscription become public.'}</p>
                <div className="row">
                  <button className="btn" disabled={busy} onClick={() => setStep(1)}>Back</button>
                  <div className="grow">
                    {busy ? <button className="btn primary block" disabled><Spinner /> Listing</button> : <HoldButton onConfirm={() => void list()}><Store size={17} /> {later ? 'Hold to list it' : 'Hold to sign and list'}</HoldButton>}
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </Sheet>
  );
}

function Queued({ draft, card, onClose }: { draft: OfferDraft; card: InscriptionCard; onClose: () => void }) {
  return (
    <Sheet title="Ready for the market" onClose={onClose}>
      <div className="stack">
        <div className="center">
          <div className="tick-in" style={{ width: 64, height: 64, margin: '0 auto 12px', borderRadius: '50%', background: 'var(--ok-soft)', color: 'var(--ok)', display: 'grid', placeItems: 'center' }}><Clock size={32} strokeWidth={2.4} /></div>
          <div className="h2">{card.title ?? 'Your inscription'} is next in line</div>
          <p className="muted small" style={{ marginTop: 4 }}>It goes on the market for {formatCoin(draft.price)} BSTY by itself, as soon as the next block has it. Keep the wallet open, or come back later and it happens then.</p>
        </div>
        {draft.payoutMine && <Banner kind="warn"><b>Do not burn this burner before it is sold.</b> The money comes here.</Banner>}
        <button className="btn primary block" onClick={onClose}>Done</button>
      </div>
    </Sheet>
  );
}

function Listed({ listing, card, onClose }: { listing: OwnListing; card: InscriptionCard; onClose: () => void }) {
  const demo = useStore((s) => s.settings.demo);
  return (
    <Sheet title="For sale" onClose={onClose}>
      <div className="stack">
        <div className="center">
          <div className="tick-in" style={{ width: 64, height: 64, margin: '0 auto 12px', borderRadius: '50%', background: 'var(--ok-soft)', color: 'var(--ok)', display: 'grid', placeItems: 'center' }}><Check size={34} strokeWidth={2.6} /></div>
          <div className="h2">{card.title ?? 'Your inscription'} is on the market</div>
          <p className="muted small" style={{ marginTop: 4 }}>{formatCoin(listing.price)} BSTY arrive{listing.payoutMine ? ' here' : ''} by themselves when somebody buys it. You can close the wallet.</p>
        </div>
        {listing.token && <div>
          <div className="label" style={{ marginBottom: 6 }}>Manage code</div>
          <CopyRow value={listing.token} label="Manage code" />
          <p className="small faint" style={{ marginTop: 6 }}>This wallet remembers it. Keep a copy if you want to take the listing down from somewhere else. It cannot do anything more than that.</p>
        </div>}
        {listing.payoutMine && <Banner kind="warn"><b>Do not burn this burner while the offer is open.</b> The money comes here.</Banner>}
        <div className="row wrap">
          {!demo && <a className="btn grow" href={marketFor().pageUrl(listing.id)} target="_blank" rel="noreferrer noopener"><ExternalLink size={17} /> See it on Ordpool</a>}
          <button className="btn primary grow" onClick={onClose}>Done</button>
        </div>
      </div>
    </Sheet>
  );
}

/** What an owner can do about an open offer: take it down, or cancel it for good. */
export function OfferSheet({ listing, onClose }: { listing: OwnListing; onClose: () => void }) {
  const [busy, setBusy] = useState<'hide' | 'move' | 'ask' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const card = useChain('bsty').inscriptions.find((i) => i.id === listing.inscriptionId);
  const demo = useStore((s) => s.settings.demo);
  const local = useStore((s) => s.settings.localOnly);
  const run = async (what: 'hide' | 'move' | 'ask', job: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  if (plan) return <TxPreview plan={plan} title="Cancel for good" onSend={() => sendPlan(plan, { label: `Cancelled the offer for ${listing.title}` })} onClose={(sent) => (setPlan(null), sent && onClose())} />;
  return (
    <Sheet title="Your offer" onClose={onClose}>
      <div className="stack">
        {card && <InscriptionLine card={card} right={<span className={`chip ${listing.state === 'active' ? 'okc' : ''}`}>{listing.buying ? 'Being bought' : listing.unsure ? 'Not sure' : listing.state === 'active' ? 'For sale' : 'Taken down'}</span>} />}
        <div className="summary" style={{ padding: 0 }}>
          <div className="num">{formatCoin(listing.price)} BSTY</div>
          <div className="small muted" style={{ marginTop: 6 }}>paid to {listing.payoutMine ? 'this burner' : <span className="mono">{shortAddr(listing.payout)}</span>}</div>
        </div>
        {listing.buying ? (
          <Banner>Somebody is buying it. The sale is final with the next block.</Banner>
        ) : (
          <>
            {listing.unsure && (
              <>
                <Banner kind="warn">The connection broke while this was being listed. It may be on the market, or it may never have arrived.</Banner>
                <button className="btn primary block" disabled={!!busy || local} onClick={() => void run('ask', async () => (await checkUnsure(listing), onClose()))}>{busy === 'ask' && <Spinner />} Ask the market</button>
              </>
            )}
            {listing.state === 'active' && listing.token && (
              <button className="btn block" disabled={!!busy || local} onClick={() => void run('hide', async () => (await hideListing(listing), toast('Off the market', 'success')))}>{busy === 'hide' && <Spinner />} Take it down</button>
            )}
            <button className="btn block" disabled={!!busy} onClick={() => void run('move', async () => setPlan(await planCancel(listing.inscriptionId)))}>{busy === 'move' && <Spinner />} Cancel for good</button>
            <p className="small muted">
              {listing.unsure ? '' : listing.state === 'hidden' ? 'It is hidden, but somebody who kept a copy can still buy at this price. ' : listing.token ? 'Taking it down hides it on the market, at no cost. Somebody who kept a copy could still buy at this price. ' : 'The manage code for this one got lost on the way, so it cannot be taken down, only cancelled. '}Cancelling moves the inscription to a new coin of yours for a small network fee, and then nobody can.
            </p>
          </>
        )}
        {error && <Banner kind="bad">{error}</Banner>}
        {!listing.unsure && <details className="more small">
          <summary>{listing.token ? 'Manage code and link' : 'Link'}</summary>
          <div className="stack tight" style={{ marginTop: 8 }}>
            {listing.token && <CopyRow value={listing.token} label="Manage code" />}
            {!demo && !local && <a className="btn sm" href={`${listing.server}/market/listing/${listing.id}`} target="_blank" rel="noreferrer noopener"><ExternalLink size={15} /> See it on Ordpool</a>}
          </div>
        </details>}
      </div>
    </Sheet>
  );
}

/** Rows of this burner's open offers. */
export function OwnOffers() {
  useStore((s) => s.listings);
  useStore((s) => s.activeId);
  const cards = useChain('bsty').inscriptions;
  const [open, setOpen] = useState<OwnListing | null>(null);
  const offers = openOffers();
  if (!offers.length) return null;
  const shown = open && offers.find((l) => l.id === open.id && l.server === open.server);
  return (
    <section>
      <h2 className="h2" style={{ marginBottom: 10 }}>Your offers</h2>
      <div className="card flush list">
        {offers.map((l) => {
          const card = cards.find((c) => c.id === l.inscriptionId);
          return (
            <button className="item" key={`${l.server}#${l.id}`} onClick={() => setOpen(l)}>
              <span className="badge">{card ? <InscriptionArt card={card} /> : <Store size={19} />}</span>
              <span className="grow" style={{ minWidth: 0 }}>
                <span className="clip" style={{ display: 'block', fontWeight: 650 }}>{l.title}</span>
                <span className="small faint">{l.buying ? 'Being bought, waiting for a block' : l.unsure ? 'May or may not be listed. Tap to find out' : l.state === 'active' ? 'For sale' : 'Taken down, still valid until it moves'}</span>
              </span>
              <span className="amt">{formatCoin(l.price)}</span>
            </button>
          );
        })}
      </div>
      {shown && <OfferSheet listing={shown} onClose={() => setOpen(null)} />}
    </section>
  );
}
