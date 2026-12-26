import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { Directory, File } from 'expo-file-system';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { commitPulseRevision } from '@/core/commit-pulse-revision';
import { env } from '@/test-support/expo-fs-node';
import {
  addMember,
  grantsFor,
  invitationTTL,
  key,
  lease,
  makeInvitation,
  owned,
  parseInvitation,
  randomId,
  type Access,
  type Member,
} from './access';
import { PulseDocument } from './document';
import { localStore } from './local-access';
import { hashFile, type NearbyEvent, type NearbyTransport } from './nearby';
import { chunkSize, originals } from './originals';
import * as protocol from './protocol';
import {
  checkRecordSize,
  encode,
  OversizedUpdateError,
  parseMessage,
  parsePairing,
  wire,
  type Message,
  type Pairing,
} from './protocol';
import { RoomFamily } from './room-family';
import { digest, Replica } from './replica';
import { deletionEntry } from './shared-activity';

jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('./nearby', () => ({ hashFile: jest.fn() }));
jest.mock('expo-secure-store', () => {
  const secrets = new Map<string, string>();
  return {
    getItem: (key: string) => secrets.get(key) ?? null,
    setItem: (key: string, value: string) => secrets.set(key, value),
    deleteItemAsync: async (key: string) => secrets.delete(key),
  };
});
jest.mock('@/core/commit-pulse-revision', () => ({ commitPulseRevision: jest.fn() }));

const project = randomId();
const owner = { id: randomId(), name: 'Owner' };
const editor: Member = { ...key(), role: 'editor', name: 'Editor' };
const mac: Member = { ...key(), role: 'host', name: 'Mac' };
const members = addMember(addMember(owned(project, owner), editor), mac);

// Supply frames in the order a transport would deliver them, including late callbacks
// from stopped links. Each turn drains Room's asynchronous receive queue without a sleep.
class Radio implements NearbyTransport {
  available = true;
  links = new Map<string, boolean>();
  send = jest.fn<NearbyTransport['send']>();
  sendMedia = jest.fn<NonNullable<NearbyTransport['sendMedia']>>();
  receiveMedia = jest.fn<NonNullable<NearbyTransport['receiveMedia']>>();
  event(event: NearbyEvent) {
    this.receive!(event);
    return new Promise<void>((resolve) => setImmediate(resolve));
  }
  private receive?: (event: NearbyEvent) => void;

  subscribe(handler: (event: NearbyEvent) => void) {
    this.receive = handler;
    return () => {
      this.receive = undefined;
    };
  }
  start(channel: string, _secret: string, listen: boolean) {
    this.links.set(channel, listen);
  }
  stop(channel: string) {
    this.links.delete(channel);
  }
  openWithPresence(channel: string) {
    return this.event({ channel, type: 'open', binary: '1', presence: '1' });
  }
  presence(channel: string) {
    return this.sent(channel)
      .map((data) => parseMessage(project, data))
      .filter((frame) => frame?.type === 'presence');
  }
  deliver(channel: string, frame: 'open' | 'close' | 'error' | Pairing | Message, id = project) {
    if (typeof frame === 'string') this.receive!({ channel, type: frame });
    else {
      const data = wire(
        frame.type === 'identify' ||
          frame.type === 'identified' ||
          frame.type === 'join' ||
          frame.type === 'accepted' ||
          frame.type === 'welcome'
          ? frame
          : { project: id, message: frame },
      );
      this.receive!({ channel, type: 'message', data });
    }
    return new Promise<void>((resolve) => setImmediate(resolve));
  }
  sent(channel: string) {
    return this.send.mock.calls.filter(([to]) => to === channel).map(([, data]) => data);
  }
}

let root: string;
let folder: Directory;
let radio: Radio;
let room: RoomFamily;
let access: Access;
const saveAccess = jest.fn<(next: Access) => void>();
const has = jest.fn(originals.has);
const read = jest.fn<typeof originals.read>();
const publish = jest.mocked(commitPulseRevision);
const reopened = () => PulseDocument.open(folder);

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  root = mkdtempSync(join(tmpdir(), 'pulse-room-'));
  env.docDir = root;
  folder = new Directory(root, 'local');
  radio = new Radio();
  access = members;
  saveAccess.mockReset().mockImplementation((next) => {
    access = next;
  });
  read.mockReset().mockReturnValue(null);
  jest.mocked(hashFile).mockImplementation(async (uri) => digest(new File(uri).bytesSync()));
  // Only the native publication syscall is replaced. Reopen real YAML and Yjs files.
  publish
    .mockReset()
    .mockImplementation((uri, _expected, next) => new File(uri, 'pulse.yaml').write(next));
  PulseDocument.create(folder, { id: project, owner, title: 'Before', beats: [] });
  room = new RoomFamily(radio, {
    access: (id) => (id === project ? access : null),
    save: saveAccess,
    open: reopened,
    join: () => {
      throw new Error('Unexpected join');
    },
    list: () => [],
    media: { ...originals, has, read },
  });
  await room.start();
});

afterEach(() => {
  room.dispose();
  jest.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

it('keeps presence off legacy links and outside the document, receipts and library snapshots', async () => {
  await room.open(project);
  const presence = room.get(project)!.presence;
  presence.setLocal({ activity: 'viewing' });
  await radio.deliver(editor.channel, 'open');
  await radio.openWithPresence(mac.channel);
  const state = room.getSnapshot();
  const listener = jest.fn();
  presence.subscribe(listener);
  const commits = publish.mock.calls.length;
  const frame = { type: 'presence', seq: 1, focus: { activity: 'viewing' } } as const;
  await radio.deliver(mac.channel, { ...frame, seq: -1 });
  await radio.deliver(editor.channel, frame);
  expect(presence.getSnapshot().peers).toHaveLength(0);
  await radio.deliver(mac.channel, frame);
  await radio.deliver(mac.channel, { ...frame, seq: 2 });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(presence.getSnapshot().peers).toMatchObject([{ name: mac.name, focus: frame.focus }]);
  jest.advanceTimersByTime(5000);
  expect(radio.presence(editor.channel)).toEqual([]);
  expect(radio.presence(mac.channel).map((f) => f.focus)).toEqual([frame.focus, frame.focus]);
  expect(publish).toHaveBeenCalledTimes(commits);
  expect(saveAccess).not.toHaveBeenCalled();
  expect(room.getSnapshot()).toBe(state);
  presence.setLocal(null);
  expect(radio.presence(mac.channel).at(-1)?.focus).toBeNull();
  jest.advanceTimersByTime(10_000);
  expect(presence.getSnapshot().peers).toHaveLength(0);
  expect(presence.getSnapshot().events.map((e) => e.action)).toEqual(['left', 'joined']);
  expect(radio.presence(mac.channel)).toHaveLength(3);
});

it('relays the admitted name once, rejects editor impersonation and withdraws a revoked membership', async () => {
  await room.open(project);
  await radio.openWithPresence(editor.channel);
  await radio.openWithPresence(mac.channel);
  const presence = room.get(project)!.presence;
  const focus = { activity: 'trimming', beatId: 'one', sourceMs: 1234 } as const;
  const frame = { type: 'presence', seq: 1, focus } as const;
  await radio.deliver(editor.channel, { ...frame, origin: { id: randomId(), name: 'Owner' } });
  expect(presence.getSnapshot().peers).toHaveLength(0);
  expect(radio.presence(mac.channel)).toHaveLength(0);
  await radio.deliver(editor.channel, frame);
  const [peer] = presence.getSnapshot().peers;
  expect(peer.name).toBe(editor.name);
  expect(peer.id).not.toBe(editor.channel);
  expect(radio.presence(mac.channel)).toEqual([
    { ...frame, origin: { id: peer.id, name: editor.name } },
  ]);
  expect(radio.presence(editor.channel)).toEqual([]);
  await room.revoke(editor.channel);
  expect(presence.getSnapshot().peers).toHaveLength(0);
  expect(radio.presence(mac.channel).at(-1)).toMatchObject({
    focus: null,
    origin: { id: peer.id, routeClosed: true },
  });
  await radio.deliver(editor.channel, { ...frame, seq: 2 });
  expect(presence.getSnapshot().peers).toHaveLength(0);
  expect(radio.presence(mac.channel)).toHaveLength(2);
});

it('drops foreground presence on suspension, ignores late frames and renegotiates on every connection', async () => {
  await room.open(project);
  const presence = room.get(project)!.presence;
  await radio.openWithPresence(editor.channel);
  const focus = { activity: 'viewing' } as const;
  presence.setLocal(focus);
  await radio.deliver(editor.channel, { type: 'presence', seq: 1, focus });
  room.setActive(false);
  await radio.deliver(editor.channel, { type: 'presence', seq: 2, focus });
  expect(presence.getSnapshot()).toEqual({ peers: [], events: [] });
  radio.send.mockClear();
  room.setActive(true);
  await radio.deliver(editor.channel, 'open');
  jest.advanceTimersByTime(5000);
  expect(radio.presence(editor.channel)).toHaveLength(0);
  await radio.openWithPresence(editor.channel);
  expect(radio.presence(editor.channel).map((f) => f.focus)).toEqual([focus]);
  await room.endSharing();
  jest.advanceTimersByTime(5000);
  expect(radio.presence(editor.channel)).toHaveLength(1);
});

it('issues one member credential per invitation and rejects duplicate claims before and after acceptance', async () => {
  await room.open(project);
  const code = await room.invite('editor');
  const token = parseInvitation(code, Date.now());
  const claim = { type: 'join', name: 'Guest' } as const;
  // A legacy guest that skips identification cannot claim the invitation.
  await radio.deliver(token.channel, claim);
  expect(saveAccess).not.toHaveBeenCalled();
  expect(radio.sent(token.channel).map(parsePairing)).toEqual([
    { type: 'identified', project, role: 'editor' },
  ]);
  await radio.deliver(token.channel, { type: 'identify' });
  await radio.deliver(token.channel, claim);
  await radio.deliver(token.channel, claim);
  await radio.deliver(token.channel, { type: 'accepted' });
  await radio.deliver(token.channel, claim);
  const replies = radio
    .sent(token.channel)
    .map(parsePairing)
    .filter((frame) => frame.type === 'welcome');
  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({ type: 'welcome', member: { name: 'Guest', role: 'editor' } });
  expect(access.members).toHaveLength(members.members.length + 1);
  expect(radio.links.has(token.channel)).toBe(false);
  const snapshot = JSON.stringify(room.getSnapshot());
  expect(snapshot).not.toContain(token.secret);
  for (const member of access.members) expect(snapshot).not.toContain(member.secret);
});

it('retires only the unclaimed nearby invite when its delivery fails', async () => {
  await room.open(project);
  const link = parseInvitation(await room.invite('editor'), Date.now());
  const code = await room.invite('editor');
  const offer = parseInvitation(code, Date.now());
  room.get(project)!.cancelInvitation(code);
  expect(radio.links.has(offer.channel)).toBe(false);
  await radio.deliver(offer.channel, { type: 'join', name: 'Late' });
  expect(radio.sent(offer.channel)).toEqual([]);
  expect(radio.links.has(link.channel)).toBe(true);
  expect(access).toBe(members);
});

it.each([
  { kind: 'nearby offer', role: 'editor', expectedRole: 'editor' },
  { kind: 'private editor link', role: 'editor', expectedRole: undefined },
  { kind: 'private Mac link', role: 'host', expectedRole: undefined },
] as const)('checks membership before claiming a $kind', async ({ role, expectedRole }) => {
  await room.open(project);
  const guestRadio = new Radio();
  let saved: Access | null = null;
  const guest = new RoomFamily(guestRadio, {
    ...localStore,
    access: (id) => (saved?.id === id ? saved : null),
    save: (next) => {
      saved = next;
    },
  });
  try {
    for (const duplicate of [false, true]) {
      const code = await room.invite(role);
      const { channel } = parseInvitation(code, Date.now());
      const joining = guest.join(code, 'Guest', expectedRole);
      const outcome = duplicate
        ? expect(joining).rejects.toThrow('already on this device')
        : joining;
      await guestRadio.deliver(channel, 'open');
      const request = guestRadio.sent(channel).map(parsePairing);
      expect(request).toEqual([{ type: 'identify' }]);
      await radio.deliver(channel, request[0]);
      const reply = radio.sent(channel).map(parsePairing);
      expect(reply).toEqual([{ type: 'identified', project, role }]);
      await guestRadio.deliver(channel, reply[0]);
      if (!duplicate) {
        expect(saveAccess).not.toHaveBeenCalled();
        const claim = parsePairing(guestRadio.sent(channel)[1]);
        expect(claim).toEqual({ type: 'join', name: 'Guest' });
        await radio.deliver(channel, claim);
        await guestRadio.deliver(channel, parsePairing(radio.sent(channel)[1]));
        await radio.deliver(channel, parsePairing(guestRadio.sent(channel)[2]));
      }
      await outcome;
      expect(
        guestRadio
          .sent(channel)
          .map(parsePairing)
          .map((frame) => frame.type),
      ).toEqual(duplicate ? ['identify'] : ['identify', 'join', 'accepted']);
      expect(guestRadio.links.has(channel)).toBe(false);
      expect(radio.links.has(channel)).toBe(duplicate);
      expect(guest.getSnapshot().current?.id).toBe(project);
      expect(saveAccess).toHaveBeenCalledTimes(1);
      expect(access.members).toHaveLength(members.members.length + 1);
    }
  } finally {
    guest.dispose();
  }
});

it('refuses a host credential before sending a nearby editor claim', async () => {
  const { code, channel } = makeInvitation(Date.now());
  const rejected = expect(room.join(code, 'Guest', 'editor')).rejects.toThrow('Couldn’t join');
  await radio.deliver(channel, 'open');
  await radio.deliver(channel, { type: 'identified', project: randomId(), role: 'host' });
  await rejected;
  expect(radio.sent(channel).map(parsePairing)).toEqual([{ type: 'identify' }]);
  expect(radio.links.has(channel)).toBe(false);
});

it.each(['no identification', 'changed project', 'changed role'])(
  'rejects a nearby welcome with %s',
  async (scenario) => {
    room.dispose();
    const enroll = jest.fn<typeof localStore.join>();
    room = new RoomFamily(radio, { ...localStore, access: () => null, join: enroll });
    const identified = randomId();
    const token = makeInvitation(Date.now());
    const rejected = expect(room.join(token.code, editor.name, 'editor')).rejects.toThrow(
      'Couldn’t join',
    );
    room.cancelJoin(undefined, randomId());
    expect(radio.links.has(token.channel)).toBe(true);
    await radio.deliver(token.channel, 'open');
    if (scenario !== 'no identification') {
      await radio.deliver(token.channel, {
        type: 'identified',
        project: identified,
        role: 'editor',
      });
    }
    await radio.deliver(token.channel, {
      type: 'welcome',
      project: scenario === 'changed project' ? randomId() : identified,
      owner,
      member: scenario === 'changed role' ? { ...editor, role: 'host' } : editor,
      seed: encode(new Uint8Array([1])),
    });
    await rejected;
    expect(radio.links.has(token.channel)).toBe(false);
    expect(enroll).not.toHaveBeenCalled();
  },
);

it('refuses an expired code on both ends even before the next cleanup tick', async () => {
  await room.open(project);
  const code = await room.invite('host');
  const { channel } = parseInvitation(code, Date.now());
  jest.setSystemTime(Date.now() + invitationTTL);
  expect(() => room.join(code, 'Late')).toThrow('expired');
  await radio.deliver(channel, { type: 'join', name: 'Late' });
  expect(radio.sent(channel)).toEqual([]);
  expect(access).toBe(members);
  jest.advanceTimersByTime(5000);
  expect(radio.links.has(channel)).toBe(false);
});

it('keeps membership changes and hosting off an editor device', async () => {
  access = { ...owned(project, owner), self: editor, hosting: false };
  await room.open(project);
  expect(room.membershipName()).toBe(editor.name);
  await expect(room.invite('host')).rejects.toThrow(/owner/);
  await expect(room.revoke(mac.channel)).rejects.toThrow(/owner/);
  await expect(room.endSharing()).rejects.toThrow(/owner/);
  await expect(room.setHosting(true)).rejects.toThrow(/owner/);
  expect(() => room.edit(['enableHistory'])).toThrow(/owner/);
  expect(() => room.get(project)!.earlierDeletions()).toThrow(/owner/);
  expect([...radio.links]).toEqual([[editor.channel, false]]);
  expect(room.getSnapshot().current?.hosting).toBe(false);
});

it.each(['revoke', 'endSharing', 'leave'] as const)(
  'keeps both sides connected if the permission write for %s fails',
  async (action) => {
    if (action === 'leave') access = { ...owned(project, owner), self: editor, hosting: false };
    const before = access;
    await room.open(project);
    await radio.deliver(editor.channel, 'open');
    const links = [...radio.links];
    radio.send.mockClear();
    saveAccess.mockImplementationOnce(() => {
      throw new Error('Keychain unavailable');
    });
    const remove = () => (action === 'revoke' ? room.revoke(editor.channel) : room[action]());
    await expect(remove()).rejects.toThrow('Keychain unavailable');
    expect(access).toBe(before);
    expect(radio.send).not.toHaveBeenCalled();
    expect([...radio.links]).toEqual(links);
    expect(room.getSnapshot().current?.left).toBe(false);
    // The existing session can still edit and retry without another invitation.
    room.edit(['renameProject', 'Still here']);
    expect(parseMessage(project, radio.sent(editor.channel)[0])?.type).toBe('have');
    await remove();
    expect(parseMessage(project, radio.sent(editor.channel).at(-1)!)).toEqual({
      type: action === 'leave' ? 'leave' : 'removed',
    });
    expect(radio.links.has(editor.channel)).toBe(false);
  },
);

it('retires a revoked channel and withdraws its host route if the final notification fails', async () => {
  await room.open(project);
  await radio.deliver(mac.channel, 'open');
  await radio.deliver(editor.channel, 'open');
  radio.send.mockClear().mockImplementationOnce(() => {
    throw new Error('Disconnected');
  });
  await room.revoke(editor.channel);
  expect(access.members).toEqual([mac]);
  expect(radio.links.has(editor.channel)).toBe(false);
  expect(parseMessage(project, radio.sent(mac.channel)[0])).toEqual({ type: 'routes', grants: [] });
});

it('revokes a live editor and withdraws its route from the linked host', async () => {
  await room.open(project);
  await radio.deliver(mac.channel, 'open');
  await radio.deliver(editor.channel, 'open');
  radio.send.mockClear();
  await room.revoke(editor.channel);
  expect(parseMessage(project, radio.sent(editor.channel)[0])).toEqual({ type: 'removed' });
  expect(parseMessage(project, radio.sent(mac.channel)[0])).toEqual({ type: 'routes', grants: [] });
  expect(access.members).toEqual([mac]);
  expect(access.pairs).toEqual([]);
  room.setActive(false);
  room.setActive(true);
  expect(radio.links.has(editor.channel)).toBe(false);
  radio.send.mockClear();
  await radio.deliver(editor.channel, 'open');
  await radio.deliver(editor.channel, { type: 'want', id: reopened().revision.history[0] });
  expect(radio.sent(editor.channel)).toEqual([]);
});

it('can return the owner’s draft to private editing and permanently cancel outstanding invitations', async () => {
  await room.open(project);
  await room.invite('editor');
  await radio.deliver(editor.channel, 'open');
  await room.endSharing();
  expect(access).toMatchObject({ left: true, hosting: false, members: [], pairs: [] });
  expect(radio.links.size).toBe(0);
  expect(room.getSnapshot().current?.left).toBe(true);
  expect(() => room.edit(['enableHistory'])).toThrow(/left/);
  expect(() => room.get(project)!.earlierDeletions()).toThrow(/owner/);
  room.setActive(false);
  room.setActive(true);
  expect(radio.links.size).toBe(0);
  await expect(room.invite('editor')).rejects.toThrow(/hosting/);
});

it('expires an isolated Mac’s editor route without blocking local edits or reconnection to the owner', async () => {
  access = { ...owned(project, owner), self: mac };
  await room.open(project);
  expect(() => room.edit(['enableHistory'])).toThrow(/owner/);
  expect(() => room.get(project)!.earlierDeletions()).toThrow(/owner/);
  await radio.deliver(mac.channel, 'open');
  const grants = grantsFor(members, mac.channel, Date.now());
  await radio.deliver(mac.channel, { type: 'routes', grants });
  const link = grants[0].channel;
  await radio.deliver(mac.channel, 'close');
  await radio.deliver(link, 'open');
  expect(radio.links.get(link)).toBe(true);
  jest.setSystemTime(Date.now() + lease);
  radio.send.mockClear();
  await radio.deliver(link, { type: 'want', id: reopened().revision.history[0] });
  expect(radio.sent(link)).toEqual([]);
  room.edit(['renameProject', 'Offline']);
  expect(radio.sent(link)).toEqual([]);
  jest.advanceTimersByTime(5000);
  expect([...radio.links]).toEqual([[mac.channel, false]]);
  expect(reopened().revision.title).toBe('Offline');
  expect(reopened().pending).toHaveLength(1);
});

it('does not disclose unrelated media or accept a request from another project', async () => {
  await room.open(project);
  await radio.deliver(editor.channel, 'open');
  radio.send.mockClear();
  const id = '0'.repeat(64) + '.mov';
  await radio.deliver(editor.channel, { type: 'read', id, offset: 0 });
  expect(read).not.toHaveBeenCalled();
  expect(parseMessage(project, radio.sent(editor.channel)[0])).toEqual({ type: 'absent', id });
  radio.send.mockClear();
  await radio.deliver(
    editor.channel,
    { type: 'want', id: reopened().revision.history[0] },
    randomId(),
  );
  expect(radio.sent(editor.channel)).toEqual([]);
  expect(radio.links.has(editor.channel)).toBe(false);
});

it('lets the active owner inspect legacy deletions without writing or sending a revision', async () => {
  await room.open(project);
  const active = room.get(project)!;
  const beat = { id: 'old', title: 'Old', assetId: digest('old') + '.mp4', sourceDurationMs: 2000 };
  room.edit(['insertAfter', beat, null]);
  room.edit(['remove', beat.id]);
  await radio.deliver(editor.channel, 'open');
  const prior = active.getSnapshot();
  publish.mockClear();
  radio.send.mockClear();
  const found = active.earlierDeletions();
  expect(found).toMatchObject([{ deleted: beat }]);
  found[0].deleted.title = 'Changed copy';
  expect(active.earlierDeletions()).toMatchObject([{ deleted: beat }]);
  expect(active.getSnapshot()).toBe(prior);
  expect(publish).not.toHaveBeenCalled();
  expect(radio.send).not.toHaveBeenCalled();
  room.setActive(false);
  expect(() => active.earlierDeletions()).toThrow(/owner/);
  room.setActive(true);
  room.edit(['enableHistory']);
  expect(() => active.earlierDeletions()).toThrow(/already/);
});

it('enables shared history once, without changing the seed or consuming Undo and Redo', async () => {
  await room.open(project);
  const seed = reopened().revision.history[0];
  room.edit(['renameProject', 'Before opt-in']);
  const archive = { document: digest('archive') + '.json', assets: [] };
  room.edit(['enableHistory', archive], ['media/' + archive.document]);
  expect(publish.mock.calls.at(-1)?.[3]).toContain('media/' + archive.document);
  expect(reopened().revision).toMatchObject({ activity: [], archive });
  expect(() => room.edit(['enableHistory'])).toThrow('already');
  room.edit(['undo']);
  expect(reopened().revision).toMatchObject({ title: 'Before', archive });
  room.edit(['redo']);
  const saved = reopened().revision;
  expect(saved.history[0]).toBe(seed);
  expect(saved.title).toBe('Before opt-in');
  expect(saved.archive).toEqual(archive);
  expect(saved.activity?.map((e) => e.kind)).toEqual(['undo', 'redo']);
});

it.each(['owner', 'guest'])(
  'checks the sender of a first history update on a %s device',
  async (role) => {
    const guest = role === 'guest';
    const grants = grantsFor(members, editor.channel, Date.now());
    if (guest) access = { ...owned(project, owner), self: editor, hosting: false, grants };
    await room.open(project);
    // An owner can send their change to a linked Mac before the editor reconnects.
    // A guest cannot push their own activation to the owner.
    const channel = guest ? grants[0].channel : editor.channel;
    const doc = reopened();
    const peer = Replica.fromUpdate(doc.update(doc.revision.history[0]));
    peer.enableHistory();
    const [bytes] = peer.pending;
    const id = digest(bytes);
    await radio.deliver(channel, 'open');
    await radio.deliver(channel, { type: 'have', ids: [id] });
    await radio.deliver(channel, { type: 'record', id, bytes: encode(bytes) });
    expect(reopened().revision.activity).toEqual(guest ? [] : undefined);
    const acknowledged = radio
      .sent(channel)
      .some((data) => parseMessage(project, data)?.type === 'saved');
    expect(acknowledged).toBe(guest);
  },
);

it.each([
  { existing: false, inline: true },
  { existing: true, inline: true },
  { existing: false, inline: false },
  { existing: true, inline: false },
])(
  'transfers history and deleted footage and syncs Restore back (existing $existing, inline $inline)',
  async ({ existing, inline }) => {
    const movie = new Uint8Array(chunkSize + 15);
    const older = new Uint8Array([1, 2, 3]);
    const json = new TextEncoder().encode('{"version":1}');
    const assetId = digest(movie) + '.mov';
    const archive = { document: digest(json) + '.json', assets: [digest(older) + '.mp4'] };
    const prior = JSON.stringify({
      version: 1,
      past: [],
      future: [],
      earlier: [
        deletionEntry({
          receiptId: 'prior',
          deleted: { id: 'old', assetId: archive.assets[0], title: 'Older', sourceDurationMs: 500 },
        }),
      ],
    });
    const files = new Map([
      [assetId, movie],
      [archive.assets[0], older],
    ]);
    if (!inline) files.set(archive.document, json);
    folder = new Directory(root, 'owner');
    const source = PulseDocument.create(folder, {
      id: project,
      owner,
      archive: !existing && !inline ? archive : undefined,
      priorHistory: !existing && inline ? prior : undefined,
      writerId: 'owner',
      title: 'Interview',
      beats: [{ id: 'a', title: 'Opening', assetId, sourceDurationMs: 1000 }],
    });
    const destination = new Directory(root, 'guest');
    PulseDocument.join(destination, source.update(source.revision.history[0]), (revision) =>
      protocol.checkRevision(revision, project, owner),
    );
    has.mockImplementation((_, id) => files.has(id));
    read.mockImplementation((_, id, offset) => {
      const bytes = files.get(id)!;
      return { bytes: bytes.slice(offset, offset + chunkSize), total: bytes.length };
    });
    const guestRadio = new Radio();
    const guest = new RoomFamily(guestRadio, {
      ...localStore,
      access: () => ({ ...owned(project, owner), self: editor, hosting: false }),
      save: jest.fn(),
      open: () => PulseDocument.open(destination),
      list: () => [],
    });
    // Deliver the actual requests, chunks, Yjs records and receipts between the two rooms.
    const { channel } = editor;
    let toGuest = 0;
    let toOwner = 0;
    const exchange = async () => {
      for (let i = 0; i < 50; i++) {
        const out = radio.sent(channel)[toGuest];
        const back = guestRadio.sent(channel)[toOwner];
        if (!out && !back) return;
        if (out) {
          toGuest++;
          await guestRadio.event({ channel, type: 'message', data: out });
        }
        if (back) {
          toOwner++;
          await radio.event({ channel, type: 'message', data: back });
        }
      }
      throw new Error('The two rooms did not finish exchanging records.');
    };
    try {
      await room.open(project);
      await guest.open(project);
      if (existing) room.edit(['enableHistory', inline ? prior : archive, 'owner']);
      room.edit(['remove', 'a']);
      await radio.deliver(channel, 'open');
      await guestRadio.deliver(channel, 'open');
      await exchange();
      const saved = PulseDocument.open(destination).revision;
      expect(saved.beats).toEqual([]);
      expect(saved.archive).toEqual(inline ? undefined : archive);
      if (inline) {
        expect(saved.priorHistory).toEqual({ ...JSON.parse(prior), assets: archive.assets });
        expect(saved.undoByWriter?.owner).toEqual(saved.priorHistory);
      }
      expect(guest.getSnapshot().current?.download).toBeUndefined();
      for (const [id, bytes] of files)
        expect(digest(new File(originals.uri(project, id)).bytesSync())).toBe(digest(bytes));
      const deletion = saved.activity![0];
      guest.edit(['restoreBeat', deletion.deleted!, deletion.previous, deletion.next]);
      if (inline) guest.edit(['saveHistory', 'guest', prior]);
      await exchange();
      if (inline) expect(reopened().revision.undoByWriter?.guest).toEqual(saved.priorHistory);
      expect(reopened().revision.beats).toMatchObject([{ id: 'a', title: 'Opening', assetId }]);
      expect(reopened().revision.activity).toEqual(
        PulseDocument.open(destination).revision.activity,
      );
      expect(reopened().revision.activity?.map((e) => e.kind)).toEqual(['delete', 'restore']);
      expect(PulseDocument.open(destination).pending).toEqual([]);
    } finally {
      guest.dispose();
      has.mockImplementation(originals.has);
    }
  },
);

async function openDownload(
  assets: string[],
  membership: Access = { ...owned(project, owner), self: editor, hosting: false },
) {
  access = membership;
  folder = new Directory(root, 'recipient');
  const doc = PulseDocument.create(folder, {
    id: project,
    owner,
    title: 'Downloading',
    beats: assets.map((assetId, i) => ({
      id: String(i),
      title: 'Clip',
      sourceDurationMs: 1000,
      assetId,
    })),
  });
  await room.open(project);
  return async (binary = false) => {
    await radio.event({ channel: editor.channel, type: 'open', binary: binary ? '1' : undefined });
    await radio.deliver(editor.channel, { type: 'have', ids: doc.revision.history });
  };
}

function deliverChunk(id: string, data: Uint8Array, offset = 0) {
  return radio.deliver(editor.channel, {
    type: 'chunk',
    id,
    offset,
    total: data.length,
    bytes: encode(data.subarray(offset, offset + chunkSize)),
  });
}

it('requests one native stream per recording, resumes short writes and ignores retired events', async () => {
  const { channel } = editor;
  const movie = new Uint8Array(3 * chunkSize + 17);
  const id = digest(movie) + '.mov';
  const total = movie.length;
  const connect = await openDownload([id, id]);
  const message = () => parseMessage(project, radio.sent(channel).at(-1)!);
  const active = () => room.getSnapshot().current?.download?.active;
  await connect(true);
  expect(message()).toEqual({ type: 'streamInfo', id });
  await radio.deliver(channel, { type: 'streamSize', id, total });
  const [, first, uri] = radio.receiveMedia.mock.calls[0];
  expect(message()).toEqual({ type: 'streamRead', id, transfer: first, offset: 0 });
  expect(radio.sent(channel).join('')).not.toContain('file:');
  const part = new File(uri);
  part.write(movie.subarray(0, 127));
  await radio.deliver(channel, 'close');
  await connect(true);
  await radio.deliver(channel, { type: 'streamSize', id, total });
  const [, transfer] = radio.receiveMedia.mock.calls[1];
  expect(transfer).not.toBe(first);
  expect(radio.receiveMedia).toHaveBeenLastCalledWith(channel, transfer, uri, '127', String(total));
  expect(message()).toEqual({ type: 'streamRead', id, transfer, offset: 127 });
  await radio.event({ channel, type: 'received', transfer: first, offset: String(total) });
  expect(active()).toEqual({ received: 127, total });
  radio.send.mockClear();
  publish.mockClear();
  part.write(movie);
  await radio.event({ channel, type: 'progress', transfer, offset: String(chunkSize) });
  expect(active()).toEqual({ received: chunkSize, total });
  expect(publish).not.toHaveBeenCalled();
  await radio.event({ channel, type: 'received', transfer, offset: String(total) });
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish.mock.calls[0][3]).toEqual(['media/' + id]);
  expect(room.getSnapshot().current?.download).toBeUndefined();
  expect(part.exists).toBe(false);
  expect(originals.has(project, id)).toBe(true);
  expect(radio.send).not.toHaveBeenCalled();
});

it.each(['revoke', 'stall'] as const)(
  'resumes from another connected peer after %s',
  async (reason) => {
    const movie = new Uint8Array([1, 2, 3]);
    const id = digest(movie) + '.mov';
    const connect = await openDownload([id], members);
    await connect(true);
    await radio.deliver(editor.channel, { type: 'streamSize', id, total: movie.length });
    const [, first, uri] = radio.receiveMedia.mock.calls[0];
    new File(uri).write(movie.slice(0, 1));
    await radio.event({ channel: mac.channel, type: 'open', binary: '1' });
    await radio.deliver(mac.channel, { type: 'have', ids: reopened().revision.history });
    radio.send.mockClear();
    if (reason === 'revoke') await room.revoke(editor.channel);
    else {
      jest.advanceTimersByTime(55_000);
      await radio.event({
        channel: editor.channel,
        type: 'progress',
        transfer: first,
        offset: '1',
      });
      jest.advanceTimersByTime(55_000);
      expect(radio.links.has(editor.channel)).toBe(true);
      jest.advanceTimersByTime(5_000);
    }
    expect(radio.links.has(editor.channel)).toBe(false);
    expect(radio.sent(mac.channel).map((text) => parseMessage(project, text))).toContainEqual({
      type: 'streamInfo',
      id,
    });
    await radio.deliver(mac.channel, { type: 'streamSize', id, total: movie.length });
    const [, second] = radio.receiveMedia.mock.calls[1];
    expect(second).not.toBe(first);
    expect(radio.receiveMedia).toHaveBeenLastCalledWith(mac.channel, second, uri, '1', '3');
    new File(uri).write(movie);
    await radio.event({ channel: mac.channel, type: 'received', transfer: second, offset: '3' });
    expect(originals.has(project, id)).toBe(true);
  },
);

it('keeps the saved prefix when switching between legacy and native peers', async () => {
  const { channel } = editor;
  const movie = new Uint8Array(2 * chunkSize + 17).fill(42);
  const id = digest(movie) + '.mov';
  const connect = await openDownload([id]);
  await connect();
  await deliverChunk(id, movie);
  await radio.deliver(channel, 'close');
  await connect(true);
  await radio.deliver(channel, { type: 'streamSize', id, total: movie.length });
  const [, , uri, start] = radio.receiveMedia.mock.calls[0];
  expect(start).toBe(String(chunkSize));
  // An interrupted native write can end between chunk boundaries.
  const end = chunkSize + 127;
  new File(uri).write(movie.slice(0, end));
  await radio.deliver(channel, 'close');
  await connect();
  await deliverChunk(id, movie);
  expect(parseMessage(project, radio.sent(channel).at(-1)!)).toEqual({
    type: 'read',
    id,
    offset: end,
  });
  await deliverChunk(id, movie, end);
  expect(originals.has(project, id)).toBe(true);
  expect(new File(uri).exists).toBe(false);
});

it('does not promote a partial if access is revoked during the final hash', async () => {
  const { channel } = editor;
  const movie = new Uint8Array([1, 2, 3]);
  const id = digest(movie) + '.mov';
  const connect = await openDownload([id], members);
  await connect(true);
  await radio.deliver(channel, { type: 'streamSize', id, total: movie.length });
  const [, transfer, uri] = radio.receiveMedia.mock.calls[0];
  new File(uri).write(movie);
  let finishHash!: (hash: string) => void;
  jest.mocked(hashFile).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishHash = resolve;
      }),
  );
  publish.mockClear();
  await radio.event({ channel, type: 'received', transfer, offset: '3' });
  await room.revoke(channel);
  finishHash(digest(movie));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(new File(uri).exists).toBe(true);
  expect(originals.has(project, id)).toBe(false);
  expect(publish).not.toHaveBeenCalled();
});

it('publishes a verified complete partial after a restart without requesting the bytes again', async () => {
  const movie = new Uint8Array([1, 2, 3]);
  const id = digest(movie) + '.mov';
  const connect = await openDownload([id]);
  const part = new File(originals.uri(project, id) + '.part');
  part.create({ intermediates: true });
  part.write(movie);
  await connect(true);
  await radio.deliver(editor.channel, { type: 'streamSize', id, total: movie.length });
  expect(radio.receiveMedia).not.toHaveBeenCalled();
  expect(originals.has(project, id)).toBe(true);
  expect(room.getSnapshot().current?.download).toBeUndefined();
});

it('sends only referenced files, using a local URI and no JS reads or base64', async () => {
  const { channel } = editor;
  const movie = new Uint8Array([1, 2, 3]);
  const id = digest(movie) + '.mov';
  const connect = await openDownload([id]);
  const source = new File(originals.uri(project, id));
  source.create({ intermediates: true });
  source.write(movie);
  await connect(true);
  radio.send.mockClear();
  await radio.deliver(channel, { type: 'streamInfo', id });
  const transfer = randomId();
  await radio.deliver(channel, { type: 'streamRead', id, transfer, offset: 1 });
  expect(radio.sendMedia).toHaveBeenCalledWith(channel, transfer, source.uri, '1', '3', '0');
  expect(read).not.toHaveBeenCalled();
  expect(radio.sent(channel).map((text) => parseMessage(project, text))).toEqual([
    { type: 'streamSize', id, total: 3 },
  ]);
  await radio.event({ channel, type: 'sent', transfer, offset: '3' });
  const other = digest('private') + '.mov';
  await radio.deliver(channel, { type: 'streamInfo', id: other });
  expect(parseMessage(project, radio.sent(channel).at(-1)!)).toEqual({ type: 'absent', id: other });
  await radio.deliver(channel, { type: 'streamRead', id: other, transfer: randomId(), offset: 0 });
  expect(radio.sendMedia).toHaveBeenCalledTimes(1);
  expect(radio.links.has(channel)).toBe(false);
});

it('requires negotiated binary framing before accepting stream commands', async () => {
  const id = digest('sample') + '.mov';
  const connect = await openDownload([id]);
  await connect(false);
  await radio.deliver(editor.channel, { type: 'streamSize', id, total: 6 });
  expect(radio.receiveMedia).not.toHaveBeenCalled();
  expect(radio.links.has(editor.channel)).toBe(false);
});

it.each(['corrupt', 'truncated', 'leave', 'delete'] as const)(
  'never publishes a native download after %s',
  async (scenario) => {
    const { channel } = editor;
    const movie = new Uint8Array([1, 2, 3]);
    const id = digest(movie) + '.mov';
    const connect = await openDownload([id]);
    await connect(true);
    await radio.deliver(channel, { type: 'streamSize', id, total: movie.length });
    const [, transfer, uri] = radio.receiveMedia.mock.calls[0];
    const part = new File(uri);
    part.write(
      scenario === 'corrupt'
        ? new Uint8Array(3)
        : scenario === 'truncated'
          ? movie.slice(1)
          : movie,
    );
    if (scenario === 'leave') await room.leave();
    if (scenario === 'delete') room.edit(['remove', '0']);
    publish.mockClear();
    await radio.event({ channel, type: 'received', transfer, offset: String(movie.length) });
    expect(originals.has(project, id)).toBe(false);
    expect(radio.links.has(channel)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    expect(part.exists).toBe(scenario !== 'corrupt');
  },
);

it('reports unique originals and throttled saved bytes through disconnect, resume and verification', async () => {
  const movie = new Uint8Array(3 * chunkSize + 17);
  const sound = new Uint8Array([1, 2]);
  const id = digest(movie) + '.mov';
  const next = digest(sound) + '.m4a';
  const connect = await openDownload([id, id, next]);
  const progress = () => room.getSnapshot().current!.download;
  expect(progress()).toEqual({ total: 2, completed: 0 });
  await connect();
  expect(progress()?.active).toEqual({ received: 0, total: 0 });
  const revision = room.getSnapshot().current!.revision;
  const changed = jest.fn();
  room.subscribe(changed);
  has.mockClear();
  await deliverChunk(id, movie);
  expect(progress()?.active).toEqual({ received: chunkSize, total: movie.length });
  await deliverChunk(id, movie, chunkSize);
  expect(changed).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(250);
  await deliverChunk(id, movie, 2 * chunkSize);
  expect(progress()?.active?.received).toBe(3 * chunkSize);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(has).not.toHaveBeenCalled();
  expect(room.getSnapshot().current!.revision).toBe(revision);

  await radio.deliver(editor.channel, 'close');
  expect(progress()).toEqual({ total: 2, completed: 0 });
  await connect();
  await deliverChunk(id, movie);
  expect(progress()?.active).toEqual({ received: 3 * chunkSize, total: movie.length });
  await deliverChunk(id, movie, 3 * chunkSize);
  expect(progress()).toEqual({ total: 2, completed: 1, active: { received: 0, total: 0 } });
  await deliverChunk(next, sound);
  expect(progress()).toBeUndefined();
  expect(room.getSnapshot().current?.activity).toBe('Synced');
});

it('keeps an unavailable or damaged original pending without reporting an active download', async () => {
  const id = digest('expected') + '.mov';
  const connect = await openDownload([id]);
  await connect();
  await radio.deliver(editor.channel, { type: 'absent', id });
  expect(room.getSnapshot().current?.download).toEqual({ total: 1, completed: 0 });
  await radio.deliver(editor.channel, { type: 'available', id });
  expect(room.getSnapshot().current?.download?.active).toBeDefined();
  await deliverChunk(id, new Uint8Array([7]));
  expect(room.getSnapshot().error).toBeTruthy();
  expect(room.getSnapshot().current?.download).toEqual({ total: 1, completed: 0 });
  await room.leave();
  expect(room.getSnapshot().current?.download).toBeUndefined();
});

it('checks the peer’s base64 limit including padding, even below the wire frame limit', () => {
  expect(() => checkRecordSize(1_425_000, true)).not.toThrow();
  expect(() => checkRecordSize(1_425_001, true)).toThrow(OversizedUpdateError);
});

it.each([false, true])(
  'keeps an oversized local edit out of history and syncs the next smaller edit (connected = %s)',
  async (connected) => {
    await room.open(project);
    room.edit(['renameProject', 'Prior pending edit']);
    if (connected) await radio.deliver(editor.channel, 'open');
    const before = reopened().revision;
    const baseline = { ...before, submission: 'batch' };
    const count = publish.mock.calls.length;
    radio.send.mockClear();
    expect(() =>
      room.edit(['applyEditor', baseline, { ...before, title: 'a'.repeat(1_425_001) }]),
    ).toThrow('saved on this device');
    expect(room.getSnapshot().error).toBeNull();
    expect(room.getSnapshot().current?.revision).toEqual(before);
    expect(reopened().revision).toEqual(before);
    expect(publish).toHaveBeenCalledTimes(count);
    expect(radio.sent(editor.channel)).toEqual([]);
    if (!connected) await radio.deliver(editor.channel, 'open');
    room.edit(['applyEditor', baseline, { ...before, title: 'Smaller' }]);
    const saved = reopened();
    expect(saved.revision.title).toBe('Smaller');
    expect(saved.pending).toHaveLength(2);
    expect(parseMessage(project, radio.sent(editor.channel).at(-1)!)).toEqual({
      type: 'have',
      ids: saved.revision.history,
    });
    const { id, bytes } = saved.pending[1];
    await radio.deliver(editor.channel, { type: 'want', id });
    expect(parseMessage(project, radio.sent(editor.channel).at(-1)!)).toEqual({
      type: 'record',
      id,
      bytes: encode(bytes),
    });
  },
);

function remoteEdits(titles: string[]) {
  const source = reopened();
  const replica = Replica.fromUpdate(source.update(source.revision.history[0]));
  for (const title of titles) replica.renameProject(title);
  return replica.pending.map((bytes) => ({
    type: 'record' as const,
    id: digest(bytes),
    bytes: encode(bytes),
  }));
}

it('verifies history once per bounded publication, then acknowledges the exact records', async () => {
  await room.open(project);
  const edits = remoteEdits(Array.from({ length: 1026 }, (_, i) => 'Title ' + i));
  const { channel } = editor;
  await radio.deliver(channel, 'open');
  await radio.deliver(channel, { type: 'have', ids: edits.map((edit) => edit.id) });
  publish.mockClear();
  const reads = jest.spyOn(File.prototype, 'bytesSync');
  try {
    for (const edit of edits) await radio.deliver(channel, edit);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish.mock.calls.map(([, , , staged]) => staged.length)).toEqual([1024, 2]);
    // Each new part is read once, plus one integrity pass over the current
    // history (just the seed at first, then the seed and 1,024 records).
    expect(reads).toHaveBeenCalledTimes(edits.length + 1 + 1025);
  } finally {
    reads.mockRestore();
  }
  const receipts = radio
    .sent(channel)
    .map((data) => parseMessage(project, data))
    .filter((frame) => frame?.type === 'saved');
  expect(receipts.map(({ id }) => id)).toEqual(edits.map((edit) => edit.id));
  expect(reopened().revision.title).toBe('Title 1025');
});

it('bounds buffered bytes and durably retains a large update waiting for its predecessor', async () => {
  await room.open(project);
  const [first, large, last] = remoteEdits(['First', 'x'.repeat(1024 * 1024), 'Last']);
  const { channel } = editor;
  await radio.deliver(channel, 'open');
  await radio.deliver(channel, { type: 'have', ids: [large.id, first.id, last.id] });
  radio.send.mockClear();
  await radio.deliver(channel, large);
  expect(radio.sent(channel).map((frame) => parseMessage(project, frame))).toEqual([
    { type: 'saved', id: large.id },
    { type: 'want', id: first.id },
  ]);
  expect(reopened().revision.title).toBe('Before');
  await radio.deliver(channel, first);
  await radio.deliver(channel, 'close');
  expect(reopened().revision.history).not.toContain(first.id);
  await radio.deliver(channel, 'open');
  await radio.deliver(channel, { type: 'have', ids: [large.id, first.id, last.id] });
  expect(parseMessage(project, radio.sent(channel).at(-1)!)).toEqual({
    type: 'want',
    id: first.id,
  });
  await radio.deliver(channel, first);
  await radio.deliver(channel, last);
  expect(reopened().revision.title).toBe('Last');
});

it('publishes receipt bursts once without clearing a requested but unconfirmed edit', async () => {
  await room.open(project);
  const { channel } = editor;
  await radio.deliver(channel, 'open');
  for (const title of ['First', 'Second', 'Last']) room.edit(['renameProject', title]);
  const edits = reopened().pending;
  for (const { id } of edits) await radio.deliver(channel, { type: 'want', id });
  publish.mockClear();
  await radio.deliver(channel, { type: 'saved', id: edits[0].id });
  expect(publish).not.toHaveBeenCalled();
  await radio.deliver(channel, { type: 'saved', id: edits[2].id });
  expect(publish).toHaveBeenCalledTimes(1);
  expect(reopened().pending).toEqual([edits[1]]);
});

it.each(['bad digest', 'disk full'])(
  'never acknowledges an uncommitted batch (%s)',
  async (failure) => {
    await room.open(project);
    const [first, last] = remoteEdits(['First', 'After']);
    const have = {
      type: 'have' as const,
      ids: [first.id, last.id],
      page: { offset: 0, more: false },
    };
    await radio.deliver(editor.channel, 'open');
    await radio.deliver(editor.channel, have);
    radio.send.mockClear();
    await radio.deliver(editor.channel, first);
    expect(radio.sent(editor.channel).map((data) => parseMessage(project, data))).toEqual([
      { type: 'want', id: last.id },
    ]);
    if (failure === 'disk full')
      publish.mockImplementationOnce(() => {
        throw new Error('ENOSPC');
      });
    await radio.deliver(
      editor.channel,
      failure === 'disk full' ? last : { ...last, bytes: first.bytes },
    );
    expect(radio.sent(editor.channel)).toHaveLength(1);
    expect(radio.links.has(editor.channel)).toBe(false);
    expect(reopened().revision.title).toBe('Before');
    expect(room.getSnapshot().error).toBeTruthy();

    jest.advanceTimersByTime(5000);
    expect(radio.links.has(editor.channel)).toBe(true);
    await radio.deliver(editor.channel, 'open');
    await radio.deliver(editor.channel, have);
    expect(parseMessage(project, radio.sent(editor.channel).at(-1)!)).toEqual({
      type: 'want',
      id: first.id,
    });
    await radio.deliver(editor.channel, first);
    radio.send.mockClear();
    await radio.deliver(editor.channel, last);
    expect(radio.sent(editor.channel).map((data) => parseMessage(project, data))).toEqual([
      { type: 'saved', id: first.id },
      { type: 'saved', id: last.id },
      { type: 'pageRead', offset: 2 },
    ]);
    expect(reopened().revision.title).toBe('After');
  },
);

it('restarts paging on reconnect, drains missing edits and keeps page flow separate from delivery', async () => {
  // Use a one-record page so every advertised ID has an actual file on disk.
  const limit = jest.replaceProperty(protocol, 'inventoryPageSize', 1);
  try {
    await room.open(project);
    const doc = reopened();
    const [seed] = doc.revision.history;
    const remote = PulseDocument.join(new Directory(root, 'peer'), doc.update(seed), () => {});
    remote.commit(['renameProject', 'Peer']);
    const [{ id, bytes }] = remote.pending;
    room.edit(['renameProject', 'Local']);
    const [pending] = reopened().pending;
    const { channel } = editor;
    const last = () => parseMessage(project, radio.sent(channel).at(-1)!);
    const first: Message = { type: 'have', ids: [seed], page: { offset: 0, more: true } };
    await radio.deliver(channel, 'open');
    expect(last()).toEqual(first);
    await radio.deliver(channel, 'close');
    await radio.deliver(channel, 'open');
    expect(last()).toEqual(first);
    await radio.deliver(channel, first);
    expect(last()).toEqual({ type: 'pageRead', offset: 1 });
    await radio.deliver(channel, { type: 'pageRead', offset: 1 });
    expect(last()).toEqual({ type: 'have', ids: [pending.id], page: { offset: 1, more: false } });
    await radio.deliver(channel, { type: 'pageRead', offset: 2 });
    expect(reopened().pending).toEqual([pending]);
    await radio.deliver(channel, { type: 'have', ids: [id], page: { offset: 1, more: false } });
    expect(last()).toEqual({ type: 'want', id });
    radio.send.mockClear();
    await radio.deliver(channel, { type: 'record', id, bytes: encode(bytes) });
    expect(radio.sent(channel).map((frame) => parseMessage(project, frame))).toEqual([
      { type: 'saved', id },
      { type: 'pageRead', offset: 2 },
    ]);
    expect(reopened().revision.history).toContain(id);
    expect(room.getSnapshot().current?.activity).toBe('Syncing');
    await radio.deliver(channel, { type: 'saved', id: pending.id });
    expect(reopened().pending).toHaveLength(0);
    expect(room.getSnapshot().current?.activity).toBe('Synced');
  } finally {
    limit.restore();
  }
});

it('retries a lost receipt on reconnect and clears only the records proven present', async () => {
  await room.open(project);
  await radio.deliver(editor.channel, 'open');
  room.edit(['renameProject', 'First']);
  const [first] = reopened().pending;
  await radio.deliver(editor.channel, { type: 'want', id: first.id });
  expect(parseMessage(project, radio.sent(editor.channel).at(-1)!)).toEqual({
    type: 'record',
    id: first.id,
    bytes: encode(first.bytes),
  });
  await radio.deliver(editor.channel, 'close'); // The peer saved the record, but its receipt was lost.
  room.edit(['renameProject', 'Second']);
  const [stillPending, second] = reopened().pending;
  expect(stillPending).toEqual(first);
  await radio.deliver(editor.channel, 'open');
  await radio.deliver(editor.channel, { type: 'have', ids: [first.id] });
  expect(reopened().pending).toEqual([second]);
  expect(reopened().revision.title).toBe('Second');
});

it('lets discovery retry a different network path and still supports cancellation', async () => {
  const invite = makeInvitation(Date.now());
  const pending = room.join(invite.code, 'Guest');
  await radio.deliver(invite.channel, 'error');
  expect(room.getSnapshot().joining).toBe(true);
  await radio.deliver(invite.channel, 'open');
  expect(radio.sent(invite.channel).map(parsePairing)).toEqual([{ type: 'identify' }]);
  const result = expect(pending).rejects.toThrow('cancelled');
  room.cancelJoin();
  await result;
  expect(radio.links.has(invite.channel)).toBe(false);
  await radio.deliver(invite.channel, 'open');
  expect(radio.sent(invite.channel)).toHaveLength(1);
});

it('keeps the Mac available when an editor cannot reach the owner’s phone', async () => {
  access = { ...owned(project, owner), self: editor, hosting: false };
  await room.open(project);
  await radio.deliver(editor.channel, 'open');
  const grants = grantsFor(members, editor.channel, Date.now());
  await radio.deliver(editor.channel, { type: 'routes', grants });
  const channel = grants[0].channel;
  await radio.deliver(channel, 'open');
  await radio.deliver(channel, { type: 'have', ids: reopened().revision.history });
  await radio.deliver(editor.channel, 'close');
  await radio.deliver(editor.channel, 'error');
  expect(room.getSnapshot()).toMatchObject({
    error: null,
    current: { host: 'Mac', owner: owner.name, status: 'Edits synced with connected devices' },
  });
});

it('keeps the owner available across the library while another document is being edited', async () => {
  room.dispose();
  const second = randomId();
  const otherFolder = new Directory(root, 'other');
  PulseDocument.create(otherFolder, { id: second, owner, title: 'Other', beats: [] });
  const self: Member = { ...key(), name: 'Me', role: 'editor' };
  const joined = { ...owned(second, owner), hosting: false, self };
  const records = new Map<string, Access>([
    [project, members],
    [second, joined],
  ]);
  const open = jest.fn((id: string) => PulseDocument.open(id === second ? otherFolder : folder));
  room = new RoomFamily(radio, {
    list: () => [project, second, randomId()],
    access: (id) => records.get(id) ?? null,
    open,
    save: (a) => records.set(a.id, a),
    join: () => {
      throw new Error('Unexpected join');
    },
    media: originals,
  });
  await room.start();
  expect(room.getSnapshot().current).toBeNull();
  expect(room.rooms()).toHaveLength(2);
  expect(room.membershipName()).toBe(''); // Owner and guest used different names.
  expect(radio.links.get(editor.channel)).toBe(true);
  expect(radio.links.get(self.channel)).toBe(false);
  await radio.deliver(editor.channel, 'open');
  await radio.deliver(self.channel, 'open');
  await room.open(project);
  const code = await room.invite('editor');
  const invite = parseInvitation(code, Date.now());
  await room.open(second);
  await room.start();
  expect(open).toHaveBeenCalledTimes(2);
  expect(room.getSnapshot().current).toMatchObject({ id: second, ownerConnected: true });
  const changed = jest.fn();
  room.subscribe(changed);
  radio.send.mockClear();
  room.get(project)!.edit(['renameProject', 'Updated']);
  expect(changed).toHaveBeenCalled();
  expect(room.getSnapshot().projects).toContainEqual({
    id: project,
    title: 'Updated',
    owner: owner.name,
  });
  expect(room.getSnapshot().current?.revision.title).toBe('Other');
  expect(parseMessage(project, radio.sent(editor.channel)[0])?.type).toBe('have');
  expect(radio.sent(self.channel)).toEqual([]);

  room.setActive(false);
  expect(radio.links.size).toBe(0);
  room.setActive(true);
  expect(radio.links.get(editor.channel)).toBe(true);
  expect(radio.links.get(self.channel)).toBe(false);
  await radio.deliver(invite.channel, { type: 'identify' });
  await radio.deliver(invite.channel, { type: 'join', name: 'Guest' });
  expect(records.get(project)!.members.at(-1)?.name).toBe('Guest');
  expect(records.get(second)).toBe(joined);
  expect(room.getSnapshot().current?.id).toBe(second);
  await room.leave();
  room.dispose();
  await room.start();
  expect(radio.links.has(editor.channel)).toBe(true);
  expect(radio.links.has(self.channel)).toBe(false);
  expect(room.get(second)?.getSnapshot().current?.left).toBe(true);
});

it('joins once with the test scheme and uses only the saved member key through expiry and app restart', async () => {
  room.dispose();
  const token = makeInvitation(Date.now());
  const doc = reopened();
  const seed = doc.update(doc.revision.history[0]);
  const destination = new Directory(root, 'guest');
  let saved: Access | null = null;
  const persist = jest.fn((record: Access) => {
    saved = record;
  });
  room = new RoomFamily(radio, {
    list: () => (saved ? [project] : []),
    access: () => saved,
    open: () => PulseDocument.open(destination),
    save: persist,
    join: (_, initial, check) => PulseDocument.join(destination, initial, check),
    media: originals,
  });
  const joining = room.join(token.code.replace('pulsecam:', 'pulsenearby:'), editor.name);
  await radio.deliver(token.channel, 'open');
  await radio.deliver(token.channel, { type: 'identified', project, role: editor.role });
  await radio.deliver(token.channel, {
    type: 'welcome',
    project,
    owner,
    member: editor,
    seed: encode(seed),
  });
  await joining;
  expect(room.getSnapshot().current?.id).toBe(project);
  expect([...radio.links]).toEqual([[editor.channel, false]]);
  expect(room.membershipName()).toBe(editor.name);
  expect(persist).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(persist.mock.calls)).not.toContain(token.secret);
  room.dispose();
  expect(radio.links.size).toBe(0);
  jest.setSystemTime(Date.now() + lease * 3);
  await room.start();
  expect([...radio.links]).toEqual([[editor.channel, false]]);
  await radio.deliver(editor.channel, 'open');
  expect(room.get(project)?.getSnapshot().current?.ownerConnected).toBe(true);
  await radio.deliver(editor.channel, { type: 'removed' });
  expect(radio.links.size).toBe(0);
  room.dispose();
  await room.start();
  expect(radio.links.size).toBe(0);
  expect(room.get(project)?.getSnapshot().current?.left).toBe(true);
});

it('resumes only a matching unclaimed invitation after a failed permission save and restart', async () => {
  room.dispose();
  const id = randomId();
  const source = PulseDocument.create(new Directory(root, 'source'), {
    id,
    owner,
    title: 'Invited',
    beats: [],
  });
  const seed = encode(source.update(source.revision.history[0]));
  const enroll = async (member: Member, expectedError?: string, welcomeOwner = owner) => {
    const token = makeInvitation(Date.now());
    const joining = room.join(token.code, member.name);
    const result = expectedError ? expect(joining).rejects.toThrow(expectedError) : joining;
    await radio.deliver(token.channel, 'open');
    await radio.deliver(token.channel, { type: 'identified', project: id, role: member.role });
    if (radio.links.has(token.channel))
      await radio.deliver(token.channel, {
        type: 'welcome',
        project: id,
        owner: welcomeOwner,
        member,
        seed,
      });
    await result;
    expect(
      radio
        .sent(token.channel)
        .map(parsePairing)
        .map((frame) => frame.type),
    ).toEqual(
      expectedError === 'already on this device'
        ? ['identify']
        : expectedError
          ? ['identify', 'join']
          : ['identify', 'join', 'accepted'],
    );
  };
  room = new RoomFamily(radio, {
    ...localStore,
    save: () => {
      throw new Error('Keychain unavailable');
    },
  });
  await enroll(editor, 'Couldn’t join');
  expect(localStore.access(id)).toBeNull();
  expect(radio.links.size).toBe(0);
  expect(localStore.open(id).revision.title).toBe('Invited');
  room.dispose();
  room = new RoomFamily(radio, localStore);
  await room.start();
  expect(room.get(id)).toBeUndefined();
  publish.mockClear();
  await enroll(editor, 'Couldn’t join', { ...owner, id: randomId() });
  expect(localStore.access(id)).toBeNull();
  const retry = { ...editor, ...key() };
  await enroll(retry);
  expect(localStore.access(id)?.self).toEqual(retry);
  expect([...radio.links]).toEqual([[retry.channel, false]]);
  await enroll(editor, 'already on this device');
  expect(localStore.access(id)?.self).toEqual(retry);
  expect(publish).not.toHaveBeenCalled();
});

it('will not replace or stop another timeline’s transport when given its own invitation', async () => {
  await room.open(project);
  const code = await room.invite('editor');
  const token = parseInvitation(code, Date.now());
  expect(() => room.join(code, 'Self')).toThrow('another device');
  expect(radio.links.get(token.channel)).toBe(true);
  expect(room.getSnapshot().joining).toBe(false);
  // A URL may arrive before iOS has reactivated the owner’s listener.
  room.setActive(false);
  const rejected = expect(room.join(code, 'Self')).rejects.toThrow('Couldn’t join');
  room.setActive(true);
  await rejected;
  expect(radio.links.get(token.channel)).toBe(true);
  await radio.deliver(token.channel, { type: 'identify' });
  await radio.deliver(token.channel, { type: 'join', name: 'Real editor' });
  expect(access.members.at(-1)?.name).toBe('Real editor');
});

it('keeps a recovered revision visible without starting links, changing permission or accepting edits', async () => {
  room.dispose();
  const dir = new Directory(root, 'drafts', project);
  PulseDocument.create(dir, { id: project, owner, title: 'Before', beats: [] });
  localStore.save(members);
  const current = new File(dir, 'pulse.yaml');
  const previous = new File(dir, 'pulse.yaml.previous');
  current.moveSync(previous);
  room = new RoomFamily(radio, localStore);
  await room.start();
  expect(room.rooms()).toHaveLength(1);
  expect(room.membershipName()).toBe(owner.name);
  await room.open(project);
  expect(room.getSnapshot().current).toMatchObject({
    recovered: true,
    left: true,
    hosting: false,
    revision: { title: 'Before' },
  });
  expect(radio.links.size).toBe(0);
  expect(() => room.edit(['renameProject', 'Lost'])).toThrow('read-only');
  expect(() => room.edit(['enableHistory'])).toThrow('read-only');
  expect(() => room.get(project)!.earlierDeletions()).toThrow('read-only');
  await expect(room.invite('editor')).rejects.toThrow('read-only');
  await expect(room.revoke(editor.channel)).rejects.toThrow('read-only');
  await expect(room.setHosting(true)).rejects.toThrow('read-only');
  await expect(room.leave()).rejects.toThrow('read-only');
  expect(localStore.access(project)).toEqual(members);
  expect(new File(dir, 'pulse.yaml').exists).toBe(false);
  expect(previous.exists).toBe(true);
});

it('skips copied and damaged projects and respects a saved pause when restoring the others', async () => {
  room.dispose();
  const healthy = randomId();
  const paused = randomId();
  const copied = randomId();
  const damaged = randomId();
  for (const id of [healthy, paused, copied, damaged]) {
    const dir = new Directory(root, 'drafts', id);
    PulseDocument.create(dir, { id, owner, title: 'Project', beats: [] });
    if (id === copied) continue;
    localStore.save({ ...members, id, hosting: id !== paused });
    if (id === damaged) new File(dir, 'pulse.yaml').write('Interrupted transfer');
  }
  room = new RoomFamily(radio, localStore);
  await room.start();
  expect(room.getSnapshot().error).toContain('retained');
  expect(room.get(copied)).toBeUndefined();
  expect(room.get(damaged)).toBeUndefined();
  expect(room.get(paused)?.getSnapshot().current?.hosting).toBe(false);
  await radio.deliver(editor.channel, 'open');
  expect(room.get(healthy)?.getSnapshot().current?.peers[0].connected).toBe(true);
  expect(room.get(paused)?.getSnapshot().current?.peers[0].connected).toBe(false);
});

it('rechecks linked browsing permission before admitting an editor and leaves other invitations alone', async () => {
  await room.open(project);
  const manual = parseInvitation(await room.invite('editor'), Date.now());
  let allowed = true;
  const token = parseInvitation(
    await room.get(project)!.invite('editor', () => allowed),
    Date.now(),
  );
  await radio.deliver(token.channel, { type: 'identify' });
  allowed = false;
  await radio.deliver(token.channel, { type: 'join', name: 'Tablet' });
  expect(saveAccess).not.toHaveBeenCalled();
  expect(radio.links.has(token.channel)).toBe(false);
  expect(radio.links.has(manual.channel)).toBe(true);
  expect(radio.sent(token.channel).map(parsePairing)).toEqual([
    { type: 'identified', project, role: 'editor' },
  ]);
});

it('keeps the current room selected when another device starts sharing a private draft', async () => {
  await room.open(project);
  const second = randomId();
  const doc = PulseDocument.create(new Directory(root, 'second'), {
    id: second,
    owner,
    title: 'Second',
    beats: [],
  });
  room.useNew(doc, false);
  expect(room.getSnapshot().current?.id).toBe(project);
  expect(room.get(second)?.getSnapshot().current?.role).toBe('owner');
});

it.each(['project', 'owner'] as const)(
  'refuses a linked handoff for a different %s',
  async (mismatch) => {
    const token = makeInvitation(Date.now());
    const id = randomId();
    const joining = room.join(token.code, editor.name, 'editor', {
      project: mismatch === 'project' ? randomId() : id,
      owner: randomId(),
    });
    const rejected = expect(joining).rejects.toThrow('Couldn’t join');
    await radio.deliver(token.channel, 'open');
    await radio.deliver(token.channel, { type: 'identified', project: id, role: 'editor' });
    if (mismatch === 'owner') {
      await radio.deliver(token.channel, {
        type: 'welcome',
        project: id,
        owner,
        member: editor,
        seed: encode(new Uint8Array([1])),
      });
    } else expect(radio.sent(token.channel).map(parsePairing)).toEqual([{ type: 'identify' }]);
    await rejected;
    expect(saveAccess).not.toHaveBeenCalled();
  },
);
