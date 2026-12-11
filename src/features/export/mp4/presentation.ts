import { Buffer } from 'buffer';

import { read64, required, type Atom } from './boxes';

type Interval = { start: number; end: number };

/** A passthrough trim can leave complete, recoverable frames behind a playback edit list.
 * The renderer bakes cuts before publishing. Reject an old render that still contains those
 * frames; retain normal codec reordering and AAC encoder priming at the start of a mix. */
export function checkPresentation(
  tables: Atom[],
  edit: Buffer | null,
  mediaScale: number,
  movieScale: number,
  trackTicks: number,
  audio: boolean,
  sampleCount: number,
) {
  const intervals: Interval[] = [];
  const scale = mediaScale / movieScale;
  if (!edit) intervals.push({ start: 0, end: trackTicks * scale });
  else {
    const wide = edit[0] === 1;
    const editCount = edit.readUInt32BE(4);
    if (editCount > (edit.length - 8) / (wide ? 20 : 12)) throw new Error('Invalid MP4 edit list.');
    let remainingTicks = trackTicks;
    for (let i = 0; i < editCount; i++) {
      const offset = 8 + i * (wide ? 20 : 12);
      const duration = wide ? read64(edit, offset) : edit.readUInt32BE(offset);
      const time = offset + (wide ? 8 : 4);
      const gap = edit.readInt32BE(time) === -1;
      if (!gap && remainingTicks > 0 && duration > 0) {
        const start = wide ? read64(edit, time) : edit.readInt32BE(time);
        if (start < 0 || edit.readInt32BE(time + (wide ? 8 : 4)) !== 65536) {
          throw new Error('Publish from a render with speed and cuts applied.');
        }
        intervals.push({ start, end: start + Math.min(remainingTicks, duration) * scale });
      }
      remainingTicks = Math.max(0, remainingTicks - duration);
    }
  }
  intervals.sort((a, b) => a.start - b.start);
  // "stts" provides decode durations. A positive or signed "ctts" offset places a reordered
  // frame on the presentation timeline; testing decode timestamps would reject legitimate H.264.
  const stts = required(tables, 'stts');
  const ctts = tables.find((box) => box.type === 'ctts')?.data;
  const timeEntries = stts.readUInt32BE(4);
  const compEntries = ctts?.readUInt32BE(4) ?? 0;
  if (timeEntries > (stts.length - 8) / 8 || (ctts && compEntries > (ctts.length - 8) / 8)) {
    throw new Error('Invalid MP4 timing table.');
  }
  let remainingSamples = sampleCount;
  let decodeTime = 0;
  let compositionEntry = 0,
    compositionRemaining = 0,
    compositionOffset = 0;
  let intervalIndex = 0;
  let hasPresentedSample = false;
  for (let run = 0; run < timeEntries; run++) {
    const count = stts.readUInt32BE(8 + run * 8);
    const duration = stts.readUInt32BE(12 + run * 8);
    if (!count || count > remainingSamples) throw new Error('Invalid MP4 timing sample count.');
    remainingSamples -= count;
    for (let i = 0; i < count; i++) {
      if (ctts && !compositionRemaining) {
        if (compositionEntry >= compEntries) throw new Error('Incomplete MP4 composition times.');
        const offset = 8 + compositionEntry++ * 8;
        compositionRemaining = ctts.readUInt32BE(offset);
        if (!compositionRemaining) throw new Error('Invalid MP4 composition time count.');
        compositionOffset = ctts[0] ? ctts.readInt32BE(offset + 4) : ctts.readUInt32BE(offset + 4);
      }
      const start = decodeTime + compositionOffset;
      const end = start + duration;
      decodeTime += duration;
      if (ctts) compositionRemaining--;
      while (intervalIndex > 0 && intervals[intervalIndex - 1].end > start) intervalIndex--;
      while (intervalIndex < intervals.length && intervals[intervalIndex].end <= start)
        intervalIndex++;
      const range = intervals[intervalIndex];
      if (range && range.start < end) {
        hasPresentedSample = true;
        continue;
      }
      // Native AAC encoders declare 1024 samples of priming (FFmpeg/Media3) or 2112
      // (AVFoundation). Their preroll packets are needed to decode the first approved sample.
      const priming = intervals[0]?.start;
      if (audio && (priming === 1024 || priming === 2112) && end <= priming) continue;
      throw new Error('Rendered MP4 contains samples outside its published timeline.');
    }
  }
  if (!hasPresentedSample) throw new Error('No visible or audible samples in the rendered track.');
  if (remainingSamples || compositionRemaining || compositionEntry !== compEntries)
    throw new Error('Incomplete MP4 timing table.');
}
