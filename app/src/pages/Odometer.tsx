import { useEffect, useState } from 'preact/hooks';
import { Card, Empty, Field } from '../components/ui';
import { api } from '../lib/api';
import { dateTime, km, num0, periodBounds } from '../lib/format';
import { kvGet, kvSet } from '../lib/db';
import { outbox, saveOdometer, trips } from '../lib/store';
import { summarize } from '../lib/summary';
import type { OdometerReading } from '../lib/types';

export function Odometer() {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [readings, setReadings] = useState<OdometerReading[]>([]);
  const [vals, setVals] = useState({ year_start: '', year_end: '', other: '', otherNote: '' });
  const [msg, setMsg] = useState('');

  async function load() {
    try {
      const r = await api<OdometerReading[]>(`odometer?year=${year}`);
      setReadings(r);
      await kvSet(`odometer:${year}`, r);
    } catch {
      setReadings((await kvGet<OdometerReading[]>(`odometer:${year}`)) ?? []);
    }
  }
  useEffect(() => { void load(); }, [year, outbox.value.filter((o) => o.kind === 'odometer').length]);

  const pending = outbox.value.filter((o) => o.kind === 'odometer' && o.payload.year === year);
  const value = (kind: string) => {
    const p = [...pending].reverse().find((o) => o.payload.kind === kind);
    if (p) return p.payload.value_km as number;
    return readings.find((r) => r.kind === kind)?.value_km ?? null;
  };
  const ys = value('year_start');
  const ye = value('year_end');
  const [s, e] = periodBounds(year);
  const sum = summarize(trips.value, s, e);

  async function submit(kind: 'year_start' | 'year_end' | 'other') {
    const raw = kind === 'other' ? vals.other : vals[kind];
    const v = Number(raw.replace(/\s/g, '').replace(',', '.'));
    if (!raw || !isFinite(v) || v < 0) { setMsg('Ange en giltig mätarställning i km.'); return; }
    const today = new Date().toISOString().slice(0, 10);
    const readingDate = kind === 'year_start' ? `${year}-01-01` : kind === 'year_end' ? `${year}-12-31` : today;
    await saveOdometer({ year, kind, value_km: v, reading_date: readingDate, note: kind === 'other' ? vals.otherNote || null : null });
    setVals({ ...vals, [kind]: '', ...(kind === 'other' ? { otherNote: '' } : {}) });
    setMsg('Sparat.');
  }

  const input = (k: 'year_start' | 'year_end' | 'other', placeholder: string) => (
    <div class="inline">
      <input inputMode="numeric" value={vals[k]} placeholder={placeholder}
        onInput={(e) => setVals({ ...vals, [k]: (e.target as HTMLInputElement).value })} />
      <button onClick={() => submit(k)} disabled={!vals[k]}>Spara</button>
    </div>
  );

  return (
    <div class="page">
      <h1>Mätarställning</h1>
      <div class="picker">
        <select value={year} onChange={(e) => setYear(Number((e.target as HTMLSelectElement).value))} aria-label="År">
          {[thisYear, thisYear - 1, thisYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      {msg && <p class="ok small">{msg}</p>}
      <Card title={`Årets början ${year}`}>
        <p class="big">{ys != null ? `${num0(ys)} km` : '–'}</p>
        <Field label={ys != null ? 'Ändra (ändringen loggas)' : 'Ange mätarställning 1 januari'}>{input('year_start', 'km')}</Field>
      </Card>
      <Card title={`Årets slut ${year}`}>
        <p class="big">{ye != null ? `${num0(ye)} km` : '–'}</p>
        <Field label={ye != null ? 'Ändra (ändringen loggas)' : 'Ange mätarställning 31 december'}>{input('year_end', 'km')}</Field>
      </Card>
      <Card title="Jämförelse">
        <ul class="kv">
          <li><span>Registrerad körsträcka (GPS/korrigerad)</span><strong>{km(sum.total_km)}</strong></li>
          <li><span>Enligt mätarställning</span><strong>{ys != null && ye != null ? km(ye - ys) : '–'}</strong></li>
          {ys != null && ye != null && <li><span>Differens</span><strong>{km(ye - ys - sum.total_km)}</strong></li>}
          {ys != null && ye == null && year === thisYear && <li><span>Beräknad mätarställning nu</span><strong>≈ {num0(ys + sum.total_km)} km</strong></li>}
        </ul>
        <p class="muted small">GPS-sträckan används inte som officiell mätarställning. Differenser kan bero på GPS-avvikelser eller körning när enheten var avstängd.</p>
      </Card>
      <Card title="Övriga avläsningar">
        <Field label="Ny avläsning idag">{input('other', 'km')}</Field>
        <Field label="Anteckning"><input value={vals.otherNote} onInput={(e) => setVals({ ...vals, otherNote: (e.target as HTMLInputElement).value })} placeholder="t.ex. service" /></Field>
        {readings.filter((r) => r.kind === 'other').length === 0 ? <Empty>Inga övriga avläsningar.</Empty> : (
          <ul class="kv">{readings.filter((r) => r.kind === 'other').map((r) => (
            <li key={r.id}><span>{r.reading_date ?? dateTime(null)} {r.note && `· ${r.note}`}</span><strong>{num0(r.value_km)} km</strong></li>
          ))}</ul>
        )}
      </Card>
    </div>
  );
}
