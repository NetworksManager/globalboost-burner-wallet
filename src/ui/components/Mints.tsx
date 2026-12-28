/** Inscriptions on their way: the ones that got stuck halfway, and what one of them is waiting for. */
import { useState } from 'react';
import { ChevronRight, Hourglass, Store } from 'lucide-react';
import { formatCoin, inUnits } from '../../core/format';
import { cardOf, keepIt, nameOf, retryMint, takeBack, unfinishedMints } from '../../state/mint';
import { toast, useStore, type OwnMint } from '../../state/store';
import { haptic } from '../haptics';
import { InscriptionArt } from './Media';
import { LocalMode } from './Privacy';
import { InscriptionLine } from './SellSheet';
import { Banner, HoldButton, Sheet, Spinner } from './ui';

/** Mints of this burner whose second half has not reached the network. Rare, and never left unsaid. */
export function UnfinishedMints() {
  useStore((s) => s.mints);
  useStore((s) => s.activeId);
  const [open, setOpen] = useState<string | null>(null);
  const list = unfinishedMints();
  const shown = list.find((m) => m.id === open);
  if (!list.length) return null;
  return (
    <section>
      <h2 className="h2" style={{ marginBottom: 10 }}>Not finished yet</h2>
      <div className="card flush list">
        {list.map((m) => (
          <button className="item" key={m.id} onClick={() => setOpen(m.id)}>
            <span className="badge"><InscriptionArt card={cardOf(m)} /></span>
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="clip" style={{ display: 'block', fontWeight: 650 }}>{nameOf(m)}</span>
              <span className="small faint"><span className="pending-dot" />{m.error ? 'The network said no. Tap to see why' : 'Finishes by itself when the network answers'}</span>
            </span>
            <ChevronRight size={18} className="faint" />
          </button>
        ))}
      </div>
      {shown && <MintSheet m={shown} onClose={() => setOpen(null)} />}
    </section>
  );
}

function MintSheet({ m, onClose }: { m: OwnMint; onClose: () => void }) {
  const [busy, setBusy] = useState<'try' | 'back' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const local = useStore((s) => s.settings.localOnly);
  const run = async (what: 'try' | 'back', job: () => Promise<unknown>, done: string) => {
    setBusy(what);
    setError(null);
    try {
      const out = await job();
      if (out === 'waiting') return setError('Still no answer from the network. It is tried again by itself.');
      toast(done, 'success');
      haptic('success');
      onClose();
    } catch (e) {
      setError((e as Error).message);
      haptic('error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Sheet title="Not finished yet" onClose={() => !busy && onClose()}>
      <div className="stack">
        <InscriptionLine card={cardOf(m)} right={<Hourglass size={20} className="faint" />} />
        {m.stage === 'commit' ? (
          <p className="muted small">The connection broke while it was being sent, and the network has not said whether it arrived. The coins for it are reserved until it has.</p>
        ) : (
          <p className="muted small">{inUnits(m.lock.value, 'bsty')} are set aside for it. What is missing is the second payment, which puts it on the chain. It is signed and kept on this device.</p>
        )}
        {(error ?? m.error) && <Banner kind="bad">{error ?? `The network said: ${m.error}`}</Banner>}
        {local ? <LocalMode compact /> : (
          <>
            <button className="btn primary block" disabled={!!busy} onClick={() => void run('try', () => retryMint(m.id), 'On its way')}>{busy === 'try' && <Spinner />} Finish it now</button>
            {busy === 'back' ? <button className="btn block" disabled><Spinner /> Taking it back</button> : (
              <div className="soft-hold"><HoldButton disabled={!!busy} onConfirm={() => void run('back', () => takeBack(m.id), 'The money is on its way back')}>Hold to give up and take the money back</HoldButton></div>
            )}
            <p className="small faint">Taking it back costs a small network fee. The inscription is then not created, and its content never shows up anywhere.</p>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** On the page of an inscription made here a moment ago: what happens next, and by itself. */
export function MintNote({ id }: { id: string }) {
  const m = useStore((s) => s.mints.find((x) => x.id === id));
  if (!m || m.stage !== 'sent') return null;
  if (m.sell) {
    return (
      <div className="way lead" style={{ cursor: 'default' }}>
        <span className="ico"><Store size={22} /></span>
        <span className="grow"><b>Goes on the market for {formatCoin(m.sell.price)} BSTY</b><span className="small muted">By itself, once the next block has it and this wallet is open</span></span>
        <button className="btn sm" onClick={() => (keepIt(id), toast('It stays with you'))}>Stop</button>
      </div>
    );
  }
  return <Banner><b>Made a moment ago.</b> It is public already. With the next block it gets its number.</Banner>;
}
