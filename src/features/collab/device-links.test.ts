import { afterEach, expect, it, jest } from '@jest/globals';

import { makeInvitation, randomId } from './access';
import { DeviceLinks, makeDeviceInvitation, parseDeviceInvitation } from './device-links';
import { LinkedLibrary } from './linked-library';
import type { NearbyEvent, NearbyTransport } from './nearby';
import { separateChannels } from './nearby-scope';

jest.mock('./private-record', () => ({}));
jest.mock('./sharing', () => ({ sharing: {} }));

function endpoint() {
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
    links: new DeviceLinks(net, store),
    restart() {
      listeners.clear();
      net.send.mockClear();
      app.links = new DeviceLinks(net, store);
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
    devices: [{ id: tablet.id, name: 'Tablet', connected: true, allowBrowse: false }],
    error: null,
  };
  expect(phone.links.getSnapshot()).toEqual(snapshot);
  expect(tablet.links.getSnapshot().devices).toEqual([
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: false },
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
    expect(peer.store.load()).toEqual({ version: 1, devices: [] });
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
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: false },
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
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: false },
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
    { id: phone.id, name: 'Phone', connected: true, allowBrowse: false },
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
  expect(phone.store.load()).toEqual({ version: 1, devices: [] });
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
      expect(peer.store.load()).toEqual({ version: 1, devices: [] });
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
    expect(phone.store.load()).toEqual({ version: 1, devices: [] });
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

it('grants browsing only in the chosen direction and preserves it across a verified reconnect', async () => {
  const { phone, tablet, channel, connect, linked, deliver } = pair();
  const receive = jest.fn();
  phone.links.onLibraryMessage(receive);
  expect(() => phone.links.setBrowseAccess(tablet.id, true)).toThrow();
  expect(() => tablet.links.sendLibrary(phone.id, 'browse')).toThrow();
  connect();
  await linked;
  phone.links.setBrowseAccess(tablet.id, true);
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

const project = { id: randomId(), title: 'Interview', lastModified: 123456 };

function projects() {
  return {
    ownedPulses: jest.fn(() => [project]),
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
  for (const attempt of [() => target.browse(phone.id), () => target.pull(phone.id, project.id)]) {
    const result = expect(attempt()).rejects.toThrow('Allow browsing');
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
