import { expect, it } from '@jest/globals';
import { Buffer } from 'buffer';

import { sampleCard } from '@/test-support/title-card-fixture';
import { validTitleCard } from './title-card';
import { checkedTitleCardJpeg, TITLE_CARD_MAX_BYTES } from './title-card-jpeg';

const marker = (code: number) => sampleCard.indexOf(Buffer.from([0xff, code]));

it('removes EXIF, embedded thumbnails and comments from a real JPEG without changing its scan', () => {
  const bytes = Buffer.concat([
    sampleCard.slice(0, 2),
    Buffer.from([0xff, 0xe1, 0, 10]),
    Buffer.from('Exif\0GPS'),
    Buffer.from([0xff, 0xe0, 0, 7]),
    Buffer.from('thumb'),
    Buffer.from([0xff, 0xfe, 0, 6]),
    Buffer.from('note'),
    sampleCard.slice(2),
  ]);
  expect(checkedTitleCardJpeg(bytes)).toEqual(sampleCard);
  expect(checkedTitleCardJpeg(sampleCard)).toEqual(sampleCard);
});

it('rejects bad marker lengths, dimensions, truncation, oversized images and private trailing bytes', () => {
  const huge = Buffer.from(sampleCard);
  huge.writeUInt16BE(2049, marker(0xc0) + 5);
  const partialScan = Buffer.from(sampleCard);
  partialScan[marker(0xda) + 4] = 1;
  for (const invalid of [
    Buffer.alloc(0),
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]),
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]),
    huge,
    partialScan,
    sampleCard.slice(0, -2),
    Buffer.concat([sampleCard, Buffer.from('discarded picture')]),
    Buffer.concat([
      sampleCard.slice(0, -2),
      Buffer.alloc(TITLE_CARD_MAX_BYTES),
      sampleCard.slice(-2),
    ]),
  ])
    expect(() => checkedTitleCardJpeg(invalid)).toThrow('Invalid title card');
});

it('allows quantization tables after the frame header as in iOS captures', () => {
  const start = marker(0xdb);
  const end = start + 2 + sampleCard.readUInt16BE(start + 2);
  const scan = marker(0xda);
  const bytes = Buffer.concat([
    sampleCard.subarray(0, start),
    sampleCard.subarray(end, scan),
    sampleCard.subarray(start, end),
    sampleCard.subarray(scan),
  ]);
  expect(checkedTitleCardJpeg(bytes)).toEqual(bytes);
});

it.each<[string, number]>([
  ['quantization', 0xdb],
  ['Huffman', 0xc4],
])('rejects transferred artwork missing its %s tables', (_, code) => {
  const start = marker(code);
  const end = start + 2 + sampleCard.readUInt16BE(start + 2);
  const bytes = Buffer.concat([sampleCard.subarray(0, start), sampleCard.subarray(end)]);
  expect(() => checkedTitleCardJpeg(bytes)).toThrow('Invalid title card');
  expect(
    validTitleCard(JSON.stringify({ kind: 'image', jpegBase64: bytes.toString('base64') })),
  ).toBe(false);
});

it.each<[string, number, number, number]>([
  ['16-bit quantization precision', 0xdb, 4, 0x10],
  ['zero quantization value', 0xdb, 5, 0],
  ['invalid Huffman table class', 0xc4, 4, 0x20],
  ['undefined DC table 0', 0xc4, 4, 1],
  ['oversubscribed Huffman codes', 0xc4, 5, 3],
  ['out-of-range DC category', 0xc4, 21, 12],
  ['duplicate frame component', 0xc0, 13, 1],
  ['zero sampling factor', 0xc0, 11, 0x10],
  ['missing quantization table', 0xc0, 12, 1],
  ['unknown scan component', 0xda, 5, 4],
  ['duplicate scan component', 0xda, 7, 1],
  ['out-of-range DC selector', 0xda, 6, 0x20],
  ['out-of-range AC selector', 0xda, 6, 2],
  ['nonzero spectral start', 0xda, 11, 1],
  ['incomplete spectral end', 0xda, 12, 62],
  ['successive approximation', 0xda, 13, 1],
])('rejects %s in a baseline scan', (_, code, offset, value) => {
  const bytes = Buffer.from(sampleCard);
  bytes[marker(code) + offset] = value;
  expect(() => checkedTitleCardJpeg(bytes)).toThrow('Invalid title card');
});
