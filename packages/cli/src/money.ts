/** Céntimos → Soles with two-decimal display. `null`/`undefined` stays `null`. */
export function centsToSoles(cents: number | null | undefined): number | null {
  if (cents == null) return null;
  return Math.round(cents) / 100;
}

/** Soles → céntimos, rounding half away from zero. */
export function solesToCents(soles: number): number {
  return Math.round(soles * 100);
}

/** `S/ 12.50` style display string, or `"-"` when there is no price. */
export function formatPEN(cents: number | null | undefined): string {
  const soles = centsToSoles(cents);
  if (soles == null) return "-";
  return `S/ ${soles.toFixed(2)}`;
}
