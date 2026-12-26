import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Script } from 'node:vm';

const mockFetch = jest.fn<typeof fetch>();
jest.mock('expo/fetch', () => ({
  fetch: (...args: Parameters<typeof fetch>) => mockFetch(...args),
}));

const host = 'mieweb.github.io';
const sharedPage = `https://${host}/pulse/watch`;
const sharedApp = 'pulsecam:///watch';
const artifacts = 'https://pulse.os.mieweb.org/pulsevault/artifacts/';
const id = 'ADBD911e-15e8-495c-b42c-1a7db2010c00';
const token = 'view.abc_12-XY';
const fragment = `#id=${id}&token=${token}`;
const direct = `${artifacts}${id}?token=${token}`;
let player: typeof import('./player-link');

beforeEach(() => {
  mockFetch.mockReset();
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected global fetch'));
  // A new process has no cached Pages readiness or pending playback request.
  jest.isolateModules(() => {
    player = jest.requireActual('./player-link');
  });
});

afterEach(() => {
  try {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    jest.restoreAllMocks();
  }
});

// Exercise the browser player and the native parser with the same inputs.
const script = new Script(readFileSync(resolve(__dirname, '../../../../pages/player.js'), 'utf8'));
const browserPages = [
  [sharedPage, 'player'],
  [`https://${host}/pulse/player`, 'player'],
  // Cached HTML at the original URL loads the new script with the old container ID.
  [sharedPage, 'watch'],
] as const;
function openPage(address: string, container: 'player' | 'watch') {
  class Element {
    href?: string;
    src?: string;
    constructor(public hidden = false) {}
    addEventListener() {}
    removeAttribute(key: 'href' | 'src') {
      delete this[key];
    }
    hasAttribute(key: 'href' | 'src') {
      return this[key] !== undefined;
    }
  }
  const elements = new Map([
    ['title', new Element()],
    [container, new Element(true)],
    ['invalid', new Element(true)],
    ['video', new Element()],
    ['app', new Element()],
    ['direct', new Element()],
    ['fallback', new Element(true)],
  ]);
  script.runInNewContext({
    location: new URL(address),
    document: { getElementById: (id: string) => elements.get(id) ?? null },
    window: { addEventListener() {} },
  });
  const video = elements.get('video')!;
  return {
    visible: !elements.get(container)!.hidden && !video.hidden,
    source: video.src,
    appLink: elements.get('app')!.href,
    invalid: !elements.get('invalid')!.hidden,
  };
}

describe('public player links', () => {
  it.each([token, 'x', 'A'.repeat(4096)])(
    'round-trips a supported token through the page and app',
    (viewToken) => {
      const hash = `#id=${id}&token=${viewToken}`;
      const expected = `${artifacts}${id}?token=${viewToken}`;
      for (const [page, container] of browserPages) {
        expect(player.isPlayerLink(page + hash, host)).toBe(true);
        expect(player.parsePlayerLink(page + hash, host)).toBe(expected);
        const browser = openPage(page + hash, container);
        expect(browser).toEqual({
          visible: true,
          source: expected,
          appLink: sharedApp + hash,
          invalid: false,
        });
        expect(player.parsePlayerLink(browser.appLink!)).toBe(expected);
      }
      expect(player.parsePlayerLink('pulsecam:///player' + hash)).toBe(expected);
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
  ])('rejects malformed player parameters in both native and browser playback', (suffix) => {
    for (const base of [
      sharedPage,
      sharedApp,
      `https://${host}/pulse/player`,
      'pulsecam:///player',
    ])
      expect(player.parsePlayerLink(base + suffix, host)).toBeNull();
    for (const [page, container] of browserPages)
      expect(openPage(page + suffix, container)).toEqual({
        visible: false,
        source: undefined,
        appLink: undefined,
        invalid: true,
      });
  });

  it('leaves other origins, schemes and routes to their own handlers', () => {
    for (const base of [
      'https://elsewhere.test/pulse/watch',
      'https://elsewhere.test/pulse/player',
      `http://${host}/pulse/watch`,
      `http://${host}/pulse/player`,
      `https://${host}/pulse/open`,
      sharedPage + '/extra',
      `https://${host}/pulse/player/extra`,
      'pulsecam://watch',
      'pulsecam://player',
      'pulsecam:///record',
    ]) {
      expect(player.isPlayerLink(base + fragment, host)).toBe(false);
      expect(player.parsePlayerLink(base + fragment, host)).toBeNull();
    }
    expect(player.parsePlayerLink(sharedPage + fragment, null)).toBeNull();
    expect(player.parsePlayerLink(`https://${host}/pulse/player${fragment}`, null)).toBeNull();
  });

  it('keeps only the latest pending video and puts an opaque identifier in navigation', () => {
    const first = player.preparePlayback(direct);
    const second = player.preparePlayback(direct + '-new');
    expect(second).not.toBe(first);
    expect(second).not.toContain(token);
    expect(player.playbackUrl(first)).toBeNull();
    player.clearPlayback(first);
    expect(player.playbackUrl(second)).toBe(direct + '-new');
    player.clearPlayback(second);
    expect(player.playbackUrl(second)).toBeNull();
    const invalid = player.preparePlayback(null);
    expect(player.playbackUrl(invalid)).toBeNull();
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
      sharedPage + fragment,
    ]) {
      await expect(player.sharedPlaybackUrl(url, host)).resolves.toBe(url);
    }
    await expect(player.sharedPlaybackUrl(direct, null)).resolves.toBe(direct);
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
      await expect(player.sharedPlaybackUrl(direct, host)).resolves.toBe(direct);
    await expect(player.sharedPlaybackUrl(direct, host)).resolves.toBe(sharedPage + fragment);
    await expect(player.sharedPlaybackUrl(direct + '-new', host)).resolves.toBe(
      sharedPage + fragment + '-new',
    );
    expect(mockFetch).toHaveBeenCalledTimes(5);
    for (const [url, request] of mockFetch.mock.calls) {
      expect(url).toBe(sharedPage);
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
