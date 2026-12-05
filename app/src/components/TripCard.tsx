import { useRef, useState } from 'preact/hooks';
import type { Trip } from '../lib/types';
import { km, place, time } from '../lib/format';
import { acceptSuggestion, hasPending, missingInfo, missingText, quickClassify, suggestionFor, withPending } from '../lib/store';
import { RouteThumb } from './RouteThumb';
import { Badge } from './ui';
import { IconAlert, IconBriefcase, IconCheck, IconSync, IconUser } from './icons';
import { haptic } from '../lib/haptics';

const THRESHOLD = 80;

/** Resekort med ruttminiatyr. Oklassificerade resor kan klassificeras direkt med knappar.
 * Alla avslutade resor kan klassas (om) genom att svepa: höger = tjänst, vänster = privat. Kan ångras. */
export function TripCard({ trip, quick = true, onOpen }: {
  trip: Trip; quick?: boolean;
  /** Tryck på kortet gör detta i stället för att öppna resan (t.ex. markera den på kartan). */
  onOpen?: () => void;
}) {
  const t = withPending(trip);
  const canQuick = quick && t.status === 'closed' && t.classification === 'unclassified';
  const canSwipe = quick && t.status === 'closed';
  const [dx, setDx] = useState(0);
  const [leaving, setLeaving] = useState<null | 'business' | 'private'>(null);
  const start = useRef<{ x: number; y: number; id: number; locked: boolean | null } | null>(null);
  const moved = useRef(false);

  const sugg = canQuick ? suggestionFor(t) : null;
  const missing = missingInfo(t);

  async function accept() {
    if (!sugg) return;
    setLeaving(sugg.classification);
    await new Promise((r) => setTimeout(r, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220));
    await acceptSuggestion(trip, sugg);
    if (sugg.classification === 'business' && (!(sugg.purpose || t.purpose) || !(sugg.customer || t.customer))) location.hash = `#/trips/${trip.id}?focus=purpose`;
    setLeaving(null);
  }

  async function classify(c: 'business' | 'private') {
    if (c === t.classification) { setDx(0); return; }
    haptic(18);
    setLeaving(c);
    await new Promise((r) => setTimeout(r, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220));
    await quickClassify(trip, c);
    if (c === 'business' && missingInfo({ ...t, classification: 'business' }).length) location.hash = `#/trips/${trip.id}?focus=purpose`;
    setLeaving(null);
    setDx(0);
  }

  const onDown = (e: PointerEvent) => {
    if (!canSwipe) return;
    start.current = { x: e.clientX, y: e.clientY, id: e.pointerId, locked: null };
    moved.current = false;
  };
  const onMove = (e: PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const ddx = e.clientX - s.x, ddy = e.clientY - s.y;
    if (s.locked === null && (Math.abs(ddx) > 8 || Math.abs(ddy) > 8)) {
      s.locked = Math.abs(ddx) > Math.abs(ddy);
      if (s.locked) (e.currentTarget as HTMLElement).setPointerCapture(s.id);
    }
    if (s.locked) {
      moved.current = true;
      // Åt samma håll som resan redan är klassad: bara ett litet motstånd, inget val.
      const same = (ddx > 0 && t.classification === 'business') || (ddx < 0 && t.classification === 'private');
      const next = same ? ddx / 6 : Math.max(-140, Math.min(140, ddx));
      if ((Math.abs(next) > THRESHOLD) !== (Math.abs(dx) > THRESHOLD)) haptic(8);   // passerar gränsen
      setDx(next);
    }
  };
  const onUp = () => {
    const s = start.current;
    start.current = null;
    if (!s?.locked) return;
    if (dx > THRESHOLD) void classify('business');
    else if (dx < -THRESHOLD) void classify('private');
    else setDx(0);
  };

  const reveal = dx > 0 && t.classification !== 'business' ? 'business' : dx < 0 && t.classification !== 'private' ? 'private' : null;
  const armed = Math.abs(dx) > THRESHOLD;

  return (
    <div class={`trip-card-wrap ${leaving ? `leaving leaving-${leaving}` : ''}`}>
      {canSwipe && reveal && (
        <div class={`swipe-bg swipe-${reveal} ${armed ? 'armed' : ''}`} aria-hidden="true">
          {reveal === 'business'
            ? <span><IconBriefcase size={20} /> Tjänst</span>
            : <span class="right">Privat <IconUser size={20} /></span>}
        </div>
      )}
      <div class="tc-shell" data-trip-id={t.id} style={dx ? { transform: `translateX(${dx}px)`, transition: 'none' } : undefined}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onClickCapture={(e) => { if (moved.current) { e.preventDefault(); e.stopPropagation(); moved.current = false; } }}>
      <a class="trip-card" href={`#/trips/${t.id}`} draggable={false}
        onClick={onOpen ? (e) => { e.preventDefault(); onOpen(); } : undefined}>
        <RouteThumb route={t.route_preview ?? t.route} tone={t.classification} />
        <div class="tc-body">
          <div class="tc-top">
            <span class="tc-time">{time(t.start_ts)}–{t.status === 'open' ? 'pågår' : time(t.end_ts)}</span>
            <span class="tc-km">{km(t.distance_km)}</span>
          </div>
          <div class="tc-route">
            <span class="tc-from">{place(t.start_address, t.start)}</span>
            <span class="tc-to">{place(t.end_address, t.end)}</span>
          </div>
          {!canQuick && (
            <div class="tc-meta">
              <Badge c={t.classification} />
              {t.customer && <span class="tc-sub">{t.customer}</span>}
              {!t.customer && t.purpose && <span class="tc-sub">{t.purpose}</span>}
              {t.stops?.length ? <span class="tc-sub">{t.stops.length === 1 ? '1 stopp' : `${t.stops.length} stopp`}</span> : null}
              {missing.length > 0 && <span class="tc-missing"><IconAlert size={13} />{missingText(missing)}</span>}
              {hasPending(t.id) && <span class="tc-pending" title="Väntar på synk"><IconSync size={14} /></span>}
            </div>
          )}
        </div>
      </a>
      {sugg && (
        <div class={`csug ${sugg.classification}`} title={sugg.basis}>
          <span class="csug-text">Förslag: <strong>{sugg.classification === 'business' ? 'Tjänst' : 'Privat'}
            {sugg.classification === 'business' && (sugg.customer || sugg.purpose) ? ` · ${sugg.customer ?? sugg.purpose}` : ''}</strong>
            <span class="csug-basis">{sugg.basis}</span></span>
          <button class="csug-btn" onClick={() => void accept()}><IconCheck size={16} />Godkänn</button>
        </div>
      )}
      {canQuick && (
        <div class="quick">
          <button class="quick-btn business" onClick={() => classify('business')}><IconBriefcase size={18} />Tjänst</button>
          <button class="quick-btn private" onClick={() => classify('private')}><IconUser size={18} />Privat</button>
        </div>
      )}
      </div>
    </div>
  );
}
