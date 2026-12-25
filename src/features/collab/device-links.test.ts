import { afterEach, expect, it, jest } from '@jest/globals';

import { makeInvitation, randomId } from './access';
import { DeviceLinks, makeDeviceInvitation, parseDeviceInvitation } from './device-links';
import type { NearbyEvent, NearbyTransport } from './nearby';
import { separateChannels } from './nearby-scope';

jest.mock('./private-record', () => ({}));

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
  return { id, store, net, emit, links: new DeviceLinks(net, store) };
}

function pair() {
  const phone = endpoint();
  const tablet = endpoint();
  const code = makeDeviceInvitation();
  const { channel, secret } = parseDeviceInvitation(code);
  const deliver = (from: typeof phone, to: typeof phone) => {
    for (const [key, data] of from.net.send.mock.calls) to.emit(key, 'message', data);
    from.net.send.mockClear();
  };
  const connect = () => {
    phone.emit(channel, 'open');
    tablet.emit(channel, 'open');
    deliver(phone, tablet);
    deliver(tablet, phone);
    deliver(phone, tablet);
  };
  const linked = Promise.all([
    phone.links.link(code, 'Tablet', true),
    tablet.links.link(code, 'Phone', false),
  ]);
  return { phone, tablet, code, channel, secret, linked, connect, deliver };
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
  const snapshot = { devices: [{ id: tablet.id, name: 'Tablet', connected: true }], error: null };
  expect(phone.links.getSnapshot()).toEqual(snapshot);
  expect(tablet.links.getSnapshot().devices).toEqual([
    { id: phone.id, name: 'Phone', connected: true },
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
  expect(phone.store.save).toHaveBeenCalledTimes(2);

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

it('keeps the original link on duplicate pairing or mismatched identity and can unlink offline', async () => {
  const { phone, tablet, channel, linked, connect } = pair();
  connect();
  await linked;
  const original = phone.store.load();
  const second = makeDeviceInvitation();
  const duplicate = phone.links.link(second, 'Imposter', true);
  const other = parseDeviceInvitation(second).channel;
  phone.emit(other, 'open');
  phone.emit(other, 'message', 'device/1/' + tablet.id);
  await expect(duplicate).rejects.toThrow(/Already linked/);
  expect(phone.store.load()).toEqual(original);
  phone.emit(channel, 'close');
  phone.emit(channel, 'open');
  phone.emit(channel, 'message', 'device/1/' + randomId());
  expect(phone.links.getSnapshot().devices[0].connected).toBe(false);
  expect(phone.store.load()).toEqual(original);
  phone.links.unlink(tablet.id);
  expect(phone.store.load()).toEqual({ version: 1, devices: [] });
  expect(tablet.links.getSnapshot().devices).toHaveLength(1);
});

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

it('never publishes or reconnects an interrupted link, even if cancellation could not be saved', async () => {
  const { links, store, emit, net } = endpoint();
  const code = makeDeviceInvitation();
  const { channel } = parseDeviceInvitation(code);
  const pending = links.link(code, 'Tablet', false);
  emit(channel, 'open');
  emit(channel, 'message', 'device/1/' + randomId());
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

it('rejects project credentials, invalid messages, expired invitations and self-links', async () => {
  jest.useFakeTimers();
  const { links, emit, store, net, id } = endpoint();
  await expect(links.link(makeInvitation(Date.now()).code, 'Tablet', false)).rejects.toThrow();
  const old = makeDeviceInvitation();
  jest.advanceTimersByTime(120_001);
  await expect(links.link(old, 'Tablet', false)).rejects.toThrow();
  expect(net.start).not.toHaveBeenCalled();
  for (const message of ['ready', 'device/1/' + id, '{"type":"join"}']) {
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
    emit(channel, 'message', 'device/1/' + randomId());
    links.cancelLink(makeDeviceInvitation());
    expect(net.stop).not.toHaveBeenCalled();
    if (reason === 'cancel') links.cancelLink(code);
    else if (reason === 'background') links.setActive(false);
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
