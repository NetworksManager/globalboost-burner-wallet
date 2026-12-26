/** Pairing by QR: two phones on the same Wi-Fi or hotspot, one scan each way, no server. */
import { useEffect, useRef, useState } from 'react';
import { QrCode, ScanLine } from 'lucide-react';
import { buildPairLink, parseScanned } from '../../core/uri';
import { answerPairing, startPairing, type PairStart } from '../../mesh/links/pair';
import { joinLink } from '../../state/nearby';
import { toast } from '../../state/store';
import { haptic } from '../haptics';
import { QR } from './QR';
import { Scanner } from './Scanner';
import { Banner, Sheet, Spinner } from './ui';

type Step = { at: 'choose' } | { at: 'show'; start: PairStart } | { at: 'reply'; answer: string } | { at: 'working' };

export function PairSheet({ offer, onClose }: { offer?: string; onClose: (joined: boolean) => void }) {
  const [step, setStep] = useState<Step>(offer ? { at: 'working' } : { at: 'choose' });
  const [scan, setScan] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const cancel = useRef<() => void>(() => undefined);
  const joined = useRef(false);

  const fail = (e: unknown) => {
    if (joined.current) return;
    setError((e as Error).message);
    setStep({ at: 'choose' });
  };
  const finish = (link: Parameters<typeof joinLink>[0]) => {
    joined.current = true;
    joinLink(link);
    haptic('success');
    toast('Connected', 'success');
    onClose(true);
  };

  const show = async () => {
    setError(null);
    setStep({ at: 'working' });
    try {
      const start = await startPairing();
      cancel.current = start.cancel;
      setStep({ at: 'show', start });
    } catch (e) {
      fail(e);
    }
  };
  const answer = async (payload: string) => {
    setError(null);
    setStep({ at: 'working' });
    try {
      const a = await answerPairing(payload);
      cancel.current = a.cancel;
      setStep({ at: 'reply', answer: a.answer });
      finish(await a.link);
    } catch (e) {
      fail(e);
    }
  };
  const read = (value: string) => {
    setScan(false);
    setTyped('');
    const got = parseScanned(value);
    const payload = got.kind === 'pair' ? got.payload : value.trim();
    if (step.at === 'show') {
      const start = step.start;
      setStep({ at: 'working' });
      start.complete(payload).then(finish, fail);
    } else void answer(payload);
  };

  useEffect(() => {
    if (offer) void answer(offer);
    return () => {
      if (!joined.current) cancel.current();
    };
    // Runs once: the offer comes with the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const paste = (
    <details className="more small">
      <summary>No camera? Paste the code instead</summary>
      <div className="row">
        <input className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Paste a pairing link" aria-label="Pairing link" />
        <button className="btn" disabled={!typed.trim()} onClick={() => read(typed)}>Use</button>
      </div>
    </details>
  );

  return (
    <Sheet title="Pair with someone" onClose={() => onClose(false)}>
      <div className="stack">
        {error && <Banner kind="bad">{error}</Banner>}
        {step.at === 'choose' && (
          <>
            <p className="muted">Works between any two browsers, iPhones included, and needs no internet. Both of you have to be on the same Wi-Fi, or one on the hotspot of the other.</p>
            <button className="way lead" onClick={() => void show()}>
              <span className="ico"><QrCode size={22} /></span>
              <span className="grow"><b>Show my code</b><span className="small muted">They scan it, then you scan theirs</span></span>
            </button>
            <button className="way" onClick={() => setScan(true)}>
              <span className="ico"><ScanLine size={22} /></span>
              <span className="grow"><b>Scan their code</b><span className="small muted">Then show them the reply</span></span>
            </button>
            {paste}
          </>
        )}
        {step.at === 'working' && <div className="empty"><Spinner size={26} /></div>}
        {step.at === 'show' && (
          <>
            <QR value={buildPairLink(step.start.offer)} logo={false} />
            <p className="center"><b>1.</b> They scan this code. <b>2.</b> Their screen shows a reply. Scan it to finish.</p>
            <button className="btn primary block" onClick={() => setScan(true)}><ScanLine size={18} /> Scan their reply</button>
            <details className="more small"><summary>Send the code another way</summary><p className="mono faint" data-pair="offer">{buildPairLink(step.start.offer)}</p></details>
            {paste}
          </>
        )}
        {step.at === 'reply' && (
          <>
            <QR value={buildPairLink(step.answer)} logo={false} />
            <p className="center"><b>Almost there.</b> Hold this up so they can scan it. You are connected the moment they do.</p>
            <div className="row tight small faint" style={{ justifyContent: 'center' }}><Spinner size={15} /> Waiting for their scan</div>
            <details className="more small"><summary>Send the reply another way</summary><p className="mono faint" data-pair="answer">{buildPairLink(step.answer)}</p></details>
          </>
        )}
      </div>
      {scan && <Scanner title={step.at === 'show' ? 'Scan their reply' : 'Scan their code'} onClose={() => setScan(false)} onResult={read} />}
    </Sheet>
  );
}
