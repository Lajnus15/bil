/** Kort vibration som kvittens (svep, val). Tyst där det inte stöds eller när användaren valt minskad rörelse. */
export function haptic(ms: number | number[] = 10) {
  try {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    navigator.vibrate?.(ms);
  } catch { /* stöds inte */ }
}
