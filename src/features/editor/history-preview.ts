import { calloutLineage, matchesCalloutSource } from '@/core/media/callout';
import type { PlacedVoiceoverTake } from '@/core/media/voiceover-placement';
import type { AddedStep, Present, SnapshotDiff, Step } from '@/core/types/editor-history';
import type { CaptionWord } from '@/core/types/transcription';
import { parseCaptionEdit } from '@/db/captions';
import type { ClipWords } from '@/db/clip-transcripts';
import type { Segment } from '@/db/schema';
import { withStarts } from '@/features/transcription/caption-edits';
import type { History } from '@/features/transcription/edit-history';
import { isNarrationWordList, voiceoverWords } from '@/features/transcription/voiceover-words';
import {
  canonicalEdit,
  clipRender,
  parseEdit,
  segmentDefaults,
  timeAtSource,
} from '@/utils/segment-window';

import { layoutCallouts } from './callout-timing';
import { diffSnapshot } from './editor-history';
import { clipIndexAt, formatTime, type TimelineLayout } from './timeline-geometry';
import type { EditorClip } from './use-editor-draft';

export type HistoryDirection = 'undo' | 'redo';
export type HistoryPreviewRow = {
  key: string;
  title: string;
  location: string;
  atMs: number | null;
};
type Entry = Omit<HistoryPreviewRow, 'key'>;
type Context = {
  clips: readonly Pick<EditorClip, 'id' | 'editKey' | 'edit' | 'label'>[];
  segments: readonly Segment[];
  captions: Present['captions'];
  captionY: Present['captionY'];
  layout: TimelineLayout;
  frameMs: readonly number[];
  clipWords: ReadonlyMap<string, ClipWords>;
  takes: readonly PlacedVoiceoverTake[];
};

function beatEntry(title: string, ctx: Context, id?: string, atMs?: number | null): Entry {
  const i = ctx.clips.findIndex((c) => c.id === id);
  if (i < 0) return { title, location: 'Beat absent from this timeline', atMs: null };
  const beat = `Beat ${ctx.clips[i].label ?? i + 1}`;
  const start = ctx.layout.starts[i];
  const end = ctx.layout.starts[i + 1] ?? ctx.layout.totalMs;
  const at = atMs === undefined ? start : atMs;
  if (at == null || !Number.isFinite(at) || at < start || at >= end)
    return { title, location: `${beat} · Location unavailable`, atMs: null };
  return { title, location: `${beat} · ${formatTime(at)}`, atMs: at };
}

/** Compare words in the same file clock, including the model's words before the first edit. */
function changedWord(
  from: string | null,
  to: string | null,
  file: string,
  original: readonly CaptionWord[] | null,
) {
  const words = (raw: string | null) => {
    if (raw == null) return original;
    const edit = parseCaptionEdit(raw);
    return edit?.file === file && isNarrationWordList(edit.words) ? edit.words : null;
  };
  const a = words(from);
  const b = words(to);
  if (!a || !b) return null;
  // The first edit freezes automatic sentence breaks as `start` flags. Prefer the
  // changed words/times to those incidental flags, then check sentence-only edits.
  let i = a.findIndex((x, j) => x?.text !== b[j]?.text || x?.t0 !== b[j]?.t0 || x?.t1 !== b[j]?.t1);
  if (i < 0 && a.length !== b.length) i = a.length;
  if (i < 0) {
    const oldStarts = from == null ? withStarts(a) : a;
    const newStarts = to == null ? withStarts(b) : b;
    i = oldStarts.findIndex((x, j) => !!x.start !== !!newStarts[j]?.start);
  }
  // At an insertion or deletion the unchanged neighbour can be far from the edited word.
  const candidates = [a[i], b[i]].filter((w) => w && Number.isFinite(w.t0));
  return candidates.length ? Math.min(...candidates.map((w) => w.t0 * 10)) : null;
}

function stateEntry(diff: SnapshotDiff, now: Present, ctx: Context): Entry | null {
  if (diff.captions.size) {
    const ids = [...diff.captions.keys()];
    const id = ctx.clips.find((c) => ids.includes(c.id))?.id ?? ids[0];
    const row = ctx.segments.find((s) => s.id === id);
    const i = ctx.clips.findIndex((c) => c.id === id);
    const title = ids.length === 1 ? 'Edit captions' : `Edit captions on ${ids.length} beats`;
    if (!row || i < 0) return beatEntry(title, ctx, id);
    const render = clipRender(row);
    const original = ctx.clipWords.get(id);
    const sourceMs = changedWord(
      now.captions.get(id) ?? null,
      diff.captions.get(id) ?? null,
      render.file,
      original?.file === render.file && !original.failed ? original.words : null,
    );
    const at =
      sourceMs == null ? undefined : ctx.layout.starts[i] + (sourceMs - render.inMs) / render.speed;
    return beatEntry(title, ctx, id, at);
  }
  if (diff.edits.length) {
    const [id, target] = diff.edits[0];
    const row = ctx.segments.find((s) => s.id === id);
    if (!row || diff.edits.length > 1) return beatEntry('Edit beat settings', ctx, id);
    const defaults = segmentDefaults(row);
    const from = parseEdit(now.clips.find((c) => c.id === id)?.editKey) ?? defaults;
    const to = parseEdit(target) ?? defaults;
    const changes = [
      [from.startMs !== to.startMs || from.endMs !== to.endMs, 'Trim beat'],
      [from.speed !== to.speed, 'Change speed'],
      [from.rotation !== to.rotation, 'Rotate beat'],
      [from.flipped !== to.flipped, 'Flip beat'],
      [from.muted !== to.muted, 'Change beat audio'],
      [JSON.stringify(from.crop) !== JSON.stringify(to.crop), 'Crop beat'],
    ].filter(([changed]) => changed);
    const title = changes.length === 1 ? String(changes[0][1]) : 'Edit beat settings';
    if (title === 'Trim beat' && from.startMs === to.startMs) {
      const i = ctx.clips.findIndex((c) => c.id === id);
      if (i >= 0) {
        const end = ctx.layout.starts[i + 1] ?? ctx.layout.totalMs;
        const at = timeAtSource(
          ctx.clips[i].edit,
          ctx.layout.starts[i],
          Math.min(to.endMs, from.endMs),
          ctx.frameMs[i],
        );
        return beatEntry(title, ctx, id, Math.min(at, end - 1));
      }
    }
    return beatEntry(title, ctx, id);
  }
  if (diff.order) {
    const id = now.clips.find((clip, i) => clip.id !== diff.order![i])?.id;
    return beatEntry('Reorder beats', ctx, id);
  }
  return diff.captionY === undefined
    ? null
    : { title: 'Move captions', location: 'Whole draft', atMs: null };
}

function additionEntry(
  step: AddedStep,
  direction: HistoryDirection,
  now: Present,
  ctx: Context,
): Entry {
  if (!step.splits?.length) {
    const count = step.ids.length;
    const labels = step.taken?.rows.flatMap((r) => (r.label ? [r.label] : []));
    const live = ctx.clips.find((c) => step.ids.includes(c.id));
    const entry = beatEntry(count === 1 ? 'Add beat' : `Add ${count} beats`, ctx, live?.id);
    if (!live && labels?.length) {
      const names = labels.length === 1 ? `Beat ${labels[0]}` : `Beats ${labels.join(', ')}`;
      entry.location = `${names} absent from this timeline`;
    }
    return entry;
  }
  // Use structural base windows: a later trim on either half does not move the original cut.
  const keys =
    direction === 'undo'
      ? new Map(now.clips.map((c) => [c.id, c.editKey]))
      : new Map(step.taken?.rows.map((r) => [r.id, r.editState]));
  const entries = step.splits.map((split) => {
    const original = split.before.rows[0];
    const ids = split.appliedIds ?? [original?.id, split.rightId];
    const windows = ids.flatMap((id) => {
      const bounds = parseEdit(keys.get(id))?.baseWindow;
      return bounds ? [{ id, ...bounds }] : [];
    });
    const first = windows[0];
    const next = windows[1];
    const interiorCut = first && next && first.endMs < next.startMs;
    const title = split.appliedIds
      ? 'Cut video ranges'
      : interiorCut
        ? 'Cut speech'
        : split.firstInsertedId
          ? 'Split and insert beats'
          : 'Split beat';
    // The first missing source interval begins at the original start (a leading cut)
    // or the end of the first kept range. The applied timeline joins the two edges.
    const leadingCut = first && original && clipRender(original).inMs < first.startMs;
    if (direction === 'undo') {
      if (split.firstInsertedId) return beatEntry(title, ctx, split.firstInsertedId);
      if (!split.appliedIds) return beatEntry(title, ctx, split.rightId);
      if (leadingCut || !first) return beatEntry(title, ctx, first?.id);
      if (next) return beatEntry(title, ctx, next.id);
      const i = ctx.clips.findIndex((c) => c.id === first.id);
      const end = ctx.layout.starts[i + 1] ?? ctx.layout.totalMs;
      return beatEntry(title, ctx, first.id, end - 1);
    }
    const i = ctx.clips.findIndex((c) => c.id === original?.id);
    if (i < 0 || !original || !first || leadingCut) return beatEntry(title, ctx, original?.id);
    const sourceMs = first.id === split.rightId && !split.appliedIds ? first.startMs : first.endMs;
    const at = timeAtSource(ctx.clips[i].edit, ctx.layout.starts[i], sourceMs, ctx.frameMs[i]);
    return beatEntry(title, ctx, original.id, at);
  });
  return entries.find((e) => e.atMs !== null) ?? entries[0];
}

/** Change only the scratch picture used to compare the next historical snapshot.
 * Jump destinations always resolve against today's picture, never this projection. */
function afterAddition(step: AddedStep, direction: HistoryDirection, now: Present): Present | null {
  const splits = step.splits ?? [];
  const generated = new Set([
    ...step.ids,
    ...splits.flatMap((s) => [s.rightId, ...(s.appliedIds ?? [])]),
  ]);
  const live = new Set(now.clips.map((c) => c.id));
  const originals = splits.filter(
    (s) =>
      s.fullyRemoved ||
      (s.appliedIds ?? [s.rightId, ...s.before.rows.map((r) => r.id)]).some((id) => live.has(id)),
  );
  const remove =
    direction === 'undo'
      ? new Set([...generated, ...splits.flatMap((s) => s.before.rows.map((r) => r.id))])
      : new Set(step.taken?.replaced?.map((r) => r.id));
  // A deleted ordinary addition is discarded by Undo in the same press. A deliberately
  // removed entire beat still has an original to restore, even in an empty timeline.
  if (
    direction === 'undo' &&
    !originals.length &&
    ![...remove].some((id) => live.has(id)) &&
    !splits.some((s) => s.fullyRemoved === undefined)
  )
    return null;
  const clips = now.clips.filter((c) => !remove.has(c.id));
  const captions = new Map(now.captions);
  for (const id of remove) captions.delete(id);
  const receipts =
    direction === 'undo' ? originals.map((s) => s.before) : step.taken ? [step.taken] : [];
  for (const { rows, order } of receipts) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const [i, id] of order.entries()) {
      const row = byId.get(id);
      if (!row || (direction === 'undo' && generated.has(id)) || clips.some((c) => c.id === id))
        continue;
      const existing = new Map(clips.map((c, j) => [c.id, j]));
      const before = order
        .slice(0, i)
        .reverse()
        .find((other) => existing.has(other));
      const after = order.slice(i + 1).find((other) => existing.has(other));
      const at = before ? existing.get(before)! + 1 : after ? existing.get(after)! : clips.length;
      clips.splice(at, 0, {
        id,
        editKey: row.editedFilename ? null : canonicalEdit(row.editState),
      });
      captions.set(id, row.captionEdit);
    }
  }
  return { ...now, clips, captions };
}

export function historyPreviewRows(
  direction: HistoryDirection,
  history: Pick<History<Step>, 'past' | 'future'>,
  ctx: Context,
): HistoryPreviewRow[] {
  const stack = direction === 'undo' ? history.past : history.future;
  const rows: HistoryPreviewRow[] = [];
  let now: Present = ctx;
  for (let i = stack.length - 1; i >= 0; i--) {
    const step = stack[i];
    let entry: Entry | null;
    if (step.kind === 'state') {
      const diff = diffSnapshot(step.snapshot, now);
      entry = stateEntry(diff, now, ctx);
      if (!entry) continue; // Replay skips the same no-op snapshot.
      const edits = new Map(diff.edits);
      const current = new Map(now.clips.map((c) => [c.id, c]));
      now = {
        clips: (diff.order ?? [...current.keys()]).map((id) =>
          edits.has(id) ? { id, editKey: edits.get(id)! } : current.get(id)!,
        ),
        captions: new Map([...now.captions, ...diff.captions]),
        captionY: diff.captionY === undefined ? now.captionY : diff.captionY,
      };
    } else if (step.kind === 'added') {
      if (direction === 'redo' && !step.taken) continue;
      const next = afterAddition(step, direction, now);
      if (!next) continue;
      entry = additionEntry(step, direction, now, ctx);
      now = next;
    } else if (step.kind === 'callout') {
      const title = !step.before ? 'Add callout' : !step.after ? 'Remove callout' : 'Edit callout';
      const callout =
        (direction === 'undo' ? step.after : step.before) ?? step.before ?? step.after;
      const row = ctx.segments.find((s) => s.id === step.clipId);
      const at =
        callout && row && matchesCalloutSource(callout, calloutLineage(row))
          ? layoutCallouts(
              [{ ...callout, clipId: step.clipId }],
              ctx.clips,
              ctx.layout,
              ctx.frameMs,
            )[0]?.startMs
          : undefined;
      entry = beatEntry(title, ctx, step.clipId, at ?? null);
    } else {
      const title = 'Edit narration captions';
      const take = ctx.takes.find((t) => t.id === step.takeId);
      if (!take) {
        entry = { title, location: 'Narration absent from this timeline', atMs: null };
      } else {
        const source = voiceoverWords({ ...take, captionEdit: null }, take.transcriptModel);
        const ms = changedWord(step.before, step.after, take.filename, source?.words ?? null);
        const part =
          ms == null
            ? take.parts[0]
            : take.parts.find((p) => ms >= p.trimStartMs && ms < p.trimEndMs);
        const at =
          part &&
          (ms == null ? part.startMs : part.startMs + (ms - part.trimStartMs) / part.playbackRate);
        const id = at !== undefined && ctx.clips[clipIndexAt(ctx.layout.starts, at)]?.id;
        entry = id
          ? beatEntry(title, ctx, id, at)
          : { title, location: 'Narration location unavailable', atMs: null };
      }
    }
    rows.push({ key: `${direction}-${i}`, ...entry });
  }
  return rows;
}
