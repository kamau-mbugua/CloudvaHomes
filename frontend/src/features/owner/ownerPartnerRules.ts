/** Converts a whole-shillings string to minor units, or returns null if invalid/out of range. */
export function parseShillingsToMinor(
  input: string,
  minMinor: number,
  maxMinor: number,
): number | null {
  const trimmed = input.trim().replace(/,/g, '');
  if (!/^\d+$/.test(trimmed)) return null;
  const shillings = Number(trimmed);
  if (!Number.isSafeInteger(shillings) || shillings <= 0) return null;
  const minor = shillings * 100;
  if (minor < minMinor || minor > maxMinor) return null;
  return minor;
}
