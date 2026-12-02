/** Mer → Bluetooth: bilenheten får internet via telefonens Bluetooth-internetdelning (Bluetooth PAN). */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api';
import { isNative, Pi } from '../lib/native';
import { showToast } from '../lib/store';
import type { BtPanStatus, NetworkInfo } from '../lib/types';
import { Card, ListRow } from './ui';
import { IconBluetooth, IconCheck, IconGlobe, IconTrash } from './icons';

const VIA: Record<NetworkInfo['via'], string> = { bluetooth: 'Bluetooth', wifi: 'Surfzon', ap: 'Ingen (egen åtkomstpunkt)', none: 'Ingen' };

export function viaLabel(net: NetworkInfo | null | undefined) {
  if (!net) return null;
  return `${VIA[net.via]}${net.internet === false && (net.via === 'bluetooth' || net.via === 'wifi') ? ' – utan internet' : ''}`;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function BtInternetCard() {
  const [st, setSt] = useState<BtPanStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [phase, setPhase] = useState<null | 'pairing' | 'tether'>(null);
  const [busy, setBusy] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval>>();
  const pairedBefore = useRef(0);

  async function load() {
    try {
      const s = await api<BtPanStatus>('system/bt-pan', { timeout: 15000, target: 'pi' });
      setSt(s);
      setErr(null);
      return s;
    } catch (e: any) {
      setErr(e?.status === 404 ? 'old' : 'offline');
      return null;
    }
  }
  useEffect(() => { void load(); return () => clearInterval(poll.current); }, []);

  // Under ihopkoppling och påslagning av internetdelningen: läs status tätt tills det är klart.
  useEffect(() => {
    clearInterval(poll.current);
    if (!phase) return;
    const started = Date.now();
    poll.current = setInterval(async () => {
      const s = await load();
      if (!s) return;
      if (phase === 'pairing' && s.paired.length > pairedBefore.current) {
        showToast('Telefonen är ihopkopplad med bilenheten', { tone: 'ok' });
        setPhase('tether');
      } else if (phase === 'pairing' && !s.window_open && Date.now() - started > 8000) {
        setPhase(null);
        showToast('Tiden gick ut – försök igen', { tone: 'warn' });
      } else if (phase === 'tether' && s.network?.bt_connected) {
        showToast('Bilenheten har internet via Bluetooth', { tone: 'ok' });
        setPhase(null);
      } else if (phase === 'tether' && Date.now() - started > 180_000) {
        setPhase(null);
      }
    }, phase === 'pairing' ? 2000 : 4000);
    return () => clearInterval(poll.current);
  }, [phase]);

  async function startPairing() {
    setBusy(true);
    try {
      pairedBefore.current = st?.paired.length ?? 0;
      await api('system/bt-pan/pair', { method: 'POST', target: 'pi' });
      setPhase('pairing');
      if (isNative) await Pi.openSettings({ page: 'bluetooth' }).catch(() => undefined);
    } catch {
      showToast('Ingen kontakt med bilenheten', { tone: 'warn' });
    } finally {
      setBusy(false);
    }
  }

  async function openTether() {
    setPhase('tether');
    if (isNative) await Pi.openSettings({ page: 'tether' }).catch(() => undefined);
  }

  async function forget(address: string, name: string) {
    if (!confirm(`Glömma ${name || address}? Bilenheten slutar använda telefonens internetdelning. Ta också bort "Korjournal" under Bluetooth i telefonen.`)) return;
    try {
      setSt(await api<BtPanStatus>('system/bt-pan/forget', { method: 'POST', json: { address }, target: 'pi' }));
      setPhase(null);
    } catch {
      showToast('Ingen kontakt med bilenheten', { tone: 'warn' });
    }
  }

  const title = 'Internet via Bluetooth';
  if (err === 'old') {
    return <Card title={title}><p class="muted small">Uppdatera bilenheten för att kunna använda telefonens Bluetooth-internetdelning.</p></Card>;
  }
  if (!st) {
    return (
      <Card title={title}>
        <p class="muted small">{err ? 'Kräver kontakt med bilenheten.' : <><span class="spinner" /> Läser status…</>}</p>
      </Card>
    );
  }

  const net = st.network;
  const paired = st.paired.length > 0;
  const btIp = net?.addresses.find((a) => a.iface.startsWith('bnep'))?.ip;
  const step = phase === 'pairing' ? 1 : !paired ? 1 : !net?.bt_connected ? 2 : 3;

  return (
    <Card title={title}>
      <p class="hint">Telefonen delar sin mobildata till bilenheten via Bluetooth. Då kan bilenheten uppdatera sig och appen synkar snabbare – utan surfzon.</p>
      <div class="list">
        <ListRow icon={<IconGlobe size={18} />} tone={net?.via === 'bluetooth' || net?.via === 'wifi' ? 'ok' : 'warn'}
          label="Bilenhetens internet" value={viaLabel(net) ?? 'Okänt'} />
        {btIp && <ListRow icon={<IconBluetooth size={18} />} tone="ok" label="Adress i Bluetooth-nätet" value={btIp} />}
      </div>

      {step < 3 && (
        <ol class="steps bt-steps">
          <li class={`step ${paired && phase !== 'pairing' ? 'step-ok' : phase === 'pairing' ? 'step-busy' : 'step-todo'}`}>
            <span class="step-mark">{paired && phase !== 'pairing' ? <IconCheck size={14} /> : phase === 'pairing' ? <span class="spinner" /> : 1}</span>
            <div>
              <div>Koppla ihop telefonen med bilenheten</div>
              {phase === 'pairing' ? (
                <div class="small">
                  Bilenheten är synlig {st.window_left_s > 0 ? `i ${mmss(st.window_left_s)}` : 'en kort stund'}. Öppna Bluetooth i telefonens inställningar,
                  tryck på <strong>Korjournal</strong> under <em>Tillgängliga enheter</em> och bekräfta koden. Gå sedan tillbaka hit.
                </div>
              ) : !paired ? <div class="small muted">Görs en gång. Telefonen och bilenheten behöver vara nära varandra.</div> : null}
              {st.error && phase === 'pairing' && <div class="small warn-text">{st.error}</div>}
              {step === 1 && (
                <div class="buttons">
                  <button class="btn-primary" disabled={busy} onClick={startPairing}>
                    {busy ? <span class="spinner" /> : <IconBluetooth size={18} />}{phase === 'pairing' ? 'Börja om' : 'Koppla ihop'}
                  </button>
                  {phase === 'pairing' && isNative && <button class="btn-ghost" onClick={() => void Pi.openSettings({ page: 'bluetooth' })}>Öppna Bluetooth</button>}
                </div>
              )}
            </div>
          </li>
          <li class={`step ${phase === 'tether' ? 'step-busy' : 'step-todo'}`}>
            <span class="step-mark">{phase === 'tether' ? <span class="spinner" /> : 2}</span>
            <div>
              <div>Slå på Bluetooth-internetdelning i telefonen</div>
              <div class="small muted">Samsung: <em>Inställningar → Anslutningar → Mobil hotspot och Internetdelning → Bluetooth-internetdelning</em>.
                Andra telefoner: <em>Nätverk och internet → Surfzon och internetdelning</em>.</div>
              {phase === 'tether' && <div class="small">Väntar på att bilenheten ansluter… (tar upp till en halv minut)</div>}
              {step === 2 && (
                <div class="buttons">
                  <button class="btn-primary" onClick={openTether}>{isNative ? 'Öppna inställningarna' : 'Jag har slagit på det'}</button>
                </div>
              )}
              {step === 2 && phase !== 'tether' && <p class="small muted">Stängs ofta av när telefonen startas om – slå då på det igen.</p>}
            </div>
          </li>
        </ol>
      )}

      {paired && (
        <div class="list bt-phones">
          {st.paired.map((d) => (
            <div class="list-row" key={d.address}>
              <span class={`lr-icon ${net?.bt_connected ? 'ok' : ''}`}><IconBluetooth size={18} /></span>
              <span class="lr-label"><strong>{d.name || 'Telefon'}</strong><span class="lr-sub">{d.address}</span></span>
              <button class="icon-btn small-icon danger" aria-label={`Glöm ${d.name || d.address}`} onClick={() => forget(d.address, d.name)}><IconTrash size={18} /></button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
