// Three independent service processes, each with its own Swift transport, C++ writer and
// temporary library. Test-only commands are compiled out of the distributable companion.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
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
  let state, invitation;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const frame = JSON.parse(line);
    if (frame.invitation) invitation = frame.invitation;
    else state = frame;
  });
  const d = {
    get state() {
      return state?.current;
    },
    send(op, fields = {}) {
      child.stdin.write(JSON.stringify({ op, ...fields }) + '\n');
    },
    async until(label, check) {
      for (let i = 0; i < 600; i++) {
        if (child.exitCode !== null) throw new Error('Process quit during ' + label);
        if (state?.error) throw new Error(name + ' ' + label + ' ' + state.error);
        if (state && check(state.current)) return;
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
      target.send('join', { code: invitation, displayName });
      await target.until('pair', (s) => s?.role === role && s.owner === 'Test owner');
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

try {
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./build.mjs', import.meta.url)), app, '--test'],
    { stdio: 'inherit' },
  );
  const phone = device('owner'),
    mac = device('mac');
  let editor = device('editor');
  phone.send('fixture', { path: movie });
  await phone.until('start', (s) => s?.role === 'owner');
  await phone.pair(mac, 'host', 'Studio Mac');
  await phone.pair(editor, 'editor', 'Editor');
  await mac.until('alternate link', (s) => s.peers.some((p) => p.connected));
  console.log('Paired and verified identical multi-chunk media on three devices.');
  phone.send('foreground', { active: false });
  await editor.until('host switch', (s) => s.host === 'Studio Mac' && !s.ownerConnected);
  editor.send('edit', { command: ['rename', 'A', 'Arrival'] });
  mac.send('edit', { command: ['trim', 'A', 1000, 9000] });
  const merged = (s) =>
    s?.revision.beats[0].title === 'Arrival' && s.revision.beats[0].startMs === 1000;
  await editor.until('Mac hosted edits', merged);
  await mac.until('Mac hosted edits', merged);
  console.log('Mac hosted a concurrent rename and trim while the owner was disconnected.');
  mac.send('setHosting', { enabled: false });
  await editor.until('offline', (s) => !s.host);
  editor.send('edit', { command: ['setCaption', 'A', 'Saved offline 🎬'] });
  const edited = (s) => merged(s) && s.revision.beats[0].caption === 'Saved offline 🎬';
  await editor.until('saved', edited);
  await editor.stop();
  editor = device('editor');
  await editor.until('offline reopen', edited);
  phone.send('foreground', { active: true });
  for (const d of [phone, editor, mac]) await d.until('converge', edited);
  await editor.until('receipt', (s) => s.status.startsWith('Edits synced'));
  console.log('Reopened pending work offline, rejoined, persisted and converged.');
  const peer = phone.state.peers.find((p) => p.name === 'Editor');
  phone.send('revoke', { channel: peer.channel });
  await phone.until('revoke', (s) => s.peers.length === 1);
  await mac.until('retire alternate', (s) => s.peers.length === 0);
  await editor.until('disconnect', (s) => !s.host);
  assert.ok(edited(editor.state));
  console.log('Revocation removed both connection paths and retained the local copy.');
} finally {
  await Promise.all([...devices].map((d) => d.stop()));
  rmSync(root, { recursive: true, force: true });
}
