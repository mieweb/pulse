import { afterEach, expect, it, jest } from '@jest/globals';
import { playerReplyParent } from '@/db/drafts';
import { PUBLIC_VAULT_SERVER } from './publish-reservation';
import {
  isPublicVideo,
  loadVideoReplies,
  registerReplySource,
  videoReplyTarget,
} from './video-replies';

jest.mock('@/db/drafts', () => ({ playerReplyParent: jest.fn() }));
jest.mock('expo/fetch', () => ({
  fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));

const parent = '32fbc060-ddf6-43b4-8d1c-09a920984fce';
const child = '41a28a6e-3b76-43e8-8f6e-2203cc785b1b';
const base = PUBLIC_VAULT_SERVER + '/artifacts/';
const source = base + parent;
const uri = source + '?token=parent.view';
const reply = { artifactId: child, atMs: 1648, token: 'child.view' };
const signal = new AbortController().signal;

afterEach(() => {
  jest.restoreAllMocks();
  jest.mocked(playerReplyParent).mockReset();
});

it('retains only the exact mounted parent across nested players and renewed links', () => {
  const close = registerReplySource(uri);
  const closeChild = registerReplySource(base + child + '?token=child.view');
  const closeRefresh = registerReplySource(source + '?token=renewed');
  try {
    jest.mocked(playerReplyParent).mockReturnValue({ source, atMs: 99 });
    expect(videoReplyTarget('draft')).toEqual({ artifactId: parent, token: 'renewed', atMs: 99 });
    closeRefresh();
    expect(videoReplyTarget('draft')?.token).toBe('parent.view');
    close();
    expect(videoReplyTarget('draft')).toBeNull();
    jest.mocked(playerReplyParent).mockReturnValue({ source: base + child, atMs: 0 });
    expect(videoReplyTarget('other')?.token).toBe('child.view');
  } finally {
    closeRefresh();
    closeChild();
    close();
  }
  expect(videoReplyTarget('other')).toBeNull();
});

it.each([
  'file:///example.mp4',
  uri.replace('pulse.os.mieweb.org', 'private.example'),
  uri + '#another',
  uri + '&token=extra',
  uri.replace(parent, '..'),
  uri.replace('?token=', '&token='),
  uri.replace('parent.view', 'unsafe/credentials'),
])('never sends a credential or enables posting for untrusted input %s', async (url) => {
  const network = jest.spyOn(globalThis, 'fetch');
  expect(isPublicVideo(url)).toBe(false);
  expect(await loadVideoReplies(url, signal)).toBeNull();
  expect(network).not.toHaveBeenCalled();
});

it('keeps the original view token in a bearer header and constructs child URLs only at that Vault', async () => {
  const network = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      Response.json({ replies: [{ ...reply, url: 'https://other.invalid' }], nextBefore: 4 }),
    );
  expect(await loadVideoReplies(uri, signal, 55)).toEqual({
    replies: [{ artifactId: child, atMs: 1648, url: base + child + '?token=child.view' }],
    nextBefore: 4,
  });
  expect(network).toHaveBeenCalledWith(
    source + '/replies?before=55',
    expect.objectContaining({
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      headers: expect.objectContaining({ Authorization: 'Bearer parent.view' }),
    }),
  );
});

it.each([
  { replies: Array(51).fill(reply) },
  { replies: [null] },
  { replies: [{ ...reply, artifactId: parent }] },
  { replies: [{ ...reply, token: 'parent.view' }] },
  { replies: [{ ...reply, token: 'x#escaped' }] },
  { replies: [{ ...reply, atMs: -1 }] },
  { replies: [{ ...reply, atMs: 0.5 }] },
  { replies: [reply], nextBefore: 51 },
  { replies: [], nextBefore: 1 },
  { replies: {} },
])('rejects malformed thread responses and non-advancing cursors', async (body) => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body));
  expect(await loadVideoReplies(uri, signal, 51)).toBeNull();
});

it('distinguishes a valid empty thread from disabled access, redirects and cancellation', async () => {
  const network = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ replies: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response('broken JSON'))
    .mockResolvedValueOnce({ status: 200, redirected: true } as Response);
  expect(await loadVideoReplies(uri, signal)).toEqual({ replies: [] });
  for (let i = 0; i < 3; i++) expect(await loadVideoReplies(uri, signal)).toBeNull();
  expect(await loadVideoReplies(uri, AbortSignal.abort())).toBeNull();
  expect(network).toHaveBeenCalledTimes(4);
});

it.each([408, 429, 500, 502, 503, 504])(
  'allows retrying an earlier page after HTTP %i',
  async (status) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }));
    expect(await loadVideoReplies(uri, signal, 51)).toBe('retry');
  },
);

it.each([401, 403, 404, 410, 426])('drops access to the thread after HTTP %i', async (status) => {
  jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status }));
  expect(await loadVideoReplies(uri, signal, 51)).toBeNull();
});

it('allows retry after timeout or network loss without exposing the native exception', async () => {
  const network = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValueOnce(new Error(uri))
    .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
    .mockResolvedValueOnce(Response.json({ replies: [reply] }));
  expect(await loadVideoReplies(uri, signal, 51)).toBe('retry');
  expect(await loadVideoReplies(uri, signal, 51)).toBe('retry');
  expect(await loadVideoReplies(uri, signal, 51)).toMatchObject({
    replies: [{ artifactId: child }],
  });
  expect(network.mock.calls.map(([url]) => url)).toEqual(
    Array(3).fill(source + '/replies?before=51'),
  );
});

it('does not retry a cancelled request or a failure from a different origin', async () => {
  const controller = new AbortController();
  jest
    .spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () => {
      controller.abort();
      throw new Error(uri);
    })
    .mockResolvedValueOnce({ status: 503, url: 'https://other.invalid' } as Response);
  expect(await loadVideoReplies(uri, controller.signal, 51)).toBeNull();
  expect(await loadVideoReplies(uri, signal, 51)).toBeNull();
});
