/** Ruttminiatyr för resekort: en riktig kartbit (OpenStreetMap) med rutten ovanpå.
 *  Kartbitarna hämtas först när kortet syns och sparas i telefonen. Utan nät visas en
 *  tecknad variant (tonad bakgrund + rutt med glöd), så kortet ser bra ut även offline. */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { project, TILE, tile } from '../lib/tiles';
import { activeStyle } from '../lib/maptiles';

interface Layout {
  z: number; ox: number; oy: number;
  tiles: { x: number; y: number; left: number; top: number }[];
  path: string; s: [number, number]; e: [number, number];
}

function layout(route: [number, number][], size: number, pad: number): Layout {
  let z = 16;
  for (; z > 3; z--) {
    const xy = route.map(([la, lo]) => project(la, lo, z));
    const w = Math.max(...xy.map((p) => p[0])) - Math.min(...xy.map((p) => p[0]));
    const h = Math.max(...xy.map((p) => p[1])) - Math.min(...xy.map((p) => p[1]));
    if (w <= size - pad * 2 && h <= size - pad * 2) break;
  }
  const xy = route.map(([la, lo]) => project(la, lo, z));
  const xs = xy.map((p) => p[0]), ys = xy.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const ox = cx - size / 2, oy = cy - size / 2;
  const tiles = [];
  const max = 2 ** z;
  for (let tx = Math.floor(ox / TILE); tx <= Math.floor((ox + size) / TILE); tx++) {
    for (let ty = Math.floor(oy / TILE); ty <= Math.floor((oy + size) / TILE); ty++) {
      if (ty < 0 || ty >= max) continue;
      tiles.push({ x: ((tx % max) + max) % max, y: ty, left: tx * TILE - ox, top: ty * TILE - oy });
    }
  }
  const proj = xy.map(([x, y]) => [x - ox, y - oy] as [number, number]);
  const path = proj.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  return { z, ox, oy, tiles, path, s: proj[0], e: proj[proj.length - 1] };
}

export function RouteThumb({ route, size = 64, tone = 'unclassified' }: {
  route: [number, number][] | null | undefined; size?: number; tone?: string;
}) {
  const pts = route && route.length >= 2 ? route : null;
  const l = useMemo(() => (pts ? layout(pts, size, 10) : null), [pts, size]);
  const el = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [urls, setUrls] = useState<(string | null)[] | null>(null);
  const style = activeStyle.value;

  useEffect(() => {
    if (!el.current || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { setVisible(true); io.disconnect(); } }, { rootMargin: '200px' });
    io.observe(el.current);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !l) return;
    let alive = true;
    void Promise.all(l.tiles.map((t) => tile(l.z, t.x, t.y, style))).then((u) => { if (alive) setUrls(u); });
    return () => { alive = false; };
  }, [visible, l, style]);

  const map = !!urls && urls.length > 0 && urls.every(Boolean);
  return (
    <div ref={el} class={`thumb thumb-${tone} ${map ? 'has-map' : 'drawn'}`} style={{ width: size, height: size }} aria-hidden="true">
      {map && l!.tiles.map((t, i) => (
        <img key={i} class="thumb-tile" src={urls![i]!} alt="" width={TILE} height={TILE} style={{ left: `${t.left}px`, top: `${t.top}px` }} />
      ))}
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {l && <path d={l.path} class="thumb-casing" />}
        {l && <path d={l.path} class="thumb-route" />}
        {l && <circle cx={l.s[0]} cy={l.s[1]} r="3.6" class="thumb-start" />}
        {l && <circle cx={l.e[0]} cy={l.e[1]} r="4" class="thumb-end" />}
      </svg>
    </div>
  );
}
