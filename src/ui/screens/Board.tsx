/**
 * The swap board: offers other people hung up on Ordpool, to browse and take
 * without anybody sending a link. Nothing is asked of the board before the
 * person has agreed to go there, every offer is read and checked by this
 * wallet, and taking one locks nothing.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeftRight, Check, Globe, Plus, RefreshCw, Users } from 'lucide-react';
import { boardFor } from '../../chain';
import type { BoardNet } from '../../chain/board';
import { NETS } from '../../core/assets';
import { boardProblem, browseBoard, fundsOf, openBoard, rateText, takeOffer, type BoardRow, type Funds } from '../../state/offers';
import { useStore } from '../../state/store';
import { describeItem } from '../../state/swaps';
import { LocalMode } from '../components/Privacy';
import { Banner, Empty, PageHead, Segmented, Sheet, Spinner } from '../components/ui';
import { go, useRoute } from '../router';
import { Fairness, Sides, when } from './Swap';

const PER_PAGE = 24;
type Way = 'buy' | 'sell';

/** What the coins behind an offer are worth saying about, in a word and in a sentence. */
export const FUNDS: Record<Funds | 'checking', { label: string; chip: string; text: string }> = {
  checking: { label: 'Checking', chip: '', text: 'Looking for the coins behind this offer.' },
  there: { label: 'Coins set aside', chip: 'okc', text: 'The maker has set the coins for this offer aside on the chain. They can still take them back until they lock them for you, so you lock only after that.' },
  arriving: { label: 'Being set aside', chip: 'cool', text: 'The coins for this offer are on their way to being set aside and wait for a block.' },
  none: { label: 'Open offer', chip: '', text: 'Nothing is set aside for this offer. Whether the maker has the coins shows when they lock.' },
  gone: { label: 'Coins gone', chip: 'bad', text: 'The coins behind this offer are not there any more. Somebody was faster, or the maker took them back.' },
  unknown: { label: 'Not checked', chip: '', text: 'The chain could not say just now whether the coins are there.' },
};

function useFunds(row: BoardRow): Funds | 'checking' {
  const [funds, setFunds] = useState<Funds | 'checking'>('checking');
  useEffect(() => {
    let live = true;
    void fundsOf(row.offer).then((f) => live && setFunds(f), () => live && setFunds('unknown'));
    return () => {
      live = false;
    };
  }, [row.text]);
  return funds;
}

/** The door. Says what the board gets to see, once per visit, before the first request. */
function Door() {
  const local = useStore((s) => s.settings.localOnly);
  const server = boardFor().server;
  if (local) {
    return (
      <div className="stack">
        <Banner>The board is online. You are not: local mode is on, so nothing has been asked of it.</Banner>
        <LocalMode />
      </div>
    );
  }
  return (
    <section className="card stack">
      <h2 className="h2 row tight"><Globe size={20} className="arc" /> The board is online</h2>
      <p className="muted small">
        It is a public notice board {server === 'demo' ? 'on Ordpool, in the real wallet' : <>on <span className="mono">{server.replace(/^https?:\/\//, '')}</span></>}. It sees your internet address, like any website, and which offers you take. It never holds a coin or a key.
      </p>
      <p className="muted small">Looking and taking lock nothing. Before anything of yours moves you see all of it, and hold a button.</p>
      <button className="btn primary block" onClick={openBoard}><Users size={18} /> Go to the board</button>
    </section>
  );
}

export function Board() {
  const q = useRoute().query;
  const open = useStore((s) => s.boardOpen && !s.settings.localOnly);
  const demo = useStore((s) => s.settings.demo);
  const server = useStore((s) => s.settings.endpoints.ordpool);
  const [way, setWay] = useState<Way>(q.get('way') === 'sell' ? 'sell' : 'buy');
  const [coin, setCoin] = useState<BoardNet | ''>('');
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<BoardRow | null>(null);

  const load = useCallback(
    (n: number, live: () => boolean) => {
      setBusy(true);
      setError(null);
      const other = coin || undefined;
      browseBoard({ ...(way === 'buy' ? { give: 'bsty', want: other } : { want: 'bsty', give: other }), page: n, limit: PER_PAGE })
        .then((r) => {
          if (!live()) return;
          setPage(n);
          setMore((n + 1) * PER_PAGE < r.total);
          setRows((was) => (n > 0 && was ? [...was, ...r.rows.filter((x) => !was.some((y) => y.id === x.id))] : r.rows));
        })
        .catch((e) => live() && setError(boardProblem(e)))
        .finally(() => live() && setBusy(false));
    },
    // The server is part of what is being asked, even though boardFor() reads it by itself.
    [way, coin, server, demo],
  );
  useEffect(() => {
    if (!open) return;
    let live = true;
    setRows(null);
    load(0, () => live);
    return () => {
      live = false;
    };
  }, [open, load]);

  return (
    <div className="stack">
      <PageHead title="Swap board" onBack={() => go('/swap')} right={open ? <button className="iconbtn" aria-label="Refresh" onClick={() => load(0, () => true)}>{busy ? <Spinner /> : <RefreshCw size={19} />}</button> : undefined} />
      {!open ? (
        <Door />
      ) : (
        <>
          <Segmented label="What you want" value={way} onChange={setWay} options={[['buy', 'I want BSTY'], ['sell', 'I have BSTY']]} />
          <Segmented label={way === 'buy' ? 'Pay with' : 'Get'} value={coin || 'all'} onChange={(v) => setCoin(v === 'all' ? '' : (v as BoardNet))} options={[['all', 'All'], ['ltc', 'LTC'], ['doge', 'DOGE'], ['btc', 'BTC']]} />
          {error && <Banner kind="bad">{error} <button className="linkbtn" onClick={() => load(0, () => true)}>Try again</button></Banner>}
          {!rows && !error && <div className="empty"><Spinner size={22} /></div>}
          {rows && rows.length === 0 && (
            <div className="card">
              <Empty title={`Nobody ${way === 'buy' ? 'offers' : 'wants'} BSTY${coin ? ` for ${NETS[coin].ticker}` : ''} right now`}>
                <p className="small">Put up the offer you would like to see. It stays there until somebody takes it.</p>
              </Empty>
            </div>
          )}
          {rows && rows.length > 0 && <div className="card flush list">{rows.map((r) => <Row key={r.id} row={r} onOpen={() => setPicked(r)} />)}</div>}
          {more && <button className="btn block" disabled={busy} onClick={() => load(page + 1, () => true)}>{busy && <Spinner />} Show more</button>}
          <button className="btn block" onClick={() => go(way === 'buy' ? `/swap/new?give=${coin || 'ltc'}&want=bsty` : `/swap/new?give=bsty&want=${coin || 'ltc'}`)}><Plus size={18} /> Make your own offer</button>
          {demo && <p className="tiny faint center">Made-up people, real signatures. Nothing here is on a chain.</p>}
        </>
      )}
      {picked && <TakeSheet row={picked} onClose={() => setPicked(null)} />}
    </div>
  );
}

function Row({ row, onOpen }: { row: BoardRow; onOpen: () => void }) {
  const funds = useFunds(row);
  const f = FUNDS[funds];
  return (
    <button className="item" onClick={onOpen} style={funds === 'gone' ? { opacity: 0.55 } : undefined}>
      <span className="badge"><ArrowLeftRight size={20} /></span>
      <span className="grow">
        <span style={{ fontWeight: 650 }}>Get {describeItem(row.offer.give)}</span>
        <span className="small muted" style={{ display: 'block' }}>for {describeItem(row.offer.want)}</span>
        <span className="small faint" style={{ display: 'block' }}>{rateText(row.offer)}</span>
      </span>
      <span className={`chip ${row.own ? 'cool' : f.chip}`}>{row.own ? 'Yours' : funds === 'checking' ? <Spinner size={13} /> : null}{row.own ? '' : f.label}</span>
    </button>
  );
}

function TakeSheet({ row, onClose }: { row: BoardRow; onClose: () => void }) {
  const funds = useFunds(row);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { offer } = row;
  const take = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await takeOffer(row.text, row.id);
      go(`/swap/${r.id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Sheet title="Take this offer" onClose={onClose}>
      <div className="stack">
        <Sides give={offer.want} get={offer.give} />
        <p className="small muted row tight" style={{ alignItems: 'flex-start' }}><span className={`chip ${FUNDS[funds].chip}`}>{FUNDS[funds].label}</span><span className="grow">{FUNDS[funds].text}</span></p>
        <dl className="kv">
          {rateText(offer) && (<><dt>Rate</dt><dd>{rateText(offer)}</dd></>)}
          <dt>Offer open until</dt><dd>{when(offer.expires)}</dd>
          {row.answers > 0 && (<><dt>Already answered by</dt><dd>{row.answers}. The first who holds the coins gets it.</dd></>)}
          <dt>What happens</dt><dd>The maker's wallet locks for you first. When that lock is on the chain, checked and confirmed, you review yours and hold to lock.</dd>
        </dl>
        <Fairness role="taker" terms={offer} />
        {error && <Banner kind="bad">{error}</Banner>}
        {row.own ? (
          <Banner>This is your own offer. <button className="linkbtn" onClick={() => go(`/swap/${offer.hash}`)}>Open it</button></Banner>
        ) : (
          <button className="btn primary block" disabled={busy || funds === 'gone'} onClick={() => void take()}>{busy ? <Spinner /> : <Check size={18} />} Take it</button>
        )}
        <p className="small faint">Taking it locks nothing yet. The maker gets this burner's public key and learns its addresses on the Bitcoin family of chains.</p>
      </div>
    </Sheet>
  );
}
