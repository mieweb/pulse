export type DesktopAddress = { host: string; port: number; pin: string };
export type DesktopInvite = DesktopAddress & { invite: string };

export function isDesktopLink(url: string): boolean {
  return /^pulsecam:\/\/desktop(?:[/?#]|$)/i.test(url);
}

export function isLanEndpoint(host: string, port: number): boolean {
  const ip = host.split('.').map(Number);
  return (
    ip.length === 4 &&
    ip.join('.') === host &&
    ip.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (ip[0] === 10 ||
      (ip[0] === 192 && ip[1] === 168) ||
      (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31)) &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

export function parseDesktopInvite(raw: string): DesktopInvite | null {
  if (!isDesktopLink(raw)) return null;
  try {
    const url = new URL(raw);
    const host = url.searchParams.get('host') ?? '';
    const port = Number(url.searchParams.get('port'));
    const pin = url.searchParams.get('pin') ?? '';
    const invite = url.searchParams.get('invite') ?? '';
    if (
      url.username ||
      url.password ||
      url.port ||
      (url.pathname && url.pathname !== '/') ||
      url.hash ||
      !isLanEndpoint(host, port) ||
      !/^[a-f0-9]{64}$/.test(pin) ||
      !/^[A-Za-z0-9_-]{24,256}$/.test(invite)
    )
      return null;
    return { host, port, pin, invite };
  } catch {
    return null;
  }
}

// Do not put the one-time credential in route params, history, or debug logs.
let incoming: DesktopInvite | null = null;
const subscribers = new Set<() => void>();
export function receiveDesktopLink(url: string): void {
  const next = parseDesktopInvite(url);
  if (
    next?.invite === incoming?.invite &&
    next?.pin === incoming?.pin &&
    next?.host === incoming?.host &&
    next?.port === incoming?.port
  )
    return;
  incoming = next;
  subscribers.forEach((fn) => fn());
}
export function consumeInvite(invite: DesktopInvite) {
  if (incoming === invite) {
    incoming = null;
    subscribers.forEach((fn) => fn());
  }
}
export const getDesktopInvite = () => incoming;
export function subscribeDesktopInvite(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
