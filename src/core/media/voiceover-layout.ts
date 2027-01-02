import type { Segment, VoiceoverTake } from '@/db/schema';
import { clipRender } from '@/utils/segment-window';
import { recordedPictureLayout } from './voiceover-placement';

export type PictureLayout = {
  starts: readonly number[];
  totalMs: number;
  /** Source frame durations for reproducing the preview's trimmed windows. */
  frameMs?: readonly number[];
};

function sourceFrames(frameMs: unknown, count: number): Pick<PictureLayout, 'frameMs'> {
  if (!Array.isArray(frameMs) || frameMs.length !== count) return {};
  for (const ms of frameMs) if (!Number.isFinite(ms) || ms <= 0) return {};
  return { frameMs };
}

// Filenames and row IDs may change in a full-draft copy. The immutable source is identified by
// its lineage; legacy baked edits and pristine originals have different source clocks.
function pictureWindows(segments: readonly Segment[]) {
  return segments.flatMap((s) => {
    const r = clipRender(s);
    return r.outMs > r.inMs
      ? [
          [
            s.voiceoverLineage ?? s.id,
            !!s.editedFilename,
            r.inMs,
            r.outMs,
            r.speed,
            ...(s.holdEndMs ? [s.holdEndMs] : []),
          ],
        ]
      : [];
  });
}

/** The editor's measured frame boundaries, reusable by Send after leaving or reopening the app. */
export function savePictureLayout(segments: readonly Segment[], layout: PictureLayout): string {
  const windows = pictureWindows(segments);
  return JSON.stringify({
    platform: process.env.EXPO_OS,
    windows,
    starts: layout.starts,
    totalMs: layout.totalMs,
    ...sourceFrames(layout.frameMs, windows.length),
  });
}

export function readPictureLayout(
  segments: readonly Segment[],
  saved: string | null | undefined,
): PictureLayout | undefined {
  if (!saved) return;
  try {
    const record = JSON.parse(saved);
    const windows = pictureWindows(segments);
    if (
      record?.platform !== process.env.EXPO_OS ||
      JSON.stringify(record.windows) !== JSON.stringify(windows) ||
      !Array.isArray(record.starts) ||
      record.starts.length !== windows.length ||
      record.starts[0] !== 0 ||
      !Number.isFinite(record.totalMs) ||
      !record.starts.every(
        (start: number, i: number) =>
          Number.isFinite(start) && start < (record.starts[i + 1] ?? record.totalMs),
      )
    )
      return;
    return {
      starts: record.starts,
      totalMs: record.totalMs,
      ...sourceFrames(record.frameMs, windows.length),
    };
  } catch {
    return;
  }
}

/** Resolve the source picture clock identically while planning and saving a timeline cut. */
export function projectEditLayout(
  segments: readonly Segment[],
  takes: readonly VoiceoverTake[],
  voiceoverLayout?: string | null,
): PictureLayout | undefined {
  return readPictureLayout(segments, voiceoverLayout) ?? recordedPictureLayout(takes, segments);
}
