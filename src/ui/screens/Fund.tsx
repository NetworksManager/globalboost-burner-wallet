/** Add funds: one tap to pay this burner from a main wallet, or scan it from another device. */
import { useState } from 'react';
import { ExternalLink, Sparkles, Wallet } from 'lucide-react';
import { formatCoin } from '../../core/format';
import { CHAINS, type ChainId } from '../../core/networks';
import { buildBip21 } from '../../core/uri';
import { dropDemoCoins } from '../../state/actions';
import { toast, useStore } from '../../state/store';
import { ChainTabs } from '../components/inputs';
import { QR } from '../components/QR';
import { Banner, CopyRow, PageHead } from '../components/ui';
import { haptic } from '../haptics';
import { useAccount, useAddresses } from '../hooks';

const PRESETS: Record<ChainId, number[]> = {
  bsty: [25_00000000, 100_00000000, 250_00000000, 500_00000000],
  btc: [10_000, 25_000, 50_000, 100_000],
};

interface InjectedWallets {
  unisat?: { sendBitcoin(address: string, sats: number): Promise<string> };
  btc?: { request(method: string, params: unknown): Promise<unknown> };
}

export function Fund() {
  const [chain, setChain] = useState<ChainId>('bsty');
  const [amount, setAmount] = useState<number>(PRESETS.bsty[1]);
  const account = useAccount();
  const addrs = useAddresses(chain);
  const safe = useStore((s) => s.settings.safeLine[chain]);
  const demo = useStore((s) => s.settings.demo);
  if (!account || !addrs) return null;
  const c = CHAINS[chain];
  const uri = buildBip21({ chain, address: addrs.tr, amount, label: account.name });
  const injected = typeof window !== 'undefined' ? (window as unknown as InjectedWallets) : {};

  const fromExtension = async () => {
    try {
      if (injected.unisat) await injected.unisat.sendBitcoin(addrs.tr, amount);
      else if (injected.btc) await injected.btc.request('sendTransfer', { recipients: [{ address: addrs.tr, amount }] });
      toast('Sent from your browser wallet. It shows up here in a moment.', 'success');
    } catch (e) {
      toast((e as Error).message || 'The browser wallet did not send.', 'error');
    }
  };

  return (
    <div className="stack">
      <PageHead title="Add funds" />
      <ChainTabs value={chain} onChange={(v) => (setChain(v), setAmount(PRESETS[v][1]))} />
      <div className="tips" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }} role="group" aria-label="Amount to add">
        {PRESETS[chain].map((p) => (
          <button key={p} className="tipbtn" style={{ minHeight: 64 }} aria-pressed={amount === p} onClick={() => (haptic('tap'), setAmount(p))}>
            <span className="num" style={{ fontSize: 'var(--t-lg)' }}>{formatCoin(p)}</span>
            <span className="tiny faint">{c.ticker}</span>
          </button>
        ))}
      </div>
      {amount > safe && <Banner kind="warn">That is more than your safe to leave amount of {formatCoin(safe)} {c.ticker}. A burner is for pocket money.</Banner>}

      {demo && <Banner kind="warn"><b>Demo data is on.</b> Use "Drop demo coins" below. Do not send real coins to this address from here.</Banner>}
      <a className="btn primary block" href={uri} onClick={() => haptic('tap')}>
        <Wallet size={18} /> Open my {c.name} wallet
      </a>
      <p className="small faint center" style={{ marginTop: -6 }}>
        Opens the wallet app on this device{chain === 'bsty' ? ' (GlobalBoost Wallet)' : ''} with {formatCoin(amount)} {c.ticker} to this burner filled in.
      </p>
      {chain === 'btc' && (injected.unisat || injected.btc) && (
        <button className="btn block" onClick={() => void fromExtension()}>
          <ExternalLink size={18} /> Pay from my browser wallet
        </button>
      )}
      {demo && (
        <button className="btn block" onClick={() => dropDemoCoins(chain)}>
          <Sparkles size={18} /> Drop demo coins
        </button>
      )}

      <section className="card stack">
        <h2 className="h2">Or scan from another device</h2>
        <QR value={uri} />
        <CopyRow value={addrs.tr} label="Address" />
      </section>
    </div>
  );
}
