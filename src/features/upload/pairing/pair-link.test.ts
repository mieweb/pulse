import { describe, expect, it } from '@jest/globals';

import type { CapabilitiesResult } from '@/features/upload/core/capabilities';
import type { TokenCheck } from '@/features/upload/core/token-check';

import type { UploadDeepLink } from './deep-link';
import {
  answersCurrentRequest,
  createLinkGate,
  createSaveOrder,
  type PairDeps,
  pairingConfirmation,
  pairLink,
  screenLink,
} from './pair-link';

const NOW = 1_700_000_000_000;
const token = (expMs: number, ref?: string) =>
  `${Buffer.from(
    JSON.stringify({
      artifactId: 'a',
      iat: 1,
      exp: Math.floor(expMs / 1000),
      kid: 'k',
      issuer: 'i',
      ...(ref ? { ref } : {}),
    }),
    'utf8',
  ).toString('base64url')}.sig`;

const SERVER = 'https://vault.example.org/pulsevault';
const plain = (over: Partial<UploadDeepLink> = {}): UploadDeepLink => ({
  artifactId: 'art-plain',
  server: SERVER,
  token: token(NOW + 600_000),
  ...over,
});
const forPlace = (over: Partial<UploadDeepLink> = {}): UploadDeepLink => ({
  artifactId: 'art-place',
  server: SERVER,
  token: token(NOW + 600_000, 'r1'),
  place: { ref: 'r1', label: 'Team · Huddle', name: null, app: null, returnUrl: null },
  ...over,
});

describe('pairingConfirmation', () => {
  const place = forPlace().place!;
  const url = 'timehuddle://open/app/tickets/t1';
  const native = forPlace({ place: { ...place, nativeReturnUrl: url } });

  for (const trusted of [true, false]) {
    it(`asks for a new native return even when server trust is ${trusted}`, async () => {
      expect(
        await pairingConfirmation(native, {
          isTrustedServer: async () => trusted,
          hasNativeReturnForPlace: async (server, ref) => {
            expect([server, ref]).toEqual([SERVER, place.ref]);
            return false;
          },
        }),
      ).toEqual({ required: true, nativeReturnUrl: url });
    });

    it(`keeps the registered route on renewal with server trust ${trusted}`, async () => {
      expect(
        await pairingConfirmation(native, {
          isTrustedServer: async () => trusted,
          hasNativeReturnForPlace: async () => true,
        }),
      ).toEqual({ required: !trusted, nativeReturnUrl: null });
    });
  }

  it('pairs a trusted plain or web link without a registration lookup', async () => {
    for (const link of [plain(), forPlace({ place: { ...place, returnUrl: SERVER } })]) {
      let lookedUp = false;
      expect(
        await pairingConfirmation(link, {
          isTrustedServer: async () => true,
          hasNativeReturnForPlace: async () => {
            lookedUp = true;
            return false;
          },
        }),
      ).toEqual({ required: false, nativeReturnUrl: null });
      expect(lookedUp).toBe(false);
    }
  });
});

describe('answersCurrentRequest', () => {
  const confirm = (link: UploadDeepLink) => ({ kind: 'confirm' as const, link });

  it('accepts a Connect tap on the request the sheet is asking now', () => {
    const shown = confirm(forPlace());
    expect(answersCurrentRequest(shown, shown)).toBe(true);
  });

  it('refuses a stale tap once a newer link replaced the request, and accepts one on the newer', () => {
    // The old sheet's button fires after the provider took the second link: the tap answers
    // nothing, so the sheet must stay unanswered and a swipe on it still reports it gone.
    const first = confirm(forPlace());
    const second = confirm(
      forPlace({
        artifactId: 'art-next',
        place: { ...forPlace().place!, nativeReturnUrl: 'timehuddle://open/app/tickets/t1' },
      }),
    );
    expect(answersCurrentRequest(first, second)).toBe(false);
    expect(answersCurrentRequest(second, second)).toBe(true);
    // An equal-looking request is still another request: identity, not contents.
    expect(answersCurrentRequest(confirm(first.link), first)).toBe(false);
  });

  it('refuses a tap after the request is gone, and on the paste sheet', () => {
    const shown = confirm(forPlace());
    expect(answersCurrentRequest(shown, null)).toBe(false);
    const paste = { kind: 'paste' as const };
    expect(answersCurrentRequest<{ kind: string }>(paste, paste)).toBe(false);
  });
});

describe('createLinkGate', () => {
  const PLACE = 'pulsecam://?v=1&place';
  const PLAIN = 'pulsecam://?v=1&plain';

  it('drops the same link reported twice within two seconds, of either kind', () => {
    let now = 0;
    const gate = createLinkGate(() => now);
    expect(gate.admit(PLACE, true)).toBe(true);
    now = 1999;
    expect(gate.admit(PLACE, true)).toBe(false);
    now = 0;
    const second = createLinkGate(() => now);
    expect(second.admit(PLAIN, false)).toBe(true);
    now = 500;
    expect(second.admit(PLAIN, false)).toBe(false);
  });

  it('acts on a link for a place every time it is opened again', () => {
    let now = 0;
    const gate = createLinkGate(() => now);
    expect(gate.admit(PLACE, true)).toBe(true);
    now = 2000;
    expect(gate.admit(PLACE, true)).toBe(true);
    now = 60_000;
    expect(gate.admit(PLACE, true)).toBe(true);
  });

  it('ignores a plain link opened again in the session, until another link comes between', () => {
    let now = 0;
    const gate = createLinkGate(() => now);
    expect(gate.admit(PLAIN, false)).toBe(true);
    now = 60_000;
    expect(gate.admit(PLAIN, false)).toBe(false);
    now = 120_000;
    expect(gate.admit('pulsecam://', false)).toBe(true);
    now = 180_000;
    expect(gate.admit(PLAIN, false)).toBe(true);
  });

  it('takes a plain link again once a link for a place has come between', () => {
    let now = 0;
    const gate = createLinkGate(() => now);
    expect(gate.admit(PLAIN, false)).toBe(true);
    now = 60_000;
    expect(gate.admit(PLACE, true)).toBe(true);
    now = 120_000;
    expect(gate.admit(PLAIN, false)).toBe(true);
  });

  it('once released, takes the same link again at once', () => {
    const gate = createLinkGate(() => 0);
    expect(gate.admit(PLAIN, false)).toBe(true);
    // “Couldn’t connect”, or Cancel on the sheet: a re-tap straight away is a new try.
    gate.release();
    expect(gate.admit(PLAIN, false)).toBe(true);
    expect(gate.admit(PLACE, true)).toBe(true);
    gate.release();
    expect(gate.admit(PLACE, true)).toBe(true);
  });
});

describe('createSaveOrder', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('saves links in the order received, whichever server answers first', async () => {
    const order = createSaveOrder();
    const saved: string[] = [];
    const first = order.join();
    const second = order.join();

    // The second link's server answered first: its save waits for the first link to leave.
    const secondSave = second.save(async () => saved.push('second'));
    await tick();
    expect(saved).toEqual([]);

    await first.save(async () => saved.push('first'));
    first.leave();
    await secondSave;
    expect(saved).toEqual(['first', 'second']);
  });

  it('lets the next link save once an earlier one comes to nothing', async () => {
    const order = createSaveOrder();
    const failed = order.join();
    const next = order.join();
    const saving = next.save(async () => 'saved');

    failed.leave();
    expect(await saving).toBe('saved');
  });

  it('never lets a link save before one received earlier, though a link between them failed', async () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const order = createSaveOrder();
    const saved: string[] = [];
    const first = order.join();
    const failed = order.join();
    const third = order.join();
    const thirdSave = third.save(async () => saved.push('third'));

    // The middle link comes to nothing while the first is still waiting on its server.
    failed.leave();
    await tick();
    expect(saved).toEqual([]);

    await first.save(async () => saved.push('first'));
    first.leave();
    await thirdSave;
    expect(saved).toEqual(['first', 'third']);
  });

  it('keeps that order through pairing, however long each server takes', async () => {
    const order = createSaveOrder();
    const saved: string[] = [];
    let answerFirst: (result: CapabilitiesResult) => void = () => {};
    const pair = (link: UploadDeepLink, slow: boolean) => {
      const turn = order.join();
      return pairLink(link, {
        checkCapabilities: () =>
          slow
            ? new Promise((resolve) => (answerFirst = resolve))
            : Promise.resolve({ ok: true, protocol: 2, capabilities: {} } as CapabilitiesResult),
        checkToken: async () => 'accepted',
        save: (paired) => turn.save(async () => saved.push(paired.artifactId)),
        remember: async () => {},
      }).finally(turn.leave);
    };

    const first = pair({ ...forPlace(), artifactId: 'received-first' }, true);
    const second = pair({ ...forPlace(), artifactId: 'received-second' }, false);
    await tick();
    expect(saved).toEqual([]);

    answerFirst({ ok: true, protocol: 2, capabilities: {} } as CapabilitiesResult);
    await Promise.all([first, second]);
    expect(saved).toEqual(['received-first', 'received-second']);
  });
});

describe('screenLink', () => {
  type Options = Parameters<typeof screenLink>[1];
  const screen = (link: UploadDeepLink, over: Partial<Options> = {}) =>
    screenLink(link, {
      launch: false,
      nowMs: NOW,
      holds: async () => false,
      hasNativeReturn: async () => false,
      returnDeclined: async () => false,
      outcome: async () => null,
      ...over,
    });
  const expired = forPlace({ token: token(NOW - 1000, 'r1') });
  const held = { holds: async () => true };
  const paired = { outcome: async () => 'paired' as const };
  const refused = { outcome: async () => 'refused' as const };

  it('refuses a link for a place whose token has expired on this device', async () => {
    expect(await screen(expired)).toBe('expired');
    expect(await screen(forPlace())).toBe('ok');
  });

  it('opens a link the place already holds without pairing it again, launch or not', async () => {
    expect(await screen(forPlace(), held)).toBe('held');
    expect(await screen(forPlace(), { ...held, ...paired, launch: true })).toBe('held');
    // Not one that has expired, even if its row is still there.
    expect(await screen(expired, held)).toBe('expired');
  });

  describe('a held link that now carries a native return', () => {
    const url = 'timehuddle://open/app/tickets/t1';
    const native = forPlace({ place: { ...forPlace().place!, nativeReturnUrl: url } });

    it('asks about a return the place never registered, though its link is held', async () => {
      // Paired before Pulse read callbacks (or without the return): the held-link shortcut must
      // not skip the only question that registers it.
      const asked: string[][] = [];
      const hasNativeReturn = async (server: string, ref: string) => {
        asked.push([server, ref]);
        return false;
      };
      expect(await screen(native, { ...held, hasNativeReturn })).toBe('held-new-return');
      expect(await screen(native, { ...held, ...paired, launch: true, hasNativeReturn })).toBe(
        'held-new-return',
      );
      expect(asked).toEqual([
        [SERVER, 'r1'],
        [SERVER, 'r1'],
      ]);
    });

    it('asks when the registration can’t be read: never a callback nobody approved', async () => {
      const broken = async () => {
        throw new Error('db closed');
      };
      expect(await screen(native, { ...held, hasNativeReturn: broken })).toBe('held-new-return');
    });

    it('opens at once, as before, once the place has the return registered', async () => {
      expect(await screen(native, { ...held, hasNativeReturn: async () => true })).toBe('held');
    });

    it('never looks up a registration for a held link without a native return', async () => {
      let lookedUp = false;
      const hasNativeReturn = async () => {
        lookedUp = true;
        return false;
      };
      expect(await screen(forPlace(), { ...held, hasNativeReturn })).toBe('held');
      expect(lookedUp).toBe(false);
    });

    it('opens without asking once the person declined this link’s return, replayed or reopened', async () => {
      // Connect without return, then Android hands the launch intent back on every relaunch from
      // Recents (or the person opens the same link again): the question was answered.
      const asked: string[] = [];
      const returnDeclined = async (artifactId: string) => {
        asked.push(artifactId);
        return artifactId === native.artifactId;
      };
      expect(await screen(native, { ...held, ...paired, launch: true, returnDeclined })).toBe(
        'held',
      );
      expect(await screen(native, { ...held, returnDeclined })).toBe('held');
      expect(asked).toEqual([native.artifactId, native.artifactId]);
    });

    it('still asks about a link whose return nobody declined, though the place declined another', async () => {
      // Paired before Pulse read callbacks, or from a link without one: the first time it comes
      // with a callback is the first time anyone can be asked.
      const returnDeclined = async (artifactId: string) => artifactId === 'another-link';
      expect(await screen(native, { ...held, returnDeclined })).toBe('held-new-return');
      expect(await screen(native, { ...held, ...paired, launch: true, returnDeclined })).toBe(
        'held-new-return',
      );
    });

    it('asks when the decline can’t be read', async () => {
      const broken = async () => {
        throw new Error('db closed');
      };
      expect(await screen(native, { ...held, returnDeclined: broken })).toBe('held-new-return');
    });

    it('keeps expired and refused links as they were, declined or not', async () => {
      const declined = { returnDeclined: async () => true };
      const stale = forPlace({ token: token(NOW - 1000, 'r1'), place: native.place });
      expect(await screen(stale, { ...held, ...declined })).toBe('expired');
      expect(await screen(native, { ...refused, ...declined, launch: true })).toBe('refused');
      // Not held (never paired, or its pairing failed): it goes on to the sheet as usual.
      expect(await screen(native, declined)).toBe('ok');
    });

    it('is still refused once expired, or paired as usual when the place doesn’t hold it', async () => {
      const stale = forPlace({ token: token(NOW - 1000, 'r1'), place: native.place });
      expect(await screen(stale, held)).toBe('expired');
      expect(await screen(native)).toBe('ok');
    });
  });

  it('never pairs a launch link a second time: one whose upload was used is dropped silently', async () => {
    expect(await screen(forPlace(), { ...paired, launch: true })).toBe('replayed');
  });

  it('says what a launch link came to, when it has something to say', async () => {
    // A tap on the same link while the app isn't running looks the same as the system handing
    // the launch link back: both are told it expired, or that its server refused it.
    expect(await screen(expired, { ...paired, launch: true })).toBe('expired');
    expect(await screen(forPlace(), { ...refused, launch: true })).toBe('refused');
  });

  it('pairs an already-handled link opened while the app runs: that is the person, not the system', async () => {
    expect(await screen(forPlace(), paired)).toBe('ok');
    expect(await screen(forPlace(), refused)).toBe('ok');
  });

  it('takes a launch link when the row or the handled list can’t be read', async () => {
    const broken = async () => {
      throw new Error('db closed');
    };
    expect(await screen(forPlace(), { launch: true, holds: broken, outcome: broken })).toBe('ok');
  });

  it('leaves a plain link exactly as it was: never screened', async () => {
    const stale = plain({ token: token(NOW - 1000) });
    expect(await screen(stale, { ...held, ...paired, launch: true })).toBe('ok');
  });
});

describe('pairLink', () => {
  const COMPATIBLE: CapabilitiesResult = {
    ok: true,
    protocol: 2,
    capabilities: { protocolVersion: 2, minSupportedVersion: 1, maxSupportedVersion: 2 },
  };
  function deps(over: Partial<PairDeps> & { check?: TokenCheck } = {}) {
    const calls: string[] = [];
    const all: PairDeps = {
      checkCapabilities: async () => {
        calls.push('capabilities');
        return COMPATIBLE;
      },
      checkToken: async (link) => {
        calls.push(`token:${link.token === forPlace().token ? 'unchanged' : 'changed'}`);
        return over.check ?? 'accepted';
      },
      save: async (link, accepted) => {
        calls.push(`save:${link.artifactId}:${accepted ? 'accepted' : 'unconfirmed'}`);
      },
      remember: async (artifactId, outcome) => {
        calls.push(`remember:${artifactId}:${outcome}`);
      },
      ...over,
    };
    return { all, calls };
  }

  it('pairs a plain link as before: the server check, then the pool, and nothing else', async () => {
    const { all, calls } = deps();
    expect(await pairLink(plain(), all)).toEqual({ ok: true });
    expect(calls).toEqual(['capabilities', 'save:art-plain:unconfirmed']);
  });

  it('accepted: asks the server about a place link’s token, unchanged, and stores it as accepted', async () => {
    const { all, calls } = deps();
    expect(await pairLink(forPlace(), all)).toEqual({ ok: true });
    expect(calls).toEqual([
      'capabilities',
      'token:unchanged',
      'save:art-place:accepted',
      'remember:art-place:paired',
    ]);
  });

  it('asks both questions at once: the recorder waits for the slower, not for their sum', async () => {
    const order: string[] = [];
    let answerCapabilities: (result: CapabilitiesResult) => void = () => {};
    const { all } = deps({
      checkCapabilities: () => {
        order.push('capabilities asked');
        return new Promise((resolve) => (answerCapabilities = resolve));
      },
      checkToken: async () => {
        order.push('token asked');
        return 'accepted';
      },
    });
    const pairing = pairLink(forPlace(), all);
    await Promise.resolve();
    expect(order).toEqual(['capabilities asked', 'token asked']);
    answerCapabilities(COMPATIBLE);
    expect(await pairing).toEqual({ ok: true });
  });

  it('refused: the link is dropped, the place’s row untouched, and the refusal remembered', async () => {
    const { all, calls } = deps({ check: 'refused' });
    expect(await pairLink(forPlace(), all)).toEqual({ ok: false, reason: 'refused' });
    expect(calls).toEqual(['capabilities', 'token:unchanged', 'remember:art-place:refused']);
  });

  it('unknown: never stored as accepted, whether the server can’t say or gives no answer', async () => {
    const noRoute = deps({ check: 'unknown' });
    expect(await pairLink(forPlace(), noRoute.all)).toEqual({ ok: true });
    expect(noRoute.calls).toContain('save:art-place:unconfirmed');

    const noAnswer = deps({
      checkToken: async () => {
        throw new Error('network');
      },
    });
    expect(await pairLink(forPlace(), noAnswer.all)).toEqual({ ok: true });
    expect(noAnswer.calls).toEqual([
      'capabilities',
      'save:art-place:unconfirmed',
      'remember:art-place:paired',
    ]);
  });

  it('stores nothing when the server can’t be reached, whatever it made of the token', async () => {
    for (const check of ['accepted', 'refused', 'unknown'] as const) {
      const down = deps({
        check,
        checkCapabilities: async () => ({ ok: false, reason: 'unreachable' }),
      });
      expect(await pairLink(forPlace(), down.all)).toEqual({ ok: false, reason: 'unreachable' });
      // Not remembered either: the person can open it again.
      expect(down.calls).toEqual(['token:unchanged']);
    }
  });

  it('says so when the server and the app don’t speak a common protocol', async () => {
    const { all } = deps({
      checkCapabilities: async () => ({ ok: false, reason: 'version-too-old' }),
    });
    expect(await pairLink(plain(), all)).toEqual({ ok: false, reason: 'version-too-old' });
  });

  it('a destination that couldn’t be stored is not remembered as dealt with', async () => {
    const { all, calls } = deps({
      save: async () => {
        throw new Error('disk full');
      },
    });
    expect(await pairLink(forPlace(), all)).toEqual({ ok: false, reason: 'not-saved' });
    expect(calls).toEqual(['capabilities', 'token:unchanged']);
  });

  describe('with a native return approved', () => {
    const approved = (over: Partial<PairDeps> & { check?: TokenCheck } = {}) =>
      deps({ ...over, returnApproved: true });

    it('pairs and remembers a link the server accepted, stored as accepted', async () => {
      const { all, calls } = approved();
      expect(await pairLink(forPlace(), all)).toEqual({ ok: true });
      expect(calls).toEqual([
        'capabilities',
        'token:unchanged',
        'save:art-place:accepted',
        'remember:art-place:paired',
      ]);
    });

    it('saves and remembers nothing when the token check times out, so it can be tried again', async () => {
      // Saved upload-only, the place would hold the link and its next opening would skip the
      // sheet: the approved return would be gone for good.
      const timedOut = approved({
        checkToken: async () => {
          throw new DOMException('The operation timed out.', 'TimeoutError');
        },
      });
      expect(await pairLink(forPlace(), timedOut.all)).toEqual({
        ok: false,
        reason: 'unconfirmed',
      });
      expect(timedOut.calls).toEqual(['capabilities']);
    });

    it('saves nothing when the server can’t say (no status route, a server error)', async () => {
      const { all, calls } = approved({ check: 'unknown' });
      expect(await pairLink(forPlace(), all)).toEqual({ ok: false, reason: 'unconfirmed' });
      expect(calls).toEqual(['capabilities', 'token:unchanged']);
    });

    it('still says a refused or unreachable server as such', async () => {
      const refused = approved({ check: 'refused' });
      expect(await pairLink(forPlace(), refused.all)).toEqual({ ok: false, reason: 'refused' });
      const down = approved({
        checkCapabilities: async () => ({ ok: false, reason: 'unreachable' }),
      });
      expect(await pairLink(forPlace(), down.all)).toEqual({ ok: false, reason: 'unreachable' });
    });
  });
});
