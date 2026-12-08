import { calloutsFromSegment } from '@/core/media/callout';
import { readPictureLayout } from '@/core/media/voiceover-layout';
import type { Segment } from '@/db/schema';
import { layoutCallouts } from '@/features/editor/callout-timing';
import { timelineLayout } from '@/features/editor/timeline-geometry';
import type { TranscriptLine } from '@/core/types/transcription';
import { clipRender, effMs } from '@/utils/segment-window';

/** Only legacy callouts on trimmed clips need a probe to recover their source frame grid. */
export function calloutClockFiles(segments: readonly Segment[]): string[] {
  return [
    ...new Set(
      segments.flatMap((s) => {
        if (!s.callouts || effMs(s) <= 0) return [];
        const { file, inMs } = clipRender(s);
        return inMs > 0 && calloutsFromSegment(s).some((c) => c.frameMs === undefined)
          ? [file]
          : [];
      }),
    ),
  ];
}

/** One snapshot supplies both the MP4 render and the persisted export's content key. */
export function makeExportOverlays(
  segments: readonly Segment[],
  savedLayout?: string | null,
  lines: readonly TranscriptLine[] = [],
  captionY: number | null = null,
  frameMsByFile: ReadonlyMap<string, number> = new Map(),
) {
  const clips = segments.filter((s) => effMs(s) > 0);
  const saved = clips.flatMap(calloutsFromSegment);
  const windows = clips.map((s) => clipRender(s));
  const frames = windows.map(({ file }) => frameMsByFile.get(file) ?? 0);
  const ready = calloutClockFiles(clips).every((file) => frameMsByFile.has(file));
  const callouts = saved.length
    ? layoutCallouts(
        saved,
        clips.map((s, i) => ({
          id: s.id,
          merge: { endMs: windows[i].outMs, holdEndMs: s.holdEndMs ?? undefined },
          edit: { startMs: windows[i].inMs, speed: windows[i].speed },
        })),
        readPictureLayout(clips, savedLayout) ?? timelineLayout(clips.map(effMs), null),
        frames,
      )
    : [];
  // v2 re-encodes saved overlay movies with corrected alpha and frame boundaries.
  const key =
    callouts.length || lines.length
      ? '|overlays2 ' +
        JSON.stringify([
          callouts.map((c) => [c.type, c.text, c.x, c.y, c.startMs, c.endMs]),
          lines.map((l) => [l.text, l.t0, l.t1, l.words]),
          lines.length ? captionY : null,
        ])
      : '';
  return { callouts, lines, captionY, key, ready };
}
export type ExportOverlays = ReturnType<typeof makeExportOverlays>;
