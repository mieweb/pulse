// ISO Base Media File Format lengths and offsets are big-endian. The native renderers
// produce ordinary (non-fragmented) MP4; only the index and authored text live in JS memory.
import { Buffer } from 'buffer';

export function u32(value: number): Buffer {
  const result = Buffer.alloc(4);
  result.writeUInt32BE(value);
  return result;
}

export function u64(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid MP4 byte offset.');
  return Buffer.concat([u32(Math.floor(value / 2 ** 32)), u32(value % 2 ** 32)]);
}

export function read64(bytes: Buffer, offset: number): number {
  const value = bytes.readUInt32BE(offset) * 2 ** 32 + bytes.readUInt32BE(offset + 4);
  if (!Number.isSafeInteger(value)) throw new Error('MP4 offset exceeds the supported file size.');
  return value;
}

export function header(type: string, payloadLength: number): Buffer {
  const name = Buffer.from(type, 'latin1');
  return payloadLength + 8 <= 0xffffffff
    ? Buffer.concat([u32(payloadLength + 8), name])
    : Buffer.concat([u32(1), name, u64(payloadLength + 16)]);
}

export function box(type: string, ...payload: Buffer[]): Buffer {
  const length = payload.reduce((total, part) => total + part.length, 0);
  return Buffer.concat([header(type, length), ...payload]);
}

export function full(type: string, ...payload: Buffer[]): Buffer {
  return box(type, u32(0), ...payload);
}

export type Atom = { type: string; data: Buffer };
export type Extent = { type: string; start: number; end: number };

export function extent(prefix: Buffer, offset: number, limit: number): Extent {
  const size = prefix.readUInt32BE(0);
  const length = size === 1 ? read64(prefix, 8) : size || limit - offset;
  const start = offset + (size === 1 ? 16 : 8);
  const end = offset + length;
  if (start > end || end > limit) throw new Error('Incomplete MP4 box.');
  return { type: prefix.toString('latin1', 4, 8), start, end };
}

export function children(bytes: Buffer): Atom[] {
  const result: Atom[] = [];
  for (let offset = 0; offset < bytes.length;) {
    // The RN Buffer polyfill restores Buffer methods on slice(), unlike Uint8Array.subarray().
    const { type, start, end } = extent(bytes.slice(offset), offset, bytes.length);
    result.push({ type, data: bytes.slice(start, end) });
    offset = end;
  }
  return result;
}

export function required(atoms: Atom[], type: string): Buffer {
  const atom = atoms.find((entry) => entry.type === type);
  if (!atom) throw new Error(`Missing ${type} in rendered MP4.`);
  return atom.data;
}

export function handler(type: string, name: string): Buffer {
  return full('hdlr', u32(0), Buffer.from(type), Buffer.alloc(12), Buffer.from(name + '\0'));
}

export function dataInfo(): Buffer {
  // A self-contained data reference: every sample resides in this file.
  return box('dinf', full('dref', u32(1), box('url ', u32(1))));
}

export const matrix = Buffer.concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32));
