import { readCalloutData } from '@/core/media/callout';
import { HISTORY_MAX_JSON_BYTES } from './persisted-history';

type Row = Record<string, unknown>;
type Direction = 'export' | 'import';
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

/** Include extension properties when comparing two versions of the same ID. Object key order
 * has no meaning in JSON; array order (including a tracked path's order) does. */
function equalJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a))
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => equalJson(v, b[i]));
  return (
    record(a) &&
    record(b) &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(
      (key) => Object.prototype.hasOwnProperty.call(b, key) && equalJson(a[key], b[key]),
    )
  );
}

function mergeSpotlights(spotlights: unknown, callouts: unknown) {
  if (callouts == null || spotlights === callouts) return spotlights;
  if (spotlights == null) return callouts;
  if (typeof spotlights !== 'string' || typeof callouts !== 'string')
    throw new Error('Invalid spotlight data in the .pulse project.');
  const current = readCalloutData(spotlights);
  const byId = new Map(current.map((s) => [s.id, s]));
  const extra = readCalloutData(callouts).filter((s) => {
    const existing = byId.get(s.id);
    if (!existing) return true;
    if (!equalJson(existing, s))
      throw new Error(`Conflicting .pulse spotlight definitions for ID "${s.id}".`);
    return false;
  });
  return extra.length ? JSON.stringify([...current, ...extra]) : spotlights;
}

function segment(row: Row, direction: Direction): Row {
  const oldKey = direction === 'export' ? 'callouts' : 'spotlights';
  if (!Object.prototype.hasOwnProperty.call(row, oldKey)) return row;
  const { callouts, spotlights, ...rest } = row;
  const value = mergeSpotlights(spotlights, callouts);
  if (direction === 'export') return value == null ? rest : { ...rest, spotlights: value };
  return { ...rest, callouts: value };
}

/** Rewrite only history receipts and their captured segment rows. The checkpoint, user text,
 * overlay contents and references in other kinds of step are opaque to this format adapter. */
function history(raw: unknown, direction: Direction): unknown {
  if (typeof raw !== 'string') return raw;
  // The wire keys are slightly longer. The ordinary parser applies its exact byte budget to
  // the decoded history; bound the input before parsing an untrusted project.
  if (raw.length > 2 * HISTORY_MAX_JSON_BYTES)
    throw new Error('Undo history exceeds its retention limit.');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // Let the existing history validator report the malformed data with its project context.
    return raw;
  }
  if (!record(value)) return raw;
  let changed = false;
  function taken(v: unknown) {
    if (!record(v)) return;
    for (const rows of [v.rows, v.replaced]) {
      if (!Array.isArray(rows)) continue;
      for (const [i, row] of rows.entries()) {
        if (!record(row)) continue;
        const next = segment(row, direction);
        if (row !== next) {
          rows[i] = next;
          changed = true;
        }
      }
    }
  }
  for (const stack of [value.past, value.future]) {
    if (!Array.isArray(stack)) continue;
    for (const step of stack) {
      if (!record(step)) continue;
      if (step.kind === (direction === 'export' ? 'callout' : 'spotlight')) {
        step.kind = direction === 'export' ? 'spotlight' : 'callout';
        changed = true;
      } else if (step.kind === 'added') {
        taken(step.taken);
        if (Array.isArray(step.splits))
          for (const split of step.splits) if (record(split)) taken(split.before);
      }
    }
  }
  return changed ? JSON.stringify(value) : raw;
}

export function projectSpotlightTables(tables: Record<string, Row[]>, direction: Direction) {
  const result = { ...tables };
  if (Array.isArray(tables.segments))
    result.segments = tables.segments.map((row) => (record(row) ? segment(row, direction) : row));
  if (Array.isArray(tables.drafts))
    result.drafts = tables.drafts.map((row) => {
      if (!record(row) || row.undoHistory == null) return row;
      const undoHistory = history(row.undoHistory, direction);
      return undoHistory === row.undoHistory ? row : { ...row, undoHistory };
    });
  return result;
}
