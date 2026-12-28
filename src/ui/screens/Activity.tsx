/** Activity: a live feed of everything this burner did, on both chains, with privacy mode. */
import { useMemo, useState } from 'react';
import { ExternalLink, KeyRound, MessageSquareLock, RefreshCw, Sparkles, Store, Timer } from 'lucide-react';
import { providerFor } from '../../chain';
import type { HistoryItem } from '../../chain/types';
import { dateTime, formatCoin, inUnits, shortAddr, timeAgo } from '../../core/format';
import { CHAINS } from '../../core/networks';
import { SETTLEMENT, settlementOf } from '../../core/privacy';
import { refresh } from '../../state/actions';
import { useStore, type LocalEvent } from '../../state/store';
import { InscriptionArt } from '../components/Media';
import { SettlementChip } from '../components/Privacy';
import { copyText, Empty, Segmented, Sheet, Spinner } from '../components/ui';
import { useChain } from '../hooks';
import { go, useRoute } from '../router';
import { ActivityRow, mintTitle } from './Home';

type Filter = 'all' | 'bsty' | 'btc' | 'ordinals';
const LOCAL_ICON: Partial<Record<LocalEvent['kind'], typeof Sparkles>> = { created: Sparkles, imported: KeyRound, note: MessageSquareLock, session: Timer, backup: KeyRound, security: KeyRound, shared: Sparkles, claimed: Sparkles, listed: Store, delisted: Store };

export function Activity() {
  const route = useRoute();
  const [filter, setFilter] = useState<Filter>('all');
  const bsty = useChain('bsty');
  const btc = useChain('btc');
  const events = useStore((s) => s.events);
  const activeId = useStore((s) => s.activeId);
  const privacy = useStore((s) => s.settings.privacy);
  const demo = useStore((s) => s.settings.demo);
  const local = useStore((s) => s.settings.localOnly);
  const held = useStore((s) => s.held);
  const openTx = route.query.get('tx');

  const rows = useMemo(() => {
    type Row = { key: string; time: number; tx?: HistoryItem; ev?: LocalEvent };
    const out: Row[] = [];
    for (const h of [...bsty.history, ...btc.history]) {
      if (filter === 'bsty' && h.chain !== 'bsty') continue;
      if (filter === 'btc' && h.chain !== 'btc') continue;
      if (filter === 'ordinals' && h.inscriptions.length === 0) continue;
      out.push({ key: h.chain + h.txid, time: h.confirmed ? (h.time ?? 0) : Number.MAX_SAFE_INTEGER, tx: h });
    }
    // Local events that are not already a transaction row (keys, notes, sessions).
    if (filter === 'all') for (const e of events) if (e.accountId === activeId && !e.txid) out.push({ key: e.id, time: e.time, ev: e });
    return out.sort((a, b) => b.time - a.time);
  }, [bsty.history, btc.history, events, activeId, filter]);

  const selected = openTx ? [...bsty.history, ...btc.history].find((h) => h.txid === openTx) : null;
  const trade = events.find((e) => e.txid && e.txid === openTx && (e.kind === 'bought' || e.kind === 'sold' || e.kind === 'minted'))?.kind;
  const at = selected ? settlementOf({ confirmed: selected.confirmed, held: held.some((h) => h.txid === selected.txid) }) : 'settled';
  const updated = Math.max(bsty.updatedAt, btc.updatedAt);
  const loading = bsty.loading || btc.loading;

  return (
    <div className="stack">
      <div className="row between">
        <h1 className="h1">Activity</h1>
        <span className="row tight">
          <button className="iconbtn" aria-label="Refresh" onClick={() => void refresh(undefined, undefined, { force: true })}>{loading ? <Spinner /> : <RefreshCw size={19} />}</button>
        </span>
      </div>
      <div className="small faint row tight">
        <span className="pending-dot" style={{ background: local ? 'var(--arc)' : 'var(--ok)' }} /> {local ? 'Local mode, not updating' : 'Live'}{updated ? `, checked ${timeAgo(updated / 1000)}` : ''}
      </div>
      <Segmented<Filter> label="Show" value={filter} onChange={setFilter} options={[['all', 'All'], ['bsty', 'BSTY'], ['btc', 'BTC'], ['ordinals', 'Ordinals']]} />
      <div className="card flush">
        {rows.length === 0 ? (
          <Empty title="Nothing yet"><p className="small">Payments, inscriptions, notes and sessions show up here as they happen.</p></Empty>
        ) : (
          <div className="list">
            {rows.map((r) =>
              r.tx ? (
                <ActivityRow key={r.key} h={r.tx} onClick={() => go(`/activity?tx=${r.tx!.txid}`, true)} />
              ) : (
                <LocalRow key={r.key} e={r.ev!} />
              ),
            )}
          </div>
        )}
      </div>

      {selected && (
        <Sheet title={trade === 'minted' ? mintTitle(selected) : trade === 'sold' ? 'Sold' : trade === 'bought' ? 'Bought' : selected.delta > 0 ? 'Received' : 'Sent'} onClose={() => go('/activity', true)}>
          <div className="summary">
            <div className="num">{privacy ? '••••' : `${selected.delta > 0 ? '+' : ''}${formatCoin(selected.delta)}`} {CHAINS[selected.chain].ticker}</div>
            <div className="small muted" style={{ marginTop: 8 }}>
              <SettlementChip at={at} /> <span style={{ marginLeft: 6 }}>{selected.confirmed && selected.time ? dateTime(selected.time) : ''}</span>
            </div>
            <div className="small faint" style={{ marginTop: 6 }}>{SETTLEMENT[at].text}</div>
          </div>
          {selected.inscriptions.length > 0 && (
            <div className="row tight wrap" style={{ justifyContent: 'center', marginBottom: 16 }}>
              {selected.inscriptions.map((i) => (
                <button key={i.id} style={{ width: 84, height: 84, borderRadius: 12, overflow: 'hidden', border: '1px solid var(--line)' }} onClick={() => go(`/ordinals/${selected.chain}/${i.id}`)} aria-label="Open inscription">
                  <InscriptionArt card={{ chain: selected.chain, id: i.id, kind: (i.kind as never) ?? 'image' }} />
                </button>
              ))}
            </div>
          )}
          <dl className="kv">
            <dt>Network</dt>
            <dd>{CHAINS[selected.chain].name}</dd>
            {selected.others.length > 0 && (<><dt>{selected.delta > 0 ? 'From' : 'To'}</dt><dd className="mono">{privacy ? '••••••' : selected.others.map((a) => shortAddr(a)).join(', ')}</dd></>)}
            {selected.fee !== null && selected.delta < 0 && (<><dt>Network fee</dt><dd>{inUnits(selected.fee, selected.chain)}</dd></>)}
            {selected.height && (<><dt>Block</dt><dd>{selected.height.toLocaleString('en-US')}</dd></>)}
            <dt>Transaction</dt>
            <dd><button className="linkbtn mono" onClick={() => void copyText(selected.txid, 'Transaction id copied')}>{selected.txid.slice(0, 10)}…{selected.txid.slice(-8)}</button></dd>
          </dl>
          {!demo && !local && at !== 'hand' && (
            <a className="btn block" style={{ marginTop: 16 }} href={providerFor(selected.chain).explorerTx(selected.txid)} target="_blank" rel="noreferrer noopener"><ExternalLink size={17} /> View in explorer</a>
          )}
        </Sheet>
      )}
    </div>
  );
}

function LocalRow({ e }: { e: LocalEvent }) {
  const Icon = LOCAL_ICON[e.kind] ?? Sparkles;
  return (
    <div className="item">
      <span className="badge"><Icon size={19} /></span>
      <span className="grow">
        <span style={{ fontWeight: 650 }}>{e.text}</span>
        <span className="small faint" style={{ display: 'block' }}>{timeAgo(e.time)}</span>
      </span>
    </div>
  );
}
