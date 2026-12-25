/**
 * Showing inscription content safely. Inscriptions are untrusted: images and
 * SVG are only ever used as <img> (no scripts run there), HTML only inside a
 * sandboxed iframe without same-origin access, and text is fetched and shown
 * as plain text.
 */
import { useEffect, useRef, useState } from 'react';
import { Code, FileQuestion, FileText, Film, Music, Shapes } from 'lucide-react';
import { providerFor } from '../../chain';
import type { InscriptionCard } from '../../chain/types';
import type { InscriptionKind } from '../../core/inscriptions';
import { useStore } from '../../state/store';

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
      textCache.set(url, decoded);
      return decoded.slice(0, max);
    } catch {
      return '';
    }
  }
  try {
    const res = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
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

const KIND_ICON: Record<InscriptionKind, typeof FileText> = { image: Shapes, svg: Shapes, html: Code, text: FileText, json: Code, audio: Music, video: Film, model: Shapes, pdf: FileText, other: FileQuestion };
export const KIND_LABEL: Record<InscriptionKind, string> = { image: 'Image', svg: 'SVG', html: 'HTML', text: 'Text', json: 'JSON', audio: 'Audio', video: 'Video', model: '3D model', pdf: 'PDF', other: 'File' };

function Tile({ kind }: { kind: InscriptionKind }) {
  const Icon = KIND_ICON[kind];
  return (
    <div className="media-tile">
      <div>
        <Icon size={26} style={{ margin: '0 auto 6px' }} />
        {KIND_LABEL[kind]}
      </div>
    </div>
  );
}

/** Small, static preview for grids and lists. Never runs inscription code. */
export function InscriptionArt({ card }: { card: Pick<InscriptionCard, 'chain' | 'id' | 'kind'> }) {
  const privacy = useStore((s) => s.settings.privacy);
  const [ref, seen] = useVisible<HTMLDivElement>();
  const [failed, setFailed] = useState(false);
  const [snippet, setSnippet] = useState<string | null>(null);
  const url = providerFor(card.chain).contentUrl(card.id);
  const isText = card.kind === 'text' || card.kind === 'json';
  useEffect(() => {
    if (seen && isText) void loadText(url, 220).then(setSnippet);
  }, [seen, isText, url]);
  return (
    <div ref={ref} className={privacy ? 'blurred' : undefined} style={{ width: '100%', height: '100%' }}>
      {!seen ? null : (card.kind === 'image' || card.kind === 'svg') && !failed ? (
        <img className="media" src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : isText && snippet ? (
        <div className="media-tile text">{snippet}</div>
      ) : (
        <Tile kind={card.kind} />
      )}
    </div>
  );
}

/** Full-size view on the inscription page. */
export function InscriptionViewer({ card }: { card: InscriptionCard }) {
  const privacy = useStore((s) => s.settings.privacy);
  const url = providerFor(card.chain).contentUrl(card.id);
  const [body, setBody] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const isText = card.kind === 'text' || card.kind === 'json';
  useEffect(() => {
    setBody(null);
    if (!isText) return;
    void loadText(url, 100_000).then((t) => {
      if (card.kind === 'json') {
        try {
          t = JSON.stringify(JSON.parse(t), null, 2);
        } catch {
          /* show as written */
        }
      }
      setBody(t || '(the content could not be loaded)');
    });
  }, [url, isText, card.kind]);

  let inner;
  if (privacy) inner = <div className="media-tile">Hidden in privacy mode</div>;
  else if ((card.kind === 'image' || card.kind === 'svg') && !failed) inner = <img className="media" src={url} alt={card.title ?? 'Inscription'} onError={() => setFailed(true)} />;
  else if (card.kind === 'html') inner = <iframe src={url} sandbox="allow-scripts" referrerPolicy="no-referrer" loading="lazy" title="Inscription content" />;
  else if (isText) inner = <pre>{body ?? 'Loading…'}</pre>;
  else if (card.kind === 'audio') inner = <div className="media-tile"><audio controls src={url} style={{ width: '100%' }} /></div>;
  else if (card.kind === 'video') inner = <video className="media" controls loop muted playsInline src={url} />;
  else inner = <Tile kind={card.kind} />;
  return <div className={`viewer ${card.chain}`}>{inner}</div>;
}

export function ChainMark({ chain }: { chain: InscriptionCard['chain'] }) {
  return chain === 'bsty' ? <span className="roundel" title="GlobalBoost Ordinal" /> : <span className="btc-mark" title="Bitcoin Ordinal">₿</span>;
}

/** A gallery tile. GlobalBoost Ordinals get the red-to-blue frame and roundel; Bitcoin Ordinals get amber. */
export function InscriptionThumb({ card, onOpen }: { card: InscriptionCard; onOpen: () => void }) {
  return (
    <button type="button" className={`thumb ${card.chain}`} onClick={onOpen} aria-label={`${card.title ?? 'Inscription'} number ${card.number ?? 'unknown'}`}>
      <span className="corner">
        <ChainMark chain={card.chain} />
      </span>
      <div className="art">
        <InscriptionArt card={card} />
      </div>
      <div className="meta">
        <div className="small clip" style={{ fontWeight: 650 }}>
          {card.title ?? KIND_LABEL[card.kind]}
        </div>
        <div className="tiny faint">#{card.number?.toLocaleString('en-US') ?? 'pending'}</div>
      </div>
    </button>
  );
}
