/** Notes: burner-to-burner messages, encrypted with the wallet keys themselves. */
import { useEffect, useMemo, useState } from 'react';
import { Coins, Link2, MessageSquareLock, PenLine } from 'lucide-react';
import * as btc from '@scure/btc-signer';
import { formatCoin, shortAddr, timeAgo } from '../../core/format';
import { hexToBytes } from '../../core/keys';
import { CHAINS } from '../../core/networks';
import { buildNoteLink, parseScanned } from '../../core/uri';
import { openThread, receiveLinkNote, writeLinkNote } from '../../state/actions';
import { toast, useStore, type Note } from '../../state/store';
import { AddressInput } from '../components/inputs';
import { QR } from '../components/QR';
import { Banner, copyText, Empty, Field, PageHead, shareOrCopy, Sheet, Spinner } from '../components/ui';
import { useAddresses } from '../hooks';
import { go } from '../router';

/** The GlobalBoost Taproot address of a burner, from its output key. */
function peerAddress(peer: string): string {
  return btc.Address(CHAINS.bsty.net).encode({ type: 'tr', pubkey: hexToBytes(peer) });
}

export function Notes() {
  const notes = useStore((s) => s.notes);
  const activeId = useStore((s) => s.activeId);
  const [compose, setCompose] = useState(false);
  const [paste, setPaste] = useState('');
  const mine = useAddresses('bsty');

  const threads = useMemo(() => {
    const by = new Map<string, Note[]>();
    for (const n of notes) if (n.accountId === activeId) by.set(n.peer, [...(by.get(n.peer) ?? []), n]);
    return [...by.entries()].map(([peer, list]) => ({ peer, last: list.reduce((a, b) => (b.time > a.time ? b : a)), unread: list.filter((n) => !n.read).length, count: list.length })).sort((a, b) => b.last.time - a.last.time);
  }, [notes, activeId]);

  const open = async (value: string) => {
    const parsed = parseScanned(value);
    const payload = parsed.kind === 'note' ? parsed.payload : value.trim();
    const hit = await receiveLinkNote(payload);
    if (hit) {
      setPaste('');
      go(`/notes/${hit.peer}`);
    } else toast('That note was not written for any burner in this browser.', 'error');
  };

  return (
    <div className="stack">
      <div className="row between">
        <h1 className="h1">Notes</h1>
        <button className="btn primary sm" onClick={() => setCompose(true)}><PenLine size={16} /> Write</button>
      </div>
      <Banner>
        <b>Sealed between two burners.</b> A note is encrypted with your key and the other burner's address, so only the two of you can read it. Share it as a link, or attach a short one to a payment.
      </Banner>
      <div className="card flush">
        {threads.length === 0 ? (
          <Empty title="No notes yet">
            <p className="small">To get one, give someone your Taproot address:</p>
            {mine && <button className="btn sm" style={{ marginTop: 10 }} onClick={() => void copyText(mine.tr, 'Address copied')}><span className="mono">{shortAddr(mine.tr)}</span></button>}
          </Empty>
        ) : (
          <div className="list">
            {threads.map((t) => (
              <button className="item" key={t.peer} onClick={() => go(`/notes/${t.peer}`)}>
                <span className="badge"><MessageSquareLock size={19} /></span>
                <span className="grow">
                  <span className="mono" style={{ fontWeight: 650 }}>{shortAddr(peerAddress(t.peer))}</span>
                  <span className="small faint" style={{ display: 'block' }}>{t.count} note{t.count === 1 ? '' : 's'}, last {timeAgo(t.last.time)}</span>
                </span>
                {t.unread > 0 && <span className="chip bsty">{t.unread} new</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      <Field label="Got a note link?" hint="Paste it to open it with the burner it was written for.">
        <div className="row">
          <input className="input mono" placeholder="Paste a note link" value={paste} onChange={(e) => setPaste(e.target.value)} />
          <button className="btn" disabled={!paste.trim()} onClick={() => void open(paste)}>Open</button>
        </div>
      </Field>
      {compose && <Compose onClose={() => setCompose(false)} />}
    </div>
  );
}

function Compose({ onClose, to: initial = '' }: { onClose: () => void; to?: string }) {
  const [to, setTo] = useState(initial);
  const [message, setMessage] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const seal = async () => {
    setBusy(true);
    setError(null);
    try {
      setLink(await writeLinkNote(to, message));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={link ? 'Note sealed' : 'Write a note'} onClose={onClose}>
      {link ? (
        <div className="stack">
          <p className="muted">Send this link to them any way you like. Only their burner can open it, and it shows them it came from yours.</p>
          {link.length < 900 && <QR value={link} logo={false} />}
          <button className="btn primary block" onClick={() => void shareOrCopy({ title: 'A sealed note', url: link }, 'Note link copied')}><Link2 size={18} /> Share note link</button>
          <button className="btn block" onClick={onClose}>Done</button>
        </div>
      ) : (
        <div className="stack">
          <AddressInput chain="bsty" value={to} onChange={setTo} label="Their Taproot address" recents={false} />
          <Field label="Note">
            <textarea className="input" rows={4} maxLength={2000} placeholder="Only they can read this" value={message} onChange={(e) => setMessage(e.target.value)} />
          </Field>
          {error && <Banner kind="bad">{error}</Banner>}
          <button className="btn primary block" disabled={busy || !to.trim() || !message.trim()} onClick={() => void seal()}>{busy ? <Spinner /> : <MessageSquareLock size={18} />} Seal note</button>
        </div>
      )}
    </Sheet>
  );
}

export function Thread({ peer }: { peer: string }) {
  const notes = useStore((s) => s.notes);
  const activeId = useStore((s) => s.activeId);
  const [texts, setTexts] = useState<Record<string, string> | null>(null);
  const [compose, setCompose] = useState(false);
  const list = useMemo(() => notes.filter((n) => n.accountId === activeId && n.peer === peer).sort((a, b) => a.time - b.time), [notes, activeId, peer]);
  const address = useMemo(() => {
    try {
      return peerAddress(peer);
    } catch {
      return '';
    }
  }, [peer]);

  useEffect(() => {
    let live = true;
    if (activeId) void openThread(activeId, peer).then((t) => live && setTexts(t)).catch(() => live && setTexts({}));
    return () => {
      live = false;
    };
  }, [activeId, peer, list.length]);

  return (
    <div className="stack">
      <PageHead title="Notes" onBack={() => go('/notes', true)} />
      <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => void copyText(address, 'Address copied')}>
        <MessageSquareLock size={15} className="arc" /> <span className="mono">{shortAddr(address)}</span>
      </button>
      {list.length === 0 ? (
        <Empty title="No notes with this burner" />
      ) : (
        <div className="thread">
          {list.map((n) => (
            <div key={n.id} className={`bubble ${n.direction}`}>
              {texts ? texts[n.id] ?? '…' : '…'}
              <div className="tiny" style={{ opacity: 0.75, marginTop: 4 }}>
                {n.via === 'payment' ? (
                  <span className="row tight"><Coins size={12} /> with {n.amount ? formatCoin(n.amount) : ''} {n.chain ? CHAINS[n.chain].ticker : ''}, {timeAgo(n.time)}</span>
                ) : (
                  <span className="row tight">
                    {timeAgo(n.time)}
                    {n.direction === 'out' && <button className="linkbtn" style={{ color: 'inherit' }} onClick={() => void shareOrCopy({ url: buildNoteLink(n.sealed) }, 'Note link copied')}>share link again</button>}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="row wrap">
        <button className="btn primary grow" onClick={() => setCompose(true)}><PenLine size={17} /> Write back</button>
        <button className="btn" onClick={() => go(`/send?c=bsty&to=${address}`)}><Coins size={17} /> Pay with a note</button>
      </div>
      {compose && <Compose to={address} onClose={() => setCompose(false)} />}
    </div>
  );
}
