/**
 * Creating an inscription in three short steps: what, how it looks and what it
 * costs, and one hold. A photo goes from the camera to the second step by
 * itself, so most people touch four things in all.
 *
 * Everything up to the hold happens on this device. Both transactions are
 * built and signed before the review, and the hold sends exactly those.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowRight, Camera, Check, ExternalLink, FileUp, Globe, Hourglass, ImagePlus, Sparkles, Store, TriangleAlert } from 'lucide-react';
import { providerFor } from '../../chain';
import { bytesLabel, feeRateLabel, formatCoin, inUnits, shortAddr } from '../../core/format';
import { kindOf } from '../../core/inscriptions';
import { parseAddress } from '../../core/keys';
import { carriesHidden, isAnimated, localUrl, MAX_CONTENT, MAX_TITLE, metadataOf, quietPage, startWith, textContent, typeOf, whyNotMetadata, whyNotMintable, type Content } from '../../core/mint/content';
import type { MintPlan } from '../../core/mint/mint';
import { SIZES, type PictureOptions, type SizeId } from '../../core/mint/resize';
import { CHAINS } from '../../core/networks';
import { ensureFresh } from '../../state/actions';
import { cardOf, mint, mintCost, planMint, type MintDraft } from '../../state/mint';
import { getState, useStore, type OwnMint, type Settings } from '../../state/store';
import { haptic } from '../haptics';
import { useAccount, useChain } from '../hooks';
import { AddressInput, FeePicker, rateOf } from '../components/inputs';
import { ChainMark, ContentArt, ContentView, InscriptionArt, KIND_LABEL } from '../components/Media';
import { LocalMode, useOnlineNote } from '../components/Privacy';
import { SellSheet } from '../components/SellSheet';
import { Banner, copyText, Field, HoldButton, PageHead, Segmented, Spinner, Steps } from '../components/ui';
import { openPicture, redraw, type Picture } from '../picture';
import { back, go } from '../router';

const STEPS = ['Create', 'Preview', 'Review'];
/** Bigger than any camera makes them. A browser that opens more than this may run out of room. */
const MAX_FILE = 80_000_000;

interface Chosen {
  name: string;
  /** Exactly as it was on the device. */
  original: Content;
  /** Can be drawn again: a still picture this browser can open. */
  picture: Picture | null;
  /** It holds what a camera or an editor wrote next to the picture. */
  hidden: boolean;
}
type Size = SizeId | 'original' | 'own';

/** Everything somebody has put in so far. Kept while the page is open, so a trip to Add funds loses nothing. */
interface Work {
  words: string;
  file: Chosen | null;
  size: Size;
  own: PictureOptions;
  /** What will be inscribed. */
  content: Content | null;
  /** Of the picture, when there is one. */
  width: number;
  height: number;
  title: string;
  description: string;
  metaprotocol: string;
  to: string | null;
  parent: string | null;
  fee: Settings['feePreset'];
  /** A rate typed by hand. Null: the preset. */
  rate: string | null;
}
const FRESH: Work = { words: '', file: null, size: 'standard', own: { maxEdge: SIZES.standard.maxEdge, quality: SIZES.standard.quality, maxBytes: MAX_CONTENT }, content: null, width: 0, height: 0, title: '', description: '', metaprotocol: '', to: null, parent: null, fee: 'normal', rate: null };
let kept: { work: Work; step: number } = { work: FRESH, step: 0 };

/** What a kind of content is called in a sentence. */
const noun = (type: string | null): string => ({ image: 'picture', svg: 'drawing', html: 'page', text: 'message', json: 'data', audio: 'sound', video: 'video', model: '3D model', pdf: 'document', other: 'file' })[kindOf(type)];
const touch = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

export function Mint() {
  const [step, setStep] = useState(kept.step);
  const [work, setWork] = useState(kept.work);
  const [plan, setPlan] = useState<MintPlan | null>(null);
  const [made, setMade] = useState<OwnMint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const account = useAccount();
  const change = useCallback((p: Partial<Work>) => setWork((w) => ({ ...w, ...p })), []);
  useEffect(() => void (kept = { work, step: Math.min(step, 1) }), [work, step]);
  // The numbers on the second step come from the coins, so have them ready.
  useEffect(() => void (account && ensureFresh(account.id, 'bsty', 30_000)), [account]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step, made]);

  /** Takes a file from the camera, the picker, a drop or the clipboard, and goes on to the preview. */
  const take = useCallback(
    async (f: File | null | undefined) => {
      if (!f) return;
      setBusy(true);
      setError(null);
      try {
        if (f.size > MAX_FILE) throw new Error(`That file is ${bytesLabel(f.size)}. An inscription can hold up to ${bytesLabel(MAX_CONTENT)}.`);
        const original: Content = { bytes: new Uint8Array(await f.arrayBuffer()), type: typeOf(f.name, f.type) };
        if (!original.bytes.length) throw new Error('That file is empty.');
        const image = /^image\//.test(original.type);
        const still = image && original.type !== 'image/svg+xml' && !isAnimated(original.bytes);
        if (!still && original.bytes.length > MAX_CONTENT) {
          throw new Error(image ? `That ${original.type === 'image/svg+xml' ? 'drawing' : 'animation'} is ${bytesLabel(original.bytes.length)}, and this wallet cannot make it smaller without spoiling it. An inscription can hold up to ${bytesLabel(MAX_CONTENT)}.` : `That file is ${bytesLabel(original.bytes.length)}. An inscription can hold up to ${bytesLabel(MAX_CONTENT)}.`);
        }
        const picture = still ? await openPicture(original) : null;
        const keep = !picture || startWith(original, SIZES.standard.maxBytes) === 'keep';
        change({ file: { name: f.name, original, picture, hidden: carriesHidden(original.bytes) }, words: '', size: keep ? 'original' : 'standard', content: keep ? original : null, width: picture?.width ?? 0, height: picture?.height ?? 0 });
        setStep(1);
        haptic('tap');
      } catch (e) {
        setError((e as Error).message);
        haptic('error');
      } finally {
        setBusy(false);
      }
    },
    [change],
  );
  const takeWords = () => {
    change({ file: null, content: textContent(work.words), width: 0, height: 0 });
    setStep(1);
  };

  const review = async (d: MintDraft) => {
    setBusy(true);
    setError(null);
    try {
      setPlan(await planMint(d));
      setStep(2);
    } catch (e) {
      setError((e as Error).message);
      haptic('error');
    } finally {
      setBusy(false);
    }
  };
  const again = () => {
    kept = { work: FRESH, step: 0 };
    setWork(FRESH);
    setPlan(null);
    setMade(null);
    setError(null);
    setStep(0);
  };

  if (made) return <Made first={made} onAgain={again} />;
  return (
    <div className="stack">
      <PageHead title="Create an inscription" right={<ChainMark chain="bsty" />} onBack={() => (step > 0 ? (setError(null), setStep(step - 1)) : back('/ordinals'))} />
      <Steps at={step} names={STEPS} />
      {step === 0 && <Create work={work} change={change} busy={busy} error={error} onFile={(f) => void take(f)} onWords={takeWords} />}
      {step === 1 && <Preview work={work} change={change} busy={busy} error={error} setError={setError} onBack={() => (setError(null), setStep(0))} onReview={(d) => void review(d)} />}
      {step === 2 && plan && work.content && <Review plan={plan} work={work} content={work.content} onBack={() => setStep(1)} onMade={(m) => ((kept = { work: FRESH, step: 0 }), setMade(m))} />}
    </div>
  );
}

/* ---------------- 1. what ---------------- */

function Create({ work, change, busy, error, onFile, onWords }: { work: Work; change: (p: Partial<Work>) => void; busy: boolean; error: string | null; onFile: (f: File | null | undefined) => void; onWords: () => void }) {
  const [over, setOver] = useState(false);
  const camera = useRef<HTMLInputElement>(null);
  const album = useRef<HTMLInputElement>(null);
  const any = useRef<HTMLInputElement>(null);
  const phone = touch();
  // A picture in the clipboard is as good as a file, wherever the cursor is.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = [...(e.clipboardData?.files ?? [])][0];
      if (f) (e.preventDefault(), onFile(f));
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [onFile]);
  const input = (ref: React.RefObject<HTMLInputElement | null>, accept?: string, capture?: 'environment') => (
    <input ref={ref} type="file" hidden accept={accept} capture={capture} onChange={(e) => (onFile(e.target.files?.[0]), (e.target.value = ''))} />
  );
  const size = new TextEncoder().encode(work.words).length;
  return (
    <>
      <section
        className="card stack drop"
        data-over={over || undefined}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
        onDrop={(e) => (e.preventDefault(), setOver(false), onFile(e.dataTransfer.files[0]))}
      >
        <div className="pickers">
          {phone && <button className="picker lead" disabled={busy} onClick={() => camera.current?.click()}><Camera size={26} /> Take a photo</button>}
          <button className={`picker ${phone ? '' : 'lead'}`} disabled={busy} onClick={() => album.current?.click()}><ImagePlus size={26} /> {phone ? 'Choose a picture' : 'Choose or drop a picture'}</button>
          <button className="picker" disabled={busy} onClick={() => any.current?.click()}><FileUp size={26} /> Any file</button>
        </div>
        {input(camera, 'image/*', 'environment')}
        {input(album, 'image/*')}
        {input(any)}
        <div className="or small faint">or write something</div>
        <textarea className="input words" rows={4} value={work.words} onChange={(e) => change({ words: e.target.value })} onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && work.words.trim() && onWords()} placeholder="A few words, to stay" aria-label="Your message" />
        {busy && <div className="row tight small muted"><Spinner /> Opening it</div>}
        {error && <Banner kind="bad">{error}</Banner>}
        <button className="btn primary block" disabled={busy || !work.words.trim() || size > MAX_CONTENT} onClick={onWords}>Preview <ArrowRight size={17} /></button>
      </section>
      <p className="small faint">An inscription goes on the GlobalBoost chain for good. Everybody can see it, and nobody can take it down, you included. Nothing leaves this device until you hold the button on the last step.</p>
    </>
  );
}

/* ---------------- 2. how it looks, what it costs ---------------- */

function Preview({ work, change, busy, error, setError, onBack, onReview }: { work: Work; change: (p: Partial<Work>) => void; busy: boolean; error: string | null; setError: (e: string | null) => void; onBack: () => void; onReview: (d: MintDraft) => void }) {
  const { content, file } = work;
  const data = useChain('bsty');
  const [drawing, setDrawing] = useState(false);
  const [describing, setDescribing] = useState(!!work.description);
  const [feeOpen, setFeeOpen] = useState(false);
  const picture = file?.picture ?? null;
  const redrawn = !!picture && work.size !== 'original';

  // Every change of size or quality draws the picture again from the original, never from the last result.
  useEffect(() => {
    if (!picture || work.size === 'original') return;
    let live = true;
    const o = work.size === 'own' ? work.own : SIZES[work.size as SizeId];
    setDrawing(true);
    const t = setTimeout(() => {
      redraw(picture, o)
        .then((r) => {
          if (!live) return;
          change({ content: r.content, width: r.width, height: r.height });
          setError(r.fits ? null : 'Even a small version of this picture is too large. Try another one.');
        })
        .catch((e: Error) => live && setError(e.message))
        .finally(() => live && setDrawing(false));
    }, work.size === 'own' ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [picture, work.size, work.own, change, setError]);

  const typed = work.rate === null ? null : Number(work.rate);
  const rate = typed ?? rateOf(data.fees, work.fee, 'bsty');
  const metadata = useMemo(() => metadataOf(work), [work.title, work.description]);
  const why = whyNotMintable(content) ?? whyNotMetadata(metadata);
  const badTo = work.to !== null && !parseAddress(work.to.trim(), 'bsty');
  const badRate = !Number.isFinite(rate) || rate < CHAINS.bsty.minFeeRate;
  const draft: MintDraft | null = content && { content, title: work.title, description: work.description, metaprotocol: work.metaprotocol, to: work.to?.trim() ?? '', parent: work.parent, feeRate: badRate ? CHAINS.bsty.minFeeRate : rate };
  const cost = useMemo(() => (draft && !why && !badTo ? mintCost(draft) : null), [content, metadata, work.metaprotocol, work.to, work.parent, rate, why, badTo, data.utxos]);
  const parents = data.inscriptions.filter((i) => data.utxos.some((u) => u.confirmed && u.inscriptions.some((x) => x.id === i.id)));
  const loaded = data.updatedAt > 0;
  const short = loaded && !!cost && !cost.enough;

  return (
    <>
      {content ? <div className="draft"><DraftView content={content} title={work.title} /></div> : <div className="draft"><div className="viewer bsty"><div className="media-tile"><Spinner size={24} /></div></div></div>}
      <div className="row between small muted" aria-live="polite">
        <span>{content ? <>{KIND_LABEL[kindOf(content.type)]}{work.width > 0 && kindOf(content.type) === 'image' ? `, ${work.width} × ${work.height}` : ''}</> : 'Working on it'}</span>
        <span className="row tight">{drawing && <Spinner size={14} />}{content && bytesLabel(content.bytes.length)}</span>
      </div>

      {content && kindOf(content.type) === 'html' && <p className="small faint">Shown without its scripts and without anything it loads from elsewhere. Scripts run once it is on the chain. What it loads from elsewhere may not.</p>}

      {picture && (
        <div className="stack tight">
          <Segmented<Size>
            label="Picture size"
            value={work.size}
            onChange={(size) => change(size === 'original' ? { size, content: file!.original, width: picture.width, height: picture.height } : { size })}
            options={[...(Object.keys(SIZES) as SizeId[]).map((s): [Size, string] => [s, SIZES[s].label]), ...(whyNotMintable(file!.original) === null && !/hei[cf]/.test(file!.original.type) ? [['original', 'Original'] as [Size, string]] : []), ...(work.size === 'own' ? [['own', 'My own'] as [Size, string]] : [])]}
          />
          {redrawn ? (
            <p className="small faint">Drawn again on this device{file!.hidden ? ', without the hidden notes your camera left in it, such as place and time' : ''}.</p>
          ) : file!.hidden ? (
            <Banner kind="warn"><b>The original has hidden notes in it.</b> Cameras write down the place, the time and the phone. They would be public for good. Any other size leaves them out.</Banner>
          ) : (
            <p className="small faint">Exactly as it is, to the last byte.</p>
          )}
          <details className="more small opt">
            <summary>Fine-tune</summary>
            <div className="stack tight" style={{ marginTop: 10 }}>
              <Slider label="Longest side" value={work.size === 'own' ? work.own.maxEdge : SIZES[work.size === 'original' ? 'large' : (work.size as SizeId)].maxEdge} min={160} max={2400} step={40} show={(v) => `${v} px`} onChange={(maxEdge) => change({ size: 'own', own: { ...work.own, maxEdge } })} />
              <Slider label="Quality" value={Math.round((work.size === 'own' ? work.own.quality : SIZES[work.size === 'original' ? 'large' : (work.size as SizeId)].quality) * 100)} min={30} max={95} step={1} show={(v) => `${v}%`} onChange={(q) => change({ size: 'own', own: { ...work.own, quality: q / 100 } })} />
            </div>
          </details>
        </div>
      )}

      <Field label="Title (optional)">
        <input className="input" value={work.title} maxLength={MAX_TITLE} onChange={(e) => change({ title: e.target.value })} placeholder="What people will see under it" />
      </Field>
      {describing ? (
        <Field label="Description (optional)" error={whyNotMetadata(metadata)}>
          <textarea className="input" rows={2} value={work.description} onChange={(e) => change({ description: e.target.value })} />
        </Field>
      ) : (
        <button className="linkbtn small" style={{ alignSelf: 'flex-start', marginTop: -8 }} onClick={() => setDescribing(true)}>Add a description</button>
      )}

      <section className="paid-to stack tight">
        <div className="row between">
          <span>
            <span className="label" style={{ display: 'block' }}>Costs about</span>
            <span className="num" style={{ fontSize: 'var(--t-lg)' }}>{cost ? `${formatCoin(cost.need)} BSTY` : '…'}</span>
          </span>
          <button className="btn sm" aria-expanded={feeOpen} onClick={() => setFeeOpen(!feeOpen)}>{feeOpen ? 'Done' : 'Change fee'}</button>
        </div>
        {cost && <p className="small muted">{inUnits(cost.fee, 'bsty')} network fee, at {feeRateLabel(rate, 'bsty')}. The other {inUnits(cost.postage, 'bsty')} stay with the inscription{work.to === null ? ' and are yours' : ''}.</p>}
        {feeOpen && (
          <div className="stack tight" style={{ marginTop: 6 }}>
            {work.rate === null ? <FeePicker chain="bsty" value={work.fee} onChange={(fee) => change({ fee })} /> : (
              <Field label="My own rate, in boosts per vB" error={badRate ? `At least ${CHAINS.bsty.minFeeRate}.` : null}>
                <input className="input" inputMode="decimal" value={work.rate} onChange={(e) => change({ rate: e.target.value.replace(/[^\d.,]/g, '').replace(',', '.') })} />
              </Field>
            )}
            <button className="linkbtn small" style={{ alignSelf: 'flex-start' }} onClick={() => change({ rate: work.rate === null ? String(Number(rate.toFixed(2))) : null })}>{work.rate === null ? 'Set my own rate' : 'Use a suggested rate'}</button>
          </div>
        )}
      </section>

      <details className="more small opt">
        <summary>More options</summary>
        <div className="stack" style={{ marginTop: 10 }}>
          {work.to === null ? (
            <div className="row between paid-to">
              <div style={{ minWidth: 0 }}>
                <div className="label">Goes to</div>
                <div style={{ fontWeight: 650 }}>This burner</div>
              </div>
              <button className="btn sm" onClick={() => change({ to: '' })}>Change</button>
            </div>
          ) : (
            <>
              <AddressInput chain="bsty" value={work.to} onChange={(to) => change({ to })} onRequest={(r) => r.chain === 'bsty' && change({ to: r.address })} label="Goes to" />
              <button className="linkbtn small" style={{ alignSelf: 'flex-start', marginTop: -8 }} onClick={() => change({ to: null })}>Keep it in this burner</button>
            </>
          )}
          {parents.length > 0 && (
            <Field label="Parent" hint="Makes this a child of an inscription you own, for everybody to see. The parent stays yours.">
              <select className="select" value={work.parent ?? ''} onChange={(e) => change({ parent: e.target.value || null })}>
                <option value="">None</option>
                {parents.map((i) => <option key={i.id} value={i.id}>{i.title ?? KIND_LABEL[i.kind]} #{i.number?.toLocaleString('en-US') ?? 'new'}</option>)}
              </select>
            </Field>
          )}
          <Field label="Collection label (metaprotocol)" hint="Ordpool groups inscriptions that carry the same one.">
            <input className="input" value={work.metaprotocol} maxLength={120} onChange={(e) => change({ metaprotocol: e.target.value })} />
          </Field>
          {file && !redrawn && (
            <Field label="Content type" hint="How viewers will open it.">
              <input className="input mono" value={content?.type ?? ''} spellCheck={false} autoCapitalize="none" onChange={(e) => content && change({ content: { ...content, type: e.target.value } })} />
            </Field>
          )}
        </div>
      </details>

      {why && content && <Banner kind="bad">{why}</Banner>}
      {error && <Banner kind="bad">{error}</Banner>}
      <div className="foot">
        <p className="goes small" aria-live="polite">{why ? 'Not ready yet' : !cost ? 'Working out the cost' : short ? <>Takes about <b>{formatCoin(cost.need)} BSTY</b>. This burner can spend {formatCoin(cost.have)}. Your {noun(content?.type ?? null)} stays here while you add some.</> : <>Costs about <b>{formatCoin(cost.need)} BSTY</b></>}</p>
        <div className="row">
          <button className="btn" disabled={busy} onClick={onBack}>Back</button>
          {short ? (
            <button className="btn primary grow" onClick={() => go('/fund')}>Add funds</button>
          ) : (
            <button className="btn primary grow" disabled={busy || drawing || !draft || !!why || badTo || badRate} onClick={() => draft && onReview(draft)}>{busy ? <Spinner /> : null} Review <ArrowRight size={17} /></button>
          )}
        </div>
      </div>
    </>
  );
}

function Slider({ label, value, min, max, step, show, onChange }: { label: string; value: number; min: number; max: number; step: number; show: (v: number) => string; onChange: (v: number) => void }) {
  return (
    <label className="slider">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="num">{show(value)}</span>
    </label>
  );
}

/** An address for the draft, for as long as it is on screen. */
function useLocalUrl(content: Content): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = localUrl(content);
    setUrl(made);
    // The next picture is drawn before the last one goes.
    return () => void (made.startsWith('blob:') && setTimeout(() => URL.revokeObjectURL(made), 1000));
  }, [content]);
  return url;
}
function DraftView({ content, title }: { content: Content; title: string }) {
  const kind = kindOf(content.type);
  const url = useLocalUrl(content);
  if (!url) return <div className="viewer bsty" />;
  return <ContentView chain="bsty" kind={kind} title={title || null} url={url} page={kind === 'html' ? quietPage(content) : undefined} />;
}
function DraftArt({ content }: { content: Content }) {
  const url = useLocalUrl(content);
  return url && <ContentArt kind={kindOf(content.type)} url={url} />;
}

/* ---------------- 3. exactly what happens ---------------- */

function Review({ plan, work, content, onBack, onMade }: { plan: MintPlan; work: Work; content: Content; onBack: () => void; onMade: (m: OwnMint) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const local = useStore((s) => s.settings.localOnly);
  const demo = useStore((s) => s.settings.demo);
  const goes = useOnlineNote(false);
  const parent = useChain('bsty').inscriptions.find((i) => i.id === plan.parent);
  const what = noun(content.type);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await mint(plan, { content, title: work.title });
      haptic('success');
      onMade(getState().mints.find((m) => m.id === plan.id)!);
    } catch (e) {
      setError((e as Error).message);
      haptic('error');
      setBusy(false);
    }
  };
  return (
    <>
      <div className="summary" style={{ paddingBottom: 0 }}>
        <div className="showpiece small"><DraftArt content={content} /></div>
        <div className="h2" style={{ marginTop: 12 }}>{work.title.trim() || `Your ${what}`}</div>
        <div className="num" style={{ marginTop: 10 }}>{formatCoin(plan.fee + plan.postage)} BSTY</div>
        <div className="small muted" style={{ marginTop: 6 }}>{inUnits(plan.fee + plan.postage, 'bsty')} in all</div>
      </div>
      <div className="flow" aria-label="Where the money goes">
        <div className="io">
          <span className="chip">You pay</span>
          <span className="faint clip">from this burner</span>
          <span className="v">{formatCoin(plan.fee + plan.postage)}</span>
        </div>
        <div className="arrow"><ArrowDown size={16} /></div>
        <div className={`io ${plan.mine ? 'out-mine' : 'out-other'}`}>
          <span className="chip cool">Stays with it</span>
          <span className="mono clip">{shortAddr(plan.to)}</span>
          <span className="v">{formatCoin(plan.postage)}</span>
        </div>
        <div className="io out-other">
          <span className="chip bsty">Network fee</span>
          <span className="faint clip">{feeRateLabel(plan.feeRate, 'bsty')}</span>
          <span className="v">{formatCoin(plan.fee)}</span>
        </div>
      </div>
      <p className="small muted">Two payments go out together. The first sets the money aside for your {what}. The second puts it on the chain and brings it to {plan.mine ? 'this burner' : <span className="mono">{shortAddr(plan.to)}</span>}. If anything stops in between, the wallet finishes by itself or gives the money back.</p>
      <dl className="kv">
        <dt>Content</dt><dd>{KIND_LABEL[kindOf(content.type)]}, {bytesLabel(plan.size)}</dd>
        {work.description.trim() && (<><dt>Description</dt><dd>{work.description.trim()}</dd></>)}
        <dt>Goes to</dt><dd>{plan.mine ? 'this burner' : <span className="mono">{shortAddr(plan.to)}</span>}</dd>
        {plan.parent && (<><dt>Parent</dt><dd>{parent?.title ?? 'one of yours'}, comes back to you</dd></>)}
        {work.metaprotocol.trim() && (<><dt>Collection label</dt><dd>{work.metaprotocol.trim()}</dd></>)}
      </dl>
      {plan.warnings.map((w) => <div className="banner warn" key={w}><TriangleAlert size={18} /><div>{w}</div></div>)}
      <details className="more small opt">
        <summary>Technical details</summary>
        <dl className="kv" style={{ marginTop: 8 }}>
          <dt>Inscription id</dt><dd className="mono">{plan.id}</dd>
          <dt>Content type</dt><dd className="mono">{content.type}</dd>
          <dt>First payment (commit)</dt><dd><span className="mono">{plan.commit.txid}</span><br />{plan.commit.vsize.toLocaleString('en-US')} vB, {inUnits(plan.commit.fee, 'bsty')} fee, {inUnits(plan.lock.value, 'bsty')} set aside</dd>
          <dt>Second payment (reveal)</dt><dd><span className="mono">{plan.reveal.txid}</span><br />{plan.reveal.vsize.toLocaleString('en-US')} vB, {inUnits(plan.reveal.fee, 'bsty')} fee</dd>
          <dt>Goes to</dt><dd className="mono">{plan.to}</dd>
          <dt>Signed in</dt><dd>this browser, with keys used once</dd>
        </dl>
        <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => void copyText(`${plan.commit.hex}\n${plan.reveal.hex}`, 'Both transactions copied')}>Copy both signed transactions</button>
      </details>
      {error && <Banner kind="bad">{error}</Banner>}
      {local ? (
        <LocalMode compact />
      ) : (
        <div className="foot">
          <p className="goes small"><Globe size={15} /> {demo ? 'Would go online now and be public for good. This is a demo, so it does not.' : goes.blocked ? goes.text : `Goes online now. Your ${what}, its title and your address become public, and nobody can remove them.`}</p>
          <div className="row">
            <button className="btn" disabled={busy} onClick={onBack}>Back</button>
            <div className="grow">
              {busy ? <button className="btn primary block" disabled><Spinner /> Creating</button> : <HoldButton onConfirm={() => void send()}><Sparkles size={17} /> Hold to create</HoldButton>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* ---------------- done ---------------- */

function Made({ first, onAgain }: { first: OwnMint; onAgain: () => void }) {
  // Follows it: from "almost there" to "on its way" to "in a block", without a tap.
  const now = useStore((s) => s.mints.find((m) => m.id === first.id));
  const demo = useStore((s) => s.settings.demo);
  const [selling, setSelling] = useState(false);
  const data = useChain('bsty');
  const card = data.inscriptions.find((i) => i.id === first.id) ?? cardOf(first);
  const waiting = !!now && now.stage !== 'sent';
  const name = first.title ?? `Your ${noun(first.contentType)}`;
  let text: ReactNode;
  if (waiting) text = 'The connection broke while it was being sent. Nothing is lost: the wallet finishes by itself as soon as the network answers. You find it under Ordinals.';
  else if (!first.mine) text = <>It goes straight to <span className="mono">{shortAddr(first.to)}</span>, and is final with the next block.</>;
  else if (now?.sell) text = `It goes on the market for ${formatCoin(now.sell.price)} BSTY by itself, once the next block has it.`;
  else if (now) text = 'It is public now. With the next block it gets its number.';
  else text = 'It is in a block, and there to stay.';
  return (
    <div className="stack" style={{ paddingTop: 'var(--s-4)' }}>
      <div className="center">
        <div className="showpiece"><InscriptionArt card={card} /></div>
        <div className="tick-in" style={{ width: 56, height: 56, margin: '-28px auto 12px', position: 'relative', borderRadius: '50%', background: waiting ? 'var(--surface-3)' : 'var(--ok)', color: waiting ? 'var(--warn)' : '#04140c', display: 'grid', placeItems: 'center', border: '4px solid var(--bg)' }}>{waiting ? <Hourglass size={24} /> : <Check size={28} strokeWidth={3} />}</div>
        <h1 className="h1">{waiting ? 'Almost there' : now ? `${name} is on its way` : `${name} is on the chain`}</h1>
        <p className="muted" style={{ margin: '6px auto 0', maxWidth: 420 }}>{text}</p>
      </div>
      {!waiting && first.mine && !now?.sell && <button className="btn primary block" onClick={() => setSelling(true)}><Store size={18} /> List it for sale</button>}
      <div className="row wrap">
        <button className={`btn grow ${waiting || !first.mine || now?.sell ? 'primary' : ''}`} onClick={() => go(waiting || !first.mine ? '/ordinals' : `/ordinals/bsty/${first.id}`)}>{waiting || !first.mine ? 'My Ordinals' : 'See it'}</button>
        <button className="btn grow" onClick={onAgain}>Create another</button>
      </div>
      {!demo && !waiting && <a className="btn sm quiet" href={providerFor('bsty').explorerInscription(first.id)} target="_blank" rel="noreferrer noopener"><ExternalLink size={15} /> See it on Ordpool</a>}
      {selling && <SellSheet card={card} onClose={() => setSelling(false)} />}
    </div>
  );
}
