import { PUBLIC_VAULT_SERVER } from '../core/publish-reservation';
import { publishFetch } from '../core/publish-chunk';
import { artifactUrl, playbackCredentials } from '../core/view-link';

// Only the public Vault is addressed by an incoming link. A link can't supply a media host.
// Keep the view token in the fragment, away from the Pages server and its access logs.
// Share the original path so links still open on older installed apps.
const SHARED_PATH = '/pulse/watch';
const PUBLIC_ARTIFACTS = PUBLIC_VAULT_SERVER + '/artifacts/';

export function isPlayerLink(raw: string, host?: string | null): boolean {
  const base = raw.split(/[?#]/, 1)[0];
  return (
    base === 'pulsecam:///player' ||
    base === 'pulsecam:///watch' ||
    (!!host &&
      (base === `https://${host}/pulse/player` || base === `https://${host}${SHARED_PATH}`))
  );
}

export function parsePlayerLink(raw: string, host?: string | null): string | null {
  if (!isPlayerLink(raw, host) || raw.includes('?')) return null;
  const params = playbackCredentials(raw.slice(raw.indexOf('#') + 1));
  return params
    ? artifactUrl(PUBLIC_VAULT_SERVER, params.artifactId) + '?token=' + params.token
    : null;
}

let availablePage: string | undefined;

/** Older or offline Pages deployments must still produce a playable, direct Vault link. */
export async function sharedPlaybackUrl(url: string, host: string | null): Promise<string> {
  if (!host || !url.startsWith(PUBLIC_ARTIFACTS)) return url;
  const params = 'id=' + url.slice(PUBLIC_ARTIFACTS.length).replace('?token=', '&token=');
  const page = `https://${host}${SHARED_PATH}`;
  const link = page + '#' + params;
  if (parsePlayerLink(link, host) !== url) return url;
  if (availablePage !== page) {
    try {
      const res = await publishFetch(page, {
        method: 'HEAD',
        signal: AbortSignal.timeout(1500),
      });
      if (res.status !== 200 || !res.headers.get('content-type')?.startsWith('text/html'))
        return url;
      availablePage = page;
    } catch {
      return url;
    }
  }
  return link;
}

// Like desktop invitations, keep the credential out of navigation history. A new link
// gets a new request even if Expo Router is already presenting the player.
let serial = 0;
let pending: { request: string; url: string | null } | undefined;

export function preparePlayback(url: string | null): string {
  const request = String(++serial);
  pending = { request, url };
  return request;
}

export function playbackUrl(request: string | undefined): string | null {
  return pending && pending.request === request ? pending.url : null;
}

export function clearPlayback(request: string | undefined) {
  if (pending?.request === request) pending = undefined;
}
