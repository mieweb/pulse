import { calloutsFromSegment } from '@/core/media/callout';
import { readPictureLayout } from '@/core/media/voiceover-layout';
import type { Segment } from '@/db/schema';
import { layoutCallouts } from '@/features/editor/callout-timing';
import { timelineLayout } from '@/features/editor/timeline-geometry';
import type { TranscriptLine } from '@/core/types/transcription';
import { clipRender, effMs } from '@/utils/segment-window';

/** One snapshot supplies both the MP4 render and the persisted export's content key. */
export function makeExportOverlays(
  segments: readonly Segment[],
  savedLayout?: string | null,
  lines: readonly TranscriptLine[] = [],
  captionY: number | null = null,
) {
  const clips = segments.filter((s) => effMs(s) > 0);
  const saved = clips.flatMap(calloutsFromSegment);
  const callouts = saved.length
    ? layoutCallouts(
        saved,
        clips.map((s) => {
          const { inMs, speed } = clipRender(s);
          return { id: s.id, edit: { startMs: inMs, speed } };
        }),
        readPictureLayout(clips, savedLayout) ?? timelineLayout(clips.map(effMs), null),
      )
    : [];
  const key =
    callouts.length || lines.length
      ? '|overlays1 ' +
        JSON.stringify([
          callouts.map((c) => [c.type, c.text, c.x, c.y, c.startMs, c.endMs]),
          lines.map((l) => [l.text, l.t0, l.t1, l.words]),
          lines.length ? captionY : null,
        ])
      : '';
  return { callouts, lines, captionY, key };
}
export type ExportOverlays = ReturnType<typeof makeExportOverlays>;
