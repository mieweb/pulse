import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Script } from 'node:vm';

const mockFetch = jest.fn<typeof fetch>();
jest.mock('expo/fetch', () => ({
  fetch: (...args: Parameters<typeof fetch>) => mockFetch(...args),
}));

const host = 'mieweb.github.io';
const page = `https://${host}/pulse/watch`;
const app = 'pulsecam:///watch';
const artifacts = 'https://pulse.os.mieweb.org/pulsevault/artifacts/';
const id = 'ADBD911e-15e8-495c-b42c-1a7db2010c00';
const token = 'view.abc_12-XY';
const fragment = `#id=${id}&token=${token}`;
const direct = `${artifacts}${id}?token=${token}`;
let watch: typeof import('./watch-link');

beforeEach(() => {
  mockFetch.mockReset();
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected global fetch'));
  // A new process has no cached Pages readiness or pending playback request.
  jest.isolateModules(() => {
    watch = jest.requireActual('./watch-link');
  });
});

afterEach(() => {
  try {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    jest.restoreAllMocks();
  }
});

// Exercise the shipped HTML's parser and URL assignment with the same inputs as native.
const html = readFileSync(resolve(__dirname, '../../../../pages/watch.html'), 'utf8');
const script = new Script(html.match(/<script>([\s\S]+?)<\/script>/)![1]);
function openPage(address: string) {
  class Element {
    href?: string;
    src?: string;
    hidden = false;
    addEventListener() {}
    removeAttribute(key: 'href' | 'src') {
      delete this[key];
    }
    hasAttribute(key: 'href' | 'src') {
      return this[key] !== undefined;
    }
  }
  const elements = new Map<string, Element>();
  function getElementById(id: string) {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  }
  script.runInNewContext({
    location: new URL(address),
    document: { getElementById },
    window: { addEventListener() {} },
  });
  return {
    source: getElementById('video').src,
    appLink: getElementById('app').href,
    invalid: !getElementById('invalid').hidden,
  };
}

describe('public watch links', () => {
  it.each([token, 'x', 'A'.repeat(4096)])(
    'round-trips a supported token through the page and app',
    (viewToken) => {
      const hash = `#id=${id}&token=${viewToken}`;
      const expected = `${artifacts}${id}?token=${viewToken}`;
      expect(watch.isWatchLink(page + hash, host)).toBe(true);
      expect(watch.parseWatchLink(page + hash, host)).toBe(expected);
      const browser = openPage(page + hash);
      expect(browser).toEqual({ source: expected, appLink: app + hash, invalid: false });
      expect(watch.parseWatchLink(browser.appLink!)).toBe(expected);
    },
  );

  it.each([
    '',
    `#id=${id}`,
    `#id=${id}&token=`,
    `#token=${token}&id=${id}`,
    `#id=not-a-uuid&token=${token}`,
    fragment + '&server=https://other.example',
    fragment + '&token=other',
    fragment + '%26',
    fragment.replace('#id=', '#ID='),
    fragment.replace('&token=', '&TOKEN='),
    `#id=${id}&token=${'a'.repeat(4097)}`,
    `?token=${token}${fragment}`,
  ])('rejects malformed watch parameters in both native and browser playback', (suffix) => {
    expect(watch.parseWatchLink(page + suffix, host)).toBeNull();
    expect(watch.parseWatchLink(app + suffix)).toBeNull();
    expect(openPage(page + suffix)).toEqual({
      source: undefined,
      appLink: undefined,
      invalid: true,
    });
  });

  it('leaves other origins, schemes and routes to their own handlers', () => {
    for (const base of [
      'https://elsewhere.test/pulse/watch',
      `http://${host}/pulse/watch`,
      `https://${host}/pulse/open`,
      page + '/extra',
      'pulsecam://watch',
      'pulsecam:///record',
    ]) {
      expect(watch.isWatchLink(base + fragment, host)).toBe(false);
      expect(watch.parseWatchLink(base + fragment, host)).toBeNull();
    }
    expect(watch.parseWatchLink(page + fragment, null)).toBeNull();
  });

  it('keeps only the latest pending video and puts an opaque identifier in navigation', () => {
    const first = watch.preparePlayback(direct);
    const second = watch.preparePlayback(direct + '-new');
    expect(second).not.toBe(first);
    expect(second).not.toContain(token);
    expect(watch.playbackUrl(first)).toBeNull();
    watch.clearPlayback(first);
    expect(watch.playbackUrl(second)).toBe(direct + '-new');
    watch.clearPlayback(second);
    expect(watch.playbackUrl(second)).toBeNull();
    const invalid = watch.preparePlayback(null);
    expect(watch.playbackUrl(invalid)).toBeNull();
  });
});

describe('sharing a playback URL', () => {
  it('preserves legacy, private-Vault and malformed links without a readiness request', async () => {
    for (const url of [
      `${artifacts}${id}`,
      direct.replace('pulse.os.mieweb.org', 'other.example'),
      direct.replace('?token=', '?owner='),
      direct + '&other=1',
      direct + '#fragment',
      page + fragment,
    ]) {
      await expect(watch.sharedPlaybackUrl(url, host)).resolves.toBe(url);
    }
    await expect(watch.sharedPlaybackUrl(direct, null)).resolves.toBe(direct);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('keeps the direct URL until Pages is ready, then caches success and probes only the bare page', async () => {
    mockFetch
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { Location: 'https://elsewhere.test' } }),
      )
      .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Type': 'video/mp4' } }))
      .mockResolvedValueOnce(
        new Response(null, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      );
    for (let i = 0; i < 4; i++)
      await expect(watch.sharedPlaybackUrl(direct, host)).resolves.toBe(direct);
    await expect(watch.sharedPlaybackUrl(direct, host)).resolves.toBe(page + fragment);
    await expect(watch.sharedPlaybackUrl(direct + '-new', host)).resolves.toBe(
      page + fragment + '-new',
    );
    expect(mockFetch).toHaveBeenCalledTimes(5);
    for (const [url, request] of mockFetch.mock.calls) {
      expect(url).toBe(page);
      expect(new Headers(request?.headers).has('authorization')).toBe(false);
      expect(request).toMatchObject({
        method: 'HEAD',
        signal: expect.any(AbortSignal),
        credentials: 'omit',
        redirect: 'manual',
      });
    }
  });
});
