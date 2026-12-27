import { afterEach, expect, it, jest } from '@jest/globals';

import { makeInvitation, randomId } from './access';
import type { DeviceAgreement } from './device-agreement';
import { DeviceLinks, makeDeviceInvitation, parseDeviceInvitation } from './device-links';
import { LinkedCapture } from './linked-capture';
import { type DisplayCommand, MacDisplayHost } from './mac-display';
import { LinkedLibrary } from './linked-library';
import type { NearbyEvent, NearbyTransport } from './nearby';
import { separateChannels } from './nearby-scope';

jest.mock('./private-record', () => ({}));
jest.mock('./sharing', () => ({ sharing: {} }));

function endpoint(agreement?: DeviceAgreement) {
  const id = randomId();
  let value: unknown = null;
  const store = {
    identity: () => id,
    load: jest.fn(() => value),
    save: jest.fn((next: unknown) => {
      value = next;
    }),
  };
  const listeners = new Set<(event: NearbyEvent) => void>();
  const net = {
    available: true,
    start: jest.fn<NearbyTransport['start']>(),
    stop: jest.fn<NearbyTransport['stop']>(),
    send: jest.fn<NearbyTransport['send']>(),
    subscribe: (handler: (event: NearbyEvent) => void) => {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
  };
  const emit = (channel: string, type: NearbyEvent['type'], data?: string) =>
    listeners.forEach((fn) => fn({ channel, type, data }));
  const app = {
    id,
    store,
    net,
    emit,
    links: new DeviceLinks(net, store, agreement),
    restart() {
      listeners.clear();
      net.send.mockClear();
      app.links = new DeviceLinks(net, store, agreement);
      app.links.start();
    },
  };
  return app;
}

function pair(phone = endpoint(), tablet = endpoint()) {
  const code = makeDeviceInvitation();
  const { channel, secret } = parseDeviceInvitation(code);
  const deliver = (from: typeof phone, to: typeof phone) => {
    for (const [key, data] of from.net.send.mock.calls) to.emit(key, 'message', data);
    from.net.send.mockClear();
  };
  const stage = () => {
    phone.emit(channel, 'open');
    tablet.emit(channel, 'open');
    const hello = tablet.net.send.mock.calls.shift()!;
    deliver(phone, tablet);
    phone.emit(hello[0], 'message', hello[1]);
  };
  const connect = () => {
    stage();
    deliver(phone, tablet);
    deliver(tablet, phone);
    deliver(phone, tablet);
  };
  const onPhone = phone.links.link(code, 'Tablet', true);
  const onTablet = tablet.links.link(code, 'Phone', false);
  const linked = Promise.all([onPhone, onTablet]);
  return {
    phone,
    tablet,
    code,
    channel,
    secret,
    linked,
    onPhone,
    onTablet,
    stage,
    connect,
    deliver,
  };
}

afterEach(() => {
  jest.useRealTimers();
});

it('saves separate authenticated links, reconnects after relaunch and removes both online peers', async () => {
  const { phone, tablet, channel, secret, linked, connect, deliver } = pair();
  expect(phone.net.start).toHaveBeenCalledWith(channel, secret, true);
  expect(tablet.net.start).toHaveBeenCalledWith(channel, secret, false);
  expect(phone.store.save).not.toHaveBeenCalled();
  connect();
  await linked;
  const snapshot = {
    devices: [{ id: tablet.id, name: 'Tablet', connected: true, allowBrowse: true }],
    error: null,
  };
  expect(phone.links.getSnapshot()).toEqual(snapshot);
  expect(tablet.links.getSnapshot().devices).toEqual([
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: true },
  ]);
  phone.emit(channel, 'close');
  expect(phone.links.getSnapshot().devices[0].connected).toBe(false);
  phone.links.setActive(false);
  tablet.links.setActive(false);
  phone.links = new DeviceLinks(phone.net, phone.store);
  phone.links.start();
  phone.links.start();
  tablet.links.setActive(true);
  expect(phone.net.start).toHaveBeenCalledTimes(2);
  expect(phone.net.start).toHaveBeenLastCalledWith(channel, secret, true);
  expect(phone.links.getSnapshot().devices[0].connected).toBe(false);
  connect();
  expect(phone.links.getSnapshot()).toEqual(snapshot);
  expect(phone.store.save).toHaveBeenCalledTimes(3);

  phone.store.save.mockImplementationOnce(() => {
    throw new Error('locked');
  });
  expect(() => phone.links.unlink(tablet.id)).toThrow('locked');
  expect(phone.links.getSnapshot()).toEqual(snapshot);
  expect(phone.net.send).not.toHaveBeenCalled();
  phone.links.unlink(tablet.id);
  deliver(phone, tablet);
  for (const peer of [phone, tablet]) {
    expect(peer.links.getSnapshot().devices).toEqual([]);
    expect(peer.store.load()).toEqual({
      version: 1,
      devices: [],
      blocked: [peer === phone ? tablet.id : phone.id],
    });
    expect(peer.net.stop).toHaveBeenLastCalledWith(channel);
  }
});

it('waits for a durable receipt from each peer, including when the second save fails', async () => {
  const { phone, tablet, linked, onPhone, onTablet, channel, stage, deliver } = pair();
  stage();
  expect(phone.net.send).toHaveBeenLastCalledWith(channel, 'ready');
  expect(tablet.net.send).toHaveBeenLastCalledWith(channel, 'ready');
  // The tablet commits first. The phone then fails to promote its staged key.
  deliver(phone, tablet);
  expect(tablet.net.send).toHaveBeenLastCalledWith(channel, 'committed');
  expect(tablet.links.getSnapshot().devices).toEqual([]);
  phone.store.save.mockImplementationOnce(() => {
    throw new Error('locked');
  });
  const failures = Promise.allSettled([onPhone, onTablet]);
  deliver(tablet, phone);
  expect(phone.net.send).toHaveBeenCalledWith(channel, 'unlink');
  expect(phone.net.send).not.toHaveBeenCalledWith(channel, 'committed');
  deliver(phone, tablet);
  await expect(linked).rejects.toThrow();
  expect((await failures).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  for (const side of [phone, tablet]) {
    expect(side.links.getSnapshot().devices).toEqual([]);
    expect(side.store.load()).toEqual({ version: 1, devices: [] });
  }
  const retry = pair(phone, tablet);
  retry.connect();
  await retry.linked;
});

it.each(['before ready', 'before committed', 'after one receipt'])(
  'replays an interrupted handshake %s without exposing an unfinished link',
  async (cut) => {
    jest.useFakeTimers();
    const { phone, tablet, channel, secret, stage, connect, deliver } = pair();
    stage();
    deliver(phone, tablet);
    // The phone has yet to receive ready. The tablet has already sent its commit.
    if (cut !== 'before ready') {
      const [key, data] = tablet.net.send.mock.calls.shift()!;
      phone.emit(key, 'message', data);
    }
    if (cut === 'after one receipt') deliver(phone, tablet);
    expect(phone.links.getSnapshot().devices).toEqual([]);
    expect(tablet.links.getSnapshot().devices).toHaveLength(cut === 'after one receipt' ? 1 : 0);

    // Stop both processes without invoking their cancellation handlers. In-flight
    // messages are lost. Only the durable records survive.
    jest.clearAllTimers();
    if (cut !== 'before ready') jest.advanceTimersByTime(120_001);
    phone.restart();
    tablet.restart();
    expect(phone.links.getSnapshot().devices).toEqual([]);
    expect(phone.net.start).toHaveBeenLastCalledWith(channel, secret, true);
    expect(tablet.net.start).toHaveBeenLastCalledWith(channel, secret, false);
    connect();
    for (const side of [phone, tablet]) {
      expect(side.links.getSnapshot().devices).toEqual([
        expect.objectContaining({ connected: true }),
      ]);
      expect(side.store.load()).toEqual({
        version: 1,
        devices: [expect.objectContaining({ channel, secret })],
      });
    }
    expect(jest.getTimerCount()).toBe(0);
  },
);

it('keeps the original key when the peer completed enrollment and rejects a fresh pairing', async () => {
  jest.useFakeTimers();
  const original = pair();
  const { phone, tablet, stage, deliver } = original;
  stage();
  deliver(phone, tablet);
  deliver(tablet, phone);
  // Phone received both receipts. Its last receipt to the tablet is lost.
  expect(phone.links.getSnapshot().devices).toHaveLength(1);
  expect(tablet.links.getSnapshot().devices).toEqual([]);
  jest.clearAllTimers();
  phone.restart();
  tablet.restart();
  const saved = tablet.store.load();
  const retry = pair(phone, tablet);
  retry.connect();
  await expect(retry.linked).rejects.toThrow();
  expect(tablet.store.load()).toEqual(saved);
  expect(tablet.net.stop).not.toHaveBeenCalledWith(original.channel);
  original.connect();
  expect(tablet.links.getSnapshot().devices).toEqual([
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: true },
  ]);
});

it('recovers if the key was committed but clearing the receipt marker failed', async () => {
  jest.useFakeTimers();
  const { phone, tablet, linked, stage, deliver, connect } = pair();
  stage();
  deliver(phone, tablet);
  deliver(tablet, phone);
  tablet.store.save.mockImplementationOnce(() => {
    throw new Error('locked');
  });
  deliver(phone, tablet);
  await expect(linked).rejects.toThrow();
  expect(tablet.links.getSnapshot().devices).toEqual([]);
  expect(tablet.net.send).not.toHaveBeenCalledWith(expect.any(String), 'unlink');
  jest.advanceTimersByTime(120_001);
  phone.restart();
  tablet.restart();
  connect();
  expect(tablet.links.getSnapshot().devices).toEqual([
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: true },
  ]);
});

it('permits a fresh confirmed pairing if the peer never committed and its abort was lost', async () => {
  jest.useFakeTimers();
  const { phone, tablet, linked, channel, stage, deliver } = pair();
  stage();
  deliver(phone, tablet);
  phone.store.save.mockImplementationOnce(() => {
    throw new Error('locked');
  });
  deliver(tablet, phone);
  phone.net.send.mockClear();
  tablet.emit(channel, 'close');
  jest.advanceTimersByTime(120_001);
  await expect(linked).rejects.toThrow();
  expect(tablet.links.getSnapshot().devices).toEqual([]);
  const retry = pair(phone, tablet);
  retry.connect();
  await retry.linked;
  expect(tablet.links.getSnapshot().devices).toEqual([
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: true },
  ]);
  expect(tablet.net.stop).toHaveBeenCalledWith(channel);
});

it('expires a recovered stage and refuses an out-of-order final receipt', async () => {
  jest.useFakeTimers();
  const { phone, tablet, stage, linked, channel } = pair();
  stage();
  phone.emit(channel, 'message', 'committed');
  await expect(linked).rejects.toThrow();
  expect(phone.links.getSnapshot().devices).toEqual([]);
  jest.clearAllTimers();
  tablet.restart();
  jest.advanceTimersByTime(120_001);
  expect(tablet.store.load()).toEqual({ version: 1, devices: [] });
  expect(tablet.net.stop).toHaveBeenCalledWith(channel);
});

it('keeps the original link on duplicate pairing or mismatched identity and can unlink offline', async () => {
  const { phone, tablet, channel, linked, connect } = pair();
  connect();
  await linked;
  const original = phone.store.load();
  const second = makeDeviceInvitation();
  const duplicate = phone.links.link(second, 'Imposter', true);
  const other = parseDeviceInvitation(second).channel;
  phone.emit(other, 'open');
  phone.emit(other, 'message', 'device/2/' + tablet.id);
  await expect(duplicate).rejects.toThrow(/Already linked/);
  expect(phone.store.load()).toEqual(original);
  phone.emit(channel, 'close');
  phone.emit(channel, 'open');
  phone.emit(channel, 'message', 'device/2/' + randomId());
  expect(phone.links.getSnapshot().devices[0].connected).toBe(false);
  expect(phone.store.load()).toEqual(original);
  phone.links.unlink(tablet.id);
  expect(phone.store.load()).toEqual({ version: 1, devices: [], blocked: [tablet.id] });
  expect(tablet.links.getSnapshot().devices).toHaveLength(1);
});

it.each(['identified', 'committed'])(
  'removes both saved links when unlinking during a verified reconnect (%s)',
  async (state) => {
    const { phone, tablet, channel, linked, connect, stage, deliver } = pair();
    connect();
    await linked;
    phone.emit(channel, 'close');
    tablet.emit(channel, 'close');
    stage();
    if (state === 'committed') deliver(tablet, phone);
    expect(phone.net.send).toHaveBeenLastCalledWith(
      channel,
      state === 'committed' ? 'committed' : 'ready',
    );

    phone.links.unlink(tablet.id);
    expect(phone.net.send).toHaveBeenLastCalledWith(channel, 'unlink');
    deliver(phone, tablet);
    for (const peer of [phone, tablet]) {
      expect(peer.links.getSnapshot().devices).toEqual([]);
      expect(peer.store.load()).toEqual({
        version: 1,
        devices: [],
        blocked: [peer === phone ? tablet.id : phone.id],
      });
      expect(peer.net.stop).toHaveBeenCalledWith(channel);
    }
  },
);

it.each(['waiting', 'open'])(
  'keeps unlink local until the reconnecting peer is verified (%s)',
  async (state) => {
    const { phone, tablet, channel, linked, connect } = pair();
    connect();
    await linked;
    phone.emit(channel, 'close');
    if (state === 'open') phone.emit(channel, 'open');
    phone.links.unlink(tablet.id);
    expect(phone.net.send).not.toHaveBeenCalledWith(channel, 'unlink');
    expect(phone.store.load()).toEqual({ version: 1, devices: [], blocked: [tablet.id] });
  },
);

it('cannot unlink a saved peer before confirming its identity on reconnect', async () => {
  const { phone, channel, linked, connect } = pair();
  connect();
  await linked;
  const saved = phone.store.load();
  phone.emit(channel, 'close');
  phone.emit(channel, 'open');
  phone.emit(channel, 'message', 'unlink');
  expect(phone.store.load()).toEqual(saved);
  expect(phone.links.getSnapshot().devices[0].connected).toBe(false);
});

it('retries a failed cancellation write so a cancelled stage cannot reconnect', async () => {
  const { links, store, emit, net } = endpoint();
  const code = makeDeviceInvitation();
  const { channel } = parseDeviceInvitation(code);
  const pending = links.link(code, 'Tablet', false);
  emit(channel, 'open');
  emit(channel, 'message', 'device/2/' + randomId());
  emit(channel, 'close');
  expect(links.getSnapshot().devices).toEqual([]);
  store.save.mockImplementationOnce(() => {
    throw new Error('locked');
  });
  links.cancelLink(code);
  await expect(pending).rejects.toThrow();
  const fresh = new DeviceLinks(net, store);
  fresh.start();
  expect(fresh.getSnapshot()).toEqual({ devices: [], error: null });
  expect(net.start).toHaveBeenCalledTimes(1);
  expect(store.load()).toEqual({ version: 1, devices: [] });
});

it('keeps a cancelled stage offline until storage accepts its removal', async () => {
  const { links, store, emit, net } = endpoint();
  const code = makeDeviceInvitation();
  const { channel } = parseDeviceInvitation(code);
  const pending = links.link(code, 'Tablet', false);
  const peer = 'device/2/' + randomId();
  emit(channel, 'open');
  emit(channel, 'message', peer);
  emit(channel, 'close');
  const locked = () => {
    throw new Error('locked');
  };
  store.save
    .mockImplementationOnce(locked)
    .mockImplementationOnce(locked)
    .mockImplementationOnce(locked);
  links.cancelLink(code);
  await expect(pending).rejects.toThrow();
  expect(links.getSnapshot().error).toBeTruthy();
  links.start();
  expect(links.getSnapshot().error).toBeTruthy();
  expect(net.start).toHaveBeenCalledTimes(1);
  emit(channel, 'open');
  for (const data of [peer, 'ready', 'committed']) emit(channel, 'message', data);
  expect(links.getSnapshot().devices).toEqual([]);

  links.setActive(false);
  links.setActive(true);
  expect(links.getSnapshot()).toEqual({ devices: [], error: null });
  expect(store.load()).toEqual({ version: 1, devices: [] });
  new DeviceLinks(net, store).start();
  expect(net.start).toHaveBeenCalledTimes(1);
});

it('keeps a pending handshake through transient inactivity and stops only in background', async () => {
  const { phone, tablet, stage, deliver, linked } = pair();
  stage();
  phone.links.onAppStateChange('inactive');
  phone.links.onAppStateChange('active');
  deliver(phone, tablet);
  deliver(tablet, phone);
  deliver(phone, tablet);
  await linked;
  expect(phone.net.stop).not.toHaveBeenCalled();
  expect(phone.net.start).toHaveBeenCalledTimes(1);
  phone.links.onAppStateChange('background');
  phone.links.onAppStateChange('inactive');
  expect(phone.net.stop).toHaveBeenCalledTimes(1);
  expect(phone.net.start).toHaveBeenCalledTimes(1);
  phone.links.onAppStateChange('active');
  expect(phone.net.start).toHaveBeenCalledTimes(2);
});

it('rejects project credentials, invalid messages, expired invitations and self-links', async () => {
  jest.useFakeTimers();
  const { links, emit, store, net, id } = endpoint();
  await expect(links.link(makeInvitation(Date.now()).code, 'Tablet', false)).rejects.toThrow();
  const old = makeDeviceInvitation();
  jest.advanceTimersByTime(120_001);
  await expect(links.link(old, 'Tablet', false)).rejects.toThrow();
  expect(net.start).not.toHaveBeenCalled();
  for (const message of ['ready', 'device/2/' + id, 'device/1/' + randomId(), '{"type":"join"}']) {
    const code = makeDeviceInvitation();
    const { channel } = parseDeviceInvitation(code);
    const pending = links.link(code, 'Tablet', true);
    emit(channel, 'open');
    emit(channel, 'message', message);
    await expect(pending).rejects.toThrow();
  }
  expect(store.save).not.toHaveBeenCalled();
});

it('rolls back unacknowledged links on cancel, background or timeout and ignores later messages', async () => {
  jest.useFakeTimers();
  for (const reason of ['cancel', 'background', 'timeout']) {
    const { links, emit, store, net } = endpoint();
    const code = makeDeviceInvitation();
    const { channel } = parseDeviceInvitation(code);
    const pending = links.link(code, 'Tablet', true);
    emit(channel, 'open');
    emit(channel, 'message', 'device/2/' + randomId());
    links.cancelLink(makeDeviceInvitation());
    expect(net.stop).not.toHaveBeenCalled();
    if (reason === 'cancel') links.cancelLink(code);
    else if (reason === 'background') links.onAppStateChange('background');
    else jest.advanceTimersByTime(120_001);
    await expect(pending).rejects.toThrow();
    emit(channel, 'message', 'ready');
    expect(links.getSnapshot().devices).toEqual([]);
    expect(store.load()).toEqual({ version: 1, devices: [] });
    expect(net.stop).toHaveBeenCalledWith(channel);
  }
});

it('never overwrites an unreadable list or reports success when the other device cannot save', async () => {
  const { store, links, net } = endpoint();
  store.load.mockReturnValue({ version: 2 });
  await expect(links.link(makeDeviceInvitation(), 'Tablet', true)).rejects.toThrow();
  expect(links.getSnapshot().error).toBeTruthy();
  expect(net.start).not.toHaveBeenCalled();
  expect(store.save).not.toHaveBeenCalled();
  const { phone, tablet, connect, linked } = pair();
  tablet.store.save.mockImplementation(() => {
    throw new Error('locked');
  });
  connect();
  await expect(linked).rejects.toThrow();
  expect(tablet.net.stop).toHaveBeenCalled();
  expect(phone.links.getSnapshot().devices).toEqual([]);
  expect(tablet.links.getSnapshot().error).toBeTruthy();
});

it('reserves native channels independently of project invitations and filters events in both directions', () => {
  const { net, emit } = endpoint();
  const { nearby, deviceNearby } = separateChannels(net);
  const project = jest.fn(),
    device = jest.fn();
  nearby.subscribe(project);
  deviceNearby.subscribe(device);
  deviceNearby.start('one', 'a', true);
  nearby.start('two', 'b', false);
  expect(() => nearby.start('one', 'a', true)).toThrow();
  expect(() => deviceNearby.start('two', 'b', false)).toThrow();
  nearby.stop('one');
  deviceNearby.send('two', 'ready');
  expect(net.stop).not.toHaveBeenCalled();
  expect(net.send).not.toHaveBeenCalled();
  emit('one', 'open');
  emit('two', 'open');
  expect(project.mock.calls).toEqual([[{ channel: 'two', type: 'open' }]]);
  expect(device.mock.calls).toEqual([[{ channel: 'one', type: 'open' }]]);
  expect(deviceNearby.sendMedia).toBeUndefined();
  deviceNearby.stop('one');
  nearby.start('one', 'c', false);
  expect(net.start).toHaveBeenCalledTimes(3);
});

it('starts with mutual browsing and preserves a one-way stop across a verified reconnect', async () => {
  const { phone, tablet, channel, connect, linked, deliver } = pair();
  const receive = jest.fn();
  phone.links.onLibraryMessage(receive);
  expect(() => phone.links.setBrowseAccess(tablet.id, true)).toThrow();
  expect(() => tablet.links.sendLibrary(phone.id, 'browse')).toThrow();
  connect();
  await linked;
  expect(phone.links.getSnapshot().devices[0].allowBrowse).toBe(true);
  expect(tablet.links.getSnapshot().devices[0].allowBrowse).toBe(true);
  tablet.links.setBrowseAccess(phone.id, false);
  expect(tablet.links.getSnapshot().devices[0].allowBrowse).toBe(false);
  phone.restart();
  phone.links.onLibraryMessage(receive);
  tablet.emit(channel, 'close');
  expect(() => phone.links.sendLibrary(tablet.id, 'private')).toThrow();
  connect();
  expect(phone.links.getSnapshot().devices[0].allowBrowse).toBe(true);
  tablet.links.sendLibrary(phone.id, 'browse');
  deliver(tablet, phone);
  expect(receive).toHaveBeenCalledWith(tablet.id, 'browse');
  phone.store.save.mockImplementationOnce(() => {
    throw new Error('locked');
  });
  expect(() => phone.links.setBrowseAccess(tablet.id, false)).toThrow();
  expect(phone.links.getSnapshot().devices[0].allowBrowse).toBe(true);
  phone.links.setBrowseAccess(tablet.id, false);
  phone.restart();
  expect(phone.links.getSnapshot().devices[0].allowBrowse).toBe(false);
});

it('rejects library messages before the peer confirms its durable link', async () => {
  const { phone, tablet, channel, stage, linked } = pair();
  const receive = jest.fn();
  phone.links.onLibraryMessage(receive);
  stage();
  phone.emit(channel, 'message', 'library/1/{}');
  await expect(linked).rejects.toThrow();
  tablet.links.setActive(false);
  expect(receive).not.toHaveBeenCalled();
});

const project = {
  id: randomId(),
  title: 'Interview',
  lastModified: 123456,
  segmentCount: 2,
  durationMs: 10000,
  hasThumbnail: true,
};

function projects() {
  return {
    ownedPulses: jest.fn(() => [project]),
    ownedThumbnail: jest.fn((_project: string) => '/9j/AA=='),
    offerLinked: jest.fn(
      async (_project: string, _valid: () => boolean) => makeInvitation(Date.now()).code,
    ),
    existingLinked: jest.fn(() => false),
    joinLinked: jest.fn(async (_code: string, _project: string, _owner: string) => {}),
    cancelInvitation: jest.fn<() => void>(),
    cancelJoin: jest.fn<() => void>(),
  };
}

async function libraries() {
  jest.useFakeTimers();
  const session = pair();
  const { phone, tablet, connect, linked, deliver } = session;
  const owner = projects();
  const guest = projects();
  const source = new LinkedLibrary(phone.links, owner);
  const target = new LinkedLibrary(tablet.links, guest);
  source.start();
  target.start();
  connect();
  await linked;
  const toPhone = () => deliver(tablet, phone);
  const toTablet = () => deliver(phone, tablet);
  return { ...session, owner, guest, source, target, toPhone, toTablet };
}

it('sends no titles, keys or project existence hints to an unapproved link even on a direct pull', async () => {
  const { phone, tablet, target, owner, toPhone, toTablet } = await libraries();
  phone.links.setBrowseAccess(tablet.id, false);
  for (const attempt of [() => target.browse(phone.id), () => target.pull(phone.id, project.id)]) {
    const result = expect(attempt()).rejects.toThrow('enable browsing');
    toPhone();
    const response = phone.net.send.mock.calls[0][1];
    expect(JSON.parse(response.slice('library/1/'.length))).toEqual({
      type: 'denied',
      request: expect.any(String),
    });
    toTablet();
    await result;
  }
  expect(owner.ownedPulses).not.toHaveBeenCalled();
  expect(owner.offerLinked).not.toHaveBeenCalled();
  phone.links.setBrowseAccess(tablet.id, true);
  toTablet();
  const pending = target.browse(phone.id);
  toPhone();
  toTablet();
  await expect(pending).resolves.toEqual([project]);
});

it('binds the catalog and pull to the granted peer, not an identity in the request', async () => {
  const { phone, tablet, target, owner, guest, toPhone, toTablet } = await libraries();
  const other = endpoint();
  const second = pair(phone, other);
  second.connect();
  await second.linked;
  phone.links.setBrowseAccess(other.id, false);
  phone.links.setBrowseAccess(tablet.id, true);
  other.links.sendLibrary(
    phone.id,
    JSON.stringify({ type: 'list', request: randomId(), id: tablet.id }),
  );
  second.deliver(other, phone);
  expect(owner.ownedPulses).not.toHaveBeenCalled();
  other.links.sendLibrary(phone.id, JSON.stringify({ type: 'list', request: randomId() }));
  second.deliver(other, phone);
  expect(phone.net.send.mock.calls).toEqual([
    [second.channel, expect.stringContaining('"denied"')],
  ]);
  phone.net.send.mockClear();
  const items = Array.from({ length: 201 }, () => ({ ...project, id: randomId() }));
  owner.ownedPulses.mockReturnValueOnce(items);
  const listed = target.browse(phone.id);
  toPhone();
  expect(phone.net.send).toHaveBeenCalledTimes(3);
  toTablet();
  await expect(listed).resolves.toEqual(items);
  const joined = target.pull(phone.id, items[0].id);
  toPhone();
  await Promise.resolve();
  toTablet();
  await expect(joined).resolves.toBe(items[0].id);
  expect(guest.joinLinked).toHaveBeenCalledWith(expect.any(String), items[0].id, phone.id);
  guest.existingLinked.mockReturnValue(true);
  await expect(target.pull(phone.id, items[0].id)).resolves.toBe(items[0].id);
  expect(guest.joinLinked).toHaveBeenCalledTimes(1);
  expect(tablet.net.send).not.toHaveBeenCalled();
});

it.each(['revoke', 'unlink', 'disconnect', 'cancel', 'timeout'] as const)(
  'withdraws a pending linked handoff on %s, including credentials returned after cancellation',
  async (reason) => {
    const { phone, tablet, channel, owner, target, toPhone, toTablet, guest } = await libraries();
    phone.links.setBrowseAccess(tablet.id, true);
    let finish!: (code: string) => void;
    owner.offerLinked.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const invalidated = jest.fn();
    target.subscribe(invalidated);
    const attempt = expect(target.pull(phone.id, project.id)).rejects.toThrow();
    toPhone();
    const valid = owner.offerLinked.mock.calls[0][1];
    expect(valid()).toBe(true);
    if (reason === 'revoke') phone.links.setBrowseAccess(tablet.id, false);
    if (reason === 'unlink') phone.links.unlink(tablet.id);
    if (reason === 'disconnect') {
      phone.emit(channel, 'close');
      tablet.emit(channel, 'close');
    }
    if (reason === 'cancel') {
      target.cancel(phone.id);
      toPhone();
    }
    if (reason === 'timeout') jest.advanceTimersByTime(60_001);
    toTablet();
    await attempt;
    expect(valid()).toBe(false);
    const code = makeInvitation(Date.now()).code;
    finish(code);
    await Promise.resolve();
    expect(owner.cancelInvitation).toHaveBeenCalledWith(project.id, code);
    expect(guest.joinLinked).not.toHaveBeenCalled();
    expect(phone.net.send).not.toHaveBeenCalled();
    if (reason === 'revoke') expect(invalidated).toHaveBeenCalledWith(phone.id);
  },
);

it('cancels only the specific pending join when permission is revoked after sending the code', async () => {
  const { phone, tablet, owner, target, toPhone, toTablet, guest } = await libraries();
  phone.links.setBrowseAccess(tablet.id, true);
  guest.joinLinked.mockImplementationOnce(() => new Promise<void>(() => {}));
  const token = makeInvitation(Date.now());
  owner.offerLinked.mockResolvedValueOnce(token.code);
  const attempt = expect(target.pull(phone.id, project.id)).rejects.toThrow();
  toPhone();
  await Promise.resolve();
  toTablet();
  expect(guest.joinLinked).toHaveBeenCalled();
  phone.links.setBrowseAccess(tablet.id, false);
  toTablet();
  await attempt;
  expect(guest.cancelJoin).toHaveBeenCalledWith(token.channel);
  expect(owner.cancelInvitation).toHaveBeenCalledWith(project.id, token.code);
});

it('ignores stale and unsolicited handoffs and bounds waiting on old clients', async () => {
  const { phone, tablet, target, guest, toTablet } = await libraries();
  const waiting = expect(target.browse(phone.id)).rejects.toThrow('update both');
  const request = JSON.parse(tablet.net.send.mock.calls[0][1].slice('library/1/'.length)).request;
  const token = makeInvitation(Date.now());
  for (const data of [
    JSON.stringify({ type: 'join', request: randomId(), code: token.code }),
    JSON.stringify({
      type: 'page',
      request,
      items: [{ ...project, lastModified: Number.MAX_SAFE_INTEGER }],
      more: false,
    }),
    'not-json',
  ])
    phone.links.sendLibrary(tablet.id, data);
  toTablet();
  jest.advanceTimersByTime(12_001);
  await waiting;
  expect(guest.joinLinked).not.toHaveBeenCalled();
});

it('checks a handoff deadline even before its cleanup timer can run', async () => {
  const { phone, tablet, target, owner, toPhone } = await libraries();
  phone.links.setBrowseAccess(tablet.id, true);
  const attempt = expect(target.pull(phone.id, project.id)).rejects.toThrow();
  toPhone();
  const valid = owner.offerLinked.mock.calls[0][1];
  expect(valid()).toBe(true);
  jest.setSystemTime(Date.now() + 60_001);
  expect(valid()).toBe(false);
  target.cancel(phone.id);
  await attempt;
});

it('does not cancel another join when the library cannot start its own', async () => {
  const { phone, tablet, target, guest, toPhone, toTablet } = await libraries();
  phone.links.setBrowseAccess(tablet.id, true);
  guest.joinLinked.mockImplementationOnce(() => {
    throw new Error('Busy');
  });
  const attempt = expect(target.pull(phone.id, project.id)).rejects.toThrow();
  toPhone();
  await Promise.resolve();
  toTablet();
  await attempt;
  expect(guest.cancelJoin).not.toHaveBeenCalled();
});

it('fetches visible covers independently and cancels stale or unauthorized requests', async () => {
  const { phone, tablet, target, owner, toPhone, toTablet } = await libraries();
  const first = target.thumbnail(phone.id, project.id);
  const second = target.thumbnail(phone.id, randomId());
  owner.ownedThumbnail.mockReturnValueOnce('/9j/AA==').mockReturnValueOnce('/9j/QQ==');
  toPhone();
  phone.net.send.mock.calls.reverse();
  toTablet();
  await expect(first).resolves.toBe('data:image/jpeg;base64,/9j/AA==');
  await expect(second).resolves.toBe('data:image/jpeg;base64,/9j/QQ==');
  const late = target.thumbnail(phone.id, project.id);
  toPhone();
  target.cancel(phone.id);
  toTablet();
  await expect(late).resolves.toBeUndefined();
  phone.links.setBrowseAccess(tablet.id, false);
  toTablet();
  owner.ownedThumbnail.mockClear();
  const denied = target.thumbnail(phone.id, project.id);
  toPhone();
  toTablet();
  await expect(denied).resolves.toBeUndefined();
  expect(owner.ownedThumbnail).not.toHaveBeenCalled();
  const lost = target.thumbnail(phone.id, project.id);
  tablet.links.setActive(false);
  await expect(lost).resolves.toBeUndefined();
});

it('keeps older links unchanged until one setup action and never enables an explicit opt-out', () => {
  const phone = endpoint();
  const peers = [undefined, false, true].map((allowBrowse, i) => ({
    id: randomId(),
    name: 'Tablet ' + i,
    channel: randomId(),
    secret: randomId() + randomId(),
    listen: true,
    allowBrowse,
  }));
  phone.store.save({ version: 1, devices: peers });
  phone.links.start();
  const grants = () => phone.links.getSnapshot().devices.map((d) => d.allowBrowse);
  expect(grants()).toEqual([false, false, true]);
  expect(phone.links.getSnapshot().needsSetup).toBe(true);
  phone.links.setBrowseAccess(peers[2].id, true);
  expect(phone.store.load()).toMatchObject({ devices: peers });
  phone.store.save.mockImplementationOnce(() => {
    throw new Error('locked');
  });
  phone.links.enableExisting();
  expect(grants()).toEqual([false, false, true]);
  expect(phone.links.getSnapshot().error).toBeTruthy();
  phone.links.start();
  phone.links.enableExisting();
  phone.restart();
  expect(grants()).toEqual([true, false, true]);
  expect(phone.links.getSnapshot().needsSetup).toBeFalsy();
});

// The native tests cover key agreement. This fixture assigns independent opaque credentials
// to each pair and drives the real device protocol over authenticated in-memory connections.
function circleFixture() {
  jest.useFakeTimers();
  const keys = new Map<string, string>();
  const pairs = new Map<string, { channel: string; secret: string }>();
  const agreement: DeviceAgreement = {
    publicKey(secret) {
      if (!keys.has(secret)) keys.set(secret, randomId() + randomId());
      return keys.get(secret)!;
    },
    pair(secret, local, remoteKey, remote) {
      const ids = [local + this.publicKey(secret), remote + remoteKey].sort().join('/');
      if (!pairs.has(ids)) pairs.set(ids, { channel: randomId(), secret: randomId() + randomId() });
      return pairs.get(ids)!;
    },
  };
  const a = endpoint(agreement),
    b = endpoint(agreement),
    c = endpoint(agreement);
  const peers = [a, b, c];
  type Endpoint = typeof a;
  const traffic: string[] = [];
  const flush = () => {
    for (let pass = 0; pass < 20; pass++) {
      let more = false;
      for (const from of peers) {
        const sent = from.net.send.mock.calls.splice(0);
        for (const [channel, data] of sent) {
          traffic.push(data);
          more = true;
          const to = peers.find(
            (p) => p !== from && p.net.start.mock.calls.some(([ch]) => ch === channel),
          );
          to?.emit(channel, 'message', data);
        }
      }
      if (!more) return;
    }
    throw new Error('Introduction traffic did not settle');
  };
  const open = (left: Endpoint, right: Endpoint, channel: string) => {
    left.emit(channel, 'open');
    right.emit(channel, 'open');
    flush();
  };
  const confirm = async (left: Endpoint, right: Endpoint) => {
    const code = makeDeviceInvitation();
    const pair = parseDeviceInvitation(code);
    const ready = Promise.all([
      left.links.link(code, 'New device', true),
      right.links.link(code, 'Original', false),
    ]);
    open(left, right, pair.channel);
    await expect(ready).resolves.toEqual([right.id, left.id]);
    return pair;
  };
  return { a, b, c, traffic, open, confirm, flush, keys, pairs };
}

it('introduces peers using public contacts and makes an independent pair that survives the sponsor going offline', async () => {
  const { a, b, c, traffic, open, confirm, keys, pairs, flush } = circleFixture();
  const ab = await confirm(a, b);
  const ac = await confirm(a, c);
  expect(pairs.size).toBe(1);
  const [bc] = pairs.values();
  for (const secret of [...keys.keys(), ab.secret, ac.secret, bc.secret])
    expect(traffic.join('')).not.toContain(secret);
  expect(new Set([ab.channel, ac.channel, bc.channel]).size).toBe(3);
  expect(b.net.start).toHaveBeenCalledWith(bc.channel, bc.secret, b.id < c.id);
  expect(c.net.start).toHaveBeenCalledWith(bc.channel, bc.secret, c.id < b.id);
  expect(b.links.getSnapshot().devices).toHaveLength(1);
  expect(() => b.links.sendLibrary(c.id, 'early')).toThrow();
  a.links.setActive(false);
  open(b, c, bc.channel);
  expect(b.links.getSnapshot().devices).toContainEqual(
    expect.objectContaining({ id: c.id, allowBrowse: true, connected: true }),
  );
  const receive = jest.fn();
  c.links.onLibraryMessage(receive);
  b.links.sendLibrary(c.id, 'direct');
  flush();
  expect(receive).toHaveBeenCalledWith(b.id, 'direct');
  b.links.setBrowseAccess(c.id, false);
  flush();
  b.restart();
  open(b, c, bc.channel);
  expect(b.links.getSnapshot().devices.find((d) => d.id === c.id)?.allowBrowse).toBe(false);
  b.links.unlink(c.id);
  flush();
  b.restart();
  c.restart();
  a.links.setActive(true);
  open(a, b, ab.channel);
  open(a, c, ac.channel);
  expect(b.links.getSnapshot().devices.map((d) => d.id)).toEqual([a.id]);
  expect(c.links.getSnapshot().devices.map((d) => d.id)).toEqual([a.id]);
  expect(b.net.start.mock.calls.filter(([channel]) => channel === bc.channel)).toHaveLength(2);
  await confirm(b, c);
  expect(b.links.getSnapshot().devices.find((d) => d.id === c.id)?.allowBrowse).toBe(true);
});

it('reconciles a missed introduction on reconnect and retires provisional links when the sponsor is removed', async () => {
  const { a, b, c, confirm, open, pairs } = circleFixture();
  const ab = await confirm(a, b);
  b.links.setActive(false);
  a.emit(ab.channel, 'close');
  await confirm(a, c);
  const [bc] = pairs.values();
  expect(c.net.start).toHaveBeenCalledWith(bc.channel, bc.secret, expect.any(Boolean));
  expect(b.net.start).toHaveBeenCalledTimes(1);
  b.links.setActive(true);
  open(a, b, ab.channel);
  expect(b.net.start).toHaveBeenCalledWith(bc.channel, bc.secret, expect.any(Boolean));
  b.links.unlink(a.id);
  expect(b.net.stop).toHaveBeenCalledWith(bc.channel);
  open(b, c, bc.channel);
  expect(b.links.getSnapshot().devices).toEqual([]);
});

it('does not introduce a device with browsing stopped or accept forged referrals from it', async () => {
  const { a, b, c, confirm, pairs, flush, keys } = circleFixture();
  const ab = await confirm(a, b);
  a.links.setBrowseAccess(b.id, false);
  flush();
  await confirm(a, c);
  expect(pairs.size).toBe(0);
  a.emit(
    ab.channel,
    'message',
    'library/1/circle/1/' +
      JSON.stringify({
        introduce: { id: randomId(), name: 'Visitor', publicKey: [...keys.values()][0] },
      }),
  );
  expect(pairs.size).toBe(0);
  expect(a.net.start).toHaveBeenCalledTimes(2);
});

it('discards uncommitted introductions before resuming after their deadline', async () => {
  const { a, b, c, confirm, pairs } = circleFixture();
  await confirm(a, b);
  await confirm(a, c);
  const [bc] = pairs.values();
  b.links.setActive(false);
  jest.setSystemTime(Date.now() + 25 * 60 * 60_000);
  b.net.start.mockClear();
  b.links.setActive(true);
  expect(b.net.start).not.toHaveBeenCalledWith(bc.channel, bc.secret, expect.any(Boolean));
  expect(JSON.stringify(b.store.load())).not.toContain(bc.secret);
});

it('retains an introduced link across a lost final receipt and removal of the original device', async () => {
  const { a, b, c, confirm, pairs, open } = circleFixture();
  await confirm(a, b);
  await confirm(a, c);
  const [bc] = pairs.values();
  b.emit(bc.channel, 'open');
  c.emit(bc.channel, 'open');
  function next(from: typeof b, to: typeof c) {
    const [channel, frame] = from.net.send.mock.calls.shift()!;
    expect(channel).toBe(bc.channel);
    to.emit(channel, 'message', frame);
  }
  next(b, c);
  next(c, b);
  next(b, c);
  next(c, b);
  next(b, c);
  expect(c.links.getSnapshot().devices).toHaveLength(2);
  expect(b.links.getSnapshot().devices).toHaveLength(1);
  b.links.unlink(a.id);
  b.restart();
  c.restart();
  open(b, c, bc.channel);
  expect(b.links.getSnapshot().devices).toContainEqual(
    expect.objectContaining({ id: c.id, connected: true }),
  );
});

function capturePair() {
  const p = pair();
  const commands: DisplayCommand[] = [];
  const mac = new MacDisplayHost(p.tablet.links, (command) => commands.push(command));
  const phone = new LinkedCapture(p.phone.links);
  const stop = phone.start();
  p.connect();
  p.deliver(p.tablet, p.phone);
  const open = () => {
    const promise = phone.request(p.tablet.id);
    p.deliver(p.phone, p.tablet);
    const command = commands.at(-1);
    if (command?.op !== 'open') throw new Error('Missing request');
    expect(command.link).toBe(p.channel);
    return { promise, command };
  };
  return { ...p, client: phone, mac, commands, open, stop };
}

const grant = { host: '192.168.40.77', port: 8831, pin: 'a'.repeat(64), token: 'b'.repeat(64) };

it('advertises only a confirmed Mac and requests recording only when the user opens it', async () => {
  const p = capturePair();
  await p.linked;
  expect(p.client.getSnapshot()).toEqual([
    { id: p.tablet.id, link: p.channel, name: 'Tablet', connected: true, enabled: true },
  ]);
  expect(p.commands).toEqual([]);
  const { promise, command } = p.open();
  p.mac.reply({ ...command, link: randomId(), grant });
  p.mac.reply({ ...command, request: randomId(), grant });
  expect(p.tablet.net.send).not.toHaveBeenCalled();
  p.mac.reply({ ...command, grant });
  p.deliver(p.tablet, p.phone);
  await expect(promise).resolves.toEqual(grant);
  expect(JSON.stringify(p.client.getSnapshot())).not.toContain(grant.token);
  p.tablet.links.setBrowseAccess(p.phone.id, false);
  expect(p.commands).toHaveLength(1);
  p.tablet.links.unlink(p.phone.id);
  p.deliver(p.tablet, p.phone);
  expect(p.commands.at(-1)).toEqual({ op: 'forget', link: p.channel });
  expect(p.client.getSnapshot()).toEqual([]);
  await expect(p.client.request(p.tablet.id)).rejects.toThrow();
  p.stop();
  p.mac.stop();
});

it('withdraws in-flight grants on pause and disconnect and filters invalid endpoints', async () => {
  const p = capturePair();
  await p.linked;
  const first = p.open();
  p.tablet.links.setRemoteAccess(p.phone.id, false);
  expect(p.commands.at(-1)).toEqual({ op: 'close', link: p.channel });
  p.deliver(p.tablet, p.phone);
  await expect(first.promise).rejects.toThrow(/Remote recording/);
  p.mac.reply({ ...first.command, grant });
  expect(p.tablet.net.send).not.toHaveBeenCalled();
  await expect(p.client.request(p.tablet.id)).rejects.toThrow(/Remote recording/);
  p.tablet.links.setRemoteAccess(p.phone.id, true);
  p.deliver(p.tablet, p.phone);
  const next = p.open();
  p.mac.reply({ ...next.command, grant: { ...grant, host: '203.0.113.4' } });
  p.deliver(p.tablet, p.phone);
  await expect(next.promise).rejects.toThrow();
  const last = p.open();
  p.phone.emit(p.channel, 'close');
  p.tablet.emit(p.channel, 'close');
  await expect(last.promise).rejects.toThrow();
  expect(p.commands.at(-1)).toEqual({ op: 'close', link: p.channel });
  expect(p.client.getSnapshot()[0].connected).toBe(false);
  p.mac.reply({ ...last.command, grant });
  expect(p.tablet.net.send).not.toHaveBeenCalled();
  p.stop();
  p.mac.stop();
});
