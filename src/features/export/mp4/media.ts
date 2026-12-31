import { Buffer } from 'buffer';

import {
  box,
  children,
  dataInfo,
  full,
  handler,
  read64,
  required,
  u32,
  type Atom,
  type Extent,
} from './boxes';
import { normalizeAndroidAacPreroll } from './aac-preroll';
import { checkPresentation } from './presentation';

export type Chunk = { source: number; length: number; offsets: Buffer; index: number };

function sampleSizes(tables: Atom[], mediaBytes: number) {
  const sizes = tables.find((entry) => entry.type === 'stsz');
  if (sizes) {
    const data = sizes.data;
    const fixed = data.readUInt32BE(4);
    const count = data.readUInt32BE(8);
    if (fixed ? fixed * count > mediaBytes : count > (data.length - 12) / 4)
      throw new Error('Invalid MP4 sample size table.');
    return {
      count,
      fixed,
      size: (i: number) => fixed || data.readUInt32BE(12 + 4 * i),
    };
  }
  const data = required(tables, 'stz2');
  const bits = data[7];
  if (![4, 8, 16].includes(bits)) throw new Error('Invalid compact MP4 sample sizes.');
  const count = data.readUInt32BE(8);
  if (count * bits > (data.length - 12) * 8)
    throw new Error('Invalid compact MP4 sample size table.');
  return {
    count,
    fixed: 0,
    size(i: number) {
      if (bits === 16) return data.readUInt16BE(12 + 2 * i);
      if (bits === 8) return data.readUInt8(12 + i);
      const pair = data.readUInt8(12 + Math.floor(i / 2));
      return i % 2 ? pair & 15 : pair >> 4;
    },
  };
}

function mediaChunks(tables: Atom[], media: Extent[]) {
  const wide = tables.find((item) => item.type === 'co64');
  const offsets = wide?.data ?? required(tables, 'stco');
  const count = offsets.readUInt32BE(4);
  if (count > (offsets.length - 8) / (wide ? 8 : 4)) throw new Error('Invalid MP4 chunk offsets.');
  const newOffsets = Buffer.alloc(count * 8);
  const mapping = required(tables, 'stsc');
  const entries = mapping.readUInt32BE(4);
  if (entries > (mapping.length - 8) / 12) throw new Error('Invalid MP4 chunk map.');
  const sizes = sampleSizes(
    tables,
    media.reduce((sum, part) => sum + part.end - part.start, 0),
  );
  const chunks: Chunk[] = [];
  let sample = 0;
  let entry = 0;
  if (count && (!entries || mapping.readUInt32BE(8) !== 1))
    throw new Error('Invalid MP4 chunk map.');
  for (let i = 0; i < count; i++) {
    if (entry + 1 < entries && mapping.readUInt32BE(8 + (entry + 1) * 12) === i + 1) entry++;
    const samples = mapping.readUInt32BE(12 + entry * 12);
    const endSample = sample + samples;
    if (!samples || endSample > sizes.count) throw new Error('Invalid MP4 sample count.');
    let length = sizes.fixed * samples;
    if (sizes.fixed) sample = endSample;
    else while (sample < endSample) length += sizes.size(sample++);
    const source = wide ? read64(offsets, 8 + i * 8) : offsets.readUInt32BE(8 + i * 4);
    if (!media.some((region) => source >= region.start && source + length <= region.end)) {
      throw new Error('MP4 media points outside the rendered file.');
    }
    chunks.push({ source, length, offsets: newOffsets, index: i });
  }
  if (sample !== sizes.count) throw new Error('Incomplete MP4 chunk map.');
  return { chunks, newOffsets, count, sampleCount: sizes.count };
}

// Sample entries can carry vendor metadata alongside a decoder configuration. Native renders
// use AVC/HEVC picture and AAC sound; retain only the configuration, colour, geometry and layout.
function decoderDescriptions(table: Buffer, video: boolean): Buffer {
  const entries = children(table.slice(8)).map(({ type, data }) => {
    if (!(video ? ['avc1', 'avc3', 'hvc1', 'hev1'].includes(type) : type === 'mp4a')) {
      throw new Error(`Unexpected rendered MP4 sample format: ${type}.`);
    }
    const audioVersion = video ? 0 : data.readUInt16BE(8);
    const baseSize = video ? 78 : [28, 44, 64][audioVersion];
    if (!baseSize || data.length < baseSize) throw new Error('Invalid MP4 sample description.');
    const base = Buffer.from(data.slice(0, baseSize));
    base.writeUInt16BE(1, 6); // our self-contained dref
    if (video) base.fill(0, 42, 74); // optional compressor name
    const allowed = video
      ? ['avcC', 'hvcC', 'colr', 'pasp', 'clap', 'fiel', 'gama', 'mdcv', 'clli', 'btrt']
      : ['esds', 'chan', 'chnl', 'srat', 'btrt'];
    const config = children(data.slice(baseSize)).flatMap((child) => {
      if (allowed.includes(child.type)) return [box(child.type, child.data)];
      if (!video && child.type === 'wave') {
        const wave = children(child.data).filter((item) =>
          ['frma', 'mp4a', 'enda', 'esds', '\0\0\0\0'].includes(item.type),
        );
        return [box('wave', ...wave.map((item) => box(item.type, item.data)))];
      }
      return [];
    });
    return box(type, base, ...config);
  });
  return full('stsd', u32(entries.length), ...entries);
}

function stripDates(data: Buffer): Buffer {
  const clean = Buffer.from(data);
  clean.fill(0, 4, data[0] ? 20 : 12);
  return clean;
}

// Preserve the native sample timing, orientation, colour, AAC priming and edit lists.
// Copy only referenced chunks from the finished video and audio; source chapters, captions,
// private metadata tracks, discarded tags and unused bytes never enter the publication.
export function mediaTrack(track: Atom[], media: Extent[], movieScale: number, movieTicks: number) {
  const mdia = children(required(track, 'mdia'));
  const type = required(mdia, 'hdlr').toString('latin1', 8, 12);
  if (type !== 'vide' && type !== 'soun') return null;
  if (!(required(track, 'tkhd').readUInt32BE(0) & 1)) return null;
  const minf = children(required(mdia, 'minf'));
  const tables = children(required(minf, 'stbl'));
  const tkhd = stripDates(required(track, 'tkhd'));
  const id = tkhd.readUInt32BE(tkhd[0] ? 20 : 12);
  const mdhd = stripDates(required(mdia, 'mdhd'));
  const editBox = track.find((item) => item.type === 'edts');
  const sourceEdit = editBox ? required(children(editBox.data), 'elst') : null;
  const edit = type === 'soun' ? normalizeAndroidAacPreroll(tables, sourceEdit, mdhd) : sourceEdit;
  const { chunks, newOffsets, count, sampleCount } = mediaChunks(tables, media);
  const trackTicks = tkhd[0] ? read64(tkhd, 28) : tkhd.readUInt32BE(20);
  const mediaScale = mdhd.readUInt32BE(mdhd[0] ? 20 : 12);
  checkPresentation(
    tables,
    edit,
    mediaScale,
    movieScale,
    Math.min(trackTicks, movieTicks),
    type === 'soun',
    sampleCount,
  );
  // These are the native output's sample descriptions and sample indexing/timing boxes.
  // In particular sgpd/sbgp preserve audio preroll; unknown ancillary boxes are omitted.
  const sampleTables = tables
    .filter(
      ({ type, data }) =>
        (type !== 'sgpd' && type !== 'sbgp') ||
        ['roll', 'prol', 'rap ', 'sync'].includes(data.toString('latin1', 4, 8)),
    )
    .filter(({ type }) =>
      [
        'stsd',
        'stts',
        'ctts',
        'cslg',
        'stsc',
        'stsz',
        'stz2',
        'stss',
        'stps',
        'sdtp',
        'sgpd',
        'sbgp',
        'subs',
      ].includes(type),
    )
    .map(({ type: name, data }) =>
      name === 'stsd' ? decoderDescriptions(data, type === 'vide') : box(name, data),
    );
  const headerType = type === 'vide' ? 'vmhd' : 'smhd';
  return {
    id,
    alternateGroup: tkhd.readUInt16BE(tkhd[0] ? 46 : 34),
    type,
    chunks,
    build(chapterId?: number) {
      return box(
        'trak',
        box('tkhd', tkhd),
        ...(edit ? [box('edts', box('elst', edit))] : []),
        ...(chapterId === undefined ? [] : [box('tref', box('chap', u32(chapterId)))]),
        box(
          'mdia',
          box('mdhd', mdhd),
          handler(type, type === 'vide' ? 'Video' : 'Audio'),
          box(
            'minf',
            box(headerType, required(minf, headerType)),
            dataInfo(),
            box('stbl', ...sampleTables, full('co64', u32(count), newOffsets)),
          ),
        ),
      );
    },
  };
}

export function movieHeader(movie: Atom[]) {
  const data = stripDates(required(movie, 'mvhd'));
  const scale = data.readUInt32BE(data[0] ? 20 : 12);
  const ticks = data[0] ? read64(data, 24) : data.readUInt32BE(16);
  const durationMs = Math.round((ticks * 1000) / scale);
  if (!scale || !ticks || !Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error('Rendered MP4 has no movie duration.');
  }
  return { data, ticks, durationMs, scale };
}
