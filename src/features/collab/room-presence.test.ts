import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';

import { addMember, grantsFor, key, owned, randomId, type Access, type Member } from './access';
import { parseMessage, wire, type Message } from './protocol';
import { RoomPresence } from './room-presence';

const owner = { id: randomId(), name: 'Owner' };
const project = randomId();
const mac: Member = { ...key(), name: 'Mac', role: 'host' };
const a: Member = { ...key(), name: 'Lee', role: 'editor' };
const b: Member = { ...key(), name: 'Lee', role: 'editor' };
const access = addMember(addMember(addMember(owned(project, owner), mac), a), b);
const guest = (self: Member): Access => ({
  ...owned(project, owner),
  self,
  hosting: self.role === 'host',
  grants: grantsFor(access, self.channel, Date.now()),
});
type Frame = Extract<Message, { type: 'presence' }>;
const now = () => Date.now();

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

function parallelRoutes() {
  const reader = guest(b);
  const phone = b.channel;
  const linked = reader.grants.find((grant) => grant.host === mac.channel)!.channel;
  const receiver = new RoomPresence(() => {}, now);
  receiver.open({ channel: phone, name: owner.name, role: 'owner' }, reader);
  receiver.open({ channel: linked, name: mac.name, role: 'host' }, reader);
  const origin = { id: randomId(), name: a.name };
  const send = (channel: string, seq: number, sourceMs: number | null) =>
    receiver.receive(channel, {
      type: 'presence',
      origin,
      seq,
      focus: sourceMs === null ? null : { activity: 'scrubbing', sourceMs },
    });
  return { receiver, phone, linked, send };
}

it('keeps an explicit departure ahead of delayed focus on every route until a newer sample', () => {
  const { receiver, phone, linked, send } = parallelRoutes();
  send(phone, 10, 900);
  send(phone, 20, null);
  const left = receiver.getSnapshot();
  expect(left.peers).toHaveLength(0);
  send(linked, 10, 900);
  send(linked, 20, 950);
  send(phone, 19, 1100);
  expect(receiver.getSnapshot()).toBe(left);
  send(linked, 21, 1400);
  send(phone, 20, null);
  expect(receiver.getSnapshot().peers.map((p) => p.focus.sourceMs)).toEqual([1400]);
  expect(receiver.getSnapshot().events.map((e) => e.action)).toEqual(['joined', 'left', 'joined']);
});

it('clears copies on slower routes immediately without withdrawing a newer return', () => {
  const { receiver, phone, linked, send } = parallelRoutes();
  send(linked, 9, 500);
  send(phone, 10, 750);
  send(phone, 20, null);
  expect(receiver.getSnapshot().peers).toHaveLength(0);
  send(linked, 21, 1200);
  send(phone, 23, 1450);
  send(linked, 22, null);
  expect(receiver.getSnapshot().peers.map((p) => p.focus.sourceMs)).toEqual([1450]);
  receiver.close(phone);
  expect(receiver.getSnapshot().peers).toHaveLength(0);
});

it('keeps one editor through parallel owner and Mac relays, including the owner going away', () => {
  const host = guest(mac);
  const reader = guest(b);
  const routeA = host.grants.find((grant) => grant.editor === a.channel)!;
  const routeB = host.grants.find((grant) => grant.editor === b.channel)!;
  const send = jest.fn<(channel: string, frame: Frame) => void>();
  const receiver = new RoomPresence(send, now);
  const phone = new RoomPresence((channel, frame) => {
    if (channel === b.channel) receiver.receive(channel, frame);
  }, now);
  const linked = new RoomPresence((channel, frame) => {
    if (channel === routeB.channel) receiver.receive(channel, frame);
  }, now);
  receiver.open({ channel: b.channel, name: owner.name, role: 'owner' }, reader);
  receiver.open({ channel: routeB.channel, name: mac.name, role: 'host' }, reader);
  phone.open(a, access);
  phone.open(b, access);
  linked.open({ ...routeA, role: 'editor' }, host);
  linked.open({ ...routeB, role: 'editor' }, host);
  const first: Frame = { type: 'presence', seq: 1, focus: { activity: 'viewing' } };
  const latest: Frame = { ...first, seq: 2, focus: { activity: 'captions' } };
  phone.receive(a.channel, first);
  linked.receive(routeA.channel, first);
  phone.receive(a.channel, latest);
  linked.receive(routeA.channel, first);
  expect(receiver.getSnapshot().peers).toMatchObject([{ name: a.name, focus: latest.focus }]);
  expect(receiver.getSnapshot().events.map((e) => e.action)).toEqual([
    'started editing captions',
    'joined',
  ]);
  // The owner's connection to Lee drops. Its withdrawal only applies to that relay.
  phone.close(a.channel);
  expect(receiver.getSnapshot().peers).toMatchObject([{ name: a.name, focus: latest.focus }]);
  linked.close(routeA.channel);
  expect(receiver.getSnapshot().peers).toHaveLength(0);
  expect(receiver.getSnapshot().events[0].action).toBe('left');
  expect(send).not.toHaveBeenCalled();
});

it('keeps the latest scrub sample and cancels trailing movement when the editor closes', () => {
  const send = jest.fn<(channel: string, frame: Frame) => void>();
  const presence = new RoomPresence(send, now);
  presence.open(a, access);
  const sample = (sourceMs: number) =>
    presence.setLocal({ activity: 'scrubbing', beatId: 'sample', sourceMs });
  sample(0);
  for (let ms = 1; ms <= 100; ms++) sample(ms);
  expect(send).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(200);
  expect(send.mock.calls.at(-1)?.[1].focus?.sourceMs).toBe(100);
  sample(200);
  presence.setLocal(null);
  jest.advanceTimersByTime(5000);
  expect(send.mock.calls.map(([, frame]) => frame.focus?.sourceMs)).toEqual([0, 100, undefined]);
  expect(send.mock.calls.at(-1)?.[1].focus).toBeNull();
});

it('counts memberships with the same name separately and keeps only recent activity changes', () => {
  const presence = new RoomPresence(() => {}, now);
  presence.open(a, access);
  presence.open(b, access);
  const focus = { activity: 'playing', beatId: 'A' } as const;
  for (const { channel } of [a, b]) {
    for (let seq = 1; seq < 25; seq++)
      presence.receive(channel, {
        type: 'presence',
        seq,
        focus: { ...focus, sourceMs: seq * 200 },
      });
  }
  const { peers, events } = presence.getSnapshot();
  expect(peers.map((p) => p.name)).toEqual([a.name, b.name]);
  expect(peers[0].id).not.toBe(peers[1].id);
  expect(events).toHaveLength(2);
  expect(JSON.stringify(events)).not.toContain('sourceMs');
  for (let seq = 25; seq < 60; seq++)
    presence.receive(a.channel, {
      type: 'presence',
      seq,
      focus: { activity: seq % 2 ? 'captions' : 'editing' },
    });
  expect(presence.getSnapshot().events).toHaveLength(20);
  jest.advanceTimersByTime(15_000);
  presence.tick();
  expect(presence.getSnapshot().peers).toHaveLength(0);
  jest.advanceTimersByTime(300_000);
  presence.tick();
  expect(presence.getSnapshot().events).toHaveLength(0);
});

it('accepts bounded positions and rejects private fields, invalid source references and other projects', () => {
  const frame = {
    type: 'presence',
    seq: 1,
    focus: { activity: 'viewing', beatId: 'A', sourceMs: 2.5 },
  } as const;
  const valid = wire({ project, message: frame });
  expect(parseMessage(project, valid)).toEqual(frame);
  expect(() => parseMessage(randomId(), valid)).toThrow();
  for (const changes of [
    { uri: 'file:///private/movie.mov' },
    { assetId: '../x' },
    { sourceMs: -1 },
    { beatId: 'x'.repeat(257) },
  ]) {
    const invalid = wire({ project, message: { ...frame, focus: { ...frame.focus, ...changes } } });
    expect(parseMessage(project, invalid)).toBeUndefined();
  }
});
