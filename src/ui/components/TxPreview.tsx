/**
 * Transaction preview. Shows exactly what the already-signed transaction
 * does: every coin going in, every output coming out, the fee, and where any
 * inscription lands. Holding the button broadcasts that same transaction.
 */
import { useState } from 'react';
import { ArrowDown, Check, ExternalLink, Lock, MessageSquareLock, TriangleAlert } from 'lucide-react';
import { providerFor } from '../../chain';
import { feeRateLabel, formatCoin, inUnits, shortAddr, shortId } from '../../core/format';
import { ADDR_TYPE_LABEL, CHAINS } from '../../core/networks';
import type { TxPlan } from '../../core/tx';
import { useStore } from '../../state/store';
import { haptic } from '../haptics';
import { copyText, HoldButton, Sheet, Spinner } from './ui';

interface Props {
  plan: TxPlan;
  title?: string;
  /** Spendable balance before this transaction, to show what is left. */
  spendableBefore?: number;
  noteText?: string;
  onSend: () => Promise<string>;
  onClose: (sentTxid?: string) => void;
}

/** Every coin going in and every output coming out. */
export function PlanFlow({ plan }: { plan: TxPlan }) {
  return (
    <div className="flow" aria-label="What this transaction does">
      {plan.inputs.map((i) => (
        <div className="io" key={`${i.txid}:${i.vout}`}>
          <span className="chip">{i.inscriptions.length ? 'Inscription coin' : `${ADDR_TYPE_LABEL[i.type]} coin`}</span>
          <span className="mono faint clip">{shortId(i.txid)}:{i.vout}</span>
          <span className="v">{formatCoin(i.value)}</span>
        </div>
      ))}
      <div className="arrow"><ArrowDown size={16} /></div>
      {plan.outputs.map((o, n) => (
        <div className={`io ${o.role === 'note' ? '' : o.mine ? 'out-mine' : 'out-other'}`} key={n}>
          {o.role === 'note' ? (
            <>
              <MessageSquareLock size={16} className="arc" />
              <span className="grow">Private note, readable only by the recipient</span>
            </>
          ) : (
            <>
              <span className={`chip ${o.mine ? 'cool' : plan.chain}`}>{o.role === 'change' ? 'Change, back to you' : o.inscriptions.length ? 'Inscription to' : o.mine ? 'To yourself' : 'To'}</span>
              <span className="mono clip">{shortAddr(o.address ?? '')}</span>
              <span className="v">{formatCoin(o.value)}</span>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

export function TxPreview({ plan, title = 'Review', spendableBefore, noteText, onSend, onClose }: Props) {
  const [stage, setStage] = useState<'review' | 'sending' | 'sent' | 'error'>('review');
  const [error, setError] = useState('');
  const [txid, setTxid] = useState('');
  const demo = useStore((s) => s.settings.demo);
  // Signed, but there was no connection: it waits in this browser and goes out by itself.
  const held = useStore((s) => s.held.some((h) => h.txid === plan.txid));
  const c = CHAINS[plan.chain];
  const others = plan.outputs.filter((o) => !o.mine && o.address);
  const movingOrdinals = others.flatMap((o) => o.inscriptions);
  const headline = plan.kind === 'inscription' ? (movingOrdinals.length > 1 ? `${movingOrdinals.length} inscriptions` : 'Inscription') : `${formatCoin(plan.sent)} ${c.ticker}`;
  const left = spendableBefore !== undefined ? Math.max(0, spendableBefore - plan.inputs.filter((i) => i.inscriptions.length === 0).reduce((n, i) => n + i.value, 0) + plan.outputs.filter((o) => o.mine && o.inscriptions.length === 0).reduce((n, o) => n + o.value, 0)) : undefined;

  const send = async () => {
    setStage('sending');
    try {
      const id = await onSend();
      setTxid(id);
      setStage('sent');
      haptic('success');
    } catch (e) {
      setError((e as Error).message || 'The network did not accept the transaction.');
      setStage('error');
      haptic('error');
    }
  };

  if (stage === 'sent') {
    return (
      <Sheet title={held ? 'Signed and waiting' : 'Sent'} onClose={() => onClose(txid)}>
        <div className="stack center" style={{ alignItems: 'center', padding: '8px 0 4px' }}>
          <div className="tick-in" style={{ width: 72, height: 72, borderRadius: '50%', background: 'var(--ok-soft)', color: 'var(--ok)', display: 'grid', placeItems: 'center' }}>
            <Check size={38} strokeWidth={2.6} />
          </div>
          <div>
            <div className="num" style={{ fontSize: 'var(--t-2xl)' }}>{headline}</div>
            <p className="muted" style={{ marginTop: 6 }}>
              {held
                ? 'There is no connection right now. The payment is signed and kept here, and goes out as soon as this device is back online.'
                : `On its way${others[0]?.address ? ` to ${shortAddr(others[0].address)}` : ''}. It confirms with the next block.`}
            </p>
          </div>
          <button className="btn sm ghost" onClick={() => void copyText(txid, 'Transaction id copied')}>
            <span className="mono">{shortId(txid)}</span>
          </button>
          {!demo && !held && (
            <a className="btn sm quiet" href={providerFor(plan.chain).explorerTx(txid)} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={15} /> View in explorer
            </a>
          )}
          <button className="btn primary block" onClick={() => onClose(txid)}>Done</button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet title={title} onClose={() => stage !== 'sending' && onClose()}>
      <div className="summary">
        <div className="small muted">{plan.kind === 'sweep' ? 'Sweeping out' : 'You send'}</div>
        <div className="num" style={{ marginTop: 6 }}>{headline}</div>
        <div className="small muted" style={{ marginTop: 8 }}>
          plus {inUnits(plan.fee, plan.chain)} network fee
        </div>
      </div>

      <PlanFlow plan={plan} />

      <dl className="kv" style={{ margin: 'var(--s-4) 2px' }}>
        <dt>Network</dt>
        <dd>{c.name}</dd>
        <dt>Network fee</dt>
        <dd>{inUnits(plan.fee, plan.chain)} at {feeRateLabel(plan.feeRate, plan.chain)}</dd>
        {left !== undefined && (
          <>
            <dt>Left to spend after</dt>
            <dd>{formatCoin(left)} {c.ticker}</dd>
          </>
        )}
        {noteText && (
          <>
            <dt>Your note</dt>
            <dd>{noteText}</dd>
          </>
        )}
      </dl>

      {plan.warnings.map((w) => (
        <div className="banner warn" key={w} style={{ marginBottom: 8 }}>
          <TriangleAlert size={18} />
          <div>{w}</div>
        </div>
      ))}
      {stage === 'error' && (
        <div className="banner bad" role="alert" style={{ marginBottom: 8 }}>
          <TriangleAlert size={18} />
          <div>Not sent. {error}</div>
        </div>
      )}

      <details className="more small">
        <summary>Technical details</summary>
        <dl className="kv">
          <dt>Transaction id</dt>
          <dd className="mono">{plan.txid}</dd>
          <dt>Size</dt>
          <dd>{plan.vsize} vB, {plan.inputs.length} in, {plan.outputs.length} out</dd>
          <dt>Signed in</dt>
          <dd>this browser</dd>
        </dl>
        <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => void copyText(plan.hex, 'Signed transaction copied')}>Copy signed transaction</button>
      </details>

      {/* Pinned to the bottom of the sheet so the confirm step is always in reach, however long the list above. */}
      <div className="sheet-foot">
        {stage === 'sending' ? (
          <button className="btn primary block" disabled><Spinner /> Sending</button>
        ) : (
          <HoldButton onConfirm={() => void send()}>
            <Lock size={17} /> Hold to {demo ? 'send (demo)' : 'send'}
          </HoldButton>
        )}
      </div>
    </Sheet>
  );
}
