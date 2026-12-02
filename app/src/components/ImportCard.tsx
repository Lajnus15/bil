/** Servern (webben): fyll en tom server från appens *Fullständig säkerhetskopia*. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Card } from './ui';
import { IconCheck, IconUpload } from './icons';
import { api, apiBase, getToken } from '../lib/api';
import { num0 } from '../lib/format';
import { resetServerSync, showToast } from '../lib/store';

type Result = { trips: number; points: number; places: number; odometer: number; audit: number; first_trip: string | null; last_trip: string | null };

/** Laddar upp med förlopp (fetch saknar uppladdningsförlopp). */
function upload(file: File, onProgress: (p: number) => void): Promise<Result> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiBase + 'system/import');
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Content-Type', 'application/zip');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data: any = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* inte JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data?.detail ?? (xhr.status === 413 ? 'Filen är för stor' : `Fel ${xhr.status}`)));
    };
    xhr.onerror = () => reject(new Error('Ingen kontakt med servern'));
    xhr.send(file);
  });
}

export function ImportCard() {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState<null | number>(null);   // förlopp 0–1, 1 = servern bearbetar
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void api<{ available: boolean }>('system/import').then((r) => setAvailable(r.available)).catch(() => setAvailable(false));
  }, []);
  if (!available && !done) return null;

  const pick = async (file: File | undefined) => {
    if (!file) return;
    if (!confirm(`Importera ${file.name} (${num0(file.size / 1048576)} MB) till servern?`)) { input.current!.value = ''; return; }
    setError(null);
    setBusy(0);
    try {
      const res = await upload(file, setBusy);
      setDone(res);
      setAvailable(false);
      showToast('Körjournalen är importerad');
      await resetServerSync();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  };

  if (done) return (
    <Card title="Körjournalen är importerad">
      <p class="hint"><IconCheck size={16} /> {num0(done.trips)} resor, {num0(done.points)} GPS-punkter, {num0(done.places)} platser,
        {' '}{num0(done.odometer)} mätarställningar och {num0(done.audit)} poster i ändringsloggen.</p>
      <p class="hint">Koppla nu bilenheten till servern (<code>korjournal-admin server-pair</code>) – den laddar bara upp
        det som tillkommit sedan kopian togs.</p>
    </Card>
  );

  return (
    <Card title="Importera körjournal">
      <p class="hint">Servern är tom. Ladda ner <b>Fullständig säkerhetskopia</b> i appen (Mer → Bilenheten) medan
        telefonen har kontakt med bilen, och välj filen här. Resor, platser, mätarställningar och ändringslogg följer med –
        inloggningar gör det inte.</p>
      <input ref={input} type="file" accept=".zip,application/zip" hidden onChange={(e) => void pick((e.target as HTMLInputElement).files?.[0])} />
      <div class="buttons">
        <button class="btn-primary" disabled={busy !== null} onClick={() => input.current?.click()}>
          {busy !== null ? <span class="spinner" /> : <IconUpload size={18} />}
          {busy === null ? 'Välj säkerhetskopia' : busy < 1 ? `Laddar upp ${Math.round(busy * 100)} %` : 'Importerar…'}
        </button>
      </div>
      {error && <p class="notice">{error}</p>}
      <p class="hint" style={{ marginTop: '12px' }}>Via Cloudflare får filen vara högst 100 MB.</p>
    </Card>
  );
}
