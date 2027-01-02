import type { Segment, VoiceoverTake } from '@/db/schema';
import { clipRender, effMs, snapToFrame } from '@/utils/segment-window';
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
function pictureWindow(s: Segment, r = clipRender(s)) {
  return [
    s.voiceoverLineage ?? s.id,
    !!s.editedFilename,
    r.inMs,
    r.outMs,
    r.speed,
    ...(s.holdEndMs ? [s.holdEndMs] : []),
  ];
}

function pictureWindows(segments: readonly Segment[]) {
  return segments.flatMap((s) => {
    const r = clipRender(s);
    return r.outMs > r.inMs ? [pictureWindow(s, r)] : [];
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

function savedPictureLayout(saved: string | null | undefined) {
  if (!saved) return;
  try {
    const record = JSON.parse(saved);
    if (
      record?.platform !== process.env.EXPO_OS ||
      !Array.isArray(record.windows) ||
      !record.windows.every(
        (w: unknown) =>
          Array.isArray(w) &&
          (w.length === 5 || w.length === 6) &&
          typeof w[0] === 'string' &&
          typeof w[1] === 'boolean' &&
          w.slice(2).every(Number.isFinite) &&
          w[2] >= 0 &&
          w[3] > w[2] &&
          w[4] > 0 &&
          (w.length === 5 || w[5] > 0),
      ) ||
      !Array.isArray(record.starts) ||
      record.starts.length !== record.windows.length ||
      record.starts[0] !== 0 ||
      !Number.isFinite(record.totalMs) ||
      !record.starts.every(
        (start: number, i: number) =>
          Number.isFinite(start) && start < (record.starts[i + 1] ?? record.totalMs),
      )
    )
      return;
    const layout: PictureLayout = {
      starts: record.starts,
      totalMs: record.totalMs,
      ...sourceFrames(record.frameMs, record.windows.length),
    };
    return { windows: record.windows as unknown[][], layout };
  } catch {
    return;
  }
}

export function readPictureLayout(
  segments: readonly Segment[],
  saved: string | null | undefined,
): PictureLayout | undefined {
  const record = savedPictureLayout(saved);
  if (record && JSON.stringify(record.windows) === JSON.stringify(pictureWindows(segments)))
    return record.layout;
}

/** Like the native trim, a start in the final half-frame uses the last frame of the file. */
export function titleCardOrigin(inMs: number, durationMs: number, frameMs: number) {
  const start = snapToFrame(inMs, frameMs);
  return start >= durationMs && inMs < durationMs ? Math.max(0, durationMs - frameMs) : start;
}

/** Home and Send can run after an edit or transfer, before the editor measures the new cut.
 * A measured length belongs to one exact window. Its source frame rate survives a trim or split.
 * Never write these estimates back as a measured layout for narration. */
export async function titleCardLayout(
  segments: readonly Segment[],
  saved: string | null | undefined,
  probeFrameMs: (file: string) => Promise<number>,
): Promise<PictureLayout> {
  const clips = segments.filter((s) => effMs(s) > 0);
  const windows = clips.map((clip) => pictureWindow(clip));
  const record = savedPictureLayout(saved);
  const sameCut = record && JSON.stringify(record.windows) === JSON.stringify(windows);
  if (sameCut && record.layout.frameMs) return record.layout;

  const lengths = new Map<string, number>();
  const framesBySource = new Map<string, number>();
  // A legacy layout without source rates only describes the original cut as a whole.
  if (record && (sameCut || record.layout.frameMs)) {
    const { starts, totalMs, frameMs } = record.layout;
    record.windows.forEach((window, i) => {
      lengths.set(JSON.stringify(window), (starts[i + 1] ?? totalMs) - starts[i]);
      if (frameMs) framesBySource.set(JSON.stringify(window.slice(0, 2)), frameMs[i]);
    });
  }
  const starts: number[] = [];
  const frameMs: number[] = [];
  let totalMs = 0;
  for (const [i, clip] of clips.entries()) {
    const { inMs, outMs, speed, file } = clipRender(clip);
    const length = lengths.get(JSON.stringify(windows[i]));
    const duration = clip.editedFilename ? outMs : clip.durationMs;
    let frame = framesBySource.get(JSON.stringify(windows[i].slice(0, 2)));
    // toMergeClip passes an explicit end even for a whole file. Both engines snap it.
    if (!frame && (inMs > 0 || length === undefined)) {
      frame = await probeFrameMs(file);
      if (!Number.isFinite(frame) || frame <= 0) frame = undefined;
    }
    starts.push(totalMs);
    frameMs.push(frame ?? 0);
    if (length !== undefined) {
      totalMs += length;
    } else if (frame && outMs > inMs) {
      const start = titleCardOrigin(inMs, duration, frame);
      const frames = Math.max(1, Math.round((snapToFrame(outMs, frame) - start) / frame));
      const motion = Math.min(frames * frame, duration - start);
      totalMs += Math.floor(motion / speed + 1e-6) + (clip.holdEndMs ?? 0);
    } else {
      totalMs += Math.floor(effMs(clip) + 1e-6);
    }
  }
  return { starts, totalMs, frameMs };
}

/** Resolve the source picture clock identically while planning and saving a timeline cut. */
export function projectEditLayout(
  segments: readonly Segment[],
  takes: readonly VoiceoverTake[],
  voiceoverLayout?: string | null,
): PictureLayout | undefined {
  return readPictureLayout(segments, voiceoverLayout) ?? recordedPictureLayout(takes, segments);
}
