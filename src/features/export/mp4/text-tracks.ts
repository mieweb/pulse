import { Buffer } from 'buffer';

import { msToVttTime, webVttCues } from '@/features/transcription/vtt';
import type { TranscriptLine } from '@/features/transcription/whisper';
import { box, dataInfo, full, handler, matrix, u32, u64 } from './boxes';

type Sample = { duration: number; bytes: Buffer };

export function chapterSamples(
  beats: readonly { title: string; startMs: number; endMs: number }[],
): Sample[] {
  return beats.map(({ title, startMs, endMs }) => {
    const name = Buffer.from(title);
    // Chapter samples use a 16-bit byte length. Keep the full title in XMP; never split UTF-8.
    let end = Math.min(65535, name.length);
    while (end < name.length && (name[end] & 0xc0) === 0x80) end--;
    const text = name.slice(0, end);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(text.length);
    return {
      duration: endMs - startMs,
      bytes: Buffer.concat([length, text, box('encd', u32(0x100))]),
    };
  });
}

export function captionSamples(
  lines: readonly TranscriptLine[],
  y: number | null,
  end: number,
): Sample[] {
  const cues = webVttCues(lines, y, end).filter((cue) => cue.text);
  if (!cues.length) return [];
  // An MP4 WebVTT sample holds *all* cues active during a single interval, including overlap.
  const events = cues
    .flatMap((cue, index) => [
      { time: cue.start, index, start: true },
      { time: cue.end, index, start: false },
    ])
    .sort((a, b) => a.time - b.time);
  const active = new Set<number>();
  const samples: Sample[] = [];
  let previous = 0;
  function through(time: number) {
    if (time <= previous) return;
    const bytes = !active.size
      ? box('vtte')
      : Buffer.concat(
          Array.from(active, (index) => {
            const { text, settings } = cues[index];
            return box(
              'vttc',
              ...(settings ? [box('sttg', Buffer.from(settings))] : []),
              ...(text.includes('<') ? [box('ctim', Buffer.from(msToVttTime(previous)))] : []),
              box('payl', Buffer.from(text)),
            );
          }),
        );
    samples.push({ duration: time - previous, bytes });
    previous = time;
  }
  for (const event of events) {
    through(event.time);
    if (event.start) active.add(event.index);
    else active.delete(event.index);
  }
  through(end);
  return samples;
}

function textDescription(isCaption: boolean) {
  const sampleEntry = Buffer.alloc(8);
  sampleEntry.writeUInt16BE(1, 6);
  if (isCaption) return box('wvtt', sampleEntry, box('vttC', Buffer.from('WEBVTT')));
  // A QuickTime chapter uses text with a default style and a one-entry font table.
  const style = Buffer.alloc(12);
  style.writeUInt16BE(1, 4);
  const font = Buffer.from([0, 1, 0, 1, 0]); // one font, id 1, empty name
  return box('text', sampleEntry, u32(1), Buffer.alloc(14), style, box('ftab', font));
}

function mediaInfo(isCaption: boolean) {
  if (isCaption) return full('nmhd');
  const graphics = Buffer.alloc(12);
  graphics.writeUInt16BE(0x40, 0);
  for (const i of [2, 4, 6]) graphics.writeUInt16BE(0x8000, i);
  return box('gmhd', full('gmin', graphics), box('text', matrix));
}

export function timedTrack(
  samples: Sample[],
  id: number,
  movieTicks: number,
  durationMs: number,
  captionGroup: number,
) {
  const isCaption = captionGroup !== 0;
  const data = Buffer.concat(samples.map(({ bytes }) => bytes));
  const wideTrack = movieTicks > 0xffffffff;
  const trackFields = Buffer.alloc(16);
  trackFields.writeUInt16BE(captionGroup, 10);
  const tkhd = box(
    'tkhd',
    u32((wideTrack ? 0x1000000 : 0) + (isCaption ? 3 : 2)),
    Buffer.alloc(wideTrack ? 16 : 8),
    u32(id),
    u32(0),
    wideTrack ? u64(movieTicks) : u32(movieTicks),
    trackFields,
    matrix,
    Buffer.alloc(8),
  );
  // No language selection exists in the source model. Use ISO 639-2 "und" (undetermined).
  const wideMedia = durationMs > 0xffffffff;
  const mdhd = box(
    'mdhd',
    u32(wideMedia ? 0x1000000 : 0),
    Buffer.alloc(wideMedia ? 16 : 8),
    u32(1000),
    wideMedia ? u64(durationMs) : u32(durationMs),
    u32(0x55c40000),
  );
  const sizes = Buffer.alloc(samples.length * 4);
  const runs: { duration: number; count: number }[] = [];
  samples.forEach((sample, index) => {
    sizes.writeUInt32BE(sample.bytes.length, index * 4);
    const last = runs.at(-1);
    if (last?.duration === sample.duration) last.count++;
    else runs.push({ duration: sample.duration, count: 1 });
  });
  const timing = Buffer.alloc(runs.length * 8);
  runs.forEach((run, i) => {
    timing.writeUInt32BE(run.count, i * 8);
    timing.writeUInt32BE(run.duration, i * 8 + 4);
  });
  return {
    data,
    build(offset: number) {
      const stbl = box(
        'stbl',
        full('stsd', u32(1), textDescription(isCaption)),
        full('stts', u32(runs.length), timing),
        full('stsc', u32(1), u32(1), u32(samples.length), u32(1)),
        full('stsz', u32(0), u32(samples.length), sizes),
        full('co64', u32(1), u64(offset)),
      );
      return box(
        'trak',
        tkhd,
        box(
          'mdia',
          mdhd,
          handler('text', isCaption ? 'Captions' : 'Chapters'),
          box('minf', mediaInfo(isCaption), dataInfo(), stbl),
        ),
      );
    },
  };
}
