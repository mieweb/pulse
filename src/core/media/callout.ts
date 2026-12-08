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
  /** Keep the mark at its last reliable position during a tracking gap. Defaults to false. */
  keepLoss?: boolean;
  /** Source out-point of a held frame. Times beyond it count real milliseconds on this hold. */
  holdAtMs?: number;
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
    (c.keepLoss === undefined || typeof c.keepLoss === 'boolean') &&
    unit(c.x) &&
    unit(c.y) &&
    typeof c.startMs === 'number' &&
    c.startMs >= 0 &&
    typeof c.endMs === 'number' &&
    Number.isFinite(c.endMs) &&
    c.endMs > c.startMs &&
    (c.holdAtMs === undefined ||
      (Number.isFinite(c.holdAtMs) &&
        c.holdAtMs > 0 &&
        (c.endMs > c.holdAtMs ||
          (c.endMode === 'automatic' && c.follow !== undefined && c.follow.endMs > c.holdAtMs))))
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
export type CalloutTime = { ms: number; holdAtMs?: number };

/** Moving an edge onto or off the final frame changes which clock owns it. */
export function trimCallout(
  c: Callout,
  side: 'startMs' | 'endMs',
  point: CalloutTime,
): Callout | null {
  if (side === 'startMs') {
    if (point.ms >= c.endMs || (point.holdAtMs !== undefined && point.holdAtMs !== c.holdAtMs))
      return null;
    if (point.holdAtMs === undefined && c.holdAtMs !== undefined && point.ms >= c.holdAtMs)
      return null;
    return { ...c, startMs: point.ms };
  }
  if (point.ms <= c.startMs) return null;
  const next = { ...c, endMs: point.ms };
  if (point.holdAtMs !== undefined && point.ms > point.holdAtMs) next.holdAtMs = point.holdAtMs;
  else delete next.holdAtMs;
  return next;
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

/** Both active and review time are bound to the original held source frame. */
export function retainedCalloutEnd(
  callout: CalloutData,
  outMs: number,
  holdEndMs?: number | null,
  endMs = callout.endMs,
) {
  const last =
    callout.holdAtMs === outMs
      ? outMs + (holdEndMs ?? 0)
      : Math.min(outMs, callout.holdAtMs ?? outMs);
  return Math.min(endMs, last);
}

/** A cut copies only what played in the retained source window. Independently created clips
 * (an AI copy or an imported beat) own a fresh lineage even when their source bytes match. */
export function copyCallouts(
  row: CalloutRow,
  makeId: (() => string) | null,
  window?: { startMs: number; endMs: number; holdEndMs?: number | null },
  destinationLineage?: string,
): string | null {
  const lineage = calloutLineage(row);
  const copies = readCalloutData(row.callouts).flatMap((c) => {
    if (!matchesCalloutSource(c, lineage)) return [];
    const automatic = hasAutomaticFollowEnd(c);
    const horizon = calloutReviewEnd(c);
    const startMs = Math.max(c.startMs, window?.startMs ?? c.startMs);
    const endMs = window ? retainedCalloutEnd(c, window.endMs, window.holdEndMs, horizon) : horizon;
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
      const reviewEnd = retainedCalloutEnd(c, window.endMs, window.holdEndMs, copy.follow.endMs);
      copy.follow = sliceFollowTrack(copy.follow, window.startMs, reviewEnd);
      copy.endMode = automatic ? 'automatic' : 'manual';
    }
    if (copy.holdAtMs !== undefined && endMs <= copy.holdAtMs) delete copy.holdAtMs;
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
