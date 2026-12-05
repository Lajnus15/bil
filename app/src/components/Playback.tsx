/** Spela upp resan: ett reglage längs rutten visar var bilen var, klockslag och fart.
 *  Punkterna hämtas från servern först när man trycker (de kan vara många). */
import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '../lib/api';
import { online, showToast } from '../lib/store';
import { num0, time } from '../lib/format';
import { haptic } from '../lib/haptics';
import type { Trip } from '../lib/types';

export interface PlayPoint { t: number; lat: number; lon: number; kmh: number }
const SECONDS = 20;   // hela resan spelas upp på ungefär så här lång tid

function metres(a: number, b: number, c: number, d: number) {
  const k = Math.PI / 180, x = (d - b) * k * Math.cos(((a + c) / 2) * k), y = (c - a) * k;
  return Math.sqrt(x * x + y * y) * 6371000;
}

/** Position och fart vid tiden t (linjärt mellan punkterna). */
function at(pts: PlayPoint[], t: number): PlayPoint {
  let lo = 0, hi = pts.length - 1;
  if (t <= pts[0].t) return pts[0];
  if (t >= pts[hi].t) return pts[hi];
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].t <= t) lo = mid; else hi = mid; }
  const a = pts[lo], b = pts[hi], f = (t - a.t) / Math.max(1, b.t - a.t);
  return { t, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, kmh: a.kmh + (b.kmh - a.kmh) * f };
}

export function Playback({ trip, onCursor }: { trip: Trip; onCursor: (p: PlayPoint | null) => void }) {
  const [pts, setPts] = useState<PlayPoint[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const raf = useRef(0);

  useEffect(() => () => { cancelAnimationFrame(raf.current); onCursor(null); }, []);

  async function load() {
    if (!online.value) { showToast('Uppspelningen behöver kontakt med servern', { tone: 'warn' }); return; }
    setLoading(true);
    try {
      const rows = await api<any[]>(`trips/${trip.id}/points`);
      const list: PlayPoint[] = [];
      for (const r of rows) {
        if (r.lat == null || r.synthetic) continue;
        const t = new Date(r.ts).getTime(), prev = list[list.length - 1];
        // Fart från GPS:en, annars från förflyttningen sedan förra punkten.
        const kmh = r.speed != null ? r.speed * 3.6
          : prev && t > prev.t ? (metres(prev.lat, prev.lon, r.lat, r.lon) / ((t - prev.t) / 1000)) * 3.6 : 0;
        list.push({ t, lat: r.lat, lon: r.lon, kmh });
      }
      if (list.length < 2) { showToast('Resan har för få punkter för att spelas upp', { tone: 'info' }); return; }
      setPts(list);
      setT(list[0].t);
      onCursor(list[0]);
      setPlaying(true);
    } catch (e: any) {
      showToast(e?.message ?? 'Kunde inte hämta punkterna', { tone: 'warn' });
    } finally { setLoading(false); }
  }

  // Uppspelning: hela resan på ~20 s, oavsett längd.
  useEffect(() => {
    if (!playing || !pts) return;
    const span = pts[pts.length - 1].t - pts[0].t;
    const rate = span / (SECONDS * 1000);
    let last = performance.now();
    const step = (now: number) => {
      const dt = now - last; last = now;
      setT((cur) => {
        const next = Math.min(pts[pts.length - 1].t, cur + dt * rate);
        onCursor(at(pts, next));
        if (next >= pts[pts.length - 1].t) setPlaying(false);
        return next;
      });
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, pts]);

  if (!pts) return (
    <button class="btn-ghost playback-start" onClick={load} disabled={loading}>
      {loading ? 'Hämtar punkterna…' : '▶  Spela upp resan'}
    </button>
  );

  const cur = at(pts, t);
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const toggle = () => {
    haptic(6);
    if (!playing && t >= t1) setT(t0);
    setPlaying(!playing);
  };
  return (
    <div class="playback reveal">
      <button class={`play-btn ${playing ? 'on' : ''}`} onClick={toggle} aria-label={playing ? 'Pausa' : 'Spela'}>
        {playing ? <svg viewBox="0 0 24 24" width="18" height="18"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" /></svg>
          : <svg viewBox="0 0 24 24" width="18" height="18"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" /></svg>}
      </button>
      <div class="playback-track">
        <input type="range" min={t0} max={t1} step={1000} value={t} aria-label="Tid i resan"
          aria-valuetext={`${time(new Date(t).toISOString())}, ${num0(cur.kmh)} km/h`}
          onInput={(e) => { const v = Number((e.target as HTMLInputElement).value); setPlaying(false); setT(v); onCursor(at(pts, v)); }} />
        <div class="playback-read">
          <span class="tabular">{new Date(t).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
          <strong class="tabular">{num0(cur.kmh)} km/h</strong>
        </div>
      </div>
    </div>
  );
}
