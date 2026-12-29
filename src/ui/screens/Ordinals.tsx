/**
 * Ordinals. GlobalBoost Ordinals come first and have their own gallery, search
 * (titles, traits and metadata) and history; Bitcoin Ordinals sit beside them.
 */
import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, ExternalLink, ImagePlus, Search, Send as SendIcon, Store } from 'lucide-react';
import { providerFor } from '../../chain';
import type { InscriptionCard, InscriptionDetail, InscriptionTransfer } from '../../chain/types';
import { bytesLabel, dateTime, formatCoin, inUnits, shortAddr, shortId, timeAgo } from '../../core/format';
import type { InscriptionKind } from '../../core/inscriptions';
import { hexToBytes, watchList } from '../../core/keys';
import { CHAINS, type ChainId } from '../../core/networks';
import type { TxPlan } from '../../core/tx';
import { planInscriptionSend, sendPlan } from '../../state/actions';
import { isOnBoard, isOpenOffer, useStore, type Settings } from '../../state/store';
import { AddressInput, ChainTabs, FeePicker, rateOf } from '../components/inputs';
import { ChainMark, InscriptionThumb, InscriptionViewer, KIND_LABEL } from '../components/Media';
import { MintNote, UnfinishedMints } from '../components/Mints';
import { TxPreview } from '../components/TxPreview';
import { OfferSheet, SellSheet } from '../components/SellSheet';
import { Banner, copyText, Empty, PageHead, Sheet, Spinner } from '../components/ui';
import { useAccount, useChain } from '../hooks';
import { back, go, useRoute } from '../router';

const FILTERS: [string, string, InscriptionKind[]][] = [
  ['all', 'All', []],
  ['art', 'Images', ['image', 'svg']],
  ['text', 'Text', ['text', 'json']],
  ['html', 'HTML', ['html']],
  ['media', 'Sound and video', ['audio', 'video']],
  ['other', 'Other', ['model', 'pdf', 'other']],
];

export function Ordinals() {
  const route = useRoute();
  const chain: ChainId = route.query.get('c') === 'btc' ? 'btc' : 'bsty';
  const account = useAccount();
  const data = useChain(chain);
  const demo = useStore((s) => s.settings.demo);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [remote, setRemote] = useState<InscriptionCard[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [shown, setShown] = useState(60);
  const c = CHAINS[chain];
  const offers = useStore((s) => s.listings.filter((l) => isOnBoard(s, l)).length);

  useEffect(() => {
    setQ('');
    setRemote(null);
    setFilter('all');
    setShown(60);
  }, [chain]);

  // GlobalBoost: the explorer searches titles, traits and all metadata for us.
  useEffect(() => {
    setRemote(null);
    const term = q.trim();
    if (chain !== 'bsty' || term.length < 2 || !account) return;
    let live = true;
    setSearching(true);
    const t = setTimeout(() => {
      providerFor('bsty')
        .getInscriptions(watchList(hexToBytes(account.pub), 'bsty'), term)
        .then((r) => live && setRemote(r))
        .catch(() => live && setRemote(null))
        .finally(() => live && setSearching(false));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
      setSearching(false);
    };
  }, [q, chain, account]);

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    const kinds = FILTERS.find((f) => f[0] === filter)?.[2] ?? [];
    const local = data.inscriptions.filter((i) => !term || [i.title, i.id, String(i.number ?? ''), i.contentType, KIND_LABEL[i.kind]].some((v) => v?.toLowerCase().includes(term.replace(/^#/, ''))));
    const merged = remote ? [...new Map([...remote, ...local].map((i) => [i.id, i])).values()] : local;
    return kinds.length ? merged.filter((i) => kinds.includes(i.kind)) : merged;
  }, [data.inscriptions, remote, q, filter]);

  return (
    <div className="stack">
      <div className="row between">
        <h1 className="h1 row tight"><ChainMark chain={chain} /> {c.ordinalsName}</h1>
        <span className="chip">{data.inscriptions.length}</span>
      </div>
      <ChainTabs value={chain} onChange={(v) => go(v === 'btc' ? '/ordinals?c=btc' : '/ordinals', true)} />
      {chain === 'bsty' && (
        <>
          <div className="ways">
            <button className="way lead" onClick={() => go('/mint')}>
              <span className="ico"><ImagePlus size={22} /></span>
              <span className="grow"><b>Create an inscription</b><span className="small muted">Put a picture or a few words on the chain, for good.</span></span>
              <ChevronRight size={18} className="faint" />
            </button>
            <button className="way" onClick={() => go('/market')}>
              <span className="ico ember"><Store size={22} /></span>
              <span className="grow"><b>Market</b><span className="small muted">{offers ? `${offers} of yours for sale` : 'Sell one of these, or find another. Wallet to wallet, no fee.'}</span></span>
              <ChevronRight size={18} className="faint" />
            </button>
          </div>
          <UnfinishedMints />
        </>
      )}
      <div className="input-wrap">
        <input className="input" style={{ paddingLeft: 42, paddingRight: 14 }} placeholder={chain === 'bsty' ? 'Search title, trait, number or id' : 'Search number, type or id'} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search inscriptions" />
        <span style={{ position: 'absolute', left: 14, color: 'var(--text-3)' }}>{searching ? <Spinner /> : <Search size={18} />}</span>
      </div>
      <div className="row tight wrap" role="group" aria-label="Filter by type">
        {FILTERS.map(([id, label]) => (
          <button key={id} className={`chip ${filter === id ? (chain === 'bsty' ? 'bsty' : 'btc') : ''}`} style={{ height: 32, padding: '0 12px' }} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>
      {!data.status.ordinalsOk && data.status.note && <Banner kind="warn">{data.status.note}</Banner>}

      {list.length === 0 ? (
        <div className="card">
          {data.loading && data.updatedAt === 0 ? (
            <div className="empty"><Spinner size={22} /></div>
          ) : data.inscriptions.length === 0 ? (
            <Empty title={`No ${c.ordinalsName} yet`}>
              <p className="small">{chain === 'bsty' ? "Create your first one, or have one sent to this burner's Taproot address." : "Send one to this burner's Taproot address and it appears here with its preview and details."}</p>
              <button className="btn sm" style={{ marginTop: 12 }} onClick={() => go(`/receive?c=${chain}`)}>Show my {c.name} address</button>
            </Empty>
          ) : (
            <Empty title="Nothing matches"><p className="small">Try another word or clear the filter.</p></Empty>
          )}
        </div>
      ) : (
        <>
          <div className="grid">
            {list.slice(0, shown).map((card) => (
              <InscriptionThumb key={card.id} card={card} onOpen={() => go(`/ordinals/${card.chain}/${card.id}`)} />
            ))}
          </div>
          {list.length > shown && <button className="btn block" onClick={() => setShown((n) => n + 60)}>Show more ({list.length - shown} left)</button>}
        </>
      )}
      {demo && chain === 'bsty' && <p className="tiny faint center">Demo artwork is generated for this preview.</p>}
    </div>
  );
}

/* ---------------- one inscription ---------------- */

export function InscriptionPage({ chain, id }: { chain: ChainId; id: string }) {
  const data = useChain(chain);
  const demo = useStore((s) => s.settings.demo);
  const card = data.inscriptions.find((i) => i.id === id) ?? null;
  const [detail, setDetail] = useState<InscriptionDetail | null>(null);
  const [transfers, setTransfers] = useState<InscriptionTransfer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [selling, setSelling] = useState(false);
  const [offerOpen, setOfferOpen] = useState(false);
  const local = useStore((s) => s.settings.localOnly);
  const offer = useStore((s) => s.listings.find((l) => l.inscriptionId === id && isOpenOffer(s, l)));
  const queued = useStore((s) => s.mints.some((m) => m.id === id && m.sell));
  // Until a block has it, only this device knows it. The index is asked again then.
  const fresh = useStore((s) => s.mints.some((m) => m.id === id));
  const provider = providerFor(chain);
  const c = CHAINS[chain];
  const coin = data.utxos.find((u) => u.inscriptions.some((i) => i.id === id));

  useEffect(() => {
    let live = true;
    setDetail(null);
    setTransfers(null);
    setError(null);
    provider.getInscription(id).then((d) => live && setDetail(d)).catch((e: Error) => live && setError(e.message));
    provider.getTransfers(id).then((t) => live && setTransfers(t)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id, provider, fresh]);

  const view = detail ?? card;
  if (!view) {
    return (
      <div className="stack">
        <PageHead title="Inscription" />
        {error ? <Banner kind="bad">{error}</Banner> : <div className="empty"><Spinner size={22} /></div>}
      </div>
    );
  }
  const title = view.title ?? `${c.ordinalsName.replace(/s$/, '')} #${view.number?.toLocaleString('en-US') ?? ''}`;

  return (
    <div className="stack">
      <PageHead title={title} right={<ChainMark chain={chain} />} />
      <InscriptionViewer card={view} />
      <div className="row tight wrap">
        <span className={`chip ${chain}`}>{c.ordinalsName}</span>
        <span className="chip">#{view.number?.toLocaleString('en-US') ?? 'pending'}</span>
        <span className="chip">{KIND_LABEL[view.kind]}</span>
        {detail?.collection && <span className="chip cool">{detail.collection}</span>}
        {detail?.rarity && detail.rarity !== 'common' && <span className="chip okc">{detail.rarity}</span>}
      </div>
      {detail?.description && <p className="muted">{detail.description}</p>}

      {chain === 'bsty' && <MintNote id={id} />}
      {chain === 'bsty' && offer?.state === 'active' ? (
        <button className="way lead" onClick={() => setOfferOpen(true)}>
          <span className="ico"><Store size={22} /></span>
          <span className="grow"><b>{offer.buying ? 'Being bought' : 'For sale'} at {formatCoin(offer.price)} BSTY</b><span className="small muted">{offer.buying ? 'Final with the next block' : 'Take it down or cancel it'}</span></span>
          <ChevronRight size={18} className="faint" />
        </button>
      ) : chain === 'bsty' ? (
        !queued && <button className="btn primary block" disabled={!coin} onClick={() => setSelling(true)}><Store size={18} /> Sell</button>
      ) : null}
      <div className="row wrap">
        <button className={`btn grow ${chain === 'bsty' ? '' : 'primary'}`} disabled={!coin} onClick={() => setSending(true)}><SendIcon size={18} /> Send</button>
        {!demo && !local && (
          <a className="btn" href={provider.explorerInscription(id)} target="_blank" rel="noreferrer noopener"><ExternalLink size={18} /> Explorer</a>
        )}
      </div>
      {!coin && <p className="small faint">This inscription is not in this burner right now, so it cannot be sold or sent from here.</p>}
      {coin && !coin.confirmed && <p className="small faint">It is arriving. You can sell it once the next block is in.</p>}

      {detail && detail.traits.length > 0 && (
        <section>
          <h2 className="h2" style={{ marginBottom: 10 }}>Traits</h2>
          <div className="traits">
            {detail.traits.map((t) => (
              <div className="trait" key={t.trait + t.value}>
                <div className="tiny faint">{t.trait}</div>
                <div style={{ fontWeight: 650 }}>{t.value}</div>
              </div>
            ))}
          </div>
        </section>
      )}
      {detail && (detail.categories.length > 0 || detail.tags.length > 0 || detail.places.length > 0) && (
        <div className="row tight wrap">
          {[...detail.categories, ...detail.places, ...detail.tags].map((t) => <span className="chip" key={t}>{t}</span>)}
        </div>
      )}

      <section className="card">
        <h2 className="h2" style={{ marginBottom: 12 }}>Details</h2>
        <dl className="kv">
          <dt>Number</dt>
          <dd>#{view.number?.toLocaleString('en-US') ?? 'pending'}{detail?.ordNumber !== null && detail?.ordNumber !== undefined && detail.ordNumber !== view.number ? ` (ord ${detail.ordNumber})` : ''}</dd>
          <dt>Content type</dt>
          <dd>{view.contentType ?? 'unknown'}</dd>
          <dt>Size</dt>
          <dd>{bytesLabel(view.contentLength)}</dd>
          <dt>Inscribed</dt>
          <dd>{view.genesisTime ? dateTime(view.genesisTime) : 'unconfirmed'}{view.genesisHeight ? `, block ${view.genesisHeight.toLocaleString('en-US')}` : ''}</dd>
          {detail?.genesisFee !== null && detail?.genesisFee !== undefined && (<><dt>Inscription fee</dt><dd>{inUnits(detail.genesisFee, chain)}</dd></>)}
          <dt>Travels with</dt>
          <dd>{view.outputValue !== null ? inUnits(view.outputValue, chain) : 'unknown'}</dd>
          {detail?.unitNumber && (<><dt>{chain === 'bsty' ? 'Boost number' : 'Sat number'}</dt><dd className="mono">{detail.unitNumber}</dd></>)}
          {detail?.metaprotocol && (<><dt>Metaprotocol</dt><dd>{detail.metaprotocol}</dd></>)}
          {detail && detail.charms.length > 0 && (<><dt>Charms</dt><dd>{detail.charms.join(', ')}</dd></>)}
          {detail && detail.parents.length > 0 && (<><dt>Parent</dt><dd className="mono">{shortId(detail.parents[0])}</dd></>)}
          {detail && detail.children.length > 0 && (<><dt>Children</dt><dd>{detail.children.length}</dd></>)}
          <dt>Held at</dt>
          <dd className="mono">{view.address ? shortAddr(view.address) : 'unknown'}</dd>
          <dt>Id</dt>
          <dd><button className="linkbtn mono" onClick={() => void copyText(id, 'Inscription id copied')}>{shortId(id)}</button></dd>
        </dl>
      </section>

      {transfers && transfers.length > 0 && (
        <section>
          <h2 className="h2" style={{ marginBottom: 10 }}>History</h2>
          <div className="card flush list">
            {[...transfers].reverse().map((t, i) => (
              <div className="item" key={t.txid + i}>
                <span className="badge">{t.kind === 'genesis' ? '✦' : '→'}</span>
                <span className="grow">
                  <span style={{ fontWeight: 650 }}>{t.kind === 'genesis' ? 'Inscribed' : 'Transferred'}</span>
                  <span className="small faint clip" style={{ display: 'block' }}>
                    {t.time ? timeAgo(t.time) : 'unconfirmed'}{t.address ? ' to ' : ''}{t.address && <span className="mono">{shortAddr(t.address, 7, 5)}</span>}
                  </span>
                </span>
                {t.height && <span className="small faint">block {t.height.toLocaleString('en-US')}</span>}
              </div>
            ))}
          </div>
        </section>
      )}
      {chain === 'btc' && transfers === null && detail && <p className="small faint">Transfer history for Bitcoin Ordinals is on the explorer page.</p>}

      {selling && <SellSheet card={view} onClose={() => setSelling(false)} />}
      {offerOpen && offer && <OfferSheet listing={offer} onClose={() => setOfferOpen(false)} />}
      {/* Stays mounted after sending: the coin leaves the burner the moment the transfer is broadcast. */}
      {sending && <SendInscription chain={chain} card={view} onClose={(sent) => (setSending(false), sent && back('/ordinals'))} />}
    </div>
  );
}

/** One-tap send: an address, a fee, then the same full preview as any payment. */
function SendInscription({ chain, card, onClose }: { chain: ChainId; card: InscriptionCard; onClose: (sent?: boolean) => void }) {
  const [to, setTo] = useState('');
  // Moving an inscription is rarely urgent, so the cheapest rate is preselected.
  const [fee, setFee] = useState<Settings['feePreset']>('slow');
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = useChain(chain);
  const cold = useStore((s) => s.settings.cold[chain]);
  const offered = useStore((s) => s.listings.some((l) => l.inscriptionId === card.id && isOpenOffer(s, l)));

  const review = async () => {
    setBusy(true);
    setError(null);
    try {
      setPlan(await planInscriptionSend(chain, card.id, to, rateOf(data.fees, fee, chain)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (plan) return <TxPreview plan={plan} title="Review inscription transfer" onSend={() => sendPlan(plan, { label: card.title ? `Sent ${card.title}` : undefined })} onClose={(sent) => (sent ? onClose(true) : setPlan(null))} />;
  return (
    <Sheet title={`Send ${card.title ?? 'inscription'}`} onClose={() => onClose()}>
      <div className="stack">
        <AddressInput chain={chain} value={to} onChange={setTo} onRequest={(r) => r.chain === chain && setTo(r.address)} label="Recipient" />
        {cold && !to && <button className="btn sm" onClick={() => setTo(cold)}>Use my cold wallet</button>}
        <FeePicker chain={chain} value={fee} onChange={setFee} />
        {offered && <Banner>You have an open offer for this. Sending it cancels the offer.</Banner>}
        <p className="small faint">The inscription moves with the {card.outputValue ? formatCoin(card.outputValue) : ''} {CHAINS[chain].ticker} it sits on. Other coins pay the fee.</p>
        {error && <Banner kind="bad">{error}</Banner>}
        <button className="btn primary block" disabled={!to.trim() || busy} onClick={() => void review()}>{busy ? <Spinner /> : null} Review</button>
      </div>
    </Sheet>
  );
}
