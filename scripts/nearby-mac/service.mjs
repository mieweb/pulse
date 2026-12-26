import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  beatMetadata,
  cutBounds,
  holdDuration,
  projectMetadata,
} from '../../src/features/collab/editor-metadata';
import { RoomFamily } from '../../src/features/collab/room-family';
import { presenceIdentity } from '../../src/features/collab/presence-identity';
import { randomId, accessSchema } from '../../src/features/collab/access';
import { PulseDocument } from '../../src/features/collab/document';
import { originals, projectFolder, stageOriginal } from '../../src/features/collab/originals';
import { cleanDisplayText } from '../../src/utils/display-text';
import { libraryLock, recordingChanged, resources, root } from './storage.mjs';

if (libraryLock === null) {
  const error =
    'The shared library is busy or unavailable. Quit all copies of Pulse Desktop and Pulse Nearby, then reopen the app.';
  fs.writeSync(1, JSON.stringify({ projects: [], fatal: true, error }) + '\n');
  process.exit(1);
}

const transport = spawn(join(resources, 'nearby'), [root], {
  stdio: ['pipe', 'pipe', 'inherit', libraryLock],
});
const send = (frame) => transport.stdin.write(JSON.stringify(frame) + '\n');
const events = createInterface({ input: transport.stdout });
let measured = false;
const nearby = {
  available: true,
  subscribe(fn) {
    const receive = (line) => {
      const event = JSON.parse(line);
      if (process.env.PULSE_NEARBY_STATS === '1' && event.type === 'received')
        console.error('PULSE_STATS ' + JSON.stringify({ mode: 'received', offset: event.offset }));
      fn(event);
    };
    events.on('line', receive);
    return () => events.off('line', receive);
  },
  start(channel, secret, listen, media) {
    const binary = media && process.env.PULSE_NEARBY_LEGACY !== '1';
    send({ op: binary ? 'startMedia' : 'start', channel, secret, listen, presence: binary });
  },
  send(channel, data) {
    if (process.env.PULSE_NEARBY_STATS === '1' && !measured) {
      const type = JSON.parse(data).message?.type;
      if (type === 'streamInfo' || type === 'read') {
        measured = true;
        console.error(
          'PULSE_STATS ' + JSON.stringify({ mode: type === 'read' ? 'legacy' : 'binary' }),
        );
      }
    }
    send({ op: 'send', channel, data });
  },
  receiveMedia: (channel, transfer, uri, offset, total) =>
    send({ op: 'receiveMedia', channel, transfer, uri, offset, total }),
  sendMedia: (channel, transfer, uri, offset, total, expires) =>
    send({ op: 'sendMedia', channel, transfer, uri, offset, total, expires }),
  stop: (channel) => send({ op: 'stop', channel }),
};

// A private directory outside drafts keeps membership out of project copies.
const permissions = join(root, 'Access');
fs.mkdirSync(permissions, { recursive: true, mode: 0o700 });
const accessPath = (id) => {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error();
  return join(permissions, id);
};
const store = {
  save(value) {
    const target = accessPath(value.id);
    const temp = target + '.' + randomId();
    fs.writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, target);
    const fd = fs.openSync(permissions, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  },
  access(id) {
    if (!fs.existsSync(accessPath(id))) return null;
    const record = accessSchema.parse(JSON.parse(fs.readFileSync(accessPath(id), 'utf8')));
    if (record.id !== id) throw new Error();
    return record;
  },
  list: () => fs.readdirSync(permissions).filter((name) => /^[a-f0-9]{32}$/.test(name)),
  open: (id) => PulseDocument.open(projectFolder(id)),
  join: (id, seed, check) => PulseDocument.join(projectFolder(id), seed, check),
  media: originals,
};
const room = new RoomFamily(nearby, store);
const output = (value) => process.stdout.write(JSON.stringify(value) + '\n');

// The service can host every enrolled project while the window edits just one.
// Playhead samples never republish the cut or touch media on disk.
let watching;
function stopWatching() {
  if (!watching) return;
  watching.unsubscribe();
  watching.presence.setLocal(null);
  watching = undefined;
}
function focusWindow(project, focus) {
  const current = room.getSnapshot().current;
  if (!current || project !== current.id || current.left || current.recovered) return;
  if (!focus) return watching?.presence.setLocal(null);
  const { presence } = room.get(project);
  if (!watching) {
    const report = () => {
      const { peers, events } = presence.getSnapshot();
      output({
        project,
        here: peers.map(({ id, name, focus }) => ({
          id,
          name: cleanDisplayText(name, 60) ?? 'Editor',
          focus,
          ...presenceIdentity(id, name),
        })),
        events: events.slice(0, 4).map((event) => ({
          ...event,
          name: cleanDisplayText(event.name, 60) ?? 'Editor',
        })),
      });
    };
    watching = { project, presence, unsubscribe: presence.subscribe(report) };
    report();
  }
  presence.setLocal(focus);
}

function previewSettings(project, beat, metadata) {
  const edit = metadata?.edit;
  const muted = !!(project?.sourceAudioMuted || edit?.muted || metadata?.bakedFrom?.muted);
  let unavailable = null;
  if (edit?.rotation || edit?.flipped || edit?.crop)
    unavailable = 'This beat has a crop, rotation or flip.';
  else if (metadata?.stabilization) unavailable = 'This beat uses stabilization.';
  else if (metadata?.stillImage || holdDuration(metadata, beat.endMs))
    unavailable = 'This beat contains a still image or a held frame.';
  else if (metadata?.spotlights?.length) unavailable = 'This beat includes callouts.';
  else if (
    project?.burnCaptions &&
    !project.captionsOff &&
    (beat.caption || metadata?.transcripts.length || project.merged)
  )
    unavailable = 'This project renders captions over the picture.';
  else if (project && !project.voiceoverMuted && project.voiceovers.some((take) => !take.muted))
    unavailable = 'This project includes a narration mix.';
  return { muted, speed: edit?.speed ?? 1, unavailable };
}

function publish(error) {
  const snapshot = room.getSnapshot();
  const current = snapshot.current;
  if (watching && (current?.id !== watching.project || current.left || current.recovered))
    stopWatching();
  const state = { ...snapshot, error: error ?? snapshot.error };
  if (current) {
    const { title, beats } = current.revision;
    const project = projectMetadata(current.revision.editor);
    state.current = {
      ...current,
      folder: projectFolder(current.id).path,
      revision: {
        version: current.revision.revision,
        title,
        beats: beats.map(({ editor, ...beat }) => {
          const preview = previewSettings(project, beat, beatMetadata(editor));
          return {
            ...beat,
            bounds: cutBounds(editor, beat.sourceDurationMs),
            preview,
            uri: preview.unavailable ? null : room.mediaUri(beat.assetId),
          };
        }),
      },
    };
  }
  output(state);
}
room.subscribe(() => publish());

// The sidebar can open a different project before SwiftUI replaces the old toolbar.
const projectChanged = new Error('The project changed. Review the current project and try again.');
function editTarget(project) {
  const current = room.getSnapshot().current;
  if (!current || current.left || current.id !== project) throw projectChanged;
  return current;
}

async function command(message) {
  const { op } = message;
  switch (op) {
    case 'join':
      await room.join(message.code, message.displayName);
      if (message.requestId) output({ requestId: message.requestId, saved: true });
      return;
    case 'open':
      return room.open(message.id);
    case 'focus':
      return focusWindow(message.project, message.focus);
    case 'edit': {
      const { requestId, project, version } = message;
      const current = editTarget(project);
      // A peer can commit between the sheet's last snapshot and this command.
      // Check and edit in the same synchronous turn, with no intervening I/O.
      if (requestId && current.revision.revision !== version)
        return output({
          requestId,
          saved: false,
          error: 'The timeline changed. Review the latest version and try again.',
        });
      if (
        ![
          'renameProject',
          'rename',
          'placeAfter',
          'trim',
          'setCaption',
          'remove',
          'undo',
          'redo',
        ].includes(message.command[0])
      )
        throw new Error();
      room.edit(message.command);
      // Room.edit returns only after the native writer has committed the document.
      if (requestId) output({ requestId, saved: true });
      return;
    }
    case 'leave':
      editTarget(message.project);
      return room.leave();
    case 'setHosting':
      editTarget(message.project);
      return room.setHosting(!!message.enabled);
    case 'cancelJoin':
      return room.cancelJoin();
    case 'addVideo': {
      const { project } = message;
      if (editTarget(project).recovered) throw projectChanged;
      if (!Number.isFinite(message.durationMs) || message.durationMs <= 0) throw new Error();
      const { path, recordingIdentity } = message;
      const source = recordingIdentity === undefined ? path : { path, recordingIdentity };
      const assetId = await stageOriginal(project, source);
      const target = editTarget(project);
      if (target.recovered) throw projectChanged;
      const { beats } = target.revision;
      room.edit(
        [
          'insertAfter',
          {
            id: randomId(),
            assetId,
            title: 'Beat ' + (beats.length + 1),
            sourceDurationMs: message.durationMs,
          },
          beats.at(-1)?.id ?? null,
        ],
        ['media/' + assetId],
      );
      if (message.requestId) output({ requestId: message.requestId, saved: true });
      return;
    }
    default:
      if (process.env.PULSE_FIXTURE_ROOT && process.env.PULSE_NEARBY_TEST === '1')
        return fixture(message);
      throw new Error();
  }
}
async function fixture(message) {
  if (message.op === 'fixture') {
    const id = randomId();
    const assetId = await stageOriginal(id, message.path);
    room.useNew(
      PulseDocument.create(
        projectFolder(id),
        {
          id,
          title: 'Interview',
          owner: { id: randomId(), name: 'Test owner' },
          beats: [{ id: 'A', title: 'Opening', assetId, sourceDurationMs: 10000 }],
        },
        ['media/' + assetId],
      ),
    );
  } else if (message.op === 'fixtureEditor') {
    const before = room.getSnapshot().current.revision;
    room.edit([
      'applyEditor',
      before,
      {
        ...before,
        editor: JSON.stringify(message.project),
        beats: before.beats.map((beat) => ({ ...beat, editor: JSON.stringify(message.beat) })),
      },
    ]);
  } else if (message.op === 'invite') output({ invitation: await room.invite(message.role) });
  else if (message.op === 'revoke') await room.revoke(message.channel);
  else if (message.op === 'foreground') room.setActive(message.active);
}
async function main() {
  await room.start();
  const projects = room.getSnapshot().projects;
  if (projects.length === 1) await room.open(projects[0].id);
  const requests = createInterface({ input: process.stdin });
  requests.on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    command(message).catch((cause) => {
      let error = 'Unable to complete the change. Check the project and storage space.';
      if (cause === projectChanged || cause === recordingChanged) error = cause.message;
      else if (message.op === 'join')
        error = 'Couldn’t join. Check that the invitation is current and the owner is nearby.';
      else if (message.op === 'edit' && message.requestId)
        error =
          'Could not save your edit. Check the project and available storage, then try again.';
      if (['edit', 'join', 'addVideo'].includes(message.op) && message.requestId)
        return output({ requestId: message.requestId, saved: false, error });
      publish(error);
    });
  });
  requests.on('close', () => {
    stopWatching();
    room.dispose();
    transport.stdin.end();
  });
}
transport.stdin.on('error', () => {});
transport.on('exit', () => {
  if (!process.stdin.readableEnded) publish('The nearby service stopped. Quit and reopen the app.');
});
main().catch(() => {
  publish('The shared library could not be opened.');
  transport.stdin.end();
});
