/** Picture coordinates are fractions of the composed canvas. Times use the owning clip's
 * source clock so trimming, reordering and speed changes carry its overlays with the picture. */
export type CalloutData = {
  id: string;
  type: 'arrow' | 'circle' | 'rectangle' | 'text';
  text?: string;
  x: number;
  y: number;
  frameMs?: number;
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
    (c.frameMs === undefined || (Number.isFinite(c.frameMs) && c.frameMs > 0)) &&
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
    throw new Error('Could not read the saved callouts.');
  return values;
}
export function calloutsFromSegment(row: { id: string; callouts?: string | null }): Callout[] {
  return readCalloutData(row.callouts).map((c) => ({ ...c, clipId: row.id }));
}

export function copyCallouts(
  raw: string | null | undefined,
  makeId: (() => string) | null,
  window?: { startMs: number; endMs: number },
): string | null {
  const copies = readCalloutData(raw).flatMap((c) => {
    const startMs = Math.max(c.startMs, window?.startMs ?? c.startMs);
    const endMs = Math.min(c.endMs, window?.endMs ?? c.endMs);
    return endMs > startMs ? [{ ...c, id: makeId?.() ?? c.id, startMs, endMs }] : [];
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
