import type { Segment, VoiceoverTake } from '@/db/schema';
import { clipRender } from '@/utils/segment-window';
import { recordedPictureLayout } from './voiceover-placement';

type PictureLayout = { starts: readonly number[]; totalMs: number };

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
  return JSON.stringify({
    platform: process.env.EXPO_OS,
    windows: pictureWindows(segments),
    starts: layout.starts,
    totalMs: layout.totalMs,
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
    return { starts: record.starts, totalMs: record.totalMs };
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
