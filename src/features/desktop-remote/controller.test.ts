import { describe, expect, it, jest } from '@jest/globals';

import { type PairedDesktop, RemoteController, type RemotePorts } from './controller';

const address = { host: '192.168.1.4', port: 40443, pin: '1'.repeat(64) };
const token = 'a'.repeat(64);
const invite = { ...address, invite: 'b'.repeat(64) };
const session: PairedDesktop = { ...address, token, draft: null, take: null };
const takeId = '39b77377-b87f-4cd8-8ced-935cf8d31c04';
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function setup(overrides: Partial<RemotePorts> = {}) {
  const events: string[] = [];
  const record = (event: string) => {
    events.push(event);
  };
  const ports: RemotePorts = {
    request: async (_address, action) => {
      record(action);
      return action === 'pair'
        ? JSON.stringify({ token })
        : action === 'clip'
          ? 'file:///temp.mp4'
          : '{"ok":true}';
    },
    discover: async () => null,
    load: async () => session,
    save: async () => {},
    ensureDraft: async (id) => id ?? 'draft',
    id: () => takeId,
    wasImported: async () => false,
    importClip: async () => record('import'),
    removeTemp: () => record('unlink'),
    startNarration: async () => record('mic-on'),
    stopNarration: async () => record('mic-off'),
    markVideoStart: async () => record('first-frame'),
    clearNarration: async () => record('clear-mic'),
    ...overrides,
  };
  const controller = new RemoteController(ports);
  await controller.load();
  await controller.setActive(true);
  events.length = 0;
  return { controller, events, ports };
}

describe('desktop shutter', () => {
  it('shows the current Mac input and imports according to the input frozen at Start', async () => {
    const imported = jest.fn<RemotePorts['importClip']>().mockResolvedValue();
    const { controller, ports } = await setup({ importClip: imported });
    expect(controller.snapshot().macAudio).toBeUndefined(); // older peers
    const normal = ports.request;
    ports.request = async (...args) => {
      if (args[1] === 'heartbeat') return '{"ok":true,"audioSource":"off"}';
      if (args[1] === 'start') return '{"ok":true,"audioSource":"system"}';
      return normal(...args);
    };
    await controller.heartbeat();
    expect(controller.snapshot().macAudio).toBe('off');
    await controller.start('target');
    await controller.heartbeat();
    expect(controller.snapshot().session?.take?.macAudio).toBe('system');
    await controller.finish();
    expect(imported).toHaveBeenCalledWith(
      'file:///temp.mp4',
      expect.objectContaining({ macAudio: 'system' }),
    );
    await controller.forget();
    expect(controller.snapshot().macAudio).toBeUndefined();
  });

  it('keeps an audio warning through an acknowledgement retry and remembers the phone mic', async () => {
    let saved: PairedDesktop | null = null;
    const { controller, ports } = await setup({
      save: async (record) => {
        saved = record;
      },
      importClip: async () => 'silent',
    });
    const request = ports.request;
    ports.request = async (...args) => {
      if (args[1] === 'ack') throw new Error('Disconnected');
      if (args[1] === 'start') return '{"ok":true,"audioSource":"off"}';
      return request(...args);
    };
    await controller.start('target', true);
    await controller.finish();
    expect(controller.snapshot().phase).toBe('pending');
    const retry = await setup({ load: async () => saved });
    await retry.controller.finish();
    expect(retry.events).toEqual(['clear-mic', 'ack']);
    expect(retry.controller.snapshot().added).toMatchObject({
      phoneMic: true,
      audioWarning: 'silent',
    });
    expect(retry.controller.snapshot().session?.preferPhoneMic).toBe(true);
    await retry.controller.start('target', false);
    await retry.controller.finish();
    expect(retry.controller.snapshot().session?.preferPhoneMic).toBe(false);
  });

  it('releases during startup, stops the mic and imports one clip', async () => {
    let resolve!: (reply: string) => void;
    const wait = new Promise<string>((yes) => {
      resolve = yes;
    });
    const { controller, ports, events } = await setup();
    const normal = ports.request;
    ports.request = async (...args) => {
      const reply = await normal(...args);
      return args[1] === 'start' ? wait : reply;
    };
    const starting = controller.start(null, true);
    await tick();
    controller.release();
    controller.release();
    await tick();
    expect(events).toEqual(['mic-on', 'start', 'mic-off']);
    resolve('{"ok":true}');
    await starting;
    await tick();
    expect(events).toEqual([
      'mic-on',
      'start',
      'mic-off',
      'first-frame',
      'stop',
      'clip',
      'import',
      'unlink',
      'clear-mic',
      'ack',
    ]);
    expect(controller.snapshot().phase).toBe('ready');
    expect(controller.snapshot().session?.take).toBe(null);
  });

  it('does not send Start after the phone leaves during local preparation', async () => {
    let resolve!: (id: string) => void;
    const { controller, events } = await setup({
      ensureDraft: () =>
        new Promise((yes) => {
          resolve = yes;
        }),
    });
    const prepare = controller.start(null);
    controller.setActive(false);
    resolve('target');
    await prepare;
    expect(events).toEqual([]);
    expect(controller.snapshot().phase).toBe('ready');
    expect(controller.snapshot().session?.take).toBe(null);
  });

  it('lets the user retry a refused start without re-pairing', async () => {
    const { controller, events, ports } = await setup();
    const normal = ports.request;
    ports.request = async (...args) =>
      args[1] === 'start'
        ? JSON.stringify({ refused: 'Select a frame on the Mac.' })
        : normal(...args);
    await controller.start('target', true);
    expect(controller.snapshot().phase).toBe('ready');
    expect(controller.snapshot().session?.take).toBe(null);
    expect(controller.snapshot().message).toMatch('Select a frame');
    expect(events).toEqual(['mic-on', 'mic-off', 'clear-mic']);
  });

  it('respects Undo after the clip commits but the Keychain update fails', async () => {
    let saved: PairedDesktop | null = null;
    let receipt: string | undefined;
    const first = await setup({
      save: async (s) => {
        if (s?.take?.imported) throw new Error('Keychain unavailable');
        saved = s;
      },
      importClip: async (_, take) => {
        receipt = take.id;
      },
    });
    await first.controller.start('project');
    await first.controller.finish();
    expect(first.controller.snapshot().phase).toBe('pending');
    expect(first.controller.snapshot().session?.take?.imported).toBe(false);
    expect(first.events).not.toContain('ack');

    // After Undo there is no live segment. Only the SQLite receipt survives.
    const retry = await setup({
      load: async () => saved,
      wasImported: async (id) => id === receipt,
    });
    await retry.controller.finish();
    expect(retry.events).toEqual(['ack']);
    expect(retry.controller.snapshot().session?.take).toBeNull();
  });

  it('persists a successful import before acknowledging and retries ACK after relaunch', async () => {
    let saved: PairedDesktop | null = session;
    const { controller, ports, events } = await setup({
      save: async (record) => {
        saved = record;
      },
    });
    const normal = ports.request;
    ports.request = async (...args) => {
      if (args[1] === 'ack') throw new Error('Wi-Fi disconnected');
      return normal(...args);
    };
    await controller.start('project-b');
    await controller.finish();
    expect(controller.snapshot().phase).toBe('pending');
    expect(saved?.take).toEqual({
      id: takeId,
      draft: 'project-b',
      imported: true,
      phoneMic: false,
    });
    const reopened = await setup({ load: async () => saved });
    await reopened.controller.finish();
    expect(events.filter((x) => x === 'import')).toHaveLength(1);
    expect(reopened.events).toEqual(['ack']);
  });

  it('preserves an unfinished take after import failure', async () => {
    const { controller, events } = await setup({
      importClip: async () => {
        throw new Error('Disk full');
      },
    });
    await controller.start(null);
    controller.setActive(false);
    await tick();
    expect(events).toEqual(['start', 'stop', 'clip', 'unlink']);
    expect(controller.snapshot().phase).toBe('pending');
    expect(controller.snapshot().session?.take?.imported).toBe(false);
  });

  it('stops capture on a missed heartbeat and blocks a second concurrent start', async () => {
    const { controller, events, ports } = await setup();
    const normal = ports.request;
    ports.request = async (...args) => {
      if (args[1] === 'heartbeat') throw new Error('offline');
      return normal(...args);
    };
    await Promise.all([controller.start(null), controller.start(null)]);
    await controller.heartbeat();
    await tick();
    expect(events).toEqual(['start', 'stop', 'clip', 'import', 'unlink', 'ack']);
  });

  it('finishes the matching take and phone microphone when the Mac stops first', async () => {
    const { controller, events, ports } = await setup();
    const normal = ports.request;
    let ready = 'different-take';
    ports.request = async (...args) =>
      args[1] === 'heartbeat' ? JSON.stringify({ ok: true, readyTakeId: ready }) : normal(...args);
    await controller.start('target', true);
    await controller.heartbeat();
    expect(controller.snapshot().phase).toBe('recording');
    ready = takeId;
    await controller.heartbeat();
    await tick();
    expect(controller.snapshot().phase).toBe('ready');
    expect(events).toContain('mic-off');
    expect(events.filter((event) => event === 'ack')).toHaveLength(1);
    controller.release();
    expect(events.filter((event) => event === 'import')).toHaveLength(1);
  });

  it('drops a late approval if the phone closed the pairing screen', async () => {
    let resolve!: (value: string) => void;
    const wait = new Promise<string>((yes) => {
      resolve = yes;
    });
    const request = jest
      .fn<RemotePorts['request']>()
      .mockReturnValueOnce(wait)
      .mockResolvedValue('{}');
    const { controller } = await setup({ load: async () => null, request });
    const pairing = controller.pair(invite);
    controller.setActive(false);
    resolve(JSON.stringify({ token }));
    await pairing;
    expect(request.mock.calls.map((c) => c[1])).toEqual(['pair', 'disconnect']);
    expect(controller.snapshot().session).toBe(null);
  });
});

describe('remembered desktop', () => {
  it('pairs once, verifies the saved Mac after relaunch and forgets explicitly', async () => {
    let saved: PairedDesktop | null = null;
    const load = async () => saved;
    const save = async (value: PairedDesktop | null) => {
      saved = value;
    };
    const first = await setup({ load, save });
    await first.controller.pair(invite);
    first.controller.setActive(false);
    expect(first.events).toEqual(['pair']);
    expect(saved).toEqual(session);
    const requests = jest.fn<RemotePorts['request']>().mockResolvedValue('{"ok":true}');
    const next = await setup({ load, save, request: requests });
    expect(next.controller.snapshot().phase).toBe('ready');
    expect(requests.mock.calls[0].slice(0, 3)).toEqual([session, 'heartbeat', token]);
    next.controller.setActive(false);
    await next.controller.setActive(true);
    await next.controller.forget();
    expect(requests.mock.calls.map((c) => c[1])).toEqual(['heartbeat', 'heartbeat', 'disconnect']);
    expect(saved).toBeNull();
    expect(next.controller.snapshot().phase).toBe('unpaired');
  });

  it('keeps the pairing offline and does not send a start until the pinned Mac replies', async () => {
    let online = false;
    const request = jest.fn<RemotePorts['request']>().mockImplementation(async () => {
      if (!online) throw new Error('offline');
      return '{"ok":true}';
    });
    const { controller } = await setup({ request });
    expect(controller.snapshot().phase).toBe('reconnecting');
    await controller.start(null);
    expect(controller.snapshot().session).toEqual(session);
    online = true;
    await controller.heartbeat();
    expect(request.mock.calls.map((c) => c[1])).toEqual(['heartbeat', 'heartbeat']);
    expect(controller.snapshot().phase).toBe('ready');
  });

  it('uses discovery only as a hint and preserves the token, pin and draft after a move', async () => {
    const moved = { host: '10.0.0.7', port: 49990 };
    const save = jest.fn<RemotePorts['save']>().mockResolvedValue();
    const discover = jest.fn<RemotePorts['discover']>().mockResolvedValue(moved);
    const request = jest
      .fn<RemotePorts['request']>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue('{"ok":true}');
    const { controller } = await setup({
      request,
      discover,
      save,
      load: async () => ({ ...session, draft: 'existing' }),
    });
    expect(discover).toHaveBeenCalledWith(session.pin);
    const expected = { ...session, ...moved, draft: 'existing' };
    expect(request.mock.calls[1].slice(0, 3)).toEqual([expected, 'heartbeat', token]);
    expect(save).toHaveBeenCalledWith(expected);
    expect(controller.snapshot().session).toEqual(expected);
  });

  it.each(['192.168.1.12', '8.8.8.8'])('never adopts an unverified endpoint %s', async (host) => {
    const request = jest
      .fn<RemotePorts['request']>()
      .mockRejectedValue(new Error('wrong certificate'));
    const save = jest.fn<RemotePorts['save']>();
    const { controller } = await setup({
      request,
      save,
      discover: async () => ({ host, port: 5543 }),
    });
    expect(controller.snapshot().phase).toBe('reconnecting');
    expect(save).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(host === '8.8.8.8' ? 1 : 2);
    expect(controller.snapshot().session).toEqual(session);
  });

  it('keeps pending narration and the draft until the user confirms forgetting a revoked Mac', async () => {
    const take = { id: takeId, draft: 'draft', phoneMic: true, imported: false };
    const { controller, events } = await setup({
      request: async () => '{"revoked":true}',
      load: async () => ({ ...session, take }),
    });
    expect(controller.snapshot().phase).toBe('revoked');
    expect(controller.snapshot().session?.take).toEqual(take);
    await controller.forget();
    expect(events).toEqual(['clear-mic']);
    expect(controller.snapshot().session).toBeNull();
  });

  it('never renews recording after a lost Stop, even after relaunch with a pending take', async () => {
    const { controller, ports } = await setup();
    const request = jest.fn<RemotePorts['request']>().mockImplementation(async (_, action) => {
      if (action === 'stop') throw new Error('Wi-Fi lost');
      return '{"ok":true}';
    });
    ports.request = request;
    await controller.start(null);
    await controller.finish();
    expect(controller.snapshot().phase).toBe('pending');
    await controller.heartbeat();
    const saved = controller.snapshot().session;
    const reopened = await setup({ load: async () => saved, request });
    await reopened.controller.heartbeat();
    expect(request.mock.calls.map((c) => c[1])).toEqual([
      'start',
      'stop',
      'probe',
      'probe',
      'probe',
    ]);
  });

  it('cannot resurrect a pairing if discovery finishes after Forget', async () => {
    let resolve!: (address: { host: string; port: number }) => void;
    const { controller, ports } = await setup();
    ports.request = async () => {
      throw new Error('offline');
    };
    ports.discover = () =>
      new Promise((yes) => {
        resolve = yes;
      });
    const ping = controller.heartbeat();
    await tick();
    await controller.forget();
    resolve({ host: '192.168.1.13', port: 9001 });
    await ping;
    expect(controller.snapshot().phase).toBe('unpaired');
    expect(controller.snapshot().session).toBeNull();
  });
});

describe('Mac display in a project', () => {
  const anchor = {
    before: 'first',
    next: 'last',
    split: { sourceMs: 1000, sourceKey: 'original', rightId: 'right', offsetMs: 500 },
  };

  it('recovers the exact + insertion after a relaunch without redirecting standalone takes', async () => {
    let saved: PairedDesktop | null = { ...session, draft: 'standalone' };
    const first = await setup({
      load: async () => saved,
      save: async (s) => {
        saved = s;
      },
      importClip: async () => {
        throw new Error('No space');
      },
    });
    await first.controller.start('editing', false, anchor);
    await first.controller.finish();
    expect(first.controller.snapshot().added).toBeUndefined();
    expect(first.controller.snapshot().phase).toBe('pending');
    const imported = jest.fn<RemotePorts['importClip']>().mockResolvedValue();
    const retry = await setup({ load: async () => saved, importClip: imported });
    await retry.controller.finish();
    expect(imported).toHaveBeenCalledWith(
      'file:///temp.mp4',
      expect.objectContaining({ draft: 'editing', anchor }),
    );
    expect(retry.controller.snapshot().added).toMatchObject({
      id: takeId,
      draft: 'editing',
      anchor,
    });
    expect(retry.controller.snapshot().session?.draft).toBe('standalone');
    await retry.controller.start('standalone');
    expect(retry.controller.snapshot().added).toBeUndefined();
    expect(retry.controller.snapshot().session?.take?.anchor).toBeUndefined();
  });

  it('only requests a preview for an active shutter and drops replies after leaving', async () => {
    const { controller, ports, events } = await setup();
    let resolve!: (frame: string) => void;
    const next = new Promise<string>((done) => {
      resolve = done;
    });
    const request = jest.fn<RemotePorts['request']>().mockReturnValue(next);
    ports.request = request;
    const frame = controller.preview();
    expect(request.mock.calls[0].slice(0, 3)).toEqual([session, 'preview', token]);
    controller.setActive(false);
    resolve('frame');
    await expect(frame).resolves.toBeNull();
    await expect(controller.preview()).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
  });

  it('preview failure leaves recording and transfer independent', async () => {
    const { controller, events, ports } = await setup();
    const normal = ports.request;
    ports.request = async (...args) => {
      if (args[1] === 'preview') throw new Error('Preview unavailable');
      return normal(...args);
    };
    await controller.start('editing', false, anchor);
    await expect(controller.preview()).rejects.toThrow('Preview unavailable');
    expect(controller.snapshot().phase).toBe('recording');
    await controller.finish();
    expect(events).toEqual(['start', 'stop', 'clip', 'import', 'unlink', 'ack']);
    expect(controller.snapshot().added?.draft).toBe('editing');
  });
});

describe('Mac display through My Devices', () => {
  const mac = { id: 'studio', name: 'Studio', link: 'original', connected: true, enabled: true };
  const otherMac = { ...mac, id: 'office', name: 'Office', link: 'other' };
  const grant = { ...address, token: 'c'.repeat(64) };
  type Links = NonNullable<RemotePorts['linked']>;
  function links() {
    let devices = [mac];
    const listeners = new Set<() => void>();
    const request = jest.fn<Links['request']>().mockResolvedValue(grant);
    const savePending = jest.fn<Links['savePending']>().mockResolvedValue();
    const loadPending = jest.fn<Links['loadPending']>().mockResolvedValue(null);
    return {
      getSnapshot: () => devices,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      update(...next: typeof devices) {
        devices = next;
        listeners.forEach((listener) => listener());
      },
      request,
      savePending,
      loadPending,
    };
  }

  it('requests a single connected Mac on demand, without pairing, persisting a grant or starting a take', async () => {
    const linked = links();
    const save = jest.fn<RemotePorts['save']>();
    const { controller, events } = await setup({ load: async () => null, linked, save });
    expect(linked.request).not.toHaveBeenCalled();
    controller.select('auto');
    await tick();
    expect(linked.request).toHaveBeenCalledWith(mac.id);
    expect(controller.snapshot().phase).toBe('ready');
    expect(events).toEqual(['heartbeat']);
    expect(save).not.toHaveBeenCalled();
    expect(linked.savePending).not.toHaveBeenCalled();
    await controller.start('destination');
    await controller.finish();
    expect(events).toEqual(['heartbeat', 'start', 'stop', 'clip', 'import', 'unlink', 'ack']);
    expect(controller.snapshot().added?.draft).toBe('destination');
    expect(linked.savePending).toHaveBeenLastCalledWith(null);
    for (const [record] of linked.savePending.mock.calls) {
      if (!record) continue;
      expect(record).toMatchObject({
        linked: { id: mac.id, link: mac.link },
        take: { draft: 'destination' },
      });
      expect(record).not.toHaveProperty('token');
      expect(record).not.toHaveProperty('pin');
    }
    expect(save).not.toHaveBeenCalled();
  });

  it('records consecutive holds on one link and ignores a new press during transfer', async () => {
    const linked = links();
    const anchor = { before: 'next' };
    const imported = jest.fn<RemotePorts['importClip']>().mockResolvedValue();
    let sequence = 0;
    const { controller, events } = await setup({
      linked,
      load: async () => null,
      id: () => `take-${++sequence}`,
      importClip: imported,
    });
    controller.select('auto');
    await tick();
    for (const id of ['take-1', 'take-2']) {
      await controller.start('project', true, anchor);
      controller.release();
      expect(controller.snapshot().phase).toBe('saving');
      await controller.start('project', true, anchor);
      await tick();
      expect(controller.snapshot()).toMatchObject({
        phase: 'ready',
        added: { id, draft: 'project', phoneMic: true, anchor },
      });
    }
    expect(imported.mock.calls.map(([, take]) => take.id)).toEqual(['take-1', 'take-2']);
    expect(linked.request).toHaveBeenCalledTimes(1);
    const cycle = [
      'mic-on',
      'start',
      'first-frame',
      'mic-off',
      'stop',
      'clip',
      'unlink',
      'clear-mic',
      'ack',
    ];
    expect(events).toEqual(['heartbeat', ...cycle, ...cycle]);
  });

  it('keeps the saved QR pairing and asks which Mac to control when both are available', async () => {
    const linked = links();
    const save = jest.fn<RemotePorts['save']>();
    const { controller, events } = await setup({ linked, save });
    controller.select('auto');
    expect(controller.snapshot().phase).toBe('choosing');
    expect(events).toEqual([]);
    linked.update(mac, otherMac);
    controller.select(otherMac);
    await tick();
    expect(linked.request).toHaveBeenCalledWith(otherMac.id);
    expect(controller.snapshot().phase).toBe('ready');
    controller.select('qr');
    await tick();
    expect(controller.snapshot().session).toEqual(session);
    expect(save).not.toHaveBeenCalled();
  });

  it('never switches away from a pending QR take', async () => {
    const linked = links();
    const take = { id: takeId, draft: 'original', imported: false, phoneMic: true };
    const { controller } = await setup({ linked, load: async () => ({ ...session, take }) });
    controller.select(mac);
    await controller.heartbeat();
    expect(controller.snapshot().phase).toBe('pending');
    expect(controller.snapshot().session).toEqual({ ...session, take });
    expect(linked.request).not.toHaveBeenCalled();
  });

  it('discards a late capability response after close or unlink and never reuses it for a new link', async () => {
    for (const closed of [true, false]) {
      const linked = links();
      let finish!: (value: typeof grant) => void;
      linked.request.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const { controller, events } = await setup({ linked, load: async () => null });
      controller.select(mac);
      if (closed) controller.setActive(false);
      else linked.update({ ...mac, link: 'replacement' });
      finish(grant);
      await tick();
      await controller.start(null);
      expect(events).toEqual([]);
      expect(controller.snapshot().phase).toBe('reconnecting');
    }
  });

  it('drops stale previews on pause and obtains a new credential on resume', async () => {
    const linked = links();
    const { controller, ports } = await setup({ linked, load: async () => null });
    controller.select('auto');
    await tick();
    let finish!: (value: string) => void;
    const request = jest
      .fn<RemotePorts['request']>()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValue('{"ok":true}');
    ports.request = request;
    const preview = controller.preview();
    linked.update({ ...mac, enabled: false });
    finish('late frame');
    await expect(preview).resolves.toBeNull();
    expect(controller.snapshot().message).toContain('Remote recording');
    await controller.start(null);
    const next = { ...grant, token: 'd'.repeat(64) };
    linked.request.mockResolvedValue(next);
    linked.update(mac);
    await tick();
    expect(request.mock.calls.map(([, action, token]) => [action, token])).toEqual([
      ['preview', grant.token],
      ['heartbeat', next.token],
    ]);
    expect(controller.snapshot().phase).toBe('ready');
  });

  it('keeps the original destination after a lost link and refreshes with a probe before retry', async () => {
    const linked = links();
    const { controller, events } = await setup({ linked, load: async () => null });
    controller.select('auto');
    await tick();
    await controller.start('original', true);
    linked.update();
    await tick();
    expect(controller.snapshot().phase).toBe('pending');
    expect(events).not.toContain('clip');
    const pending = linked.savePending.mock.calls[0][0];
    linked.loadPending.mockResolvedValue(pending);
    linked.update({ ...mac, link: 'replacement' });
    const request = jest.fn<RemotePorts['request']>().mockResolvedValue('{"ok":true}');
    const reopened = await setup({ linked, request });
    reopened.controller.select('qr');
    await reopened.controller.finish();
    expect(request).not.toHaveBeenCalled();
    linked.update(mac);
    await tick();
    await reopened.controller.finish();
    expect(request.mock.calls.map(([, action]) => action)).toEqual([
      'probe',
      'stop',
      'clip',
      'ack',
    ]);
    expect(reopened.controller.snapshot().added?.draft).toBe('original');
  });

  it('recovers a stale bearer only through the private link, never via QR or discovery', async () => {
    const linked = links();
    const request = jest
      .fn<RemotePorts['request']>()
      .mockResolvedValueOnce('{"revoked":true}')
      .mockResolvedValue('{"ok":true}');
    const discover = jest.fn<RemotePorts['discover']>();
    const { controller } = await setup({ linked, request, discover, load: async () => null });
    controller.select(mac);
    await tick();
    expect(controller.snapshot().phase).toBe('reconnecting');
    await controller.start('draft');
    linked.request.mockResolvedValue({ ...grant, token: 'f'.repeat(64) });
    await controller.heartbeat();
    expect(controller.snapshot().phase).toBe('ready');
    expect(discover).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([, op, token]) => [op, token])).toEqual([
      ['heartbeat', grant.token],
      ['heartbeat', 'f'.repeat(64)],
    ]);
  });

  it('cancels both microphone and shutter when remote recording is paused during setup', async () => {
    const linked = links();
    let prepared!: (id: string) => void;
    const { controller, events } = await setup({
      linked,
      load: async () => null,
      ensureDraft: async () =>
        new Promise<string>((resolve) => {
          prepared = resolve;
        }),
    });
    controller.select(mac);
    await tick();
    const starting = controller.start('target', true);
    linked.update({ ...mac, enabled: false });
    prepared('target');
    await starting;
    expect(events).toEqual(['heartbeat']);
    expect(controller.snapshot().session?.take).toBeNull();
    expect(controller.snapshot().phase).toBe('reconnecting');
    expect(linked.savePending).toHaveBeenLastCalledWith(null);
  });

  it('permits explicit discard of an offline leftover without breaking the QR pairing', async () => {
    const linked = links();
    const save = jest.fn<RemotePorts['save']>();
    const { controller, ports } = await setup({ linked, save });
    const request = jest
      .fn<RemotePorts['request']>()
      .mockResolvedValueOnce(JSON.stringify({ ok: true, readyTakeId: takeId }))
      .mockResolvedValue('{"ok":true}');
    ports.request = request;
    controller.select(mac);
    await tick();
    expect(controller.snapshot().phase).toBe('pending');
    await controller.start('new');
    expect(request.mock.calls.map(([, op]) => op)).toEqual(['heartbeat']);
    await controller.forget();
    expect(request.mock.calls.map(([, op]) => op)).toEqual(['heartbeat', 'disconnect']);
    expect(linked.savePending).toHaveBeenLastCalledWith(null);
    expect(save).not.toHaveBeenCalled();
    controller.select('qr');
    await tick();
    expect(controller.snapshot().session).toEqual(session);
  });

  it('never restores a QR session over a different selection when rediscovery saves late', async () => {
    const linked = links();
    const { controller, ports } = await setup({ linked });
    const request = jest
      .fn<RemotePorts['request']>()
      .mockRejectedValueOnce(new Error('moved'))
      .mockResolvedValue('{"ok":true}');
    let finish!: () => void;
    ports.request = request;
    ports.discover = async () => ({ host: '10.0.0.2', port: 4200 });
    ports.save = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    const pending = controller.heartbeat();
    await tick();
    controller.select(mac);
    finish();
    await pending;
    await controller.heartbeat();
    expect(controller.snapshot().session?.linked?.link).toBe(mac.link);
    expect(controller.snapshot().phase).toBe('ready');
  });
});
