/** Keys and backup: show the private key, save an encrypted backup, import a key or a backup. */
import { useRef, useState } from 'react';
import { Download, Eye, KeyRound, Upload } from 'lucide-react';
import { exportBackup, exportKey, importBackup, importBurner } from '../../state/actions';
import { toast } from '../../state/store';
import { QR } from '../components/QR';
import { Banner, CopyRow, Field, HoldButton, PageHead, Segmented, Spinner } from '../components/ui';
import { useAccount } from '../hooks';
import { go } from '../router';

export function Backup() {
  const account = useAccount();
  const [shown, setShown] = useState<{ wif: string; hex: string } | null>(null);
  const [format, setFormat] = useState<'wif' | 'hex'>('wif');
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [busy, setBusy] = useState(false);
  const [keyText, setKeyText] = useState('');
  const [restorePass, setRestorePass] = useState('');
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const picked = useRef<unknown>(null);
  const [fileName, setFileName] = useState('');
  if (!account) return null;

  const download = async () => {
    // A sandboxed frame (the hosted preview) cannot save files.
    if (window.top !== window.self) return toast('This preview cannot save files. Saving works in the app itself.', 'error');
    setBusy(true);
    try {
      const data = await exportBackup(pass);
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `globalboost-burner-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setPass('');
      setPass2('');
      toast('Encrypted backup saved', 'success');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      const n = await importBackup(picked.current, restorePass);
      toast(n ? `${n} burner${n === 1 ? '' : 's'} restored` : 'Those burners are already here', 'success');
      setRestorePass('');
      setFileName('');
      picked.current = null;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const importKey = async () => {
    setError(null);
    try {
      await importBurner(keyText);
      setKeyText('');
      go('/', true);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="stack">
      <PageHead title="Keys and backup" />

      <section className="card stack">
        <h2 className="h2 row tight"><KeyRound size={19} /> Private key of {account.name}</h2>
        {shown ? (
          <>
            <Banner kind="warn">Anyone who sees this can spend from the burner. Do not screenshot it into a cloud album.</Banner>
            <Segmented label="Format" value={format} onChange={setFormat} options={[['wif', 'WIF'], ['hex', 'Hex']]} />
            {format === 'wif' && <QR value={shown.wif} logo={false} />}
            <CopyRow value={shown[format]} label="Private key" />
            <p className="small faint">WIF imports into GlobalBoost Wallet, GlobalBoost Core and most Bitcoin wallets. The same key controls this burner's BSTY and BTC addresses.</p>
            <button className="btn block" onClick={() => setShown(null)}>Hide</button>
          </>
        ) : (
          <>
            <p className="small muted">The key was made in this browser and exists nowhere else. Export it if you want to be able to restore this burner.</p>
            <HoldButton onConfirm={() => void exportKey(account.id).then(setShown).catch((e: Error) => toast(e.message, 'error'))}><Eye size={18} /> Hold to show the key</HoldButton>
          </>
        )}
      </section>

      <section className="card stack">
        <h2 className="h2 row tight"><Download size={19} /> Encrypted backup file</h2>
        <p className="small muted">One file with every burner in this browser, encrypted with a passphrase you choose. Keep it anywhere.</p>
        <Field label="Passphrase" hint="At least 8 characters. Without it the file cannot be opened."><input className="input" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></Field>
        <Field label="Passphrase again" error={pass2 && pass !== pass2 ? 'The two do not match.' : null}><input className="input" type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} /></Field>
        <button className="btn primary block" disabled={busy || pass.length < 8 || pass !== pass2} onClick={() => void download()}>{busy ? <Spinner /> : <Download size={18} />} Save backup</button>
      </section>

      <section className="card stack">
        <h2 className="h2 row tight"><Upload size={19} /> Bring a burner in</h2>
        <Field label="Private key" hint="WIF or 64 hex characters. Old GlobalBoost-Y keys work too.">
          <input className="input mono" autoComplete="off" autoCapitalize="none" spellCheck={false} value={keyText} onChange={(e) => setKeyText(e.target.value)} placeholder="K… or L…" />
        </Field>
        <button className="btn block" disabled={!keyText.trim()} onClick={() => void importKey()}>Import key</button>
        <hr className="rule" />
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          className="hide"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              picked.current = JSON.parse(await f.text());
              setFileName(f.name);
              setError(null);
            } catch {
              setError('That file is not a backup.');
            }
            e.target.value = '';
          }}
        />
        <button className="btn block" onClick={() => file.current?.click()}><Upload size={18} /> {fileName || 'Choose a backup file'}</button>
        {fileName && (
          <>
            <Field label="Backup passphrase"><input className="input" type="password" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} /></Field>
            <button className="btn primary block" disabled={busy || !restorePass} onClick={() => void restore()}>{busy ? <Spinner /> : null} Restore burners</button>
          </>
        )}
        {error && <Banner kind="bad">{error}</Banner>}
      </section>
    </div>
  );
}
