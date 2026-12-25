import type { Segment } from '@/db/schema';
import { effMs, renderKey, sourceAtTime } from '@/utils/segment-window';
import type { KeptPlayhead, playheadAtSource } from './clip-split';
import { clipIndexAt } from './timeline-geometry';
import type { PreviewTransport } from './use-preview-transport';

// The export cache can reuse identical pictures. The editor must also distinguish
// two beats cut from the same source when a collaborator moves one of them.
export const editorTimelineKey = (rows: readonly Segment[]) =>
  JSON.stringify(rows.map((row) => [row.id, renderKey(row), effMs(row)]));

export type EditorPlayhead = KeptPlayhead & {
  projection?: { key: string; intent: number };
};
type Timeline = {
  key: string;
  clips: Parameters<typeof playheadAtSource>[0];
  layout: Parameters<typeof playheadAtSource>[1];
  frameMs: readonly number[];
  keepOn: { current: EditorPlayhead | null };
  ctl: Pick<
    PreviewTransport['ctl'],
    'getPlayheadMs' | 'getTransportIntent' | 'wantsPlayback' | 'dragging' | 'placing'
  >;
  idle: () => boolean;
};
const timelines = new Map<string, Timeline>();

export function registerEditorPlayhead(draftId: string, timeline: Timeline) {
  timelines.set(draftId, timeline);
  return () => {
    if (timelines.get(draftId) === timeline) timelines.delete(draftId);
  };
}

const paused = ({ ctl, idle }: Timeline) =>
  idle() && !ctl.wantsPlayback() && !ctl.dragging && !ctl.placing;

/** Capture against the still-visible layout. Only arm the seek after the transaction commits. */
export function captureEditorPlayhead(draftId: string, incoming: readonly Segment[]) {
  const timeline = timelines.get(draftId);
  if (!timeline || !paused(timeline)) return;
  const { layout, clips, frameMs, keepOn, ctl } = timeline;
  if (keepOn.current && !keepOn.current.projection && keepOn.current.until >= Date.now()) return;
  const key = editorTimelineKey(incoming.filter((row) => effMs(row) > 0));
  if (key === timeline.key) return;
  const time = ctl.getPlayheadMs();
  const index = clipIndexAt(layout.starts, time);
  const clip = clips[index];
  if (!clip || !Number.isFinite(time)) return;
  const sourceMs = sourceAtTime(clip.edit, layout.starts[index], time, frameMs[index]);
  const intent = ctl.getTransportIntent();
  return () => {
    if (
      timelines.get(draftId) !== timeline ||
      !paused(timeline) ||
      ctl.getTransportIntent() !== intent
    )
      return;
    keepOn.current = {
      id: clip.id,
      uri: clip.uri,
      index,
      sourceMs,
      until: Date.now() + 1000,
      placedMs: null,
      projection: { key, intent },
    };
  };
}

/** A later user gesture or a different set of rows owns the playhead. */
export function currentEditorPlayhead(draftId: string, kept: EditorPlayhead | null) {
  if (!kept?.projection) return kept;
  const timeline = timelines.get(draftId);
  if (
    !timeline ||
    !paused(timeline) ||
    timeline.key !== kept.projection.key ||
    timeline.ctl.getTransportIntent() !== kept.projection.intent
  )
    return null;
  return kept;
}
