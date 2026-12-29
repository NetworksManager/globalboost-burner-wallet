/**
 * Showing inscription content safely. Inscriptions are untrusted: images and
 * SVG are only ever used as <img> (no scripts run there), HTML only inside a
 * sandboxed iframe without same-origin access, and text is fetched and shown
 * as plain text. The Create screen shows a draft with the same two pieces, so
 * what somebody sees there is what they will see in the gallery.
 */
import { useEffect, useRef, useState } from 'react';
import { Code, FileQuestion, FileText, Film, Music, Shapes } from 'lucide-react';
import { providerFor } from '../../chain';
import { gatedFetch, gatedUrl } from '../../chain/gate';
import type { InscriptionCard } from '../../chain/types';
import { formatCoin } from '../../core/format';
import type { InscriptionKind } from '../../core/inscriptions';
import { ownContent } from '../../state/mintbox';
import { isOnBoard, useStore } from '../../state/store';

const textCache = new Map<string, string>();

async function loadText(url: string, max: number): Promise<string> {
  const hit = textCache.get(url);
  if (hit !== undefined) return hit.slice(0, max);
  // Demo content arrives as data: URLs. Decode those here: some hosts do not let fetch() read them.
  if (url.startsWith('data:')) {
    try {
      const comma = url.indexOf(',');
      const body = url.slice(comma + 1);
      const decoded = /;base64/i.test(url.slice(0, comma)) ? atob(body) : decodeURIComponent(body);
      return decoded.slice(0, max);
    } catch {
      return '';
    }
  }
  try {
    const res = await gatedFetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error('unavailable');
    const body = (await res.text()).slice(0, 200_000);
    textCache.set(url, body);
    return body.slice(0, max);
  } catch {
    return '';
  }
}

/** Runs once the element scrolls into view. Keeps long galleries light. */
function useVisible<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    if (typeof IntersectionObserver === 'undefined') return setSeen(true);
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: '200px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** Pictures and pages come from a server too. In local mode only what is already on the device is shown. */
function useContentUrl(card: Pick<InscriptionCard, 'chain' | 'id' | 'kind'>): { url: string; away: boolean } {
  const local = useStore((s) => s.settings.localOnly);
  useStore((s) => s.mints);
  // Made here a moment ago: no server has to be asked. A page may load things by itself, so in local mode it stays shut.
  const own = card.kind === 'html' && local ? null : ownContent(card.id);
  const url = own ?? gatedUrl(providerFor(card.chain).contentUrl(card.id));
  return { url: url ?? '', away: url === null };
}

const KIND_ICON: Record<InscriptionKind, typeof FileText> = { image: Shapes, svg: Shapes, html: Code, text: FileText, json: Code, audio: Music, video: Film, model: Shapes, pdf: FileText, other: FileQuestion };
export const KIND_LABEL: Record<InscriptionKind, string> = { image: 'Image', svg: 'SVG', html: 'HTML', text: 'Text', json: 'JSON', audio: 'Audio', video: 'Video', model: '3D model', pdf: 'PDF', other: 'File' };

function Tile({ kind, away }: { kind: InscriptionKind; away?: boolean }) {
  const Icon = KIND_ICON[kind];
  return (
    <div className="media-tile">
      <div>
        <Icon size={26} style={{ margin: '0 auto 6px' }} />
        {KIND_LABEL[kind]}
        {away && <div className="tiny faint" style={{ marginTop: 4 }}>Not loaded in local mode</div>}
      </div>
    </div>
  );
}

/** Small, static preview for grids and lists. Never runs inscription code. */
export function InscriptionArt({ card }: { card: Pick<InscriptionCard, 'chain' | 'id' | 'kind'> }) {
  const privacy = useStore((s) => s.settings.privacy);
  return <ContentArt kind={card.kind} {...useContentUrl(card)} blurred={privacy} />;
}

export function ContentArt({ kind, url, away, blurred }: { kind: InscriptionKind; url: string; away?: boolean; blurred?: boolean }) {
  const [ref, seen] = useVisible<HTMLDivElement>();
  const [failed, setFailed] = useState(false);
  const [snippet, setSnippet] = useState<string | null>(null);
  const isText = kind === 'text' || kind === 'json';
  useEffect(() => setFailed(false), [url]);
  useEffect(() => {
    if (seen && isText && url) void loadText(url, 220).then(setSnippet);
  }, [seen, isText, url]);
  return (
    <div ref={ref} className={blurred ? 'blurred' : undefined} style={{ width: '100%', height: '100%' }}>
      {!seen ? null : away ? <Tile kind={kind} away /> : (kind === 'image' || kind === 'svg') && !failed ? (
        <img className="media" src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : isText && snippet ? (
        <div className="media-tile text">{snippet}</div>
      ) : (
        <Tile kind={kind} />
      )}
    </div>
  );
}

/** Full-size view on the inscription page. */
export function InscriptionViewer({ card }: { card: InscriptionCard }) {
  const privacy = useStore((s) => s.settings.privacy);
  return <ContentView chain={card.chain} kind={card.kind} title={card.title} {...useContentUrl(card)} hidden={privacy} />;
}

/** `page`: a web page given as text instead of an address, shown without its scripts. */
export function ContentView({ chain, kind, title, url, away, hidden, page }: { chain: InscriptionCard['chain']; kind: InscriptionKind; title: string | null; url: string; away?: boolean; hidden?: boolean; page?: string }) {
  const [body, setBody] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const isText = kind === 'text' || kind === 'json';
  useEffect(() => setFailed(false), [url]);
  useEffect(() => {
    setBody(null);
    if (!isText || !url) return;
    void loadText(url, 100_000).then((t) => {
      if (kind === 'json') {
        try {
          t = JSON.stringify(JSON.parse(t), null, 2);
        } catch {
          /* show as written */
        }
      }
      setBody(t || '(the content could not be loaded)');
    });
  }, [url, isText, kind]);

  let inner;
  if (hidden) inner = <div className="media-tile">Hidden in privacy mode</div>;
  else if (away) inner = <Tile kind={kind} away />;
  else if ((kind === 'image' || kind === 'svg') && !failed) inner = <img className="media" src={url} alt={title ?? 'Inscription'} onError={() => setFailed(true)} />;
  else if (kind === 'html' && page !== undefined) inner = <iframe srcDoc={page} sandbox="" title="Preview of the page" />;
  else if (kind === 'html') inner = <iframe src={url} sandbox="allow-scripts" referrerPolicy="no-referrer" loading="lazy" title="Inscription content" />;
  else if (isText) inner = <pre>{body ?? 'Loading…'}</pre>;
  else if (kind === 'audio') inner = <div className="media-tile"><audio controls src={url} style={{ width: '100%' }} /></div>;
  else if (kind === 'video') inner = <video className="media" controls loop muted playsInline src={url} />;
  else inner = <Tile kind={kind} />;
  return <div className={`viewer ${chain}`}>{inner}</div>;
}

export function ChainMark({ chain }: { chain: InscriptionCard['chain'] }) {
  return chain === 'bsty' ? <span className="roundel" title="GlobalBoost Ordinal" /> : <span className="btc-mark" title="Bitcoin Ordinal">₿</span>;
}

/** A gallery tile. GlobalBoost Ordinals get the red-to-blue frame and roundel; Bitcoin Ordinals get amber. */
export function InscriptionThumb({ card, onOpen, price, tag }: { card: InscriptionCard; onOpen: () => void; /** On the market: what it costs. */ price?: number; tag?: string }) {
  // One of ours with an open offer says so, wherever it is shown. One that was just bought is still on its way.
  const offered = useStore((s) => (price === undefined ? s.listings.find((l) => l.inscriptionId === card.id && isOnBoard(s, l)) : undefined));
  const arriving = useStore((s) => s.pending.some((p) => p.arriving?.some((a) => a.id === card.id)));
  const badge = tag ?? (offered ? (offered.buying ? 'Being bought' : 'For sale') : arriving ? 'Arriving' : null);
  const cost = price ?? offered?.price;
  return (
    <button type="button" className={`thumb ${card.chain}`} onClick={onOpen} aria-label={`${card.title ?? 'Inscription'} number ${card.number ?? 'unknown'}`}>
      <span className="corner">
        <ChainMark chain={card.chain} />
      </span>
      {badge && <span className="tag">{badge}</span>}
      <div className="art">
        <InscriptionArt card={card} />
      </div>
      <div className="meta">
        <div className="small clip" style={{ fontWeight: 650 }}>
          {card.title ?? KIND_LABEL[card.kind]}
        </div>
        <div className="tiny faint row between">
          <span>#{card.number?.toLocaleString('en-US') ?? 'pending'}</span>
          {cost !== undefined && <b className="cost">{formatCoin(cost)} BSTY</b>}
        </div>
      </div>
    </button>
  );
}
