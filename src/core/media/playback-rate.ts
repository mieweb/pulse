/** Viewing preference only. Clip speed edits and narration use separate clocks. */
export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export function normalizePlaybackRate(value: number): number | null {
  return Number.isFinite(value) && value >= 0.5 && value <= 3
    ? Math.round(value * 100) / 100
    : null;
}

const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export const playbackRateNumber = (rate: number) => decimal.format(rate);
export const playbackRateLabel = (rate: number) => `${playbackRateNumber(rate)}×`;
const localDigits = Array.from({ length: 10 }, (_, n) => decimal.format(n));
// Hermes supports NumberFormat.format but not formatToParts on every platform.
const decimalMark = decimal.format(1.5).replace(localDigits[1], '').replace(localDigits[5], '');

/** Accept the prefilled local number, decimal keyboards and the stored ASCII preference. */
export function parsePlaybackRate(input: string): number | null {
  const text = Array.from(input.trim(), (char) => {
    if (char === decimalMark || /[،٫,]/.test(char)) return '.';
    if (/[٠-٩۰-۹]/.test(char)) return String(char.charCodeAt(0) & 15);
    const digit = localDigits.indexOf(char);
    return digit < 0 ? char : String(digit);
  }).join('');
  if (!/^(?:\d+|\d*\.\d{1,2})$/.test(text)) return null;
  return normalizePlaybackRate(Number(text));
}
