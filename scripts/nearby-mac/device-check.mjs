// Run on a Mac with local network access. The mobile side uses the same Swift
// offer and transport as the app, with synthetic installation IDs and responses.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const tmp = mkdtempSync(join(tmpdir(), 'pulse-link-'));
const app = join(tmp, 'Fixture.app');
const bin = join(app, 'Contents/Resources');
const root = join(tmp, 'library');
const helper = join(bin, 'nearby');
const id = () => randomBytes(16).toString('hex');
const display = 'library/1/display/1/';
const circle = 'library/1/circle/1/';
const running = new Set();

function endpoint(exe, args) {
  const child = spawn(exe, args, {
    env: {
      ...process.env,
      PULSE_FIXTURE_ROOT: root,
      PULSE_NEARBY_DEVICES: '1',
      PULSE_NEARBY_TEST: '1',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  const frames = [];
  createInterface({ input: child.stdout }).on('line', (line) => frames.push(JSON.parse(line)));
  const endpoint = {
    send(op, fields) {
      child.stdin.write(JSON.stringify({ op, ...fields }) + '\n');
    },
    async wait(description, match) {
      for (let i = 0; i < 600; i++) {
        const index = frames.findIndex(match);
        if (index >= 0) return frames.splice(index, 1)[0];
        if (child.exitCode !== null) break;
        await delay(40);
      }
      throw new Error('Missing ' + description);
    },
    async stop() {
      running.delete(endpoint);
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 5000);
      const [status] = await exited;
      clearTimeout(timer);
      assert.equal(status, 0);
    },
  };
  running.add(endpoint);
  return endpoint;
}

const startMac = () => endpoint(process.execPath, [join(bin, 'service.cjs')]);
function agreement(...args) {
  return JSON.parse(execFileSync(helper, ['--device-agreement'], { input: JSON.stringify(args) }));
}

try {
  execFileSync(process.execPath, [
    fileURLToPath(new URL('./build.mjs', import.meta.url)),
    app,
    '--test',
  ]);
  const guest = endpoint(helper, []);
  let mac = startMac();

  async function offer(cancel) {
    const alias = 'Mac ' + id();
    const channel = id();
    mac.send('showDevice', { name: alias });
    guest.send('browseDevices', { channel });
    const { offers } = await guest.wait(
      'device discovery',
      (f) => f.session === channel && f.offers?.some((o) => o.name === alias),
    );
    const selected = offers.find((o) => o.name === alias);
    guest.send('requestNearby', { channel, request: selected.id, name: 'Test Phone' });
    const { deviceState } = await mac.wait(
      'Mac request',
      (f) => f.deviceState?.phase === 'request',
    );
    const verify = await guest.wait(
      'phone verification',
      (f) => f.session === channel && f.type === 'verify',
    );
    assert.match(deviceState.code, /^\d{6}$/);
    assert.equal(deviceState.code, verify.code);
    assert.equal(deviceState.name, 'Test Phone');
    assert.equal(deviceState.devices.length, 0);
    assert.equal(deviceState.invitation, undefined);
    if (cancel) {
      mac.send('confirmDevice', { request: id() });
      mac.send('cancelDevice');
      await guest.wait('cancellation', (f) => f.session === channel && f.type === 'declined');
      assert.equal(existsSync(join(root, 'Devices.json')), false);
      return;
    }
    mac.send('confirmDevice', { request: deviceState.request });
    const accepted = await guest.wait(
      'approval',
      (f) => f.session === channel && f.type === 'invitation',
    );
    const [, link, secret] = accepted.invitation.split('.');
    return { id: id(), channel: link, secret, listen: false };
  }

  const send = (peer, data) => guest.send('send', { channel: peer.channel, data });
  const message = async (peer, prefix) => {
    const frame = await guest.wait(
      prefix,
      (f) => f.channel === peer.channel && f.data?.startsWith(prefix),
    );
    return frame.data.slice(prefix.length);
  };
  async function connect(peer, enabled) {
    const host = await message(peer, 'device/2/');
    send(peer, 'device/2/' + peer.id);
    for (const receipt of ['ready', 'committed']) {
      assert.equal(await message(peer, receipt), '');
      send(peer, receipt);
    }
    const { deviceState } = await mac.wait('connection', (f) =>
      f.deviceState?.devices.some(
        (d) => d.id === peer.id && d.connected && d.allowRemote === enabled,
      ),
    );
    const row = deviceState.devices.find((d) => d.id === peer.id);
    assert.deepEqual(Object.keys(row).sort(), [
      'allowBrowse',
      'allowRemote',
      'connected',
      'id',
      'name',
    ]);
    assert.deepEqual(JSON.parse(await message(peer, display)), { type: 'available', enabled });
    return host;
  }

  await offer(true);
  const phone = await offer(false);
  guest.send('start', phone);
  const host = await connect(phone, true);
  assert.equal(statSync(join(root, 'Devices.json')).mode & 0o777, 0o600);
  const request = id();
  send(phone, display + JSON.stringify({ type: 'connect', request }));
  const { deviceRemote } = await mac.wait('remote request', (f) => f.deviceRemote?.op === 'open');
  const { interface: network, ...command } = deviceRemote;
  if (network !== undefined) assert.equal(typeof network, 'string');
  assert.deepEqual(command, { op: 'open', link: phone.channel, request });
  const grant = { host: '192.168.1.10', port: 4233, token: id() + id(), pin: id() + id() };
  mac.send('deviceRemoteReply', { link: phone.channel, request, grant });
  assert.deepEqual(JSON.parse(await message(phone, display)), { type: 'ready', request, grant });
  console.log('Six-digit comparison, cancellation, durable receipt and linked Mac display passed.');

  // A second independently authenticated peer simulates the trusted phone's introduction.
  const macPublic = JSON.parse(await message(phone, circle)).publicKey;
  const phoneKey = id() + id();
  send(phone, circle + JSON.stringify({ publicKey: agreement(phoneKey) }));
  const tabletKey = id() + id();
  const tablet = { id: id(), name: 'Tablet', publicKey: agreement(tabletKey) };
  send(phone, circle + JSON.stringify({ introduce: tablet }));
  const other = {
    id: tablet.id,
    ...agreement(tabletKey, tablet.id, macPublic, host),
    listen: tablet.id < host,
  };
  guest.send('start', other);
  assert.equal(await connect(other, true), host);
  mac.send('unlinkDevice', { id: other.id });
  await mac.wait(
    'unlink introduced device',
    (f) => f.deviceRemote?.op === 'forget' && f.deviceRemote.link === other.channel,
  );
  guest.send('stop', { channel: other.channel });
  console.log('A trusted introduction established and removed a separate device connection.');

  mac.send('setDeviceRemote', { id: phone.id, enabled: false });
  await mac.wait(
    'paused revocation',
    (f) => f.deviceRemote?.op === 'close' && f.deviceRemote.link === phone.channel,
  );
  assert.deepEqual(JSON.parse(await message(phone, display)), {
    type: 'available',
    enabled: false,
  });
  await mac.stop();
  mac = startMac();
  assert.equal(await connect(phone, false), host);
  mac.send('setDeviceRemote', { id: phone.id, enabled: true });
  assert.deepEqual(JSON.parse(await message(phone, display)), { type: 'available', enabled: true });
  // A dead native helper must withdraw its remote credentials immediately.
  mac.send('fixtureTransportFailure');
  await mac.wait(
    'lost transport',
    (f) => f.deviceRemote?.op === 'close' && f.deviceRemote.link === phone.channel,
  );
  await mac.wait(
    'device offline',
    (f) =>
      f.deviceState?.error && f.deviceState.devices.some((d) => d.id === phone.id && !d.connected),
  );
  await mac.stop();
  mac = startMac();
  assert.equal(await connect(phone, true), host);
  console.log('Transport failure closed the remote and left the link available after restart.');
  mac.send('unlinkDevice', { id: phone.id });
  await mac.wait(
    'unlink',
    (f) => f.deviceRemote?.op === 'forget' && f.deviceRemote.link === phone.channel,
  );
  await mac.stop();
  mac = startMac();
  const { deviceState } = await mac.wait('relaunch', (f) => f.deviceState);
  assert.deepEqual(deviceState.devices, []);
  assert.equal(deviceState.error, null);
  console.log('Link identity, pause through restart, resume and durable unlink passed.');
} finally {
  await Promise.all([...running].map((endpoint) => endpoint.stop()));
  rmSync(tmp, { recursive: true, force: true });
}
