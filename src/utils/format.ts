/**
 * Milliseconds → "m:ss", or "h:mm:ss" from an hour up (72000 → "1:12", 4_325_000 → "1:12:05").
 * `pad` zero-pads the minutes under an hour ("00:07"); `floor` truncates instead of rounding
 * (a playhead shouldn't read a second ahead).
 */
export function formatDuration(
  ms: number,
  { pad = false, floor = false }: { pad?: boolean; floor?: boolean } = {},
): string {
  const total = Math.max(0, (floor ? Math.floor : Math.round)(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = (total % 60).toString().padStart(2, '0');
  if (hours > 0) return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds}`;
  return `${pad ? minutes.toString().padStart(2, '0') : minutes}:${seconds}`;
}

/** Milliseconds → zero-padded "mm:ss" (7000 → "00:07"), "h:mm:ss" from an hour up. */
export function formatDurationPadded(ms: number): string {
  return formatDuration(ms, { pad: true });
}

const numberFormat = new Intl.NumberFormat();

const fileSizeUnits = ['B', 'KB', 'MB', 'GB'] as const;

/** Decimal file sizes, rounded to one decimal place as in the system file browser. */
export function formatFileSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < fileSizeUnits.length - 1) {
    unit++;
    value = Math.round((bytes / 1000 ** unit) * 10) / 10;
  }
  return `${numberFormat.format(value)} ${fileSizeUnits[unit]}`;
}

/** A count with its noun, grouped for the locale: "1 clip", "1,284 clips". */
export function formatCount(count: number, one: string, other: string): string {
  return `${numberFormat.format(count)} ${count === 1 ? one : other}`;
}

/** "N clip" / "N clips". */
export function formatClipCount(count: number): string {
  return formatCount(count, 'clip', 'clips');
}

/** A server URL → its host for display (e.g. "vault.example.org"); the raw string if unparseable. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Whether a host has characters outside ASCII. A look-alike ("miеweb.org" with a Cyrillic "е")
 * renders the same as the real domain, so a prompt asking someone to trust a host flags these.
 */
export function hasNonAsciiHost(host: string): boolean {
  return /[^\x00-\x7F]/.test(host);
}

/**
 * The fewest labels a shortened host keeps. Pulse has no public-suffix list, so it can't tell
 * where a registrable domain starts: three labels hold it under any suffix of up to two labels,
 * listed or not (`evil.co.uk`, `evil.ne.jp`, `someone.github.io`). A deeper suffix is rare.
 */
const MIN_KEPT_LABELS = 3;

/**
 * A host shortened for a sentence (toast, alert, the Back button), where layout can't truncate
 * it. Only subdomains are dropped, whole and from the left: at least the last three labels
 * (`MIN_KEPT_LABELS`) and the port always stay, and more labels nearest them while they fit, so
 * a long host never shows a misleading prefix ("timehuddle.com.…"), nor a cut domain under a
 * suffix of up to two labels. An IP address is never shortened.
 */
export function shortHost(host: string, max = 32): string {
  if (host.length <= max) return host;
  // What follows the last label is kept as it is: a final dot, and the port.
  const [, name, end] = /^(.*?)(\.?(?::\d+)?)$/.exec(host)!;
  if (name.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(name)) return host;
  const labels = name.split('.');
  const shown = (count: number) => `….${labels.slice(-count).join('.')}${end}`;
  let kept = MIN_KEPT_LABELS;
  while (kept < labels.length - 1 && shown(kept + 1).length <= max) kept++;
  return kept < labels.length ? shown(kept) : host;
}
