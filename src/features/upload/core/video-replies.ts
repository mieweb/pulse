import { playerReplyParent } from '@/db/drafts';
import { clientHeaders } from './client-identity';
import { publishFetch } from './publish-chunk';
import { PUBLIC_VAULT_SERVER } from './publish-reservation';
import { artifactUrl, isReplyTime, playbackCredentials } from './view-link';

export type VideoReplyTarget = { artifactId: string; atMs: number; token: string };
export type VideoReplyPage = {
  replies: { artifactId: string; atMs: number; url: string }[];
  nextBefore?: number;
};
export type VideoReplyResult = VideoReplyPage | 'retry' | null;

const prefix = PUBLIC_VAULT_SERVER + '/artifacts/';
function credentials(uri: string) {
  if (!uri.startsWith(prefix)) return null;
  const fields = playbackCredentials(
    'id=' + uri.slice(prefix.length).replace('?token=', '&token='),
  );
  if (
    !fields ||
    uri !== artifactUrl(PUBLIC_VAULT_SERVER, fields.artifactId) + '?token=' + fields.token
  )
    return null;
  return fields;
}

export function isPublicVideo(uri: string) {
  return !!credentials(uri);
}

// Keep the original's view credential only while its authorized player remains mounted,
// including under a pushed editor. Nested players and refreshed links have separate lifetimes.
const sources = new Set<{ source: string; artifactId: string; token: string }>();
export function registerReplySource(uri: string): () => void {
  const fields = credentials(uri);
  if (!fields) return () => {};
  const entry = { source: artifactUrl(PUBLIC_VAULT_SERVER, fields.artifactId), ...fields };
  sources.add(entry);
  return () => {
    sources.delete(entry);
  };
}

export function videoReplyTarget(draftId: string): VideoReplyTarget | null {
  if (!sources.size) return null;
  const parent = playerReplyParent(draftId);
  if (!parent || !isReplyTime(parent.atMs)) return null;
  const active = Array.from(sources)
    .reverse()
    .find((item) => item.source === parent.source);
  return active ? { artifactId: active.artifactId, atMs: parent.atMs, token: active.token } : null;
}

/** Only transient failures permit retrying an earlier page with its existing cursor.
 * A denied, disabled or invalid thread must discard previously shared links. */
export async function loadVideoReplies(
  uri: string,
  signal: AbortSignal,
  before?: number,
): Promise<VideoReplyResult> {
  const parent = credentials(uri);
  if (
    !parent ||
    signal.aborted ||
    (before !== undefined && (!Number.isSafeInteger(before) || before < 1))
  )
    return null;
  const url =
    artifactUrl(PUBLIC_VAULT_SERVER, parent.artifactId) +
    '/replies' +
    (before ? '?before=' + before : '');
  let body: string;
  try {
    const response = await publishFetch(url, {
      headers: { ...clientHeaders(), Authorization: 'Bearer ' + parent.token },
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (signal.aborted || response.redirected || (response.url && response.url !== url))
      return null;
    if (response.status === 408 || response.status === 429 || response.status >= 500)
      return 'retry';
    if (response.status !== 200) return null;
    body = await response.text();
  } catch {
    // Native networking errors may contain credentials. Never surface the exception.
    return signal.aborted ? null : 'retry';
  }
  try {
    const page = JSON.parse(body);
    if (signal.aborted || !Array.isArray(page?.replies) || page.replies.length > 50) return null;
    const nextBefore = page.nextBefore;
    if (
      nextBefore !== undefined &&
      (!Number.isSafeInteger(nextBefore) ||
        nextBefore < 1 ||
        nextBefore >= (before ?? Number.MAX_SAFE_INTEGER) ||
        page.replies.length === 0)
    )
      return null;
    const replies: VideoReplyPage['replies'] = [];
    for (const item of page.replies) {
      const { artifactId, atMs, token } = item;
      if (
        typeof artifactId !== 'string' ||
        typeof token !== 'string' ||
        !playbackCredentials('id=' + artifactId + '&token=' + token) ||
        artifactId === parent.artifactId ||
        token === parent.token ||
        !isReplyTime(atMs)
      )
        return null;
      replies.push({
        artifactId,
        atMs,
        url: artifactUrl(PUBLIC_VAULT_SERVER, artifactId) + '?token=' + token,
      });
    }
    return { replies, nextBefore };
  } catch {
    return null;
  }
}
