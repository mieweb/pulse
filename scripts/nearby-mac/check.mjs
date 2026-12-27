// Three independent service processes, each with its own Swift transport, C++ writer and
// temporary library. Test-only commands are compiled out of the distributable companion.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  renameSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'pulse-nearby-'));
const app = join(root, 'Fixture.app');
const devices = new Set();
const movie = join(root, 'sample.mp4');
writeFileSync(movie, randomBytes(3 * 128 * 1024 + 27));

function device(name) {
  const child = spawn(process.execPath, [join(app, 'Contents/Resources/service.cjs')], {
    env: { ...process.env, PULSE_NEARBY_TEST: '1', PULSE_FIXTURE_ROOT: join(root, name) },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let state, invitation, activity;
  let projectErrors;
  const replies = new Map();
  createInterface({ input: child.stdout }).on('line', (line) => {
    const frame = JSON.parse(line);
    if (frame.invitation) invitation = frame.invitation;
    else if (frame.here) activity = frame;
    else if (frame.requestId) replies.set(frame.requestId, frame);
    else if (frame.error && projectErrors) projectErrors.push(frame);
    else state = frame;
  });
  const d = {
    get state() {
      return state?.current;
    },
    send(op, fields = {}) {
      child.stdin.write(JSON.stringify({ op, ...fields }) + '\n');
    },
    edit(command) {
      d.send('edit', { command, project: d.state.id });
    },
    focus(focus) {
      d.send('focus', { project: d.state.id, focus });
    },
    get activity() {
      return activity?.project === d.state?.id ? activity : undefined;
    },
    async rejectStale(...commands) {
      // Deliver the switch and action in one turn, before the UI could see the new selection.
      projectErrors = [];
      child.stdin.write(commands.map((m) => JSON.stringify(m) + '\n').join(''));
      for (let n = 0; n < 200; n++) {
        if (projectErrors.length) {
          const [failure] = projectErrors;
          projectErrors = undefined;
          assert.match(failure.error, /project changed/);
          return failure.current;
        }
        await delay(25);
      }
      throw new Error('Action on a different project was not rejected');
    },
    async request(op, fields) {
      const requestId = randomUUID();
      d.send(op, { ...fields, requestId });
      for (let n = 0; n < (op === 'join' ? 1200 : 200); n++) {
        if (replies.has(requestId)) return replies.get(requestId);
        await delay(25);
      }
      throw new Error('Missing correlated ' + op + ' reply');
    },
    save(command, version = d.state.revision.version) {
      return d.request('edit', { command, project: d.state.id, version });
    },
    async until(label, check) {
      for (let i = 0; i < 600; i++) {
        if (child.exitCode !== null) throw new Error('Process quit during ' + label);
        if (state?.error) throw new Error(name + ' ' + label + ' ' + state.error);
        if (state && check(state.current, state.projects)) return;
        await delay(50);
      }
      throw new Error(
        name + ' timeout during ' + label + ' ' + (state?.current?.status ?? 'no session'),
      );
    },
    async pair(target, role, displayName) {
      invitation = null;
      d.send('invite', { role });
      await d.until('invite', () => invitation);
      const joined = await target.request('join', { code: invitation, displayName });
      assert.equal(joined.saved, true);
      await target.until(
        'pair',
        (s) => s?.id === d.state.id && s.role === role && s.owner === 'Test owner',
      );
      await target.until('download', (s) => s.revision.beats[0]?.uri);
      assert.deepEqual(
        readFileSync(fileURLToPath(target.state.revision.beats[0].uri)),
        readFileSync(movie),
      );
    },
    async stop() {
      devices.delete(d);
      if (child.exitCode !== null) return;
      const exited = once(child, 'exit');
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGTERM'), 5000);
      await exited;
      clearTimeout(timer);
    },
  };
  devices.add(d);
  return d;
}

// Keep exactly one writer alive after the UI pipe closes and Node is killed.
// Use the real service and flock helper, with a gate at the writer's entry point.
async function checkWriterLock(writer) {
  const bin = mkdtempSync(join(root, 'writer-'));
  const env = { ...process.env, PULSE_NEARBY_TEST: '1', PULSE_FIXTURE_ROOT: join(bin, 'library') };
  const service = join(bin, 'service.cjs');
  copyFileSync(join(app, 'Contents/Resources/service.cjs'), service);
  copyFileSync(join(app, 'Contents/Resources/commit'), join(bin, 'commit.native'));
  const gate = `#!/bin/bash
if [ "$1" = "--lock-library" ]; then exec "$0.native" "$@"; fi
: > "$0.ready"
for i in {1..200}; do
  [ -e "$0.release" ] && exit 0
  sleep 0.05
done
exit 1
`;
  writeFileSync(join(bin, 'commit'), gate, { mode: 0o700 });
  writeFileSync(join(bin, 'nearby'), writer === 'nearby' ? gate : '#!/bin/sh\nexit 0\n', {
    mode: 0o700,
  });
  const reopen = () =>
    spawnSync(process.execPath, [service], { env, input: '', encoding: 'utf8', timeout: 3000 });
  const assertBusy = () => {
    const result = reopen();
    assert.equal(result.status, 1, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.equal(response.fatal, true);
    assert.match(response.error, /library is busy/);
  };
  const child = spawn(process.execPath, [service], { env, stdio: ['pipe', 'ignore', 'inherit'] });
  const exited = once(child, 'exit');
  try {
    if (writer === 'commit')
      child.stdin.write(JSON.stringify({ op: 'fixture', path: movie }) + '\n');
    const ready = join(bin, writer + '.ready');
    for (let i = 0; i < 200 && !existsSync(ready); i++) await delay(25);
    assert.ok(existsSync(ready), writer + ' did not start');
    child.stdin.end();
    assertBusy();
    child.kill('SIGKILL');
    assert.equal((await exited)[1], 'SIGKILL');
    assertBusy();
  } finally {
    child.kill('SIGKILL');
    await exited;
    writeFileSync(join(bin, writer + '.release'), '');
  }
  let result;
  for (let i = 0; i < 30; i++) {
    await delay(50);
    result = reopen();
    if (result.status === 0) break;
  }
  assert.equal(result.status, 0, result.stderr || result.stdout);
  console.log('Library stayed locked through UI and service exit until ' + writer + ' exited.');
}

async function checkPreviews(phone, editor, id) {
  for (const d of [phone, editor]) {
    d.send('open', { id });
    await d.until('preview project', (s) => s?.id === id && s.revision.beats[0].uri);
  }
  const transform = { speed: 1, muted: false, flipped: false, rotation: 0, crop: null };
  const change = async (beat, sourceAudioMuted = false) => {
    const before = editor.state.revision.version;
    phone.send('fixtureEditor', {
      project: {
        description: null,
        descriptionGenerated: false,
        isSummary: false,
        summaryCutoffAt: null,
        captionY: null,
        burnCaptions: false,
        sourceAudioMuted,
        voiceoverMuted: false,
        captionsOff: false,
        lastClipNumber: 1,
        createdAt: 1,
        voiceovers: [],
        merged: null,
      },
      beat: {
        addedAt: 1,
        label: null,
        voiceoverLineage: null,
        edit: null,
        hold: null,
        bakedFrom: null,
        stillImage: null,
        stabilization: null,
        stabilizationSource: null,
        captionEdit: null,
        transcripts: [],
        spotlights: null,
        ...beat,
      },
    });
    await editor.until('remote preview settings', (s) => s.revision.version !== before);
    return editor.state.revision.beats[0];
  };
  const fast = await change({ edit: { ...transform, muted: true, speed: 2 } });
  assert.deepEqual(fast.preview, { muted: true, speed: 2, unavailable: null });
  assert.equal(fast.durationMs, 5000);
  const slow = await change({ edit: { ...transform, speed: 0.5 } }, true);
  assert.deepEqual(slow.preview, { muted: true, speed: 0.5, unavailable: null });
  assert.equal(slow.durationMs, 20000);
  const baked = await change({
    bakedFrom: { assetId: fast.assetId, durationMs: 10000, muted: true },
  });
  assert.equal(baked.preview.muted, true);
  const cropped = await change({ edit: { ...transform, crop: { x: 0, y: 0, w: 0.5, h: 1 } } });
  assert.match(cropped.preview.unavailable, /crop/);
  assert.equal(cropped.uri, null);
  const held = await change({ hold: { atMs: 10000, ms: 750 } });
  assert.match(held.preview.unavailable, /held frame/);
  assert.equal(held.uri, null);
  const restored = await change({});
  assert.deepEqual(restored.preview, { muted: false, speed: 1, unavailable: null });
  assert.equal(restored.uri, fast.uri);
  console.log(
    'Remote speed, beat/project/baked mutes and unsupported effects reached the Mac preview.',
  );
}

try {
  const windowCheck = join(root, 'window-check');
  execFileSync(
    'swiftc',
    [
      '-swift-version',
      '5',
      '-parse-as-library',
      '-D',
      'PULSE_NEARBY_CHECK',
      '-D',
      'PULSE_DESKTOP',
      '-framework',
      'AVKit',
      '-target',
      `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos14.0`,
      fileURLToPath(new URL('./DesktopWindow.swift', import.meta.url)),
      fileURLToPath(new URL('./Devices.swift', import.meta.url)),
      fileURLToPath(new URL('./Window.swift', import.meta.url)),
      fileURLToPath(new URL('./WindowCheck.swift', import.meta.url)),
      '-o',
      windowCheck,
    ],
    { stdio: 'inherit' },
  );
  execFileSync(windowCheck, [], { stdio: 'inherit' });
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./build.mjs', import.meta.url)), app, '--test'],
    { stdio: 'inherit' },
  );
  await checkWriterLock('nearby');
  await checkWriterLock('commit');
  let phone = device('owner');
  const mac = device('mac');
  let editor = device('editor');
  phone.send('fixture', { path: movie });
  await phone.until('start', (s) => s?.role === 'owner');
  const originalVersion = phone.state.revision.version;
  assert.ok(originalVersion);
  const committed = await phone.save(['renameProject', 'Saved title']);
  assert.equal(committed.saved, true);
  const manifest = join(phone.state.folder, 'pulse.yaml');
  const saved = readFileSync(manifest, 'utf8');
  assert.match(saved, /Saved title/);
  const stale = await phone.save(['renameProject', 'Old title'], originalVersion);
  assert.equal(stale.saved, false);
  assert.match(stale.error, /timeline changed/);
  assert.equal(readFileSync(manifest, 'utf8'), saved);

  // Unavailable native writer, after validation succeeds. Only this throwaway
  // app is affected. The failed Save must not look like a successful publication.
  const writer = join(app, 'Contents/Resources/commit');
  renameSync(writer, writer + '.offline');
  try {
    const failed = await phone.save(['renameProject', 'Interview']);
    assert.equal(failed.saved, false);
    assert.ok(failed.error);
    assert.equal(readFileSync(manifest, 'utf8'), saved);
  } finally {
    renameSync(writer + '.offline', writer);
  }
  assert.equal((await phone.save(['renameProject', 'Interview'])).saved, true);
  assert.match(readFileSync(manifest, 'utf8'), /Interview/);
  console.log('Verified correlated durable saves, stale rejection, writer failure and retry.');
  await phone.pair(mac, 'host', 'Studio Mac');
  const rejected = await mac.request('join', { code: 'expired', displayName: 'Different name' });
  assert.equal(rejected.saved, false);
  assert.match(rejected.error, /Couldn’t join/);
  assert.equal(mac.state.id, phone.state.id);
  await phone.pair(editor, 'editor', 'Editor');
  await mac.until('alternate link', (s) => s.peers.some((p) => p.connected));
  console.log('Paired and verified identical multi-chunk media on three devices.');
  const assetId = mac.state.revision.beats[0].assetId;
  const focus = { beatId: 'A', assetId, activity: 'playing', sourceMs: 2300 };
  const version = mac.state.revision.version;
  mac.focus(focus);
  editor.focus({ activity: 'viewing' });
  await editor.until('Mac playhead', () => editor.activity?.here[0]?.focus.sourceMs === 2300);
  assert.equal(editor.activity.here.length, 1);
  const [playing] = editor.activity.here;
  assert.deepEqual(playing.focus, focus);
  assert.equal(playing.name, 'Studio Mac');
  assert.equal(playing.initial, 'S');
  assert.match(playing.color, /^#[A-Fa-f0-9]{6}$/);
  phone.focus({ activity: 'viewing' });
  await editor.until('owner and Mac', () => editor.activity?.here.length === 2);
  mac.focus({ ...focus, activity: 'trimming' });
  await editor.until('Mac trimming', () =>
    editor.activity.events.some(
      (event) => event.name === 'Studio Mac' && event.action === 'started trimming',
    ),
  );
  assert.equal(mac.state.revision.version, version);
  // An inactive window can still host. It must not advertise an editor.
  mac.focus(null);
  await editor.until(
    'Mac left foreground',
    () => editor.activity.here.length === 1 && editor.activity.here[0].name === 'Test owner',
  );
  console.log('Live Mac playhead, activity and blur stayed separate from hosting and revisions.');
  phone.send('foreground', { active: false });
  await editor.until('host switch', (s) => s.host === 'Studio Mac' && !s.ownerConnected);
  await editor.until('unattended host', () => editor.activity.here.length === 0);
  assert.ok(editor.activity.events.some((event) => event.action === 'left'));
  mac.focus({ ...focus, activity: 'captions' });
  await editor.until(
    'Mac and editor without owner',
    () =>
      editor.activity.here.length === 1 && editor.activity.here[0].focus.activity === 'captions',
  );
  assert.equal(editor.activity.here[0].id, playing.id);
  mac.focus(null);
  editor.focus(null);
  editor.edit(['rename', 'A', 'Arrival']);
  mac.edit(['trim', 'A', 1000, 9000]);
  const merged = (s) =>
    s?.revision.beats[0].title === 'Arrival' && s.revision.beats[0].startMs === 1000;
  await editor.until('Mac hosted edits', merged);
  await mac.until('Mac hosted edits', merged);
  console.log('Mac hosted a concurrent rename and trim while the owner was disconnected.');
  mac.send('setHosting', { project: mac.state.id, enabled: false });
  await editor.until('offline', (s) => !s.host);
  editor.edit(['setCaption', 'A', 'Saved offline 🎬']);
  const edited = (s) => merged(s) && s.revision.beats[0].caption === 'Saved offline 🎬';
  await editor.until('saved', edited);
  await editor.stop();
  editor = device('editor');
  await editor.until('offline reopen', edited);
  phone.send('foreground', { active: true });
  for (const d of [phone, editor, mac]) await d.until('converge', edited);
  await editor.until('receipt', (s) => s.status.startsWith('Edits synced'));
  console.log('Reopened pending work offline, rejoined, persisted and converged.');
  // Restart both applications with two saved memberships. Without opening the
  // same project (or issuing another invitation), each edits the other's hidden one.
  const first = phone.state.id;
  phone.focus(focus);
  editor.focus({ activity: 'viewing' });
  await editor.until('presence before switching', () =>
    editor.activity?.here.some((peer) => peer.name === 'Test owner'),
  );
  phone.send('fixture', { path: movie });
  await phone.until('second project', (s) => s && s.id !== first);
  await editor.until('focus cleared on switching', () => editor.activity.here.length === 0);
  const second = phone.state.id;
  await phone.pair(editor, 'editor', 'Editor');
  await Promise.all([phone.stop(), editor.stop()]);
  phone = device('owner');
  editor = device('editor');
  await Promise.all(
    [phone, editor].map((d) => d.until('startup', (_, projects) => projects.length === 2)),
  );
  phone.send('open', { id: first });
  editor.send('open', { id: second });
  await phone.until('first project', (s) => s?.id === first);
  await editor.until('other project', (s) => s?.id === second);
  phone.edit(['renameProject', 'First project']);
  editor.edit(['renameProject', 'Second project']);
  for (const d of [phone, editor]) {
    await d.until(
      'automatic reconnect',
      (_, projects) =>
        projects.some((p) => p.id === first && p.title === 'First project') &&
        projects.some((p) => p.id === second && p.title === 'Second project'),
    );
  }
  assert.equal(phone.state.id, first);
  assert.equal(editor.state.id, second);
  console.log('Both projects resumed after restart and synced away from the selected timeline.');
  // Both fixtures contain beat A. A stale action must be rejected even when the new
  // selection could carry out the command and no Save reply was requested.
  phone.send('open', { id: second });
  await phone.until('second toolbar', (s) => s?.id === second);
  const staleUndo = await phone.rejectStale(
    { op: 'open', id: first },
    { op: 'edit', project: second, command: ['undo'] },
  );
  assert.equal(staleUndo.id, first);
  assert.equal(staleUndo.canUndo, true);
  assert.equal(staleUndo.revision.title, 'First project');
  const before = staleUndo.revision.version;
  for (const message of [
    { op: 'edit', command: ['undo'] },
    { op: 'edit', project: second, command: ['remove', 'A'] },
    { op: 'setHosting', project: second, enabled: false },
  ]) {
    const unchanged = await phone.rejectStale(message);
    assert.equal(unchanged.revision.version, before);
    assert.equal(unchanged.hosting, true);
  }
  const wrongProject = await phone.request('edit', {
    project: second,
    version: before,
    command: ['undo'],
  });
  assert.equal(wrongProject.saved, false);
  assert.match(wrongProject.error, /project changed/);
  phone.edit(['undo']);
  await phone.until('valid Undo', (s) => s.id === first && s.revision.title === 'Interview');
  phone.edit(['redo']);
  await phone.until('valid Redo', (s) => s.id === first && s.revision.title === 'First project');
  const staleLeave = await editor.rejectStale({ op: 'leave', project: first });
  assert.equal(staleLeave.id, second);
  assert.equal(staleLeave.left, false);
  console.log('Stale toolbar, Save, hosting and leave actions preserved the selected project.');
  editor.send('open', { id: first });
  await editor.until('return to first project', (s) => s?.id === first && s.ownerConnected);
  const peer = phone.state.peers.find((p) => p.name === 'Editor');
  phone.send('revoke', { channel: peer.channel });
  await phone.until('revoke', (s) => s.peers.length === 1);
  await mac.until('retire alternate', (s) => s.peers.length === 0);
  await editor.until('disconnect', (s) => !s.host);
  assert.ok(edited(editor.state));
  console.log('Revocation removed both connection paths and retained the local copy.');
  await checkPreviews(phone, editor, second);
  const path = join(root, 'new.mp4');
  writeFileSync(path, randomBytes(8192));
  const fields = { path, durationMs: 2000, project: first };
  const secondMedia = join(phone.state.folder, 'media');
  const originalFiles = readdirSync(secondMedia).sort();
  const staleImport = await phone.rejectStale({ op: 'addVideo', ...fields });
  assert.equal(staleImport.id, second);
  assert.equal(staleImport.revision.beats.length, 1);
  assert.deepEqual(readdirSync(secondMedia).sort(), originalFiles);
  const interrupted = await phone.rejectStale(
    { op: 'addVideo', ...fields, project: second },
    { op: 'open', id: first },
  );
  assert.equal(interrupted.id, first);
  assert.equal(interrupted.revision.beats.length, 1);
  const staleRequest = await phone.request('addVideo', { ...fields, project: second });
  assert.equal(staleRequest.saved, false);
  assert.match(staleRequest.error, /project changed/);
  const invalidMovie = await phone.request('addVideo', { ...fields, durationMs: 0 });
  assert.equal(invalidMovie.saved, false);
  // Simulate a path being replaced after confirmation, while the Mac reads
  // duration. Use the real Swift identity, including full-width inode numbers.
  const identify = () => execFileSync(windowCheck, [path], { encoding: 'utf8' }).trim();
  const recordingIdentity = identify();
  renameSync(path, path + '.original');
  writeFileSync(path, randomBytes(8192));
  const replaced = await phone.request('addVideo', { ...fields, recordingIdentity });
  assert.equal(replaced.saved, false);
  assert.match(replaced.error, /recording changed/);
  assert.equal(phone.state.revision.beats.length, 1);
  const imported = await phone.request('addVideo', { ...fields, recordingIdentity: identify() });
  assert.equal(imported.saved, true);
  await phone.until(
    'import into original project',
    (s) => s?.id === first && s.revision.beats.length === 2,
  );
  assert.equal(phone.state.revision.beats[1].durationMs, 2000);
  phone.send('open', { id: second });
  await phone.until('verify other project', (s) => s?.id === second);
  assert.equal(phone.state.revision.beats.length, 1);
  console.log('Movie imports respected the selected project before and during staging.');
} finally {
  await Promise.all([...devices].map((d) => d.stop()));
  rmSync(root, { recursive: true, force: true });
}
