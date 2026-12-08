/** One part of a dotted address as the URL parser writes it: 0 to 255, no leading zero. */
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const address = (start: string, rest: number) =>
  new RegExp(`^${start}${`\\.${OCTET}`.repeat(rest)}$`);

const PRIVATE_ADDRESSES = [
  address('10', 3),
  address('192\\.168', 2),
  address('172\\.(?:1[6-9]|2\\d|3[01])', 2),
  address('100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])', 2), // RFC 6598, 100.64.0.0/10
  address('169\\.254', 2), // link-local
];

/**
 * Private/dev origins allowed over plain http — never extended beyond
 * non-globally-routable address space (RFC 1918 private ranges, RFC 6598
 * carrier-grade-NAT shared space used by some mesh routers/ISP setups, and
 * link-local) plus loopback/localhost. Never extended to a public IP or
 * domain just because it "looks internal": the host has to be an address as the parser writes
 * one, so a name that only resembles one (`10.0.0.08`) isn't.
 *
 * The same in every build, store builds included, which are tested against a server on the local
 * network (#65). Android can't limit plain http to these ranges, so its store build allows it for
 * every host (`usesCleartextTraffic` in app.json): this check is what refuses the rest.
 */
function isPrivateDevOrigin(url: URL): boolean {
  if (url.protocol !== 'http:') return false;
  const host = url.hostname;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    PRIVATE_ADDRESSES.some((range) => range.test(host))
  );
}

/**
 * Characters a URL from a link may not have: whitespace, control characters and a backslash.
 * The URL parser strips tabs, line breaks and spaces at the ends, and reads a backslash as `/`,
 * before it reads the host; but the string Pulse keeps, and builds every request from, is the one
 * the link carried. Refusing these keeps the host that is checked and shown the host of that
 * very string, whichever parser reads it next (the system's, for a request or a browser). The
 * rest of whitespace and the control characters go with them: none can be seen in a host.
 */
const NOT_IN_A_LINK_URL = /[\s\\\p{Cc}]/u;

function parseUrl(raw: string | null | undefined): URL | null {
  if (!raw || NOT_IN_A_LINK_URL.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (NOT_IN_A_LINK_URL.test(url.host)) return null;
  return url;
}

/**
 * An https URL, or an http one on a private/dev origin, as the platform's `URL` reads it; `null`
 * for anything else. The rule is checked against the parsed host, and so is what is shown — which
 * is why a host with an escaped space or control character (`%7f`), decoded where it can't be
 * seen, is refused as well.
 */
export function parseAllowedUrl(raw: string | null | undefined): URL | null {
  const url = parseUrl(raw);
  return url && (url.protocol === 'https:' || isPrivateDevOrigin(url)) ? url : null;
}

function parseServerBase(raw: unknown): URL | null {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/]/i.test(raw) || /[?#]/.test(raw)) return null;
  const url = parseUrl(raw);
  return url && !url.username && !url.password ? url : null;
}

export function publishServerBase(raw: unknown): string | null {
  const url = parseServerBase(raw);
  return url && (url.protocol === 'https:' || isPrivateDevOrigin(url))
    ? url.href.replace(/\/$/, '')
    : null;
}

/** A reusable Vault credential may only travel over TLS, except to a literal loopback host. */
export function pairedServerBase(raw: unknown): string | null {
  const url = parseServerBase(raw);
  if (!url) return null;
  const loopback =
    typeof raw === 'string' && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(raw);
  return url.protocol === 'https:' || loopback ? url.href.replace(/\/$/, '') : null;
}
