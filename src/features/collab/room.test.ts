import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { Directory, File } from 'expo-file-system';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { commitPulseRevision } from '@/core/commit-pulse-revision';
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
import type { NearbyEvent, NearbyTransport } from './nearby';
import { originals } from './originals';
import { encode, parseMessage, parsePairing, wire, type Message, type Pairing } from './protocol';
import { Room } from './room';

jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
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
  deliver(channel: string, frame: 'open' | 'close' | 'error' | Pairing | Message, id = project) {
    if (typeof frame === 'string') this.receive!({ channel, type: frame });
    else {
      const data = wire(
        frame.type === 'join' || frame.type === 'accepted' || frame.type === 'welcome'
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
let room: Room;
let access: Access;
const read = jest.fn<typeof originals.read>();
const publish = jest.mocked(commitPulseRevision);
const reopened = () => PulseDocument.open(folder);

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  root = mkdtempSync(join(tmpdir(), 'pulse-room-'));
  folder = new Directory(root, 'local');
  radio = new Radio();
  access = members;
  read.mockReset().mockReturnValue(null);
  // Only the native publication syscall is replaced. Reopen real YAML and Yjs files.
  publish
    .mockReset()
    .mockImplementation((uri, _expected, next) => new File(uri, 'pulse.yaml').write(next));
  PulseDocument.create(folder, { id: project, owner, title: 'Before', beats: [] });
  room = new Room(radio, {
    access: (id) => (id === project ? access : null),
    save: (next) => {
      access = next;
    },
    open: reopened,
    join: () => {
      throw new Error('Unexpected join');
    },
    list: () => [project],
    media: { ...originals, read },
  });
  await room.start();
});

afterEach(() => {
  room.dispose();
  jest.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

it('issues one member credential per invitation and rejects duplicate claims before and after acceptance', async () => {
  await room.open(project);
  const code = await room.invite('editor');
  const token = parseInvitation(code, Date.now());
  const claim = { type: 'join', name: 'Guest' } as const;
  await radio.deliver(token.channel, claim);
  await radio.deliver(token.channel, claim);
  await radio.deliver(token.channel, { type: 'accepted' });
  await radio.deliver(token.channel, claim);
  const replies = radio.sent(token.channel).map(parsePairing);
  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({ type: 'welcome', member: { name: 'Guest', role: 'editor' } });
  expect(access.members).toHaveLength(members.members.length + 1);
  expect(radio.links.has(token.channel)).toBe(false);
  const snapshot = JSON.stringify(room.getSnapshot());
  expect(snapshot).not.toContain(token.secret);
  for (const member of access.members) expect(snapshot).not.toContain(member.secret);
});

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
  await expect(room.invite('host')).rejects.toThrow(/owner/);
  await expect(room.revoke(mac.channel)).rejects.toThrow(/owner/);
  await expect(room.setHosting(true)).rejects.toThrow(/owner/);
  expect([...radio.links]).toEqual([[editor.channel, false]]);
  expect(room.getSnapshot().current?.hosting).toBe(false);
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

it('expires an isolated Mac’s editor route without blocking local edits or reconnection to the owner', async () => {
  access = { ...owned(project, owner), self: mac };
  await room.open(project);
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

it.each(['bad digest', 'disk full'])(
  'never acknowledges an uncommitted record (%s)',
  async (failure) => {
    await room.open(project);
    const doc = reopened();
    const seed = doc.update(doc.revision.history[0]);
    const remote = PulseDocument.join(new Directory(root, 'peer'), seed, () => {});
    remote.commit(['renameProject', 'After']);
    const [{ id, bytes }] = remote.pending;
    await radio.deliver(editor.channel, 'open');
    await radio.deliver(editor.channel, { type: 'have', ids: [id] });
    expect(parseMessage(project, radio.sent(editor.channel).at(-1)!)).toEqual({ type: 'want', id });
    radio.send.mockClear();
    if (failure === 'disk full')
      publish.mockImplementationOnce(() => {
        throw new Error('ENOSPC');
      });
    else bytes[0] ^= 1;
    await radio.deliver(editor.channel, { type: 'record', id, bytes: encode(bytes) });
    expect(
      radio.sent(editor.channel).map((data) => parseMessage(project, data).type),
    ).not.toContain('saved');
    expect(radio.links.has(editor.channel)).toBe(false);
    expect(reopened().revision.title).toBe('Before');
    expect(room.getSnapshot().error).toBeTruthy();

    await room.open(project);
    await radio.deliver(editor.channel, 'open');
    await radio.deliver(editor.channel, { type: 'have', ids: [id] });
    await radio.deliver(editor.channel, {
      type: 'record',
      id,
      bytes: encode(remote.pending[0].bytes),
    });
    expect(parseMessage(project, radio.sent(editor.channel).at(-1)!)).toEqual({
      type: 'saved',
      id,
    });
    expect(reopened().revision.title).toBe('After');
  },
);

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
  expect(radio.sent(invite.channel).map(parsePairing)).toEqual([{ type: 'join', name: 'Guest' }]);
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
