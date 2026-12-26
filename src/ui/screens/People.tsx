/**
 * People: one line of time per person. Words and value sit in the same
 * conversation, whichever way they travelled: across the room, through a relay,
 * as a link, or on the chain.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Check, CheckCheck, Coins, Gift, HandCoins, Hourglass, Link2, MessageSquareLock, PenLine, Radio, ReceiptText, Smartphone, TriangleAlert } from 'lucide-react';
import { durationLabel, formatCoin, parseCoin, shortAddr, timeAgo, withTicker } from '../../core/format';
import { CHAINS } from '../../core/networks';
import { sessionRemaining } from '../../core/sessions';
import type { TxPlan } from '../../core/tx';
import { buildNoteLink, parseScanned } from '../../core/uri';
import { openThread, receiveLinkNote, sendPlan, writeLinkNote } from '../../state/actions';
import { addressOf, ask, closeTab, decline, openTab, planGift, say, tabWith } from '../../state/energy';
import { MAX_CHAT_BYTES, nameOf, sendChat } from '../../state/nearby';
import { toast, useStore, type Exchange, type Note } from '../../state/store';
import { AddressInput } from '../components/inputs';
import { Coin } from '../components/Coin';
import { AskFor, GiveSheet } from '../components/GiveSheet';
import { QR } from '../components/QR';
import { TxPreview } from '../components/TxPreview';
import { Amount, Banner, copyText, Empty, Field, PageHead, Segmented, shareOrCopy, Sheet, Spinner } from '../components/ui';
import { haptic } from '../haptics';
import { useAddresses, useTotals } from '../hooks';
import { go } from '../router';
import { usePeople } from './Nearby';

const hueOf = (key: string) => parseInt(key.slice(0, 4), 16) % 360;

/* ---------------- everyone ---------------- */

export function People() {
  const notes = useStore((s) => s.notes);
  const exchanges = useStore((s) => s.exchanges);
  const activeId = useStore((s) => s.activeId);
  const here = usePeople();
  const [compose, setCompose] = useState(false);
  const [paste, setPaste] = useState('');
  const mine = useAddresses('bsty');

  const threads = useMemo(() => {
    interface Thread {
      peer: string;
      time: number;
      unread: number;
      last: string;
    }
    const by = new Map<string, Thread>();
    const add = (peer: string, time: number, unread: boolean, last: string) => {
      const t = by.get(peer);
      if (!t) by.set(peer, { peer, time, unread: unread ? 1 : 0, last });
      else {
        if (time > t.time) (t.time = time), (t.last = last);
        if (unread) t.unread++;
      }
    };
    for (const n of notes) if (n.accountId === activeId) add(n.peer, n.time, !n.read, n.direction === 'in' ? 'Sent you a note' : 'You wrote');
    for (const x of exchanges) if (x.accountId === activeId) add(x.peer, x.time, x.direction === 'in' && (!x.read || x.state === 'open'), x.kind === 'give' ? (x.direction === 'in' ? 'Gave you something' : 'You gave') : x.direction === 'in' ? 'Asked you' : 'You asked');
    return [...by.values()].sort((a, b) => b.time - a.time);
  }, [notes, exchanges, activeId]);
  const newFaces = here.filter((p) => p.key && !threads.some((t) => t.peer === p.key));

  const open = async (value: string) => {
    const parsed = parseScanned(value);
    const hit = await receiveLinkNote(parsed.kind === 'note' ? parsed.payload : value.trim());
    if (hit) {
      setPaste('');
      go(`/notes/${hit.peer}`);
    } else toast('That note was not written for any burner in this browser.', 'error');
  };

  return (
    <div className="stack">
      <div className="row between">
        <h1 className="h1">People</h1>
        <button className="btn sm" onClick={() => setCompose(true)}><PenLine size={16} /> Write</button>
      </div>
      {newFaces.length > 0 && (
        <div className="strip" style={{ gap: 14 }}>
          {newFaces.map((p) => (
            <button key={p.id} className="stack tight" style={{ alignItems: 'center', width: 76, flex: 'none' }} onClick={() => go(`/notes/${p.key}`)}>
              <Coin name={p.name} hue={p.hue} size={54} />
              <span className="tiny clip" style={{ maxWidth: 76 }}>{p.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className="card flush">
        {threads.length === 0 ? (
          <Empty title="Nobody yet">
            <p className="small">People you give to, ask or write to show up here. Start with who is around, or hand out your address:</p>
            <div className="row tight" style={{ justifyContent: 'center', marginTop: 12 }}>
              <button className="btn sm primary" onClick={() => go('/nearby')}><Radio size={16} /> Nearby</button>
              {mine && <button className="btn sm" onClick={() => void copyText(mine.tr, 'Address copied')}><span className="mono">{shortAddr(mine.tr)}</span></button>}
            </div>
          </Empty>
        ) : (
          <div className="list">
            {threads.map((t) => {
              const p = here.find((x) => x.key === t.peer);
              return (
                <button className="item" key={t.peer} onClick={() => go(`/notes/${t.peer}`)}>
                  <Coin name={nameOf(t.peer)} hue={p?.hue ?? hueOf(t.peer)} size={42} />
                  <span className="grow">
                    <span className="clip" style={{ display: 'block', fontWeight: 650 }}>{nameOf(t.peer)}</span>
                    <span className="small faint">{t.last}, {timeAgo(t.time)}</span>
                  </span>
                  {t.unread > 0 ? <span className="chip bsty">{t.unread} new</span> : p ? <span className="chip cool">Here</span> : null}
                </button>
              );
            })}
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

/** Writing to an address, for someone who is not around. */
function Compose({ onClose }: { onClose: () => void }) {
  const [to, setTo] = useState('');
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
    <Sheet title={link ? 'Note sealed' : 'Write to an address'} onClose={onClose}>
      {link ? (
        <SealedLink link={link} onClose={onClose} />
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

function SealedLink({ link, onClose }: { link: string; onClose: () => void }) {
  return (
    <div className="stack">
      <p className="muted">Send this link any way you like. Only their burner can open it, and it shows them it came from yours.</p>
      {link.length < 900 && <QR value={link} logo={false} />}
      <button className="btn primary block" onClick={() => void shareOrCopy({ title: 'A sealed note', url: link }, 'Note link copied')}><Link2 size={18} /> Share note link</button>
      <button className="btn block" onClick={onClose}>Done</button>
    </div>
  );
}

/* ---------------- one person ---------------- */

type Line = { at: number; id: string; note?: Note; x?: Exchange };
const VIA: Record<Note['via'], string> = { link: 'by link', payment: 'with a payment', near: 'across the room', far: 'through a relay' };

function giveState(x: Exchange): { icon: typeof Check; text: string } {
  if (x.state === 'failed') return { icon: TriangleAlert, text: 'Did not go through' };
  if (x.state === 'promised') return { icon: Hourglass, text: x.direction === 'in' ? 'In hand, not settled yet' : x.delivered ? 'In their hands, not settled yet' : 'Signed, not settled yet' };
  return { icon: x.delivered || x.direction === 'in' ? CheckCheck : Check, text: x.direction === 'in' ? 'On the network' : x.delivered ? 'On the network, and they know' : 'On the network' };
}

function Passing({ x, words, onGive }: { x: Exchange; words?: string; onGive: () => void }) {
  const st = giveState(x);
  const isAsk = x.kind === 'ask';
  return (
    <div className={`passing ${x.direction} ${isAsk ? 'ask' : ''}`}>
      {isAsk ? <ReceiptText size={20} style={{ color: 'var(--amber)' }} /> : <HandCoins size={20} className={x.direction === 'out' ? 'ember' : 'ok'} />}
      <span>
        <span className="num"><Amount units={x.amount} glance /></span> <span className="small muted">{CHAINS[x.chain].ticker}</span>
        <span className="tiny faint row tight" style={{ marginTop: 3 }}>
          {isAsk ? (
            <>{x.direction === 'in' ? 'Asked you' : 'You asked'}, {timeAgo(x.time)}{x.state === 'done' ? ', paid' : x.state === 'declined' ? ', passed' : ''}</>
          ) : (
            <><st.icon size={12} /> {st.text}, {timeAgo(x.time)}</>
          )}
        </span>
      </span>
      <span />
      {words && <span className="words">{words}</span>}
      {isAsk && x.direction === 'in' && x.state === 'open' && (
        <span className="acts">
          <button className="btn sm grow" onClick={() => decline(x)}>Pass</button>
          <button className="btn sm primary grow" onClick={onGive}>Give {formatCoin(x.amount)}</button>
        </span>
      )}
    </div>
  );
}

export function Conversation({ peer }: { peer: string }) {
  const notes = useStore((s) => s.notes);
  const exchanges = useStore((s) => s.exchanges);
  const activeId = useStore((s) => s.activeId);
  const sessions = useStore((s) => s.sessions);
  const offer = useStore((s) => s.nearby.tabs[peer]);
  const far = useStore((s) => s.settings.nearby.far && s.nearby.relays > 0);
  const here = usePeople().find((p) => p.key === peer);
  const [texts, setTexts] = useState<Record<string, string> | null>(null);
  const [draft, setDraft] = useState('');
  const [sheet, setSheet] = useState<'give' | 'ask' | 'tab' | null>(null);
  const [answer, setAnswer] = useState<Exchange | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const name = nameOf(peer);
  const address = useMemo(() => {
    try {
      return addressOf(peer);
    } catch {
      return '';
    }
  }, [peer]);
  const tab = useMemo(() => tabWith(peer), [sessions, peer]);

  const lines = useMemo<Line[]>(() => {
    const own = (n: { accountId: string; peer: string }) => n.accountId === activeId && n.peer === peer;
    return [...notes.filter(own).map((note) => ({ at: note.time, id: note.id, note })), ...exchanges.filter(own).map((x) => ({ at: x.time, id: `${x.kind}:${x.id}`, x }))].reverse().sort((a, b) => a.at - b.at);
  }, [notes, exchanges, activeId, peer]);

  useEffect(() => {
    let live = true;
    if (activeId) void openThread(activeId, peer).then((t) => live && setTexts(t)).catch(() => live && setTexts({}));
    end.current?.scrollIntoView({ block: 'end' });
    return () => {
      live = false;
    };
  }, [activeId, peer, lines.length]);

  if (!address) return <div className="stack"><PageHead title="People" onBack={() => go('/notes', true)} /><Empty title="This person is not known here" /></div>;

  const send = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      const r = await say(peer, draft);
      setDraft('');
      haptic('tap');
      if (r.link) setLink(r.link);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const to = { key: peer, name, hue: here?.hue ?? hueOf(peer) };

  return (
    <div className="stack">
      <header className="page-head" style={{ marginBottom: 0 }}>
        <PageBack />
        <Coin name={name} hue={to.hue} size={44} />
        <div className="grow">
          <h1 className="h2 clip">{name}</h1>
          <div className="small faint">{here ? `Here now${here.hops > 1 ? `, ${here.hops} hops away` : ''}` : far ? 'Not around. Reached through a relay.' : 'Not around'}</div>
        </div>
        <button className="iconbtn" aria-label="Copy address" onClick={() => void copyText(address, 'Address copied')}><Link2 size={19} /></button>
      </header>

      <div className="row tight wrap">
        <button className="btn sm primary" onClick={() => setSheet('give')}><HandCoins size={16} /> Give</button>
        <button className="btn sm" onClick={() => (here || far ? setSheet('ask') : toast('They are not around. Share a payment request from Receive instead.'))}><ReceiptText size={16} /> Ask</button>
        {tab ? (
          <button className="btn sm" onClick={() => (closeTab(tab), toast('Tab closed'))}>Close tab</button>
        ) : (
          here && <button className="btn sm" onClick={() => setSheet('tab')}><Coins size={16} /> Open a tab</button>
        )}
        <button className="btn sm quiet" onClick={() => go(`/send?c=bsty&to=${address}`)}>More options</button>
      </div>
      {tab && (
        <Banner>
          <b>Tab open.</b> What {name} asks for, up to {withTicker(tab.perPayment, tab.chain)} at a time, is paid without a prompt while you are both here. {formatCoin(sessionRemaining(tab), { max: 2 })} of {withTicker(tab.budget, tab.chain)} left, for {durationLabel(tab.expiresAt - Date.now())}.{!here && ' Paused: they are out of reach.'}
        </Banner>
      )}
      {offer && offer.until > Date.now() && <Banner><b>{name} opened a tab for you.</b> Ask for up to {withTicker(offer.perPayment, offer.chain)} at a time and it is paid right away, up to {withTicker(offer.budget, offer.chain)} in all.</Banner>}

      {lines.length === 0 ? (
        <Empty title={`You and ${name}`}><p className="small">Nothing has passed between you yet.</p></Empty>
      ) : (
        <div className="thread">
          {lines.map(({ id, note: n, x }) =>
            x ? (
              <Passing key={id} x={x} words={texts?.[id]} onGive={() => (setAnswer(x), setSheet('give'))} />
            ) : (
              <div key={id} className={`bubble ${n!.direction}`}>
                {texts ? texts[n!.id] ?? '…' : '…'}
                <div className="tiny" style={{ opacity: 0.75, marginTop: 4 }}>
                  <span className="row tight wrap">
                    {n!.via === 'payment' && n!.amount ? `with ${formatCoin(n!.amount)} ${CHAINS[n!.chain ?? 'bsty'].ticker}` : VIA[n!.via]}, {timeAgo(n!.time)}
                    {n!.via === 'link' && n!.direction === 'out' && <button className="linkbtn" style={{ color: 'inherit' }} onClick={() => void shareOrCopy({ url: buildNoteLink(n!.sealed) }, 'Note link copied')}>share link again</button>}
                  </span>
                </div>
              </div>
            ),
          )}
          <div ref={end} style={{ scrollMarginBottom: 170 }} />
        </div>
      )}

      <form className="composer" onSubmit={(e) => (e.preventDefault(), void send())}>
        <input className="input" value={draft} maxLength={1500} onChange={(e) => setDraft(e.target.value)} placeholder={here || far ? `Write to ${name}` : 'Write, then share it as a link'} aria-label="Note" />
        <button className="btn primary" style={{ padding: '0 14px' }} disabled={!draft.trim() || busy} aria-label="Send">{busy ? <Spinner /> : <ArrowUp size={20} />}</button>
      </form>

      {sheet === 'give' && <GiveSheet to={to} amount={answer?.amount} askId={answer?.id} onClose={() => (setSheet(null), setAnswer(null))} />}
      {sheet === 'ask' && (
        <AskFor
          to={to}
          onClose={() => setSheet(null)}
          onAsk={async (amount, words) => {
            if (await ask(peer, amount, words)) (setSheet(null), haptic('success'));
            else toast(`${name} is out of reach right now.`, 'error');
          }}
        />
      )}
      {sheet === 'tab' && <TabSheet name={name} onClose={() => setSheet(null)} onOpen={(b, p, m) => (openTab(peer, b, p, m), setSheet(null), toast('Tab open', 'success'))} />}
      {link && <Sheet title={`${name} is not around`} onClose={() => setLink(null)}><SealedLink link={link} onClose={() => setLink(null)} /></Sheet>}
    </div>
  );
}

function PageBack() {
  return (
    <button className="iconbtn" onClick={() => go('/notes', true)} aria-label="Back to people">
      <ArrowUp size={22} style={{ transform: 'rotate(-90deg)' }} />
    </button>
  );
}

function TabSheet({ name, onOpen, onClose }: { name: string; onOpen: (budget: number, per: number, minutes: number) => void; onClose: () => void }) {
  const [budget, setBudget] = useState('25');
  const [per, setPer] = useState('5');
  const [time, setTime] = useState('240');
  const totals = useTotals('bsty');
  const b = parseCoin(budget);
  const p = parseCoin(per);
  const error = !b ? 'Enter a total.' : !p ? 'Enter a limit for one ask.' : p > b ? 'One ask cannot be more than the total.' : null;
  return (
    <Sheet title={`Open a tab with ${name}`} onClose={onClose}>
      <div className="stack">
        <p className="muted">Like a tab at a bar. What they ask for is paid without a prompt, inside these limits, and only while you are both here. Walk away and it pauses by itself.</p>
        <div className="row top">
          <div className="grow"><Field label="In all (BSTY)"><input className="input" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} /></Field></div>
          <div className="grow"><Field label="Each time"><input className="input" inputMode="decimal" value={per} onChange={(e) => setPer(e.target.value)} /></Field></div>
        </div>
        <Segmented label="Open for" value={time} onChange={setTime} options={[['30', '30 min'], ['120', '2 h'], ['240', '4 h'], ['720', '12 h']]} />
        {b !== null && b > totals.spendable && <Banner kind="warn">More than this burner holds right now ({formatCoin(totals.spendable, { max: 2 })} BSTY). It works until the coins run out.</Banner>}
        <button className="btn primary block" disabled={!!error} onClick={() => onOpen(b!, p!, Number(time))}>{error ?? 'Open tab'}</button>
      </div>
    </Sheet>
  );
}

/* ---------------- a phone running plain Bitchat ---------------- */

export function Phone({ id }: { id: string }) {
  const p = useStore((s) => s.nearby.people[id]);
  const lines = useStore((s) => s.nearby.chats[id]);
  const [draft, setDraft] = useState('');
  const [gift, setGift] = useState(false);
  if (p?.key) go(`/notes/${p.key}`, true);
  const name = p?.name ?? 'Someone';
  const bytes = new TextEncoder().encode(draft.trim()).length;
  const send = () => {
    if (sendChat(id, draft)) setDraft('');
    else toast(p ? 'That is too long for one Bitchat message.' : `${name} is out of reach.`, 'error');
  };
  return (
    <div className="stack">
      <PageHead title={name} onBack={() => go('/nearby', true)} />
      {p?.burner ? (
        <Empty title="Saying hello"><Spinner size={22} /></Empty>
      ) : (
        <>
          <Banner>
            <Smartphone size={15} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }} />
            <b>On Bitchat, without a burner.</b> You can write to each other, encrypted end to end. To give them something, send a gift: they tap the link and hold a wallet.
          </Banner>
          {(lines ?? []).length === 0 ? (
            <Empty title={`You and ${name}`}><p className="small">This conversation is kept in memory only.</p></Empty>
          ) : (
            <div className="thread">
              {lines!.map((l) => (
                <div key={l.id} className={`bubble ${l.out ? 'out' : 'in'}`}>
                  {l.text}
                  <div className="tiny" style={{ opacity: 0.75, marginTop: 4 }}>{timeAgo(l.time / 1000)}{l.out && l.delivered ? ', delivered' : ''}</div>
                </div>
              ))}
            </div>
          )}
          <form className="composer" onSubmit={(e) => (e.preventDefault(), send())}>
            <button type="button" className="btn" style={{ padding: '0 14px' }} disabled={!p} aria-label="Send a gift" onClick={() => setGift(true)}><Gift size={20} /></button>
            <input className="input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Write to ${name}`} aria-label="Message" disabled={!p} />
            <button className="btn primary" style={{ padding: '0 14px' }} disabled={!p || !bytes || bytes > MAX_CHAT_BYTES} aria-label="Send"><ArrowUp size={20} /></button>
          </form>
        </>
      )}
      {gift && p && <GiftSheet meshId={id} name={name} onClose={() => setGift(false)} />}
    </div>
  );
}

function GiftSheet({ meshId, name, onClose }: { meshId: string; name: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState<{ plan: TxPlan; send: (id: string) => Promise<void>; cancel: () => void } | null>(null);
  const totals = useTotals('bsty');
  const amount = parseCoin(text);
  const prepare = async () => {
    setBusy(true);
    setError(null);
    try {
      setReady(await planGift(name, amount!));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (ready) {
    return (
      <TxPreview
        plan={ready.plan}
        title={`Gift for ${name}`}
        spendableBefore={totals.spendable}
        onSend={() => sendPlan(ready.plan, { label: `Gift for ${name}`, kind: 'shared' })}
        onClose={(sent) => {
          if (sent) void ready.send(meshId).then(() => toast('Gift link sent', 'success'), (e: Error) => toast(e.message, 'error'));
          else ready.cancel();
          onClose();
        }}
      />
    );
  }
  return (
    <Sheet title={`A gift for ${name}`} onClose={onClose}>
      <div className="stack">
        <p className="muted">The amount goes into a fresh burner, and its link travels as a private Bitchat message. Whoever opens the link holds the wallet. They need internet to open it.</p>
        <div className="amount">
          <input inputMode="decimal" autoFocus placeholder="0" value={text} onChange={(e) => setText(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} aria-label="Amount in BSTY" />
          <span className="h2 muted">BSTY</span>
        </div>
        {error && <Banner kind="bad">{error}</Banner>}
        <button className="btn primary block" disabled={!amount || busy} onClick={() => void prepare()}>{busy ? <Spinner /> : <Gift size={18} />} Review gift</button>
      </div>
    </Sheet>
  );
}
