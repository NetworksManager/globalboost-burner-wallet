/**
 * Every network the burner has an address on: what it holds there, how to
 * receive, and how far this wallet goes on each. Sending appears only where
 * the wallet can really do it; everywhere else the key can be shown in the
 * form that network's own wallets import.
 */
import { gatedUrl } from '../../chain/gate';
import { useEffect, useState } from 'react';
import { ArrowLeftRight, ChevronRight, ExternalLink, KeyRound, Plus, RefreshCw, Send as SendIcon, ShieldCheck } from 'lucide-react';
import type { Collectible } from '../../chain/adapter';
import { link } from '../../chain/adapter';
import { parseEvmAddress } from '../../core/addresses';
import { asset, assetsOn, formatUnits, isEvm, NET_IDS, NETS, parseUnits, type AssetDef, type Level, type NetId } from '../../core/assets';
import type { ExportedKey } from '../../core/chainkeys';
import { formatCoin, shortAddr } from '../../core/format';
import { CHAINS } from '../../core/networks';
import type { TxPlan } from '../../core/tx';
import { ensureProfile, exportKeys, loadNfts, planAlt, planEvm, refreshAllNets, refreshNet, sendAlt, sendEvm, setSafeLine, trackNft, useMulti, type AltChain, type EvmPlan } from '../../state/multi';
import { toast, useStore } from '../../state/store';
import { QR } from '../components/QR';
import { PlanFlow } from '../components/TxPreview';
import { Banner, CopyRow, Field, HoldButton, PageHead, Sheet, Spinner } from '../components/ui';
import { useAccount, useTotals } from '../hooks';
import { go } from '../router';

const LEVEL: Record<Level, [string, string]> = {
  full: ['Send, receive and swap', 'This wallet can do everything here.'],
  watch: ['Receive and watch', 'The burner has an address here and shows what it holds. Sending from this wallet comes in a later version; until then the key opens in any wallet for this network.'],
  address: ['Receive only', 'The burner has an address here. The balance cannot be read from a browser.'],
};
const GROUPS: Level[] = ['full', 'watch', 'address'];

/** An amount, hidden in privacy mode like every other amount in the wallet. */
function Units({ amount, decimals, max = 6 }: { amount: bigint | null; decimals: number; max?: number }) {
  const privacy = useStore((s) => s.settings.privacy);
  if (amount === null) return <span className="faint">…</span>;
  return <>{privacy ? '••••' : formatUnits(amount, decimals, max)}</>;
}

function HomeBalance({ chain }: { chain: 'bsty' | 'btc' }) {
  const t = useTotals(chain);
  const privacy = useStore((s) => s.settings.privacy);
  return <>{privacy ? '••••' : formatCoin(t.total, { max: 6 })}</>;
}

export function Assets() {
  const account = useAccount();
  const balances = useMulti((s) => (account ? s.balances[account.id] : undefined));
  const errors = useMulti((s) => s.errors);
  const gaps = useMulti((s) => s.gaps);
  const loading = useMulti((s) => s.loading);
  const demo = useStore((s) => s.settings.demo);
  useEffect(() => {
    if (account) void ensureProfile(account.id).then(() => refreshAllNets(account.id));
  }, [account?.id, demo]);
  if (!account) return null;
  const busy = NET_IDS.some((n) => loading[`${account.id}:${n}`]);
  return (
    <div className="stack">
      <div className="row between">
        <h1 className="h1">All networks</h1>
        <button className="iconbtn" aria-label="Refresh" onClick={() => void refreshAllNets(account.id)}>{busy ? <Spinner /> : <RefreshCw size={19} />}</button>
      </div>
      <p className="small muted">One burner, one key in this browser, an address on every network below. Each network says how far this wallet goes on it.</p>
      <button className="btn primary block" onClick={() => go('/swap')}><ArrowLeftRight size={18} /> Swap between networks</button>
      {GROUPS.map((level) => (
        <section className="stack tight" key={level}>
          <div className="section-head"><h2 className="h2">{LEVEL[level][0]}</h2></div>
          <div className="card flush list">
            {NET_IDS.filter((n) => NETS[n].level === level).map((n) => {
              const def = NETS[n];
              const home = n === 'bsty' || n === 'btc';
              const tokens = assetsOn(n).filter((a) => a.kind === 'token' && BigInt(balances?.[a.id]?.amount ?? '0') > 0n);
              return (
                <button className="item" key={n} onClick={() => go(`/assets/${n}`)}>
                  <span className="badge mono" style={{ fontSize: 11, fontWeight: 700 }}>{def.ticker}</span>
                  <span className="grow">
                    <span style={{ fontWeight: 650 }}>{def.name}</span>
                    <span className="small faint clip" style={{ display: 'block' }}>
                      {gaps[`${account.id}:${n}`] ? 'Some tokens could not be read' : errors[`${account.id}:${n}`] ? 'Could not load' : tokens.length ? tokens.map((a) => a.ticker).join(', ') + ' and ' + def.ticker : level === 'address' ? 'Balance hidden by design' : def.ticker}
                    </span>
                  </span>
                  <span className="num" style={{ fontSize: 'var(--t-md)' }}>
                    {home ? <HomeBalance chain={n} /> : level === 'address' ? '' : <Units amount={balances?.[n] ? BigInt(balances[n].amount) : null} decimals={def.decimals} />}
                  </span>
                  <ChevronRight size={18} className="faint" />
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

/* ---------------- one network ---------------- */

export function AssetPage({ net }: { net: NetId }) {
  const account = useAccount();
  const def = NETS[net];
  const profile = useMulti((s) => (account ? s.profiles[account.id] : undefined));
  const balances = useMulti((s) => (account ? s.balances[account.id] : undefined));
  const error = useMulti((s) => (account ? s.errors[`${account.id}:${net}`] : undefined));
  const [open, setOpen] = useState<AssetDef | null>(null);
  const [keys, setKeys] = useState<ExportedKey[] | null>(null);
  const home = net === 'bsty' || net === 'btc';
  useEffect(() => {
    if (account) void ensureProfile(account.id).then(() => refreshNet(account.id, net));
  }, [account?.id, net]);
  if (!account) return null;
  const address = profile?.[net];
  return (
    <div className="stack">
      <PageHead title={def.name} />
      <section className="card stack center">
        <div className="row tight" style={{ justifyContent: 'center' }}>
          <span className="chip">{LEVEL[def.level][0]}</span>
        </div>
        {address ? (
          <>
            <QR value={address} />
            <CopyRow value={address} label={`${def.name} address`} />
          </>
        ) : (
          <Spinner size={22} />
        )}
        <p className="small muted">{LEVEL[def.level][1]}</p>
        {def.note && <Banner>{def.note}</Banner>}
      </section>

      {home ? (
        <button className="btn block" onClick={() => go('/')}>{def.name} lives on the home screen, with its inscriptions <ChevronRight size={16} /></button>
      ) : def.level !== 'address' ? (
        <section className="card flush list">
          {error && <div style={{ padding: 12 }}><Banner kind="bad">{error}</Banner></div>}
          {assetsOn(net).map((a) => (
            <button className="item" key={a.id} onClick={() => setOpen(a)}>
              <span className="badge mono" style={{ fontSize: 11, fontWeight: 700 }}>{a.ticker}</span>
              <span className="grow">
                <span style={{ fontWeight: 650 }}>{a.name}</span>
                {a.contract && <span className="small faint mono clip" style={{ display: 'block' }}>{shortAddr(a.contract)}</span>}
              </span>
              <span className="num" style={{ fontSize: 'var(--t-md)' }}><Units amount={balances?.[a.id] ? BigInt(balances[a.id].amount) : null} decimals={a.decimals} /></span>
              <ChevronRight size={18} className="faint" />
            </button>
          ))}
        </section>
      ) : null}

      {(net === 'ltc' || net === 'doge') && <button className="btn block" onClick={() => go(`/swap/new?give=${net}&want=bsty`)}><ArrowLeftRight size={17} /> Swap {def.ticker} for BSTY</button>}

      {isEvm(net) && <Nfts net={net} accountId={account.id} />}

      <section className="card stack">
        <h2 className="h2 row tight"><KeyRound size={18} /> The key for {def.name}</h2>
        <p className="small muted">
          {def.key === 'root' ? 'This network uses the burner’s own key.' : 'This network uses a key derived from the burner’s secret, separate from every other network.'} Shown here, it imports into any {def.name} wallet, so nothing you receive depends on this page.
        </p>
        {keys ? (
          <>
            <Banner kind="warn">Anyone who sees this can spend what the burner holds on {def.name}. Nobody who helps you will ever need it.</Banner>
            {keys.map((k) => <Field key={k.label} label={k.label}><CopyRow value={k.value} label={k.label} /></Field>)}
            <button className="btn" onClick={() => setKeys(null)}>Hide</button>
          </>
        ) : (
          <HoldButton onConfirm={() => void exportKeys(account.id, net).then(setKeys, (e: Error) => toast(e.message, 'error'))}>Hold to show the key</HoldButton>
        )}
        {address && def.level !== 'address' && (
          <a className="btn quiet sm" href={link(def.explorer.address, address)} target="_blank" rel="noreferrer noopener"><ExternalLink size={15} /> View this address in an explorer</a>
        )}
      </section>

      {open && <AssetSheet a={open} accountId={account.id} balance={balances?.[open.id] ? BigInt(balances[open.id].amount) : null} onClose={() => setOpen(null)} />}
    </div>
  );
}

/* ---------------- one asset: its safe line, and sending where the wallet can ---------------- */

type Plan = { kind: 'evm'; plan: EvmPlan } | { kind: 'alt'; plan: TxPlan<AltChain> };

function AssetSheet({ a, accountId, balance, onClose }: { a: AssetDef; accountId: string; balance: bigint | null; onClose: () => void }) {
  const def = NETS[a.net];
  const safe = useMulti((s) => s.safe[a.id]);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [line, setLine] = useState(safe ? formatUnits(BigInt(safe), a.decimals).replace(/,/g, '') : '');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState('');
  const canSend = def.level === 'full';
  const units = parseUnits(amount, a.decimals);
  const over = balance !== null && safe && balance > BigInt(safe);

  const review = async () => {
    setBusy(true);
    try {
      if (isEvm(a.net)) {
        const dest = parseEvmAddress(to);
        if (!dest) throw new Error(`That is not a ${def.name} address. A mistyped letter is caught by its capital letters.`);
        if (!units || units <= 0n) throw new Error('Enter an amount.');
        setPlan({ kind: 'evm', plan: await planEvm(accountId, a.net, a.kind === 'native' ? { kind: 'coin', to: dest, amount: units } : { kind: 'token', contract: a.contract!, to: dest, amount: units }) });
      } else {
        if (!units || units <= 0n) throw new Error('Enter an amount.');
        setPlan({ kind: 'alt', plan: await planAlt(accountId, a.net as AltChain, to, Number(units)) });
      }
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      setSent(plan.kind === 'evm' ? await sendEvm(plan.plan) : await sendAlt(accountId, plan.plan));
    } catch (e) {
      toast((e as Error).message || 'The network did not accept the transaction.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Sheet title="Sent" onClose={onClose}>
        <div className="stack">
          <p className="muted">On its way. It shows in the balance once the network has it.</p>
          <a className="btn quiet" href={link(def.explorer.tx, sent)} target="_blank" rel="noreferrer noopener"><ExternalLink size={15} /> View in explorer</a>
          <button className="btn primary" onClick={onClose}>Done</button>
        </div>
      </Sheet>
    );
  }
  if (plan) {
    return (
      <Sheet title="Review" onClose={() => setPlan(null)}>
        <div className="stack">
          {plan.kind === 'evm' ? (
            <dl className="kv">
              <dt>You send</dt><dd>{formatUnits(units ?? 0n, a.decimals)} {a.ticker}</dd>
              <dt>To</dt><dd className="mono">{to.trim()}</dd>
              <dt>Network</dt><dd>{def.name} (chain {plan.plan.tx.chainId})</dd>
              <dt>Fee, at most</dt><dd>{formatUnits(plan.plan.signed.maxFee, def.decimals, 8)} {def.ticker}</dd>
              {a.kind === 'token' && (<><dt>Token contract</dt><dd className="mono">{shortAddr(a.contract!)}</dd></>)}
            </dl>
          ) : (
            <>
              <PlanFlow plan={plan.plan as unknown as TxPlan} />
              <dl className="kv"><dt>Fee</dt><dd>{formatCoin(plan.plan.fee)} {def.ticker}</dd></dl>
              {plan.plan.warnings.map((w) => <Banner key={w} kind="warn">{w}</Banner>)}
            </>
          )}
          <p className="small faint">This is signed already. Holding the button sends exactly this and nothing else.</p>
          {busy ? <div className="center"><Spinner size={22} /></div> : <HoldButton onConfirm={() => void send()}>Hold to send</HoldButton>}
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet title={`${a.ticker} on ${def.name}`} onClose={onClose}>
      <div className="stack">
        <div className="num" style={{ fontSize: 'var(--t-2xl)' }}><Units amount={balance} decimals={a.decimals} max={8} /> <span className="ticker">{a.ticker}</span></div>
        {over && <Banner kind="warn">This is more than you set as safe to leave in a browser. Consider moving the rest out.</Banner>}
        <Field label="Safe to leave" hint={`How much ${a.ticker} you are comfortable keeping in a browser. More than this warms the burner. Empty: no line.`}>
          <div className="row">
            <input className="input grow" inputMode="decimal" value={line} onChange={(e) => setLine(e.target.value)} placeholder="No line" />
            <button className="btn" onClick={() => { setSafeLine(a.id, line.trim() ? parseUnits(line, a.decimals) : null); toast('Saved', 'success'); }}><ShieldCheck size={16} /> Save</button>
          </div>
        </Field>
        {canSend ? (
          <>
            <Field label="To"><input className="input mono" autoCapitalize="none" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value)} placeholder={`${def.name} address`} /></Field>
            <Field label="Amount" error={amount && units === null ? `Up to ${a.decimals} decimal places.` : null}>
              <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
            </Field>
            {isEvm(a.net) && a.kind === 'token' && <p className="small faint">The network fee is paid in {def.ticker}, not in {a.ticker}.</p>}
            <button className="btn primary block" disabled={busy || !to.trim() || !amount.trim()} onClick={() => void review()}>{busy ? <Spinner /> : <SendIcon size={17} />} Review</button>
          </>
        ) : (
          <Banner>Sending {a.ticker} from this wallet is not built yet. To move it, show the key for {def.name} below and open it in a {def.name} wallet.</Banner>
        )}
      </div>
    </Sheet>
  );
}

/* ---------------- NFTs on an EVM network ---------------- */

function Nfts({ net, accountId }: { net: Extract<NetId, 'eth' | 'bsc' | 'avax' | 'hyper' | 'hedera'>; accountId: string }) {
  const tracked = useMulti((s) => s.tracked[accountId]);
  const [items, setItems] = useState<Collectible[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [contract, setContract] = useState('');
  const [tokenId, setTokenId] = useState('');
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Collectible | null>(null);
  const [to, setTo] = useState('');
  const [plan, setPlan] = useState<EvmPlan | null>(null);
  const def = NETS[net];
  useEffect(() => {
    let live = true;
    void loadNfts(accountId, net).then((x) => live && setItems(x), () => live && setItems([]));
    return () => { live = false; };
  }, [accountId, net, tracked]);

  const add = async () => {
    setBusy(true);
    try {
      await trackNft(accountId, net, contract, tokenId);
      setAdding(false);
      setContract('');
      setTokenId('');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const review = async () => {
    const dest = parseEvmAddress(to);
    if (!picked || !dest) return toast(`That is not a ${def.name} address.`, 'error');
    setBusy(true);
    try {
      setPlan(await planEvm(accountId, net, picked.kind === 'erc1155' ? { kind: 'multi', contract: picked.contract!, tokenId: picked.tokenId!, amount: 1n, to: dest } : { kind: 'nft', contract: picked.contract!, tokenId: picked.tokenId!, to: dest }));
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const close = () => { setPicked(null); setPlan(null); setTo(''); };

  return (
    <section className="card stack">
      <div className="row between">
        <h2 className="h2">NFTs on {def.name}</h2>
        <button className="btn sm" onClick={() => setAdding(true)}><Plus size={16} /> Add</button>
      </div>
      {items === null ? <Spinner /> : items.length === 0 ? (
        <p className="small muted">A network server cannot list the NFTs of an address, and this wallet does not hand your address to an index to find out. Add the ones you hold by contract and token id; each is checked on the chain before it shows here. NFTs are never spent as money.</p>
      ) : (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 10 }}>
          {items.map((c) => (
            <button key={c.id} className="media-tile" onClick={() => setPicked(c)} style={{ textAlign: 'left' }}>
              {c.image && gatedUrl(c.image) ? <img src={c.image} alt="" loading="lazy" referrerPolicy="no-referrer" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 10 }} /> : <div className="badge" style={{ width: '100%', aspectRatio: '1' }}>#{String(c.tokenId)}</div>}
              <span className="small clip" style={{ display: 'block', marginTop: 4 }}>{c.title ?? `#${c.tokenId}`}</span>
            </button>
          ))}
        </div>
      )}
      {adding && (
        <Sheet title={`Add an NFT on ${def.name}`} onClose={() => setAdding(false)}>
          <div className="stack">
            <Field label="Contract address"><input className="input mono" autoCapitalize="none" spellCheck={false} value={contract} onChange={(e) => setContract(e.target.value)} placeholder="0x…" /></Field>
            <Field label="Token id"><input className="input" inputMode="numeric" value={tokenId} onChange={(e) => setTokenId(e.target.value)} /></Field>
            <button className="btn primary block" disabled={busy} onClick={() => void add()}>{busy ? <Spinner /> : null} Check on chain and add</button>
          </div>
        </Sheet>
      )}
      {picked && (
        <Sheet title={picked.title ?? `Token #${picked.tokenId}`} onClose={close}>
          <div className="stack">
            {picked.image && gatedUrl(picked.image) && <img src={picked.image} alt="" referrerPolicy="no-referrer" style={{ width: '100%', borderRadius: 14 }} />}
            <dl className="kv">
              <dt>Contract</dt><dd className="mono">{shortAddr(picked.contract ?? '')}</dd>
              <dt>Token id</dt><dd>{String(picked.tokenId)}</dd>
              <dt>Standard</dt><dd>{picked.kind === 'erc1155' ? `ERC-1155, you hold ${picked.amount}` : 'ERC-721'}</dd>
            </dl>
            {plan ? (
              <>
                <dl className="kv">
                  <dt>Send to</dt><dd className="mono">{to.trim()}</dd>
                  <dt>Fee, at most</dt><dd>{formatUnits(plan.signed.maxFee, def.decimals, 8)} {def.ticker}</dd>
                </dl>
                {busy ? <Spinner /> : <HoldButton onConfirm={() => { setBusy(true); void sendEvm(plan).then(() => { toast('NFT sent', 'success'); close(); }, (e: Error) => toast(e.message, 'error')).finally(() => setBusy(false)); }}>Hold to send this NFT</HoldButton>}
              </>
            ) : (
              <>
                <Field label="Send to"><input className="input mono" autoCapitalize="none" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value)} placeholder={`${def.name} address`} /></Field>
                <div className="row">
                  <button className="btn grow" disabled={busy || !to.trim()} onClick={() => void review()}>{busy ? <Spinner /> : <SendIcon size={16} />} Review</button>
                  <button className="btn primary grow" onClick={() => go(`/swap/new?give=nft&net=${net}&contract=${picked.contract}&id=${picked.tokenId}`)}><ArrowLeftRight size={16} /> Swap it</button>
                </div>
              </>
            )}
          </div>
        </Sheet>
      )}
    </section>
  );
}

/** For other screens: the name of an asset by id, or the id itself. */
export const assetName = (id: string): string => asset(id)?.name ?? CHAINS[id as 'bsty']?.name ?? id;
