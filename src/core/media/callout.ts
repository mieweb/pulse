import {
  followLockEndMs,
  sliceFollowTrack,
  validFollowTrack,
  type FollowTrack,
} from './callout-follow';

/** Picture coordinates are fractions of the composed canvas. Times use the owning clip's
 * source clock so trimming, reordering and speed changes carry its overlays with the picture. */
export type CalloutData = {
  id: string;
  type: 'arrow' | 'circle' | 'rectangle' | 'text';
  text?: string;
  /** Identity of the source clock used at placement, shared by copies playing that picture. */
  sourceLineage?: string;
  x: number;
  y: number;
  frameMs?: number;
  /** Whether the end follows the beat/detector or was set by the designer. Older rows omit this. */
  endMode?: 'automatic' | 'manual';
  follow?: FollowTrack;
  startMs: number;
  endMs: number;
};
export type Callout = CalloutData & { clipId: string };
export const DEFAULT_CALLOUT_TEXT = 'Look here';

/** A legacy follow with a separately customized end keeps that end until explicitly retimed. */
export function hasAutomaticFollowEnd(c: CalloutData) {
  return (
    !!c.follow &&
    (c.endMode === 'automatic' || (c.endMode === undefined && c.endMs === c.follow.endMs))
  );
}

export function calloutReviewEnd(c: CalloutData) {
  return c.follow && hasAutomaticFollowEnd(c) ? Math.max(c.endMs, c.follow.endMs) : c.endMs;
}

/** Materialize the detected end on an explicit edit or copy. Read and replay use the original
 * row for comparisons. Legacy all-lost marks need a positive window to remain repairable. */
export function withDetectedFollowEnd<T extends CalloutData>(c: T): T {
  if (!c.follow || !hasAutomaticFollowEnd(c)) return c;
  // An older row can extend beyond its saved scan. Keep that repair range until reanalysis.
  if (c.endMs > c.follow.endMs) return c;
  const horizon = calloutReviewEnd(c);
  const lockEnd = followLockEndMs(c.follow, c.startMs, horizon);
  return { ...c, endMode: 'automatic', endMs: lockEnd > c.startMs ? lockEnd : horizon };
}

const unit = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 1;
export function validCallout(value: unknown): value is CalloutData {
  if (!value || typeof value !== 'object') return false;
  const c = value as Partial<CalloutData>;
  return (
    typeof c.id === 'string' &&
    /^[\w-]{1,128}$/.test(c.id) &&
    ['arrow', 'circle', 'rectangle', 'text'].includes(c.type ?? '') &&
    (c.text === undefined || typeof c.text === 'string') &&
    (c.sourceLineage === undefined ||
      (typeof c.sourceLineage === 'string' && c.sourceLineage.length > 0)) &&
    (c.frameMs === undefined || (Number.isFinite(c.frameMs) && c.frameMs > 0)) &&
    (c.endMode === undefined || c.endMode === 'automatic' || c.endMode === 'manual') &&
    (c.follow === undefined || validFollowTrack(c.follow)) &&
    unit(c.x) &&
    unit(c.y) &&
    typeof c.startMs === 'number' &&
    c.startMs >= 0 &&
    typeof c.endMs === 'number' &&
    Number.isFinite(c.endMs) &&
    c.endMs > c.startMs
  );
}
export function readCalloutData(raw: string | null | undefined): CalloutData[] {
  if (raw == null) return [];
  const values: unknown = JSON.parse(raw);
  if (
    !Array.isArray(values) ||
    !values.every(validCallout) ||
    new Set(values.map((c) => c.id)).size !== values.length
  )
    throw new Error('Could not read the saved spotlights.');
  return values;
}
export type CalloutRow = { id: string; voiceoverLineage?: string | null; callouts?: string | null };

/** Resetting a legacy baked clip changes its established picture lineage to original:<lineage>.
 * Ordinary trims, including clips split from the baked file, retain the source clock. */
export const calloutLineage = (row: Pick<CalloutRow, 'id' | 'voiceoverLineage'>) =>
  row.voiceoverLineage ?? row.id;

export function matchesCalloutSource(callout: CalloutData, lineage: string): boolean {
  // v1 records have no binding. They are safe on the initial picture. On a previously reset
  // legacy clip there is no reliable way to map that time to a frame of the restored original.
  return callout.sourceLineage === undefined
    ? !lineage.startsWith('original:')
    : callout.sourceLineage === lineage;
}

export function calloutsFromSegment(row: CalloutRow): Callout[] {
  const lineage = calloutLineage(row);
  return readCalloutData(row.callouts)
    .filter((c) => matchesCalloutSource(c, lineage))
    .map((c) => ({ ...c, clipId: row.id }));
}

/** A cut copies only what played in the retained source window. Independently created clips
 * (an AI copy or an imported beat) own a fresh lineage even when their source bytes match. */
export function copyCallouts(
  row: CalloutRow,
  makeId: (() => string) | null,
  window?: { startMs: number; endMs: number },
  destinationLineage?: string,
): string | null {
  const lineage = calloutLineage(row);
  const copies = readCalloutData(row.callouts).flatMap((c) => {
    if (!matchesCalloutSource(c, lineage)) return [];
    const automatic = hasAutomaticFollowEnd(c);
    const horizon = calloutReviewEnd(c);
    const startMs = Math.max(c.startMs, window?.startMs ?? c.startMs);
    const endMs = Math.min(horizon, window?.endMs ?? horizon);
    if (endMs <= startMs) return [];
    // Beyond the mark's automatic end, a split must not create a second review-only callout.
    // An entirely lost legacy mark belongs to the half containing its original in-point.
    if (
      window &&
      automatic &&
      c.follow &&
      startMs > c.startMs &&
      startMs >= followLockEndMs(c.follow, c.startMs, horizon)
    )
      return [];
    const copy = { ...c, id: makeId?.() ?? c.id, startMs, endMs };
    if (copy.follow && window) {
      copy.follow = sliceFollowTrack(copy.follow, window.startMs, window.endMs);
      copy.endMode = automatic ? 'automatic' : 'manual';
    }
    if (destinationLineage !== undefined) copy.sourceLineage = destinationLineage;
    return [withDetectedFollowEnd(copy)];
  });
  return copies.length ? JSON.stringify(copies) : null;
}

/** Callout IDs identify timeline controls and Undo within a draft, including across clips. */
export function assertProjectCallouts(rows: readonly Record<string, unknown>[]) {
  const idsByDraft = new Map<unknown, Set<string>>();
  for (const row of rows) {
    if (row.callouts == null) continue;
    if (typeof row.callouts !== 'string') throw new Error('Invalid saved spotlights.');
    const ids = idsByDraft.get(row.draftId) ?? new Set<string>();
    idsByDraft.set(row.draftId, ids);
    for (const c of readCalloutData(row.callouts)) {
      if (ids.has(c.id)) throw new Error('Duplicate spotlight in the same draft.');
      ids.add(c.id);
    }
  }
}
