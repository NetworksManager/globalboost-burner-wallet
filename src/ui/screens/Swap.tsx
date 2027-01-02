/**
 * Swaps: make an offer, take one, and follow both locks to the end.
 *
 * The screen never decides anything. It shows what core/swap says is the next
 * step, asks for a hold before this wallet's coins are set aside or locked, and
 * lets collecting and refunding run by themselves while it is open. Offers of
 * other people are on their own screen (Board.tsx).
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowDownUp, ArrowLeftRight, Check, ExternalLink, Globe, Hourglass, Megaphone, Plus, Search, Share2, ShieldCheck, Trash2, Undo2 } from 'lucide-react';
import { link } from '../../chain/adapter';
import type { InscriptionCard } from '../../chain/types';
import { boardFor } from '../../chain';
import { parseEvmAddress } from '../../core/addresses';
import { assetsOn, formatUnits, isEvm, isUtxo, NET_IDS, NETS, parseUnits, type EvmNetId, type NetId } from '../../core/assets';
import { formatCoin } from '../../core/format';
import { CHAINS, type ChainId } from '../../core/networks';
import { POLICY, type SwapItem, type SwapOffer, type SwapTerms } from '../../core/swap/terms';
import type { TxPlan } from '../../core/tx';
import { appBase } from '../../core/uri';
import { ensureProfile, isListedSwap, isOpenSwap, isSetAside, useMulti } from '../../state/multi';
import { findForgotten, fitsBoard, listOnBoard, OFFER_DAYS, prepareListing, rateText, removeOffer, sendAnswer, setAsideAndList, startingPair, takeBack, takeBackForgotten, tendOffer, type Forgotten, type ListingPreview } from '../../state/offers';
import { chainData, toast, useStore } from '../../state/store';
import { acceptSwap, act, adoptTerms, describeItem, finishDeploy, inscriptionItem, look, makeOffer, offerOf, prepareDeploy, prepareLock, readOffer, sendLock, swapById, termsOf, adoptContract, wantedInscription, type LockPreview, type SwapRecord } from '../../state/swaps';
import { QR } from '../components/QR';
import { useOnlineNote } from '../components/Privacy';
import { PlanFlow } from '../components/TxPreview';
import { Banner, Empty, Field, HoldButton, PageHead, Segmented, Sheet, shareOrCopy, Spinner } from '../components/ui';
import { useAccount } from '../hooks';
import { go, useRoute } from '../router';

const SWAP_NETS = NET_IDS.filter((n) => NETS[n].level === 'full');
const NONE: InscriptionCard[] = [];
export const when = (unix: number) => new Date(unix * 1000).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const hours = (s: number) => `${Math.round(s / 3600)} hours`;
const offerLink = (r: SwapRecord) => `${appBase()}#/swap/o/${r.offer}`;
const answerLink = (r: SwapRecord) => `${appBase()}#/swap/t/${r.terms}`;

/** The two sides of a swap, from this wallet's point of view. */
export function Sides({ give, get }: { give: SwapItem; get: SwapItem }) {
  return (
    <div className="card stack tight">
      <div><div className="small faint">You give</div><div style={{ fontWeight: 650, fontSize: 'var(--t-md)' }}>{describeItem(give, false)}</div><div className="small muted">on {NETS[give.net].name}</div></div>
      <div className="center faint"><ArrowDown size={18} /></div>
      <div><div className="small faint">You get</div><div style={{ fontWeight: 650, fontSize: 'var(--t-md)' }}>{describeItem(get, false)}</div><div className="small muted">on {NETS[get.net].name}</div></div>
    </div>
  );
}

/** What everybody should know before locking, said once and plainly. */
export function Fairness({ role, terms }: { role: 'maker' | 'taker'; terms: Pick<SwapTerms, 'takerWindow' | 'gap'> & Partial<SwapTerms> }) {
  const mine = role === 'maker' ? terms.takerWindow + terms.gap : terms.takerWindow;
  return (
    <Banner>
      <b>Either both sides get what they agreed, or both get their own back.</b> Nobody holds anything in between: each side locks on its own chain, and the same secret opens both locks.
      {' '}If the other side never follows, yours comes back after {hours(mine)}{terms.makerRefund ? ` (${when(role === 'maker' ? terms.makerRefund : terms.takerRefund!)})` : ''}.
      {' '}{role === 'taker'
        ? `One thing is on you: once the other side collects, this wallet must be opened again within ${hours(terms.gap)} to collect yours. Stay away longer and they could take theirs back as well.`
        : 'This wallet collects by itself while it is open. Open it again before the other side’s refund time, or the swap simply unwinds.'}
    </Banner>
  );
}

/** Where an offer or a swap stands, in two words. An open offer and one with coins behind it never look alike. */
function StateChip({ r }: { r: SwapRecord }) {
  const at = { marginTop: 6 };
  const locked = r.txs.some((t) => t.what === 'lock');
  if (r.last?.do === 'stop') return isOpenSwap(r) ? <span style={at} className="chip cool">Coming back</span> : null;
  if (locked) return <span style={at} className="chip bsty">Locked</span>;
  if (r.terms) return <span style={at} className="chip cool">Taken</span>;
  if (isSetAside(r)) return <span style={at} className="chip okc"><ShieldCheck size={13} /> {isListedSwap(r) ? 'Set aside, listed' : 'Set aside'}</span>;
  return <span style={at} className="chip">{isListedSwap(r) ? 'Open offer, listed' : 'Open offer'}</span>;
}

/* ---------------- the list ---------------- */

export function Swaps() {
  const account = useAccount();
  // Selectors hand back what is stored, unchanged: a list made fresh on every read would look like a change every time.
  const all = useMulti((s) => s.swaps);
  const demo = useStore((s) => s.settings.demo);
  const swaps = useMemo(() => all.filter((r) => r.accountId === account?.id && !!r.demo === demo), [all, account?.id, demo]);
  const [paste, setPaste] = useState('');
  // A link (…#/swap/o/<offer>) or the bare text: an offer starts with "o", an answer with "t".
  const open = () => {
    const m = /swap\/[ot]\/([ot][A-Za-z0-9_-]+)/.exec(paste) ?? /^([ot][A-Za-z0-9_-]+)$/.exec(paste.trim());
    if (!m) return toast('That is not a swap offer.', 'error');
    go(`/swap/${m[1][0]}/${m[1]}`);
  };
  return (
    <div className="stack">
      <PageHead title="Swap" onBack={() => go('/assets')} />
      <p className="small muted">Trade with one other person, across chains, with nobody in the middle: coins, tokens, inscriptions and NFTs. You each lock your side, and one secret opens both.</p>
      {demo && <Banner kind="demo">Demo data: make an offer and a made-up person takes it, or take one from the board. The keys, the locks and the signing are the real code; the chains are not.</Banner>}
      <button className="btn primary block" onClick={() => go('/swap/new')}><Plus size={18} /> Make an offer</button>
      <button className="btn block" onClick={() => go('/swap/board')}><Search size={18} /> Find one on the Ordpool board</button>
      <Field label="Got an offer or an answer?" hint="Paste the link or text somebody sent you.">
        <div className="row">
          <input className="input mono grow" autoCapitalize="none" spellCheck={false} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste here" />
          <button className="btn" disabled={!paste.trim()} onClick={open}>Open</button>
        </div>
      </Field>
      {swaps.length === 0 ? (
        <Empty title="No swaps yet">Offers you make or take show here, with what happens next.</Empty>
      ) : (
        <div className="card flush list">
          {swaps.map((r) => {
            const o = offerOf(r);
            const [give, get] = r.role === 'maker' ? [o.give, o.want] : [o.want, o.give];
            const done = r.last?.do === 'stop';
            return (
              <button className="item" key={r.id} onClick={() => go(`/swap/${r.id}`)}>
                <span className="badge">{done ? <Check size={20} /> : <ArrowLeftRight size={20} />}</span>
                <span className="grow">
                  <span style={{ fontWeight: 650 }}>{describeItem(give)} for {describeItem(get)}</span>
                  <span className="small faint clip" style={{ display: 'block' }}>{r.last?.text ?? (r.terms ? 'Accepted' : 'Waiting for someone to take it')}</span>
                  <StateChip r={r} />
                </span>
              </button>
            );
          })}
        </div>
      )}
      <ForgottenCoins />
    </div>
  );
}

/** For a burner that came back from a backup: coins it set aside for offers this browser knows nothing about. */
function ForgottenCoins() {
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState<{ found: Forgotten[]; silent: string[] } | null>(null);
  const local = useStore((s) => s.settings.localOnly);
  const search = () => {
    setBusy(true);
    void findForgotten().then((r) => setSeen({ found: r.found, silent: r.silent.map((c) => NETS[c].name) }), (e: Error) => toast(e.message, 'error')).finally(() => setBusy(false));
  };
  const back = (f: Forgotten) => {
    setBusy(true);
    void takeBackForgotten(f).then(() => setSeen((s) => s && { ...s, found: s.found.filter((x) => x !== f) }), (e: Error) => toast(e.message, 'error')).finally(() => setBusy(false));
  };
  return (
    <details className="more small">
      <summary>Imported this burner, or cleared this browser?</summary>
      <div className="stack tight" style={{ marginTop: 8 }}>
        <p className="muted">Coins it set aside for an offer can be found from its key. This looks through what the burner sent lately on GlobalBoost, Bitcoin, Litecoin and Dogecoin.</p>
        {seen?.found.map((f) => (
          <div className="row between" key={f.coin.txid}>
            <span><b>{formatCoin(f.coin.value)} {NETS[f.chain].ticker}</b> set aside</span>
            <button className="btn sm" disabled={busy} onClick={() => back(f)}><Undo2 size={15} /> Take it back</button>
          </div>
        ))}
        {seen && seen.found.length === 0 && <p>Nothing is set aside{seen.silent.length ? ' on the chains that answered' : ''}.</p>}
        {seen && seen.silent.length > 0 && <p className="muted">Could not read {seen.silent.join(', ')} just now.</p>}
        <button className="btn sm" disabled={busy || local} onClick={search}>{busy ? <Spinner size={15} /> : <Search size={15} />} Look for them</button>
      </div>
    </details>
  );
}

/* ---------------- making an offer ---------------- */

type Kind = 'coin' | 'token' | 'nft' | 'inscription';
interface Draft { net: NetId; kind: Kind; amount: string; contract: string; tokenId: string; inscription: string }

function kindsFor(net: NetId): [Kind, string][] {
  if (isEvm(net)) return [['coin', NETS[net].ticker], ...(assetsOn(net).some((a) => a.kind === 'token') ? [['token', 'Token'] as [Kind, string]] : []), ['nft', 'NFT']];
  return net === 'bsty' || net === 'btc' ? [['coin', NETS[net].ticker], ['inscription', 'Inscription']] : [['coin', NETS[net].ticker]];
}

function ItemPicker({ label, value, onChange, own }: { label: string; value: Draft; onChange: (d: Draft) => void; own: boolean }) {
  const account = useAccount();
  const def = NETS[value.net];
  const tokens = assetsOn(value.net).filter((a) => a.kind === 'token');
  const mine = useStore((s) => (value.net === 'bsty' || value.net === 'btc' ? chainData(s, s.activeId, value.net).inscriptions : NONE));
  const set = (p: Partial<Draft>) => onChange({ ...value, ...p });
  return (
    <section className="card stack">
      <h2 className="h2">{label}</h2>
      <Field label="Network">
        <select className="input" value={value.net} onChange={(e) => { const net = e.target.value as NetId; set({ net, kind: 'coin', contract: '', tokenId: '', inscription: '' }); }}>
          {SWAP_NETS.map((n) => <option key={n} value={n}>{NETS[n].name}</option>)}
        </select>
      </Field>
      {kindsFor(value.net).length > 1 && <Segmented label="What" value={value.kind} onChange={(kind) => set({ kind, contract: kind === 'token' ? (tokens[0]?.contract ?? '') : '' })} options={kindsFor(value.net)} />}
      {value.kind === 'token' && (
        <Field label="Token">
          <select className="input" value={value.contract} onChange={(e) => set({ contract: e.target.value })}>
            {tokens.map((a) => <option key={a.id} value={a.contract}>{a.ticker}: {a.name}</option>)}
          </select>
        </Field>
      )}
      {(value.kind === 'coin' || value.kind === 'token') && (
        <Field label="Amount"><input className="input" inputMode="decimal" value={value.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="0" /></Field>
      )}
      {value.kind === 'nft' && (
        <>
          <Field label="Contract address"><input className="input mono" autoCapitalize="none" spellCheck={false} value={value.contract} onChange={(e) => set({ contract: e.target.value })} placeholder="0x…" /></Field>
          <Field label="Token id"><input className="input" inputMode="numeric" value={value.tokenId} onChange={(e) => set({ tokenId: e.target.value })} /></Field>
        </>
      )}
      {value.kind === 'inscription' && own && (
        <Field label="Inscription" hint={mine.length ? undefined : `This burner holds no ${CHAINS[value.net as ChainId].ordinalsName} right now.`}>
          <select className="input" value={value.inscription} onChange={(e) => set({ inscription: e.target.value })}>
            <option value="">Choose one of yours</option>
            {mine.map((c) => <option key={c.id} value={c.id}>{c.title ?? (c.number !== null ? `#${c.number}` : c.id.slice(0, 12))}</option>)}
          </select>
        </Field>
      )}
      {value.kind === 'inscription' && !own && (
        <Field label="Inscription id" hint="The wallet asks the index which coin carries it."><input className="input mono" autoCapitalize="none" spellCheck={false} value={value.inscription} onChange={(e) => set({ inscription: e.target.value })} placeholder="…i0" /></Field>
      )}
      {account && isEvm(value.net) && <p className="small faint">Fees on {def.name} are paid in {def.ticker}. Whoever collects there needs a little of it.</p>}
    </section>
  );
}

async function toItem(d: Draft, own: boolean): Promise<SwapItem> {
  const def = NETS[d.net];
  if (d.kind === 'coin') {
    const amount = parseUnits(d.amount, def.decimals);
    if (!amount || amount <= 0n) throw new Error(`Enter an amount of ${def.ticker}.`);
    return { kind: 'coin', net: d.net, amount };
  }
  if (d.kind === 'token') {
    const token = assetsOn(d.net).find((a) => a.contract === d.contract);
    const amount = token && parseUnits(d.amount, token.decimals);
    if (!token || !amount || amount <= 0n) throw new Error('Enter a token amount.');
    return { kind: 'token', net: d.net as EvmNetId, contract: token.contract!, amount };
  }
  if (d.kind === 'nft') {
    const contract = parseEvmAddress(d.contract);
    if (!contract || !/^\d{1,78}$/.test(d.tokenId.trim())) throw new Error('Enter the NFT’s contract address and token id.');
    return { kind: 'nft', net: d.net as EvmNetId, contract, tokenId: BigInt(d.tokenId.trim()) };
  }
  if (!d.inscription.trim()) throw new Error('Choose an inscription.');
  return own ? inscriptionItem(d.net as ChainId, d.inscription) : wantedInscription(d.net as ChainId, d.inscription);
}

export function NewSwap() {
  const account = useAccount();
  const q = useRoute().query;
  const demo = useStore((s) => s.settings.demo);
  const contracts = useMulti((s) => s.contracts);
  const blank = (net: NetId): Draft => ({ net, kind: 'coin', amount: '', contract: '', tokenId: '', inscription: '' });
  const start = useMemo(() => startingPair(q), []);
  const [give, setGive] = useState<Draft>(() => (q.get('give') === 'nft' ? { ...blank((q.get('net') as NetId) || 'eth'), kind: 'nft', contract: q.get('contract') ?? '', tokenId: q.get('id') ?? '' } : q.get('give') === 'inscription' ? { ...blank((q.get('net') as NetId) || 'bsty'), kind: 'inscription', inscription: q.get('id') ?? '' } : blank(start.give)));
  const [want, setWant] = useState<Draft>(() => blank(start.want));
  const [days, setDays] = useState<string>('3');
  const [preview, setPreview] = useState<ListingPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [deploy, setDeploy] = useState<EvmNetId | null>(null);
  useEffect(() => {
    if (account) void ensureProfile(account.id);
  }, [account?.id]);
  const missing = useMemo(() => [give.net, want.net].filter((n): n is EvmNetId => isEvm(n) && !demo && !contracts[n]), [give.net, want.net, contracts, demo]);

  // What the board lists, and what can be set aside: coins for coins, with GlobalBoost on one side.
  const pair = give.kind === 'coin' && want.kind === 'coin' ? { give: { kind: 'coin', net: give.net, amount: parseUnits(give.amount, NETS[give.net].decimals) ?? 0n } as SwapItem, want: { kind: 'coin', net: want.net, amount: parseUnits(want.amount, NETS[want.net].decimals) ?? 0n } as SwapItem } : null;
  const listable = !!pair && fitsBoard(pair);
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    try {
      await job();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const input = async () => ({ give: await toItem(give, true), want: await toItem(want, false), validFor: listable ? Number(days) * 86400 : undefined });
  const create = () => run(async () => go(`/swap/${(await makeOffer(await input())).id}`, true));
  const review = () => run(async () => setPreview(await prepareListing(await input())));
  return (
    <div className="stack">
      <PageHead title="Make an offer" />
      <ItemPicker label="You give" value={give} onChange={setGive} own />
      {give.kind === 'coin' && want.kind === 'coin' && <button className="btn quiet sm" style={{ alignSelf: 'center', margin: '-4px 0' }} onClick={() => (setGive(want), setWant(give))}><ArrowDownUp size={16} /> Turn it around</button>}
      <ItemPicker label="You want" value={want} onChange={setWant} own={false} />
      {listable && rateText(pair) && <p className="small muted center">{rateText(pair)}</p>}
      {[...new Set(missing)].map((n) => (
        <Banner key={n} kind="warn">
          {NETS[n].name} has no swap lock contract set in this wallet yet. It is a small contract with no owner that holds each side until the secret is shown or the time runs out.{' '}
          <button className="linkbtn" onClick={() => setDeploy(n)}>Set it up</button>
        </Banner>
      ))}
      {listable ? (
        <section className="card stack">
          <h2 className="h2 row tight"><Megaphone size={19} className="arc" /> Put it where people find it</h2>
          <p className="small muted">Your coins are set aside on the chain and the offer hangs on the Ordpool board, where anybody can see that they are there. When somebody takes it, this wallet locks them for that person by itself. You can take them back at any time before.</p>
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Keep it up for</div>
            <Segmented label="Keep it up for" value={days} onChange={setDays} options={OFFER_DAYS.map((d) => [String(d), d === 1 ? '1 day' : `${d} days`])} />
          </div>
          <button className="btn primary block" disabled={busy} onClick={() => void review()}>{busy ? <Spinner /> : <ShieldCheck size={18} />} Set aside and list</button>
          <button className="btn block" disabled={busy} onClick={() => void create()}><Share2 size={18} /> Make an open offer instead</button>
          <p className="small faint">An open offer sets nothing aside. You send it to somebody as a link, and review your lock after they have taken it.</p>
        </section>
      ) : (
        <>
          <button className="btn primary block" disabled={busy || missing.length > 0} onClick={() => void create()}>{busy ? <Spinner /> : <Share2 size={18} />} Create the offer</button>
          <p className="small faint">Creating an offer locks nothing. You review and confirm your lock after somebody has taken it.</p>
        </>
      )}
      <Fairness role="maker" terms={{ takerWindow: POLICY.defaultTakerWindow, gap: POLICY.defaultGap }} />
      {deploy && <ContractSheet net={deploy} onClose={() => setDeploy(null)} />}
      {preview && <ListingSheet p={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

/** Everything about setting coins aside for an offer, before it happens. The hold covers the lock that follows, so this says what that will be. */
function ListingSheet({ p, onClose }: { p: ListingPreview; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const goes = useOnlineNote(false);
  const { offer, plan } = p;
  const { ticker, name } = NETS[p.chain];
  const server = boardFor().server;
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await setAsideAndList(p);
      if (r.board?.state === 'listed') toast('Set aside and listed', 'success');
      go(`/swap/${r.id}`, true);
    } catch (e) {
      setError((e as Error).message || 'The network did not accept the transaction.');
      setBusy(false);
    }
  };
  return (
    <Sheet title="Set aside and list" onClose={() => !busy && onClose()}>
      <div className="stack">
        <Sides give={offer.give} get={offer.want} />
        <PlanFlow plan={plan as unknown as TxPlan} />
        <dl className="kv">
          <dt>Set aside now</dt><dd>{formatCoin(plan.outputs[0].value)} {ticker}: the {describeItem(offer.give)} you offer, and {formatCoin(p.reserve)} for the fee of the lock. What that fee does not use comes back.</dd>
          <dt>Network fee now</dt><dd>{formatCoin(plan.fee)} {ticker}</dd>
          <dt>On the board</dt><dd>{server === 'demo' ? 'Ordpool (demo)' : server.replace(/^https?:\/\//, '')}, until {when(offer.expires)}</dd>
          <dt>When somebody takes it</dt><dd>This wallet locks {describeItem(offer.give)} for them by itself, while it is open and unlocked. If they never follow, the lock comes back {hours(offer.takerWindow + offer.gap)} after they took it.</dd>
          <dt>When nobody does</dt><dd>The coins come back by themselves when the offer ends, while this wallet is open. You can take them back at any time before.</dd>
        </dl>
        <Banner>
          <b>Set aside is not locked.</b> A lock on {name} has to name the one person who may open it, so it can only be made once somebody has taken your offer. Until then the coins stay yours alone, and takers are told so.
        </Banner>
        <Banner kind="warn">Open this wallet at least every {Math.floor((offer.takerWindow - POLICY.minTakerWindow) / 3600)} hours while the offer is up. Somebody who takes it waits that long for your lock, and no longer. The offer is public, and so is this burner's key in it, which shows its addresses.</Banner>
        {error && <Banner kind="bad">Not sent. {error}</Banner>}
        <p className="goes small" data-local={goes.local || undefined}>{goes.local ? <ShieldCheck size={15} /> : <Globe size={15} />} {goes.text}</p>
        {busy ? <div className="center"><Spinner size={22} /></div> : <HoldButton disabled={goes.blocked} onConfirm={() => void send()}>Hold to set aside and list</HoldButton>}
      </div>
    </Sheet>
  );
}

/** Points the wallet at the lock contract on a network: one somebody already deployed, or a new one. */
function ContractSheet({ net, onClose }: { net: EvmNetId; onClose: () => void }) {
  const def = NETS[net];
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const run = (job: () => Promise<unknown>, done: string) => {
    setBusy(true);
    void job().then(() => { toast(done, 'success'); onClose(); }, (e: Error) => toast(e.message, 'error')).finally(() => setBusy(false));
  };
  return (
    <Sheet title={`Lock contract on ${def.name}`} onClose={onClose}>
      <div className="stack">
        <p className="small muted">Both sides of a swap must use the same contract, and the offer says which. Whichever address is used, the wallet first checks that the code there is exactly the reviewed contract.</p>
        <Field label="Use one that is already there"><input className="input mono" autoCapitalize="none" spellCheck={false} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="0x…" /></Field>
        <button className="btn block" disabled={busy || !parseEvmAddress(address)} onClick={() => run(() => adoptContract(net, parseEvmAddress(address)!), 'Contract checked and saved')}>Check and use it</button>
        <div className="small faint center">or</div>
        <HoldButton disabled={busy} onConfirm={() => run(async () => finishDeploy(await prepareDeploy(net)), 'Contract created and saved')}>Hold to create it (costs a {def.ticker} fee, once)</HoldButton>
        {busy && <div className="center"><Spinner size={22} /></div>}
      </div>
    </Sheet>
  );
}

/* ---------------- taking an offer ---------------- */

export function OpenOffer({ payload }: { payload: string }) {
  const [busy, setBusy] = useState(false);
  let offer: SwapOffer | null = null;
  let problem = '';
  try {
    offer = readOffer(payload);
  } catch (e) {
    problem = (e as Error).message;
  }
  const mine = offer && swapById(offer.hash);
  useEffect(() => {
    if (mine) go(`/swap/${mine.id}`, true);
  }, [mine?.id]);
  if (!offer) return <div className="stack"><PageHead title="Swap offer" onBack={() => go('/swap')} /><Banner kind="bad">{problem}</Banner></div>;
  const evm = [offer.give.net, offer.want.net].filter(isEvm);
  return (
    <div className="stack">
      <PageHead title="Swap offer" onBack={() => go('/swap')} />
      <Sides give={offer.want} get={offer.give} />
      <Fairness role="taker" terms={offer} />
      <dl className="kv">
        <dt>They lock first</dt><dd>You lock only after theirs is on the chain, checked, and confirmed.</dd>
        <dt>Offer open until</dt><dd>{when(offer.expires)}</dd>
        {evm.map((n) => (<span key={n} style={{ display: 'contents' }}><dt>Lock contract, {NETS[n].name}</dt><dd className="mono">{offer.contracts[n]}</dd></span>))}
      </dl>
      {evm.length > 0 && <p className="small faint">The wallet checks the code at that address against the reviewed contract before it trusts or makes a lock there.</p>}
      <button className="btn primary block" disabled={busy} onClick={() => { setBusy(true); void acceptSwap(payload).then((r) => go(`/swap/${r.id}`, true), (e: Error) => toast(e.message, 'error')).finally(() => setBusy(false)); }}>{busy ? <Spinner /> : <Check size={18} />} Take this offer</button>
      <p className="small faint">Taking it locks nothing yet. It tells the other side who you are on both chains, so they can lock first.</p>
    </div>
  );
}

/** The maker opens the taker's answer. */
export function OpenAnswer({ payload }: { payload: string }) {
  const [problem, setProblem] = useState('');
  useEffect(() => {
    try {
      go(`/swap/${adoptTerms(payload).id}`, true);
    } catch (e) {
      setProblem((e as Error).message);
    }
  }, [payload]);
  return <div className="stack"><PageHead title="Swap" onBack={() => go('/swap')} />{problem ? <Banner kind="bad">{problem}</Banner> : <Spinner size={22} />}</div>;
}

/* ---------------- one swap, from offer to end ---------------- */

export function SwapPage({ id }: { id: string }) {
  const record = useMulti((s) => s.swaps.find((r) => r.id === id));
  const demo = useStore((s) => s.settings.demo);
  const phase = useStore((s) => s.phase);
  const [preview, setPreview] = useState<LockPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const accepted = !!record?.terms;
  const over = record?.last?.do === 'stop';
  // An offer of ours that waits for a taker, or still has coins out, is looked after as well.
  const waiting = record?.role === 'maker' && (isOpenSwap(record) || isListedSwap(record));

  // While the page is open: look at both chains, and collect or refund the moment the engine says so.
  useEffect(() => {
    if (phase !== 'ready' || (!waiting && (!accepted || over))) return;
    // act() looks first, notes what it saw, and does what is due. What goes wrong is kept with the swap and shown below.
    const tick = () => void (accepted && !over ? act(id) : Promise.resolve(false)).catch(() => undefined).then(() => (waiting ? tendOffer(id) : undefined));
    tick();
    const timer = setInterval(tick, demo ? 1500 : 15_000);
    return () => clearInterval(timer);
  }, [id, accepted, over, waiting, phase, demo]);

  if (!record) return <div className="stack"><PageHead title="Swap" onBack={() => go('/swap')} /><Empty title="This swap is not in this wallet" /></div>;
  const offer = offerOf(record);
  const terms = termsOf(record);
  const [give, get] = record.role === 'maker' ? [offer.give, offer.want] : [offer.want, offer.give];
  const last = record.last;
  const locked = record.txs.some((t) => t.what === 'lock');
  // A lock for somebody who took a set-aside offer goes out by itself. The button is there for when that did not work.
  const byItself = !!record.aside && last?.do === 'lock' && !record.trouble;

  const review = async () => {
    setBusy(true);
    try {
      setPreview(await prepareLock(id));
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await sendLock(preview);
      // After an approval the lock itself is next: build it and show it too.
      if (preview.kind === 'evm' && preview.stage === 'approve') setPreview(await prepareLock(id));
      else {
        setPreview(null);
        void look(id);
      }
    } catch (e) {
      toast((e as Error).message || 'The network did not accept the transaction.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <PageHead title="Swap" onBack={() => go('/swap')} />
      <Sides give={give} get={get} />

      {!accepted && record.role === 'maker' && <Waiting r={record} offer={offer} over={over} />}

      {!accepted && !over && record.role === 'maker' && !record.aside && (
        <section className="card stack center">
          <h2 className="h2">{isListedSwap(record) ? 'Or send it to somebody yourself' : 'Send this offer to the other person'}</h2>
          <QR value={offerLink(record)} />
          <button className="btn primary block" onClick={() => void shareOrCopy({ title: 'Swap offer', text: `${describeItem(offer.give)} for ${describeItem(offer.want)}`, url: offerLink(record) }, 'Offer link copied')}><Share2 size={18} /> Share the offer</button>
          <p className="small muted">They open it in their GlobalBoost Burner and send an answer back. Offer open until {when(offer.expires)}.</p>
          <Field label="Their answer" hint="Paste the link they send back, or open it on this device.">
            <div className="row">
              <input className="input mono grow" autoCapitalize="none" spellCheck={false} value={answer} onChange={(e) => setAnswer(e.target.value)} />
              <button className="btn" disabled={!answer.trim()} onClick={() => { try { adoptTerms((/swap\/t\/(t[A-Za-z0-9_-]+)/.exec(answer)?.[1] ?? answer).trim()); } catch (e) { toast((e as Error).message, 'error'); } }}>Open</button>
            </div>
          </Field>
        </section>
      )}

      {accepted && terms && (
        <>
          <section className="card stack">
            <div className="row tight">
              {over ? <Check size={20} className="ok" /> : last?.do === 'wait' ? <Hourglass size={20} className="arc" /> : <Spinner />}
              <h2 className="h2">{over ? (last?.outcome === 'swapped' ? 'Swapped' : last?.outcome === 'lost' ? 'Not completed' : 'Nothing was swapped') : 'What happens next'}</h2>
            </div>
            <p>{byItself ? 'Somebody took your offer. Your coins are being locked for them now.' : (last?.text ?? 'Looking at both chains…')}</p>
            {last?.do === 'lock' && !byItself && <button className="btn primary block" disabled={busy} onClick={() => void review()}>{busy ? <Spinner /> : null} Review your lock</button>}
            {record.trouble && (!over || isSetAside(record)) && <Banner kind="warn">{over ? 'Bringing your coins back' : last?.do === 'lock' ? 'Locking' : last?.do === 'refund' ? 'Taking it back' : 'Collecting'} has not worked yet: {record.trouble} The wallet tries again by itself.</Banner>}
            {last?.until && !over && (record.role === 'maker' || locked) && <p className="small faint">Nothing more to do before {when(last.until)}.</p>}
            {phase !== 'ready' && <Banner kind="warn">Unlock the wallet so it can collect or refund when the time comes.</Banner>}
          </section>

          {record.role === 'taker' && !locked && !over && record.board?.state === 'answered' && (
            <Banner><b>The maker has your answer.</b> Their wallet locks first. Keep this one open, or come back before {when(terms.takerRefund - POLICY.minTakerWindow)}: after that there is not enough time left to start.</Banner>
          )}
          {record.role === 'taker' && !locked && !over && record.board?.state !== 'answered' && (
            <section className="card stack center">
              <h2 className="h2">Send your answer back</h2>
              {fitsBoard(offer) && <BoardAnswer id={id} problem={record.board?.problem} />}
              <QR value={answerLink(record)} />
              <button className="btn block" onClick={() => void shareOrCopy({ title: 'Swap answer', url: answerLink(record) }, 'Answer link copied')}><Share2 size={18} /> Share the answer</button>
              <p className="small muted">The other side needs this to lock first. After that, everything is read from the chains.</p>
            </section>
          )}

          <dl className="kv">
            <dt>Your side comes back after</dt><dd>{when(record.role === 'maker' ? terms.makerRefund : terms.takerRefund)}</dd>
            <dt>Their side comes back after</dt><dd>{when(record.role === 'maker' ? terms.takerRefund : terms.makerRefund)}</dd>
            <Sent r={record} />
          </dl>
        </>
      )}
      {!accepted && record.txs.length > 0 && <dl className="kv"><Sent r={record} /></dl>}

      {!isOpenSwap(record) && <button className="btn quiet" disabled={busy} onClick={() => { setBusy(true); void removeOffer(id).then(() => go('/swap', true), (e: Error) => toast(e.message, 'error')).finally(() => setBusy(false)); }}><Trash2 size={16} /> Remove from the list</button>}
      {isOpenSwap(record) && <p className="small faint">{locked && !over ? 'A swap with something locked' : 'An offer with coins set aside'} stays in the list until it has ended: the wallet needs it to {locked && !over ? 'collect or refund' : 'bring them back'}.</p>}

      {preview && terms && (
        <Sheet title={preview.kind === 'evm' && preview.stage === 'approve' ? 'First: let the lock take the tokens' : 'Review your lock'} onClose={() => setPreview(null)}>
          <div className="stack">
            <Sides give={give} get={get} />
            {preview.kind === 'utxo' ? (
              <>
                <PlanFlow plan={preview.plan as unknown as TxPlan} />
                <dl className="kv">
                  <dt>Goes into</dt><dd>a lock on {NETS[preview.chain].name} that only the other side’s key and the secret can open, or yours after the refund time</dd>
                  <dt>Network fee</dt><dd>{formatCoin(preview.plan.fee)} {NETS[preview.chain].ticker}</dd>
                </dl>
                {preview.plan.warnings.map((w) => <Banner key={w}>{w}</Banner>)}
              </>
            ) : (
              <dl className="kv">
                <dt>{preview.stage === 'approve' ? 'This allows' : 'This locks'}</dt><dd>{describeItem(give)}</dd>
                <dt>In</dt><dd className="mono">{terms.contracts[preview.plan.net]}</dd>
                <dt>Network</dt><dd>{NETS[preview.plan.net].name}</dd>
                <dt>Fee, at most</dt><dd>{formatUnits(preview.plan.signed.maxFee, 18, 8)} {NETS[preview.plan.net].ticker}</dd>
              </dl>
            )}
            <Fairness role={record.role} terms={terms} />
            <p className="small faint">This is signed already. Holding the button sends exactly this.</p>
            {busy ? <div className="center"><Spinner size={22} /></div> : <HoldButton onConfirm={() => void confirm()}>{preview.kind === 'evm' && preview.stage === 'approve' ? 'Hold to allow' : 'Hold to lock'}</HoldButton>}
          </div>
        </Sheet>
      )}
    </div>
  );
}

/** Everything this wallet sent for a swap, as links. */
function Sent({ r }: { r: SwapRecord }) {
  const names = { lock: 'Your lock', approve: 'Permission for the lock', collect: 'Collected', refund: 'Taken back', aside: 'Set aside', release: 'Taken back' };
  return (
    <>
      {r.txs.map((t) => (
        <span key={t.id} style={{ display: 'contents' }}>
          <dt>{names[t.what]}</dt>
          <dd>{r.demo ? <span className="faint">demo</span> : <a style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} href={link(NETS[t.net].explorer.tx, t.id)} target="_blank" rel="noreferrer noopener">{t.id.slice(0, 10)}… <ExternalLink size={13} /></a>}</dd>
        </span>
      ))}
    </>
  );
}

/** An offer of ours before anybody has taken it: what stands behind it, whether it is on the board, and the ways on from here. */
function Waiting({ r, offer, over }: { r: SwapRecord; offer: SwapOffer; over: boolean }) {
  const [busy, setBusy] = useState<'list' | 'back' | null>(null);
  const aside = isSetAside(r);
  const listed = isListedSwap(r);
  const b = r.board;
  const pageUrl = boardFor().pageUrl;
  const run = (what: 'list' | 'back', job: () => Promise<unknown>) => {
    setBusy(what);
    void job().catch((e: Error) => toast(e.message, 'error')).finally(() => setBusy(null));
  };
  return (
    <section className="card stack">
      <div className="row between">
        <h2 className="h2 row tight">{over && !aside ? <Check size={20} /> : aside ? <ShieldCheck size={20} className="ok" /> : <Megaphone size={20} className="arc" />} {over ? (aside ? 'Coming back' : 'Over') : r.aside ? (listed ? 'Set aside and listed' : 'Set aside') : listed ? 'Open offer, listed' : 'Open offer'}</h2>
        {!over && listed && !!b?.answers && <span className="chip">{b.answers} {b.answers === 1 ? 'answer' : 'answers'}</span>}
      </div>
      <p>{r.last?.text ?? (r.aside ? 'Looking for your coins on the chain…' : 'Nothing is set aside or locked. You review your lock after somebody has taken it.')}</p>
      {!over && (
        <dl className="kv">
          {r.aside && (<><dt>Set aside</dt><dd>{formatCoin(r.aside.value)} {NETS[offer.give.net].ticker}, for this offer only. Not locked: still yours to take back.</dd></>)}
          {rateText(offer) && (<><dt>Rate</dt><dd>{rateText(offer)}</dd></>)}
          <dt>Open until</dt><dd>{when(offer.expires)}{r.aside ? ', then your coins come back by themselves' : ''}</dd>
        </dl>
      )}
      {r.trouble && <Banner kind="warn">{r.trouble} The wallet tries again by itself.</Banner>}
      {!over && b?.problem && <Banner kind={listed ? 'warn' : 'bad'}>{listed ? '' : b.state === 'lost' ? '' : <b>Not on the board. </b>}{b.problem}{r.aside && b.state === 'unlisted' ? ' Your coins are set aside all the same.' : ''}</Banner>}
      {!over && !listed && b?.state !== 'lost' && fitsBoard(offer) && (
        <button className={`btn block ${r.aside ? 'primary' : ''}`} disabled={!!busy} onClick={() => run('list', async () => (await listOnBoard(r.id)) && toast('On the Ordpool board', 'success'))}>{busy === 'list' ? <Spinner /> : <Megaphone size={18} />} {b?.problem ? 'Try the Ordpool board again' : 'List it on Ordpool'}</button>
      )}
      {!over && r.aside && (
        <div className="row">
          <button className="btn grow" disabled={!!busy} onClick={() => run('back', () => takeBack(r.id))}>{busy === 'back' ? <Spinner /> : <Undo2 size={17} />} Take it back</button>
          <button className="btn grow" onClick={() => void shareOrCopy({ title: 'Swap offer', text: `${describeItem(offer.give)} for ${describeItem(offer.want)}`, url: offerLink(r) }, 'Offer link copied')}><Share2 size={17} /> Share</button>
        </div>
      )}
      {!over && listed && !r.demo && <a className="btn sm quiet" href={pageUrl} target="_blank" rel="noreferrer noopener"><ExternalLink size={15} /> See the board on Ordpool</a>}
      {!over && r.aside && <p className="small faint">Keep this wallet open, or come back at least every {Math.floor((offer.takerWindow - POLICY.minTakerWindow) / 3600)} hours, so it can lock for whoever takes the offer.</p>}
    </section>
  );
}

/** One tap instead of a link: the answer goes to the maker through the board. */
function BoardAnswer({ id, problem }: { id: string; problem?: string }) {
  const [busy, setBusy] = useState(false);
  const send = () => {
    setBusy(true);
    void sendAnswer(id).then((ok) => ok && toast('The maker has your answer', 'success'), (e: Error) => toast(e.message, 'error')).finally(() => setBusy(false));
  };
  return (
    <div className="stack tight" style={{ width: '100%' }}>
      {problem && <Banner kind="warn">{problem}</Banner>}
      <button className="btn primary block" disabled={busy} onClick={send}>{busy ? <Spinner /> : <Megaphone size={18} />} {problem ? 'Try again' : 'Send it through the Ordpool board'}</button>
      <p className="small faint">Or send it yourself:</p>
    </div>
  );
}

/** Whether a network can take part in a swap from this wallet today. */
export const canSwap = (net: NetId): boolean => isUtxo(net) || isEvm(net);
