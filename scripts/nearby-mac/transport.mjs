import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { separateChannels } from '../../src/features/collab/nearby-scope';
import { libraryLock, resources, root } from './storage.mjs';

export { hashFile } from './storage.mjs';

if (libraryLock === null) {
  const error =
    'The shared library is busy or unavailable. Quit all copies of Pulse Desktop and Pulse Nearby, then reopen the app.';
  fs.writeSync(1, JSON.stringify({ projects: [], fatal: true, error }) + '\n');
  process.exit(1);
}

export const transport = spawn(join(resources, 'nearby'), [root], {
  stdio: ['pipe', 'pipe', 'inherit', libraryLock],
});
export const send = (frame) => transport.stdin.write(JSON.stringify(frame) + '\n');
export const events = new EventEmitter();
const interfaces = new Map();
export const channelInterface = (link) => interfaces.get(link);
createInterface({ input: transport.stdout }).on('line', (line) => {
  const event = JSON.parse(line);
  if (event.type === 'open' && event.interface) interfaces.set(event.channel, event.interface);
  if (event.type === 'close') interfaces.delete(event.channel);
  if (process.env.PULSE_NEARBY_STATS === '1' && event.type === 'received')
    console.error('PULSE_STATS ' + JSON.stringify({ mode: 'received', offset: event.offset }));
  events.emit(event.session ? 'offer' : 'channel', event);
});

let measured = false;
export const { nearby, deviceNearby } = separateChannels({
  available: true,
  subscribe(fn) {
    events.on('channel', fn);
    return () => events.off('channel', fn);
  },
  start(channel, secret, listen, media) {
    const binary = media && process.env.PULSE_NEARBY_LEGACY !== '1';
    send({ op: binary ? 'startMedia' : 'start', channel, secret, listen, presence: binary });
  },
  send(channel, data) {
    if (process.env.PULSE_NEARBY_STATS === '1' && !measured && data.startsWith('{')) {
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
  stop(channel) {
    interfaces.delete(channel);
    send({ op: 'stop', channel });
  },
});
