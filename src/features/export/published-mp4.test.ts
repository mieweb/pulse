import { describe, expect, it } from '@jest/globals';
import { Buffer } from 'buffer';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { File } from 'expo-file-system';

import { embeddedJpeg, sampleCard } from '@/test-support/title-card-fixture';

import { box, children, full, handler, header, read64, required, u32, u64 } from './mp4/boxes';
import { mediaTrack } from './mp4/media';
import { planPublishedMp4, writePublishedMp4 } from './published-mp4';

const example = readFileSync(resolve(__dirname, '../../../pages/examples/pulse-beats/example.mp4'));
const publication = {
  pulseId: '8f9f1b48-d659-4011-952f-c5ec0f027659',
  publicationId: '2b6ecb41-b457-4505-9c48-4a1606e52235',
  title: 'Published title',
  description: 'Public description',
  beats: [
    {
      segmentId: '67c254c2-f4d3-4756-aebe-b8a61a62f464',
      startMs: 0,
      endMs: 17000,
      title: 'Résumé',
    },
    { segmentId: '26414410-14a1-4ea0-b82c-ba7a15b4f112', startMs: 17000, endMs: 36000 },
  ],
  captions: {
    y: 0.82,
    lines: [
      {
        text: 'new words',
        t0: 100,
        t1: 500,
        words: [
          { text: 'new', t0: 100, t1: 280 },
          { text: 'words', t0: 280, t1: 500 },
        ],
      },
      { text: 'Second', t0: 400, t1: 600 },
    ],
  },
};
type Publication = Parameters<typeof planPublishedMp4>[2];

function pack(source: Buffer, fields: Publication = publication) {
  const { prefix, ranges, text } = planPublishedMp4(
    source.length,
    (i, n) => source.slice(i, i + n),
    fields,
  );
  return Buffer.concat([
    prefix,
    ...ranges.map((range) => source.slice(range.start, range.start + range.length)),
    ...text,
  ]);
}

function trackSamples(file: Buffer, sampleType: string) {
  const movie = children(required(children(file), 'moov'));
  for (const track of movie.filter((atom) => atom.type === 'trak')) {
    const media = children(required(children(track.data), 'mdia'));
    const tables = children(required(children(required(media, 'minf')), 'stbl'));
    if (required(tables, 'stsd').toString('ascii', 12, 16) !== sampleType) continue;
    // Each new text track has exactly one chunk. Read samples back via its actual index.
    let cursor = read64(required(tables, 'co64'), 8);
    const sizes = required(tables, 'stsz');
    return Array.from({ length: sizes.readUInt32BE(8) }, (_, index) => {
      const length = sizes.readUInt32BE(12 + 4 * index);
      const bytes = file.slice(cursor, cursor + length);
      cursor += length;
      return bytes;
    });
  }
  return [];
}

describe('published MP4', () => {
  it('embeds one JPEG in local files or publications, leaving media and chapter timing intact', () => {
    const local = pack(example, { titleCard: sampleCard });
    const published = pack(example, { ...publication, titleCard: sampleCard });
    expect(embeddedJpeg(local)).toEqual(sampleCard);
    expect(embeddedJpeg(published)).toEqual(sampleCard);
    expect(children(local).map((atom) => atom.type)).toEqual(['ftyp', 'moov', 'mdat']);
    expect(trackSamples(local, 'text')).toEqual([]);
    expect(trackSamples(local, 'wvtt')).toEqual([]);
    expect(local.includes(Buffer.from('Pulse Demo Studio'))).toBe(false);
    const unmarked = pack(example);
    expect(required(children(published), 'mdat').equals(required(children(unmarked), 'mdat'))).toBe(
      true,
    );
    expect(trackSamples(published, 'text')).toEqual(trackSamples(unmarked, 'text'));
    expect(trackSamples(published, 'wvtt')).toEqual(trackSamples(unmarked, 'wvtt'));
    // A new export cannot inherit source artwork when the card has been cleared.
    expect(pack(published).equals(unmarked)).toBe(true);
    expect(() => pack(example, { titleCard: Buffer.from('not a JPEG') })).toThrow(
      'Invalid title card',
    );
  });

  it('indexes named chapters and selectable captions on the finished timeline', () => {
    const file = pack(example);
    const types = children(file).map((atom) => atom.type);
    expect(types).toEqual(['ftyp', 'moov', 'uuid', 'mdat']);
    const chapters = trackSamples(file, 'text').map((bytes) =>
      bytes.toString('utf8', 2, 2 + bytes.readUInt16BE(0)),
    );
    expect(chapters).toEqual(['Résumé', 'Beat 2']);
    const samples = trackSamples(file, 'wvtt').map(children);
    expect(samples.map((boxes) => boxes.map((atom) => atom.type))).toEqual([
      ['vtte'],
      ['vttc'],
      ['vttc', 'vttc'],
      ['vttc'],
      ['vtte'],
    ]);
    for (const [i, start] of [
      [1, '00:00:01.000'],
      [2, '00:00:04.000'],
    ] as const) {
      const cue = children(samples[i][0].data);
      expect(required(cue, 'ctim').toString()).toBe(start);
      expect(required(cue, 'sttg').toString()).toBe('line:82%,center');
      expect(required(cue, 'payl').toString()).toBe('new <00:00:02.800>words');
    }
    const xmp = required(children(file), 'uuid').toString('utf8', 16);
    expect(xmp).toContain(publication.pulseId);
    expect(xmp).toContain(publication.beats[1].segmentId);
    expect(xmp).toContain('Published title');
  });

  it('rebuilds from only published A/V and approved annotations, including when captions are off', () => {
    const source = Buffer.concat([
      example,
      box('mdat', Buffer.from('PRIVATE UNREFERENCED MEDIA')),
      box('uuid', Buffer.from('PRIVATE SOURCE TAG')),
    ]);
    const file = pack(source, { ...publication, captions: { lines: [], y: null } });
    expect(trackSamples(file, 'wvtt')).toEqual([]);
    for (const hidden of [
      'PRIVATE UNREFERENCED MEDIA',
      'PRIVATE SOURCE TAG',
      'Mira Vale',
      '[On screen:',
      'Pulse chapter demonstration',
    ]) {
      expect(file.includes(Buffer.from(hidden))).toBe(false);
    }
    // Repack the co64 output. Both offsets and encoded bytes survive another complete pass.
    expect(pack(file, { ...publication, captions: { lines: [], y: null } })).toEqual(file);
  });

  it('keeps the full Unicode title in XMP when the chapter sample reaches its byte limit', () => {
    const prefix = 'a'.repeat(65534);
    const name = prefix + '🎬 final';
    const file = pack(example, {
      ...publication,
      beats: [{ ...publication.beats[0], title: name, endMs: 36000 }],
    });
    const [chapter] = trackSamples(file, 'text');
    expect(chapter.readUInt16BE(0)).toBe(65534);
    expect(chapter.toString('utf8', 2, 2 + chapter.readUInt16BE(0))).toBe(prefix);
    expect(required(children(file), 'uuid').toString('utf8', 16)).toContain(name);
  });

  it('rejects a render with entire frames concealed by a playback-only trim', () => {
    const source = Buffer.from(example);
    // First edit list belongs to the video. Hide the first second (track scale 15360).
    const elst = source.indexOf('elst');
    source.writeUInt32BE(15360, elst + 16);
    expect(() => pack(source)).toThrow(/outside its published timeline/);
  });

  it('keeps exactly one declared AAC roll packet in an Android render and preserves audible timing', () => {
    // Android's AAC encoder writes one chunk per sample, with a 2048-sample edit and a
    // one-packet recovery dependency. The first packet must not be copied to the published mdat.
    function audioTrack(start: number, duration: number, rollDistance = -1) {
      const tkhd = Buffer.alloc(84);
      tkhd.writeUInt32BE(1, 0);
      tkhd.writeUInt32BE(duration, 20);
      const mdhd = Buffer.alloc(24);
      mdhd.writeUInt32BE(48000, 12);
      mdhd.writeUInt32BE(5120, 16);
      const roll = Buffer.alloc(2);
      roll.writeInt16BE(rollDistance);
      const tables = box(
        'stbl',
        full('stsd', u32(1), box('mp4a', Buffer.alloc(28))),
        full('stsz', ...[0, 5, 10, 20, 30, 40, 50].map(u32)),
        full('stsc', ...[1, 1, 1, 1].map(u32)),
        full('co64', u32(5), ...[0, 10, 30, 60, 100].map(u64)),
        full('stts', ...[1, 5, 1024].map(u32)),
        box('sgpd', u32(0x01000000), Buffer.from('roll'), u32(2), u32(1), roll),
        full('sbgp', Buffer.from('roll'), ...[1, 5, 1].map(u32)),
      );
      const edit = box('elst', u32(0x01000000), u32(1), u64(duration), u64(start), u32(65536));
      return mediaTrack(
        children(
          Buffer.concat([
            box('tkhd', tkhd),
            box('edts', edit),
            box(
              'mdia',
              box('mdhd', mdhd),
              handler('soun', 'Audio'),
              box('minf', full('smhd'), tables),
            ),
          ]),
        ),
        [{ type: 'mdat', start: 0, end: 150 }],
        48000,
        duration,
      )!;
    }
    const track = audioTrack(2048, 3072);
    expect(track.chunks.map(({ source, length }) => [source, length])).toEqual([
      [10, 20],
      [30, 30],
      [60, 40],
      [100, 50],
    ]);
    const parts = children(required(children(track.build(2)), 'trak'));
    const edit = required(children(required(parts, 'edts')), 'elst');
    expect([read64(edit, 8), read64(edit, 16)]).toEqual([3072, 1024]);
    const mdia = children(required(parts, 'mdia'));
    expect(required(mdia, 'mdhd').readUInt32BE(16)).toBe(4096);
    const tables = children(required(children(required(mdia, 'minf')), 'stbl'));
    expect(required(tables, 'stts').readUInt32BE(8)).toBe(4);
    expect(required(tables, 'sbgp').readUInt32BE(12)).toBe(4);
    expect(required(tables, 'stsz').readUInt32BE(8)).toBe(4);
    expect(required(tables, 'co64').readUInt32BE(4)).toBe(4);
    // An unrecognized start, hidden tail sample, or missing decoder dependency stays private.
    expect(() => audioTrack(3072, 2048)).toThrow(/outside its published timeline/);
    expect(() => audioTrack(2048, 2048)).toThrow(/outside its published timeline/);
    expect(() => audioTrack(2048, 3072, 0)).toThrow(/outside its published timeline/);
  });

  it('rejects truncated boxes and chunk offsets outside media', () => {
    expect(() => pack(example.slice(0, 100))).toThrow();
    const source = Buffer.from(example);
    u32(12).copy(source, source.indexOf('stco') + 12);
    expect(() => pack(source)).toThrow(/outside the rendered file/);
  });

  it('streams a sparse source with 64-bit offsets without reading its media into the index', () => {
    // Put an extended-size free box before an already co64-indexed export.
    const file = pack(example);
    const delta = 2 ** 32 + 128;
    const free = header('free', delta - 16);
    const tracks = children(required(children(file), 'moov')).filter((a) => a.type === 'trak');
    for (const track of tracks) {
      const mdia = children(required(children(track.data), 'mdia'));
      const tables = children(required(children(required(mdia, 'minf')), 'stbl'));
      const offsets = required(tables, 'co64');
      for (let i = 0; i < offsets.readUInt32BE(4); i++) {
        const field = 8 + i * 8;
        const moved = read64(offsets, field) + delta;
        offsets.writeUInt32BE(Math.floor(moved / 2 ** 32), field);
        offsets.writeUInt32BE(moved % 2 ** 32, field + 4);
      }
    }
    const plan = planPublishedMp4(
      file.length + delta,
      (offset, length) => {
        if (offset === 0) return free.slice(0, length);
        expect(offset).toBeGreaterThanOrEqual(delta);
        expect(length).toBeLessThan(file.length / 2);
        return file.slice(offset - delta, offset - delta + length);
      },
      publication,
    );
    expect(plan.ranges.every((range) => range.start >= delta)).toBe(true);
    const published = Buffer.concat([
      plan.prefix,
      ...plan.ranges.map(({ start, length }) => file.slice(start - delta, start - delta + length)),
      ...plan.text,
    ]);
    expect(published).toEqual(pack(example));
  });

  it('validates the index before reserving memory or traversing advertised samples', () => {
    for (const [atom, field] of [
      ['stco', 8],
      ['stsz', 12],
      ['stts', 12],
    ] as const) {
      const source = Buffer.from(example);
      source.writeUInt32BE(0xffffffff, source.indexOf(atom) + field);
      expect(() => pack(source)).toThrow(/Invalid MP4/);
    }
  });

  it('writes plain Uint8Arrays to Expo and removes partial files when the native write fails', async () => {
    let created = false;
    let writes = 0;
    let closed = 0;
    let position = 0;
    const source = {
      uri: 'file:///render.mp4',
      open: () => ({
        size: example.length,
        set offset(n: number) {
          position = n;
        },
        readBytes: (n: number) => new Uint8Array(example.slice(position, position + n)),
        close: () => {
          closed++;
        },
      }),
    } as File;
    const destination = {
      uri: 'file:///publication.mp4',
      get exists() {
        return created;
      },
      create: () => {
        created = true;
      },
      delete: () => {
        created = false;
      },
      open: () => ({
        writeBytes: (bytes: Uint8Array) => {
          expect(bytes.constructor).toBe(Uint8Array);
          if (++writes === 2) throw new Error('disk full');
        },
        close: () => {
          closed++;
        },
      }),
    } as unknown as File;
    await expect(writePublishedMp4({ ...publication, source, destination })).rejects.toThrow(
      'disk full',
    );
    expect(writes).toBe(2);
    expect(created).toBe(false);
    expect(closed).toBe(2);
    const controller = new AbortController();
    controller.abort();
    await expect(
      writePublishedMp4({ ...publication, source, destination, signal: controller.signal }),
    ).rejects.toThrow(/cancelled/);
    expect(created).toBe(false);
  });
});
