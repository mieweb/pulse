import { clientHeaders } from './client-identity';
import type { ViewLinkResponse } from './protocol.gen';

export function isReplyTime(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647
  );
}

/** The public player page, native link and thread transport accept the same two fields. */
export function playbackCredentials(parameters: string) {
  const match =
    /^id=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})&token=([A-Za-z0-9._-]{1,4096})$/.exec(
      parameters,
    );
  return match ? { artifactId: match[1], token: match[2] } : null;
}

/** A shareable, read-only link to an uploaded video (PROTOCOL.md §6.4). */
export type ViewLink = {
  url: string;
  /** Opaque, preview-only identifier issued alongside this read-only link. */
  previewId?: string;
  /** When the link stops working, in ms since the epoch. */
  expiresAt: number;
};

const PREVIEW_ID = /^[A-Za-z0-9_-]{16,256}$/;

/** Keep the direct video URL for playback. Only the same Vault may host its share page. */
export function urlForSharing({ url, previewId }: Pick<ViewLink, 'url' | 'previewId'>): string {
  if (!previewId || !PREVIEW_ID.test(previewId)) return url;
  const match = /^(https:\/\/[^?#]+)\/artifacts\/([^/?#]+)\?token=([^&#]+)$/.exec(url);
  if (!match) return url;
  const [, server, id, token] = match;
  const fragment = `id=${id}&token=${token}`;
  if (!playbackCredentials(fragment) || previewId === token) return url;
  return `${server}/previews/${previewId}#${fragment}`;
}

export function artifactUrl(server: string, artifactId: string): string {
  return `${server}/artifacts/${encodeURIComponent(artifactId)}`;
}

/** Older builds could leave a different artifact's playback link selected after a private delivery. */
export function isPreviousArtifactLink(url: string, server: string, artifactId: string): boolean {
  try {
    const playback = new URL(url);
    if (!/\/artifacts\/[^/]+$/.test(playback.pathname)) return false;
    const current = new URL(artifactUrl(server, artifactId));
    return (
      playback.origin !== current.origin ||
      decodeURIComponent(playback.pathname) !== decodeURIComponent(current.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * Asks the server for a read-only view link to a finished artifact (protocol 2.2), with the
 * pairing `token` — right after the upload, while that token is still valid. The link opens the
 * video and does nothing else, so unlike the pairing token it's safe to share.
 *
 * Protocol §6.4 uses 403 for a host's decision to keep the artifact private. A 404 can mean
 * the finished artifact is not visible yet, so callers can retry it along with network failures.
 */
export async function requestViewLink(opts: {
  server: string;
  artifactId: string;
  token: string | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<ViewLink | 'forbidden' | null> {
  const { server, artifactId, token, signal } = opts;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const url = artifactUrl(server, artifactId);
  try {
    const res = await fetchImpl(`${url}/view-link`, {
      method: 'POST',
      redirect: 'manual',
      signal,
      headers: { ...clientHeaders(), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (res.status === 403) return 'forbidden';
    if (res.status !== 200) return null;
    const body = (await res.json()) as Partial<ViewLinkResponse>;
    if (typeof body.token !== 'string' || body.token === '' || body.token === token) return null;
    if (typeof body.expiresAt !== 'number' || !Number.isSafeInteger(body.expiresAt)) return null;
    const previewId = res.headers.get('Pulse-Preview');
    return {
      ...(previewId && PREVIEW_ID.test(previewId) && previewId !== token && previewId !== body.token
        ? { previewId }
        : {}),
      url: `${url}?token=${encodeURIComponent(body.token)}`,
      expiresAt: body.expiresAt * 1000,
    };
  } catch {
    return null;
  }
}
