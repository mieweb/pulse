import type { Segment, VoiceoverTake } from '@/db/schema';
import { WHOLE_MS_BEFORE_FRAME } from '@/utils/engine-rounding';
import { clipRender, effMs } from '@/utils/segment-window';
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

/** Keep the same nearest-µs source reference on both platforms. Native slot lengths use
 * each engine's own rounding, including a trim that starts in the final half-frame. */
export function titleCardWindow(
  { inMs, outMs, speed }: { inMs: number; outMs: number; speed: number },
  durationMs: number,
  frameMs: number,
) {
  if (!(frameMs > 0) || !Number.isFinite(frameMs) || outMs <= inMs)
    return {
      originMs: inMs,
      sourceEndMs: outMs,
      motionMs: Math.floor(Math.max(0, outMs - inMs) / speed),
    };

  if (WHOLE_MS_BEFORE_FRAME) {
    // Join.trimRange divides seconds. Dividing ms by frameMs can round a half-frame down.
    const index = (ms: number) => Math.round(Math.round(ms) / 1000 / (frameMs / 1000));
    const first = index(inMs);
    let start = first * frameMs;
    if (start >= durationMs && inMs < durationMs) start = Math.max(0, durationMs - frameMs);
    const frames = Math.max(1, index(outMs) - first);
    const motion = Math.min(frames * frameMs, durationMs - start);
    return {
      originMs: Math.round(start * 1000) / 1000,
      sourceEndMs: Math.round((start + motion) * 1000) / 1000,
      motionMs: Math.floor(motion / speed + 1e-6),
    };
  }

  // Probe.kt reports fps to 0.001. MergePlan.window truncates each boundary to µs
  // before subtracting, and backs up one frame index at the end of the media.
  const fps = Math.round(1_000_000 / frameMs) / 1000;
  const index = (ms: number) => Math.round((ms * fps) / 1000);
  const atUs = (i: number) => Math.floor((i * 1_000_000) / fps);
  const durationUs = Math.round(durationMs * 1000);
  let first = index(inMs);
  const last = Math.max(index(outMs), first + 1);
  const endUs = Math.min(atUs(last), durationUs);
  if (atUs(first) >= durationUs && inMs < durationMs) first = Math.max(0, first - 1);
  return {
    originMs: Math.round((first * 1_000_000) / fps) / 1000,
    sourceEndMs: Math.min(Math.round((last * 1_000_000) / fps), durationUs) / 1000,
    motionMs: Math.floor((endUs - atUs(first)) / speed / 1000 + 1e-6),
  };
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
    const render = clipRender(clip);
    const length = lengths.get(JSON.stringify(windows[i]));
    const duration = clip.editedFilename ? render.outMs : clip.durationMs;
    let frame = framesBySource.get(JSON.stringify(windows[i].slice(0, 2)));
    // toMergeClip passes an explicit end even for a whole file. Both engines snap it.
    if (!frame && (render.inMs > 0 || length === undefined)) {
      frame = await probeFrameMs(render.file);
      if (!Number.isFinite(frame) || frame <= 0) frame = undefined;
    }
    starts.push(totalMs);
    frameMs.push(frame ?? 0);
    totalMs +=
      length ?? titleCardWindow(render, duration, frame ?? 0).motionMs + (clip.holdEndMs ?? 0);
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
