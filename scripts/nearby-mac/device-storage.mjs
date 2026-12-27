// The Mac adapts the same DeviceLinks record and agreement operations as native
// mobile builds. Keep the installation ID and links together outside shareable drafts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { identifier, randomId } from '../../src/features/collab/access';
import { resources, root, savePrivateFile } from './storage.mjs';

const path = join(root, 'Devices.json');
let identity;

export function readPrivateRecord(record) {
  if (record !== 'devices') throw new Error();
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    identity = randomId();
    return null;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error();
    const saved = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (!saved.links) throw new Error();
    identity = identifier.parse(saved.identity);
    return saved.links;
  } finally {
    fs.closeSync(fd);
  }
}

export function ownerId() {
  if (!identity) throw new Error();
  return identity;
}

export function savePrivateRecord(record, links) {
  if (record !== 'devices') throw new Error();
  savePrivateFile(path, { identity: ownerId(), links });
}

// Reuse the iOS implementation without putting a private key in process arguments.
function agreement(...args) {
  const result = spawnSync(join(resources, 'nearby'), ['--device-agreement'], {
    input: JSON.stringify(args) + '\n',
    encoding: 'utf8',
    timeout: 5000,
  });
  if (result.status !== 0) throw new Error('Could not introduce these devices.');
  return JSON.parse(result.stdout);
}

export const deviceAgreement = { publicKey: agreement, pair: agreement };
