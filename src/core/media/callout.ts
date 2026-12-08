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
  /** Source out-point of a held frame. Times beyond it count real milliseconds on this hold. */
  holdAtMs?: number;
  startMs: number;
  endMs: number;
};
export type Callout = CalloutData & { clipId: string };
export const DEFAULT_CALLOUT_TEXT = 'Look here';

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
    unit(c.x) &&
    unit(c.y) &&
    typeof c.startMs === 'number' &&
    c.startMs >= 0 &&
    typeof c.endMs === 'number' &&
    Number.isFinite(c.endMs) &&
    c.endMs > c.startMs &&
    (c.holdAtMs === undefined ||
      (Number.isFinite(c.holdAtMs) && c.holdAtMs > 0 && c.endMs > c.holdAtMs))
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
    throw new Error('Could not read the saved callouts.');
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

export function retainedCalloutEnd(callout: CalloutData, outMs: number, holdEndMs?: number | null) {
  const last =
    callout.holdAtMs === outMs
      ? outMs + (holdEndMs ?? 0)
      : Math.min(outMs, callout.holdAtMs ?? outMs);
  return Math.min(callout.endMs, last);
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
    const startMs = Math.max(c.startMs, window?.startMs ?? c.startMs);
    const endMs = window ? retainedCalloutEnd(c, window.endMs, window.holdEndMs) : c.endMs;
    if (endMs <= startMs) return [];
    const copy = { ...c, id: makeId?.() ?? c.id, startMs, endMs };
    if (copy.holdAtMs !== undefined && endMs <= copy.holdAtMs) delete copy.holdAtMs;
    if (destinationLineage !== undefined) copy.sourceLineage = destinationLineage;
    return [copy];
  });
  return copies.length ? JSON.stringify(copies) : null;
}

/** Callout IDs identify timeline controls and Undo within a draft, including across clips. */
export function assertProjectCallouts(rows: readonly Record<string, unknown>[]) {
  const idsByDraft = new Map<unknown, Set<string>>();
  for (const row of rows) {
    if (row.callouts == null) continue;
    if (typeof row.callouts !== 'string') throw new Error('Invalid saved callouts.');
    const ids = idsByDraft.get(row.draftId) ?? new Set<string>();
    idsByDraft.set(row.draftId, ids);
    for (const c of readCalloutData(row.callouts)) {
      if (ids.has(c.id)) throw new Error('Duplicate callout in the same draft.');
      ids.add(c.id);
    }
  }
}
