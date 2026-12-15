import { calloutLineage, calloutsFromSegment, type Callout } from '@/core/media/callout';
import { readPictureLayout } from '@/core/media/voiceover-layout';
import type { Segment } from '@/db/schema';
import { layoutCallouts } from '@/features/editor/callout-timing';
import { timelineLayout } from '@/features/editor/timeline-geometry';
import type { OverlayPosition } from '@/features/transcription/overlay-timing';
import type { TranscriptLine } from '@/core/types/transcription';
import { clipRender, effMs } from '@/utils/segment-window';

// Frame-rate probing, export and the catalog share each database snapshot. Decoding a packed
// path can otherwise happen three times per snapshot for a trimmed clip.
const savedByRow = new WeakMap<
  Segment,
  { raw: string; id: string; lineage: string; values: Callout[] }
>();

function snapshotCallouts(row: Segment) {
  if (row.callouts == null) return [];
  const saved = savedByRow.get(row);
  const lineage = calloutLineage(row);
  if (saved && saved.raw === row.callouts && saved.id === row.id && saved.lineage === lineage)
    return saved.values;
  const values = calloutsFromSegment(row);
  savedByRow.set(row, { raw: row.callouts, id: row.id, lineage, values });
  return values;
}

/** Only legacy callouts on trimmed clips need a probe to recover their source frame grid. */
export function calloutClockFiles(segments: readonly Segment[]): string[] {
  return [
    ...new Set(
      segments.flatMap((s) => {
        if (!s.callouts || effMs(s) <= 0) return [];
        const { file, inMs } = clipRender(s);
        return inMs > 0 && snapshotCallouts(s).some((c) => c.frameMs === undefined) ? [file] : [];
      }),
    ),
  ];
}

/** FNV-1a over the painted positions. A single moving path could otherwise add several
 * megabytes of JSON to every persisted export and upload signature. Little-endian doubles
 * preserve fractional PTS and subpixel geometry; offscreen samples paint the same pixels. */
function motionKey(motion: readonly OverlayPosition[]) {
  const bytes = new Uint8Array(24);
  const view = new DataView(bytes.buffer);
  let hash = 0xcbf29ce484222325n;
  for (const { ms, x, y, visible } of motion) {
    view.setFloat64(0, ms, true);
    view.setFloat64(8, visible ? x : -1, true);
    view.setFloat64(16, visible ? y : -1, true);
    for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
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
  const saved = clips.flatMap(snapshotCallouts);
  const windows = clips.map((s) => clipRender(s));
  const frames = windows.map(({ file }) => frameMsByFile.get(file) ?? 0);
  const ready = calloutClockFiles(clips).every((file) => frameMsByFile.has(file));
  const callouts = saved.length
    ? layoutCallouts(
        saved,
        clips.map((s, i) => ({
          id: s.id,
          stabilization: s.stabilization,
          edit: { ...windows[i], startMs: windows[i].inMs },
          merge: { endMs: windows[i].outMs, holdEndMs: s.holdEndMs ?? undefined },
        })),
        readPictureLayout(clips, savedLayout) ?? timelineLayout(clips.map(effMs), null),
        frames,
      ).filter((callout) => callout.endMs > callout.startMs) // Review-only markers paint no frames.
    : [];
  // v2 re-encodes saved overlay movies with corrected alpha and frame boundaries.
  const key =
    callouts.length || lines.length
      ? '|overlays2 ' +
        JSON.stringify([
          callouts.map((c) => [
            c.type,
            c.text,
            c.x,
            c.y,
            c.startMs,
            c.endMs,
            ...(c.motion ? [motionKey(c.motion)] : []),
          ]),
          lines.map((l) => [l.text, l.t0, l.t1, l.words]),
          lines.length ? captionY : null,
        ])
      : '';
  return { callouts, lines, captionY, key, ready };
}
export type ExportOverlays = ReturnType<typeof makeExportOverlays>;
