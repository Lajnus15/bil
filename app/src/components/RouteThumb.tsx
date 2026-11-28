/** Liten ruttbild (SVG) för resekort – ingen kartbild, fungerar offline. */
export function RouteThumb({ route, size = 56, tone = 'unclassified' }: {
  route: [number, number][] | null | undefined; size?: number; tone?: string;
}) {
  const pad = 8;
  const pts = route && route.length >= 2 ? route : null;
  let path = '';
  let s: [number, number] = [size / 2, size / 2];
  let e: [number, number] = s;
  if (pts) {
    const lat0 = (pts[0][0] * Math.PI) / 180;
    const xy = pts.map(([la, lo]) => [lo * Math.cos(lat0), -la] as [number, number]);
    const xs = xy.map((p) => p[0]), ys = xy.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const span = Math.max(maxX - minX, maxY - minY) || 1e-6;
    const k = (size - pad * 2) / span;
    const ox = (size - (maxX - minX) * k) / 2, oy = (size - (maxY - minY) * k) / 2;
    const proj = xy.map(([x, y]) => [ox + (x - minX) * k, oy + (y - minY) * k] as [number, number]);
    path = proj.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
    s = proj[0];
    e = proj[proj.length - 1];
  }
  return (
    <svg class={`thumb thumb-${tone}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <rect width={size} height={size} rx="14" class="thumb-bg" />
      <path d={`M0 ${size / 3}H${size}M0 ${(2 * size) / 3}H${size}M${size / 3} 0V${size}M${(2 * size) / 3} 0V${size}`} class="thumb-grid" />
      {path && <path d={path} class="thumb-route" />}
      <circle cx={s[0]} cy={s[1]} r="3.2" class="thumb-start" />
      <circle cx={e[0]} cy={e[1]} r="3.6" class="thumb-end" />
    </svg>
  );
}
