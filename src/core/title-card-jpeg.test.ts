import { expect, it } from '@jest/globals';
import { Buffer } from 'buffer';

import { sampleCard } from '@/test-support/title-card-fixture';
import { checkedTitleCardJpeg, TITLE_CARD_MAX_BYTES } from './title-card-jpeg';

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
  huge.writeUInt16BE(2049, huge.indexOf(Buffer.from([0xff, 0xc0])) + 5);
  const partialScan = Buffer.from(sampleCard);
  partialScan[partialScan.indexOf(Buffer.from([0xff, 0xda])) + 4] = 1;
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
