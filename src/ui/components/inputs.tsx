/** Inputs used by every screen that moves value: recipient, amount and fee. */
import { useState } from 'react';
import { ClipboardPaste, ScanLine } from 'lucide-react';
import { feeRateLabel, formatCoin, parseCoin, shortAddr } from '../../core/format';
import { parseAddress } from '../../core/keys';
import { CHAINS, type ChainId } from '../../core/networks';
import { parseScanned, type PayRequest } from '../../core/uri';
import { toast, useStore, type Settings } from '../../state/store';
import { useChain } from '../hooks';
import { haptic } from '../haptics';
import { Scanner } from './Scanner';
import { Field, Segmented } from './ui';

interface AddressProps {
  chain: ChainId;
  value: string;
  onChange: (v: string) => void;
  /** Called when a scanned or pasted code is a whole payment request. */
  onRequest?: (r: PayRequest) => void;
  label?: string;
  recents?: boolean;
}

export function AddressInput({ chain, value, onChange, onRequest, label = 'To', recents = true }: AddressProps) {
  const [scan, setScan] = useState(false);
  const list = useStore((s) => s.recents);
  const c = CHAINS[chain];
  const trimmed = value.trim();
  const valid = trimmed ? !!parseAddress(trimmed, chain) : null;
  const other = trimmed && !valid ? parseScanned(trimmed) : null;
  const wrongChain = other?.kind === 'pay' && other.request.chain !== chain;

  const take = (text: string) => {
    const parsed = parseScanned(text);
    if (parsed.kind === 'pay') {
      if (onRequest) onRequest(parsed.request);
      else onChange(parsed.request.address);
      haptic('success');
    } else {
      onChange(text.trim());
      if (parsed.kind === 'unknown') toast('That does not look like an address or a payment request.', 'error');
    }
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) take(text);
    } catch {
      toast('Paste is not allowed here. Press and hold in the field instead.');
    }
  };

  const mine = recents ? list.filter((r) => r.chain === chain).slice(0, 4) : [];
  return (
    <Field
      label={label}
      error={trimmed && valid === false ? (wrongChain ? `That is a ${CHAINS[other.request.chain].name} address. Switch network to pay it.` : `That is not a ${c.name} address.`) : null}
      hint={!trimmed && mine.length === 0 ? `A ${c.name} address, or scan a code` : undefined}
    >
      <div className="input-wrap">
        <input
          className="input mono"
          value={value}
          onChange={(e) => (/[:?#]/.test(e.target.value) ? take(e.target.value) : onChange(e.target.value))}
          placeholder={chain === 'bsty' ? 'gb1p…' : 'bc1p…'}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={valid === false}
        />
        <span className="trail">
          <button type="button" className="iconbtn" onClick={() => void paste()} aria-label="Paste"><ClipboardPaste size={19} /></button>
          <button type="button" className="iconbtn" onClick={() => setScan(true)} aria-label="Scan a code"><ScanLine size={19} /></button>
        </span>
      </div>
      {!trimmed && mine.length > 0 && (
        <span className="row tight wrap" style={{ marginTop: 2 }}>
          {mine.map((r) => (
            <button key={r.address} type="button" className="chip" onClick={() => onChange(r.address)} title={r.address}>
              {r.label ? `${r.label.slice(0, 16)} ` : ''}
              <span className="mono">{shortAddr(r.address, 6, 4)}</span>
            </button>
          ))}
        </span>
      )}
      {scan && <Scanner onClose={() => setScan(false)} onResult={(t) => (setScan(false), take(t))} />}
    </Field>
  );
}

export function AmountInput({ chain, value, onChange, max, label = 'Amount' }: { chain: ChainId; value: string; onChange: (v: string) => void; max?: number; label?: string }) {
  const c = CHAINS[chain];
  const isMax = value === 'max';
  const units = value && !isMax ? parseCoin(value) : null;
  const tooMany = value !== '' && !isMax && units === null;
  return (
    <Field label={label} error={tooMany ? 'Enter a number with up to 8 decimals.' : max !== undefined && units !== null && units > max ? `More than this burner can spend (${formatCoin(max)} ${c.ticker}).` : null}>
      <div className="amount">
        <input inputMode="decimal" placeholder="0" value={isMax ? 'Max' : value} onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} aria-label={`${label} in ${c.ticker}`} />
        <span className="h2 muted">{c.ticker}</span>
        {max !== undefined && max > 0 && (
          <button type="button" className="btn sm" onClick={() => (haptic('tap'), onChange('max'))}>Max</button>
        )}
      </div>
    </Field>
  );
}

const PRESET_LABEL: Record<Settings['feePreset'], string> = { slow: 'Thrifty', normal: 'Standard', fast: 'Priority' };
const PRESET_HINT: Record<Settings['feePreset'], string> = { slow: 'Cheapest. Fine when there is no rush.', normal: 'Usually in one of the next few blocks.', fast: 'Aims for the very next block.' };

/** Fee choice with live rates from the network. `suggest` preselects the cheap rate for transfers that are not urgent. */
export function FeePicker({ chain, value, onChange }: { chain: ChainId; value: Settings['feePreset']; onChange: (v: Settings['feePreset']) => void }) {
  const fees = useChain(chain).fees;
  const rate = (p: Settings['feePreset']) => Math.max(CHAINS[chain].minFeeRate, fees?.[p] ?? CHAINS[chain].minFeeRate);
  const same = rate('slow') === rate('fast');
  return (
    <div className="field">
      <span className="label">Network fee</span>
      <Segmented<Settings['feePreset']> label="Network fee" value={value} onChange={onChange} options={(['slow', 'normal', 'fast'] as const).map((p) => [p, PRESET_LABEL[p]])} />
      <span className="hint">
        {feeRateLabel(rate(value), chain)}. {same ? `The ${CHAINS[chain].name} network is quiet, so every option costs the minimum.` : PRESET_HINT[value]}
      </span>
    </div>
  );
}

export function rateOf(fees: { slow: number; normal: number; fast: number } | null, preset: Settings['feePreset'], chain: ChainId): number {
  return Math.max(CHAINS[chain].minFeeRate, fees?.[preset] ?? CHAINS[chain].minFeeRate);
}

export function ChainTabs({ value, onChange }: { value: ChainId; onChange: (c: ChainId) => void }) {
  return <Segmented<ChainId> label="Network" value={value} onChange={onChange} options={[['bsty', 'GlobalBoost'], ['btc', 'Bitcoin']]} />;
}
