import { Buffer } from 'buffer';
import type { File } from 'expo-file-system';

import { checkedTitleCardJpeg } from '@/core/title-card-jpeg';
import type { TranscriptLine } from '@/features/transcription/whisper';

import { box, children, extent, full, handler, header, u32, type Extent } from './mp4/boxes';
import { mediaTrack, movieHeader } from './mp4/media';
import { captionSamples, chapterSamples, timedTrack } from './mp4/text-tracks';
import { publishedXmp, publicText, type PublishedMetadata } from './published-xmp';

type Captions = { lines: readonly TranscriptLine[]; y: number | null };
// A plain Save or Share carries only approved artwork. Never opt it into publishing project
// identifiers, titles, cue text or chapter names just because the creator picked a card.
type Publication =
  (PublishedMetadata & { captions: Captions; titleCard?: Uint8Array }) | { titleCard: Uint8Array };

function publicTags(publication: Publication): Buffer {
  const metadata: Partial<PublishedMetadata> = 'beats' in publication ? publication : {};
  const tags: Buffer[] = [];
  for (const [key, value] of [
    ['©nam', metadata.title],
    ['desc', metadata.description],
  ] as const) {
    if (value) tags.push(box(key, box('data', u32(1), u32(0), Buffer.from(publicText(value)))));
  }
  if (publication.titleCard) {
    const jpeg = checkedTitleCardJpeg(publication.titleCard);
    tags.push(box('covr', box('data', u32(13), u32(0), jpeg)));
  }
  return box('udta', full('meta', handler('mdir', ''), box('ilst', ...tags)));
}

function publishedTracks(
  publication: Publication,
  chapterId: number,
  ticks: number,
  durationMs: number,
  tracks: readonly { alternateGroup: number }[],
) {
  if (!('beats' in publication)) return { texts: [], xmp: Buffer.alloc(0) };
  const beats = publication.beats
    .filter((beat) => beat.endMs > beat.startMs && beat.startMs < durationMs)
    .map((beat, i) => ({
      ...beat,
      endMs: Math.min(beat.endMs, durationMs),
      title: publicText(beat.title ?? '').trim() || `Beat ${i + 1}`,
    }));
  if (!beats.length) throw new Error('The published movie must contain a playable beat.');
  beats[beats.length - 1].endMs = durationMs;
  if (
    beats.some(
      (beat, i) =>
        !Number.isSafeInteger(beat.startMs) || beat.startMs !== (i ? beats[i - 1].endMs : 0),
    )
  ) {
    throw new Error('Published beats must cover the finished timeline in order.');
  }
  const texts = [timedTrack(chapterSamples(beats), chapterId, ticks, durationMs, 0)];
  const cues = captionSamples(publication.captions.lines, publication.captions.y, durationMs);
  if (cues.length) {
    const group = Math.max(...tracks.map((track) => track.alternateGroup)) + 1;
    texts.push(timedTrack(cues, chapterId + 1, ticks, durationMs, group));
  }
  const xmp = box(
    'uuid',
    Buffer.from('be7acfcb97a942e89c71999491e3afac', 'hex'),
    Buffer.from(publishedXmp({ ...publication, beats })),
  );
  return { texts, xmp };
}

/** Plan a fast-start publication from a finished native render. The read callback never reads mdat. */
export function planPublishedMp4(
  size: number,
  read: (offset: number, length: number) => Buffer,
  publication: Publication,
) {
  const top: Extent[] = [];
  for (let offset = 0; offset < size;) {
    const prefix = read(offset, 8);
    const entry = extent(prefix.readUInt32BE(0) === 1 ? read(offset, 16) : prefix, offset, size);
    top.push(entry);
    offset = entry.end;
  }
  if (top.some((item) => item.type === 'moof'))
    throw new Error('Expected a finished, non-fragmented MP4.');
  const find = (type: string) => {
    const found = top.find((item) => item.type === type);
    if (!found) throw new Error(`Missing ${type} in rendered MP4.`);
    return read(found.start, found.end - found.start);
  };
  const ftyp = box('ftyp', find('ftyp'));
  const movie = children(find('moov'));
  const media = top.filter((entry) => entry.type === 'mdat');
  const { data: mvhd, durationMs, ticks, scale } = movieHeader(movie);
  const tracks = movie
    .filter((entry) => entry.type === 'trak')
    .map(({ data }) => mediaTrack(children(data), media, scale, ticks))
    .filter((track) => track !== null);
  if (new Set(tracks.map((track) => track.type)).size !== tracks.length) {
    throw new Error('Expected one rendered picture and one default audio mix.');
  }
  if (!tracks.some((track) => track.type === 'vide')) throw new Error('Rendered MP4 has no video.');
  const chapterId = Math.max(...tracks.map((track) => track.id)) + 1;

  const { texts, xmp } = publishedTracks(publication, chapterId, ticks, durationMs, tracks);
  mvhd.writeUInt32BE(chapterId + texts.length, mvhd.length - 4);
  const tags = publicTags(publication);
  const chunks = tracks.flatMap((track) => track.chunks).sort((a, b) => a.source - b.source);
  const mediaLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const mdat = header(
    'mdat',
    mediaLength + texts.reduce((sum, track) => sum + track.data.length, 0),
  );
  // All output chunk offsets are co64, so the moov size is independent of where the data lands.
  function buildMovie(textOffset: number) {
    const textTracks = texts.map((track) => {
      const built = track.build(textOffset);
      textOffset += track.data.length;
      return built;
    });
    return box(
      'moov',
      box('mvhd', mvhd),
      ...tracks.map((track) => track.build(texts.length ? chapterId : undefined)),
      ...textTracks,
      tags,
    );
  }
  let cursor = ftyp.length + buildMovie(0).length + xmp.length + mdat.length;
  const ranges: { start: number; length: number }[] = [];
  for (const chunk of chunks) {
    chunk.offsets.writeUInt32BE(Math.floor(cursor / 2 ** 32), chunk.index * 8);
    chunk.offsets.writeUInt32BE(cursor % 2 ** 32, chunk.index * 8 + 4);
    cursor += chunk.length;
    const last = ranges.at(-1);
    if (last && last.start + last.length === chunk.source) last.length += chunk.length;
    else ranges.push({ start: chunk.source, length: chunk.length });
  }
  const moov = buildMovie(cursor);
  // Keep older readers' box order whenever possible. For a large index, put the marker packet
  // and the movie header ahead of the artwork so the player can read both in its first MiB.
  const earlyXmp = publication.titleCard && ftyp.length + moov.length + xmp.length > 1024 * 1024;
  return {
    prefix: Buffer.concat(earlyXmp ? [ftyp, xmp, moov, mdat] : [ftyp, moov, xmp, mdat]),
    ranges,
    text: texts.map((track) => track.data),
  };
}

/** Create a distinct MP4. Failed/cancelled writes never modify the cached native render. */
export async function writePublishedMp4(
  options: Publication & { source: File; destination: File; signal?: AbortSignal },
): Promise<void> {
  const { source, destination, signal } = options;
  if (source.uri === destination.uri || destination.exists)
    throw new Error('Publication needs a new destination file.');
  const input = source.open();
  let created = false;
  const checkCancelled = () => {
    if (signal?.aborted) throw new Error('MP4 publication was cancelled.');
  };
  const read = (offset: number, length: number) => {
    input.offset = offset;
    const data = input.readBytes(length);
    if (data.length !== length) throw new Error('Rendered MP4 changed during publication.');
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  };
  try {
    checkCancelled();
    const plan = planPublishedMp4(input.size ?? 0, read, options);
    destination.create();
    created = true;
    const output = destination.open();
    // Expo's native Data converter on Hermes accepts a plain typed array, not a Buffer subclass.
    const write = (bytes: Buffer) =>
      output.writeBytes(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    try {
      write(plan.prefix);
      let sinceYield = 0;
      for (const range of plan.ranges) {
        const end = range.start + range.length;
        for (let offset = range.start; offset < end;) {
          checkCancelled();
          const size = Math.min(1024 * 1024, end - offset);
          write(read(offset, size));
          offset += size;
          sinceYield += size;
          if (sinceYield >= 4 * 1024 * 1024) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            sinceYield = 0;
          }
        }
      }
      checkCancelled();
      for (const data of plan.text) write(data);
    } finally {
      output.close();
    }
  } catch (error) {
    if (created && destination.exists) destination.delete();
    throw error;
  } finally {
    input.close();
  }
}
