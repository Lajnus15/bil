/** Mjukare linjer på kartan: korta delsträckor ritas som kurvor (Catmull-Rom) i stället för raka streck.
 *  Bara för visning – sparade rutter och sträckor ändras inte. Långa raka delsträckor (t.ex. över ett
 *  GPS-bortfall) lämnas raka, så att linjen aldrig buktar ut där bilen inte kört. */
type P = [number, number];

const M_PER_DEG = 111_320;
const MAX_SEG_M = 200;     // längre delsträckor ritas raka
const STEP_M = 15;         // ungefärligt avstånd mellan inlagda punkter (Leaflet avrundar till hela pixlar – tätare blir trappsteg)

function dist(a: P, b: P): number {
  const k = Math.cos((a[0] * Math.PI) / 180);
  return Math.hypot((b[0] - a[0]) * M_PER_DEG, (b[1] - a[1]) * M_PER_DEG * k);
}

/** Centripetal Catmull-Rom (alfa 0,5): ingen översväng eller "bula" när punkterna ligger ojämnt,
 *  t.ex. efter Douglas-Peucker-förenklingen. Punkt mellan p1 och p2 vid andel u (0–1). */
function centripetal(p0: P, p1: P, p2: P, p3: P, u: number): P {
  const k = Math.cos((p1[0] * Math.PI) / 180);
  // Arbeta i ungefärliga meter så att avstånden blir rätt i båda riktningarna.
  const m = (p: P): P => [p[0] * M_PER_DEG, p[1] * M_PER_DEG * k];
  const a = m(p0), b = m(p1), c = m(p2), d = m(p3);
  const tj = (x: P, y: P) => Math.max(Math.sqrt(Math.hypot(y[0] - x[0], y[1] - x[1])), 1e-6);
  const t0 = 0, t1 = t0 + tj(a, b), t2 = t1 + tj(b, c), t3 = t2 + tj(c, d);
  const t = t1 + (t2 - t1) * u;
  const lerp = (x: P, y: P, ta: number, tb: number): P => {
    const w = (t - ta) / (tb - ta);
    return [x[0] + (y[0] - x[0]) * w, x[1] + (y[1] - x[1]) * w];
  };
  const a1 = lerp(a, b, t0, t1), a2 = lerp(b, c, t1, t2), a3 = lerp(c, d, t2, t3);
  const b1 = lerp(a1, a2, t0, t2), b2 = lerp(a2, a3, t1, t3);
  const r = lerp(b1, b2, t1, t2);
  return [r[0] / M_PER_DEG, r[1] / (M_PER_DEG * k)];
}

export function smoothRoute(pts: P[]): P[] {
  if (pts.length < 3) return pts;
  const out: P[] = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p1 = pts[i], p2 = pts[i + 1];
    const d = dist(p1, p2);
    const n = Math.min(12, Math.floor(d / STEP_M));
    if (d > MAX_SEG_M || n < 2) { out.push(p2); continue; }
    const p0 = i > 0 && dist(pts[i - 1], p1) <= MAX_SEG_M ? pts[i - 1] : p1;
    const p3 = i + 2 < pts.length && dist(p2, pts[i + 2]) <= MAX_SEG_M ? pts[i + 2] : p2;
    for (let s = 1; s < n; s++) out.push(centripetal(p0, p1, p2, p3, s / n));
    out.push(p2);
  }
  return out;
}
