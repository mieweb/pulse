// On macOS, run node scripts/nearby-mac/benchmark.mjs [--mib=1024].
// One synthetic original, fresh libraries, same Mac. This does not measure phone or Wi-Fi speed.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once, on } from 'node:events';
import {
  createReadStream,
  createWriteStream,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { connect, createServer } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { mib: { type: 'string', default: '64' } } });
const mib = Number(values.mib);
assert(Number.isInteger(mib) && mib > 0 && mib <= 1024, 'Use --mib=1 through --mib=1024');
const bytes = mib * 1024 * 1024;
const root = mkdtempSync(join(tmpdir(), 'pulse-nearby-bench-'));
const app = join(root, 'Fixture.app');
const movie = join(root, 'fixture.mp4');

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function report(mode, elapsed, setup, publication) {
  console.log(
    `${mode}: ${mib} MiB in ${(elapsed / 1000).toFixed(3)} s, ${((8 * bytes) / elapsed / 1000).toFixed(1)} Mbps` +
      (setup === undefined
        ? ''
        : `, join to first request ${Math.round(setup)} ms, join to ready ${((setup + elapsed) / 1000).toFixed(3)} s`) +
      (publication === undefined
        ? ''
        : `, final verification and publication ${Math.round(publication)} ms`),
  );
}

// A file-to-file loopback reference without room messages or bridging. Use the same
// TLS-PSK suite and include reading back the result to verify its SHA-256.
async function reference(expected) {
  const path = join(root, 'reference.mp4');
  const identity = randomBytes(16).toString('hex');
  const psk = randomBytes(32);
  const tls = { ciphers: 'PSK-AES128-GCM-SHA256', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' };
  const server = createServer({ ...tls, pskCallback: (_, id) => (id === identity ? psk : null) });
  let client, peer;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const accepted = once(server, 'secureConnection');
    client = connect({
      ...tls,
      host: '127.0.0.1',
      port: server.address().port,
      pskCallback: () => ({ identity, psk }),
      checkServerIdentity: () => undefined, // Only the ephemeral PSK authenticates this socket.
    });
    [[peer]] = await Promise.all([accepted, once(client, 'secureConnect')]);
    assert.equal(client.getCipher().name, tls.ciphers);
    const start = performance.now();
    await Promise.all([
      pipeline(createReadStream(movie), client),
      pipeline(peer, createWriteStream(path)),
    ]);
    assert.equal(await digest(path), expected);
    report('Node TLS loopback', performance.now() - start);
  } finally {
    client?.destroy();
    peer?.destroy();
    server.close();
    rmSync(path, { force: true });
  }
}

function service(name, mode) {
  const child = spawn(process.execPath, [join(app, 'Contents/Resources/service.cjs')], {
    env: {
      ...process.env,
      PULSE_FIXTURE_ROOT: join(root, mode, name),
      PULSE_NEARBY_TEST: '1',
      PULSE_NEARBY_LEGACY: mode === 'legacy' ? '1' : '0',
      PULSE_NEARBY_STATS: '1',
    },
  });
  const closed = once(child, 'close');
  const stats = [];
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (line.startsWith('PULSE_STATS ')) {
      stats.push({ ...JSON.parse(line.slice('PULSE_STATS '.length)), time: performance.now() });
    } else console.error(line);
  });
  const replies = on(createInterface({ input: child.stdout }), 'line', { close: ['close'] });
  return {
    stats,
    async request(command, matches) {
      const timeout = setTimeout(() => child.kill(), 30000 + mib * 150);
      try {
        child.stdin.write(JSON.stringify(command) + '\n');
        for (;;) {
          const { done, value } = await replies.next();
          if (done) throw new Error(`${name} exited during ${command.op}`);
          const frame = JSON.parse(value[0]);
          if (frame.error) throw new Error(frame.error);
          if (matches(frame)) return frame;
        }
      } finally {
        clearTimeout(timeout);
      }
    },
    async stop() {
      child.stdin.end();
      const timeout = setTimeout(() => child.kill(), 5000);
      await closed;
      clearTimeout(timeout);
    },
  };
}

async function measure(mode, expected) {
  const owner = service('owner', mode);
  const guest = service('guest', mode);
  try {
    const seed = await owner.request(
      { op: 'fixture', path: movie },
      (r) => r.current?.role === 'owner',
    );
    const { invitation } = await owner.request(
      { op: 'invite', role: 'editor' },
      (r) => r.invitation,
    );
    const joinStart = performance.now();
    const { current } = await guest.request(
      { op: 'join', displayName: 'Benchmark', code: invitation },
      (r) => r.current?.revision.beats[0]?.uri,
    );
    const ready = performance.now();
    assert.equal(current.id, seed.current.id);
    assert.deepEqual(
      guest.stats.map((stat) => stat.mode),
      mode === 'binary' ? ['binary', 'received'] : ['legacy'],
      'Unexpected media path',
    );
    const [request, complete] = guest.stats;
    assert(request.time >= joinStart && request.time < ready);
    if (complete) assert.equal(complete.offset, String(bytes));
    const received = fileURLToPath(current.revision.beats[0].uri);
    assert.equal(statSync(received).size, bytes);
    assert.equal(await digest(received), expected);
    report(mode, ready - request.time, request.time - joinStart, complete && ready - complete.time);
    return ready - request.time;
  } finally {
    await Promise.all([owner.stop(), guest.stop()]);
    rmSync(join(root, mode), { recursive: true, force: true });
  }
}

try {
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./build.mjs', import.meta.url)), app, '--test'],
    {
      stdio: 'inherit',
    },
  );
  for (let i = 0; i < mib; i++) writeFileSync(movie, randomBytes(1024 * 1024), { flag: 'a' });
  const expected = await digest(movie);
  await reference(expected);
  const legacy = await measure('legacy', expected);
  const binary = await measure('binary', expected);
  console.log(
    `Binary throughput was ${(legacy / binary).toFixed(2)}× legacy throughput on this Mac.`,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
