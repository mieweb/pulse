import { Buffer } from 'buffer';
import * as SecureStore from 'expo-secure-store';

import { randomId } from './access';

const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  keychainService: 'com.mieweb.pulse.nearby',
};
const get = (key: string) => SecureStore.getItem(key, options);
const put = (key: string, value: string) => SecureStore.setItem(key, value, options);

export function ownerId() {
  const existing = get('identity');
  if (existing) return existing;
  const id = randomId();
  put('identity', id);
  return id;
}

// Membership is device-private. An archive or a copied Pulse directory carries no grant.
// Keep individual Keychain items small. Publish the generation pointer only after all pieces.
function generation(record: string) {
  const head = get('current.' + record);
  if (!head) return null;
  const match = /^([a-f0-9]{32})\.([1-9]\d{0,4})$/.exec(head);
  if (!match) throw new Error('Invalid access record.');
  const [, prefix, size] = match;
  return Array.from({ length: Number(size) }, (_, i) => prefix + '.' + i);
}
export function savePrivateRecord(record: string, value: unknown) {
  const previous = generation(record);
  const id = randomId();
  const encoded = Buffer.from(JSON.stringify(value)).toString('base64');
  const parts = encoded.match(/.{1,1500}/g)!;
  parts.forEach((part, i) => put(id + '.' + i, part));
  put('current.' + record, id + '.' + parts.length);
  for (const key of previous ?? []) void SecureStore.deleteItemAsync(key, options).catch(() => {});
}
export function readPrivateRecord(record: string): unknown {
  const keys = generation(record);
  if (!keys) return null;
  const parts = keys.map(get);
  if (parts.some((part) => !part)) throw new Error('Incomplete access record.');
  const value: unknown = JSON.parse(Buffer.from(parts.join(''), 'base64').toString());
  if (value === null) throw new Error('Invalid access record.');
  return value;
}
