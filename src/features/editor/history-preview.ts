import { calloutLineage, matchesCalloutSource } from '@/core/media/callout';
import type { PlacedVoiceoverTake } from '@/core/media/voiceover-placement';
import type { AddedStep, Present, SnapshotDiff, Step } from '@/core/types/editor-history';
import type { CaptionWord } from '@/core/types/transcription';
import { parseCaptionEdit } from '@/db/captions';
import type { ClipWords } from '@/db/clip-transcripts';
import type { Segment } from '@/db/schema';
import { withStarts } from '@/features/transcription/caption-edits';
import {
  clipSpans,
  voiceoverSpan,
  wordOnTimeline,
  type ClipSpan,
} from '@/features/transcription/compose';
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

function beatEntry(
  title: string,
  ctx: Context,
  id?: string,
  atMs?: number | null,
  landmark?: 'Beat start' | 'Narration start',
): Entry {
  const i = ctx.clips.findIndex((c) => c.id === id);
  if (i < 0) return { title, location: 'Beat absent from this timeline', atMs: null };
  const beat = `Beat ${ctx.clips[i].label ?? i + 1}`;
  const start = ctx.layout.starts[i];
  const end = ctx.layout.starts[i + 1] ?? ctx.layout.totalMs;
  const at = atMs === undefined ? start : atMs;
  if (at == null || !Number.isFinite(at) || at < start || at >= end)
    return { title, location: `${beat} · Location unavailable`, atMs: null };
  return {
    title,
    location: [beat, landmark, formatTime(at)].filter(Boolean).join(' · '),
    atMs: at,
  };
}

/** Compare words in the same file clock, including the model's words before the first edit. */
function changedWords(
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
  const sameWord = (x: CaptionWord, y: CaptionWord) =>
    x.text === y.text && x.t0 === y.t0 && x.t1 === y.t1;
  let i = 0;
  while (i < a.length && i < b.length && sameWord(a[i], b[i])) i++;
  if (i === a.length && i === b.length) {
    const oldStarts = from == null ? withStarts(a) : a;
    const newStarts = to == null ? withStarts(b) : b;
    const at = oldStarts.findIndex((x, j) => !!x.start !== !!newStarts[j]?.start);
    return at < 0 ? null : [a[at]];
  }
  // Exclude the unchanged suffix. At an insertion or deletion its first word
  // can be far from the edit. For a retime, prefer the word as it plays now.
  let endA = a.length;
  let endB = b.length;
  while (endA > i && endB > i && sameWord(a[endA - 1], b[endB - 1])) {
    endA--;
    endB--;
  }
  return [...(i < endA ? [a[i]] : []), ...(i < endB ? [b[i]] : [])];
}

/** The edited word, in the first span that actually renders it. The renderer
 * rounds to centiseconds; keep a seek at a fractional cut on the owning span. */
function captionTime(words: readonly CaptionWord[], spans: readonly ClipSpan[]): number | null {
  for (const word of words) {
    for (const span of spans) {
      const mapped = wordOnTimeline(word, span);
      if (mapped && span.lengthMs > 0) {
        const last = span.offsetMs + Math.max(0, span.lengthMs - 1);
        return Math.max(span.offsetMs, Math.min(last, mapped.t0 * 10));
      }
    }
  }
  return null;
}

function stateEntry(
  diff: SnapshotDiff,
  now: Present,
  ctx: Context,
  sources: ReadonlyMap<string, Segment>,
  spans: ReadonlyMap<string, ClipSpan>,
): Entry | null {
  if (diff.captions.size) {
    const ids = [...diff.captions.keys()];
    const id = ctx.clips.find((c) => ids.includes(c.id))?.id ?? ids[0];
    const row = sources.get(id);
    const title = ids.length === 1 ? 'Edit captions' : `Edit captions on ${ids.length} beats`;
    if (!row) return beatEntry(title, ctx, id);
    // A split keeps the original ID on the left, but the edited word can now play
    // on the right. Independently added beats can play the same file on another lineage.
    const file = clipRender(row).file;
    const family = ctx.segments.filter(
      (s) => calloutLineage(s) === calloutLineage(row) && clipRender(s).file === file,
    );
    const anchor = family.find((s) => s.id === id) ?? family[0];
    if (!anchor) return beatEntry(title, ctx, id, null);
    const original = ctx.clipWords.get(id) ?? ctx.clipWords.get(anchor.id);
    const words = changedWords(
      now.captions.get(id) ?? null,
      diff.captions.get(id) ?? null,
      file,
      original?.file === file && !original.failed && isNarrationWordList(original.words)
        ? original.words
        : null,
    );
    if (!words) return beatEntry(title, ctx, anchor.id, undefined, 'Beat start');
    const windows = family.flatMap((s) => spans.get(s.id) ?? []);
    const at = captionTime(words, windows);
    const liveId = at === null ? anchor.id : ctx.clips[clipIndexAt(ctx.layout.starts, at)]?.id;
    return beatEntry(title, ctx, liveId, at);
  }
  if (diff.edits.length) {
    const [id, target] = diff.edits[0];
    const row = sources.get(id);
    if (!row || diff.edits.length > 1) return beatEntry('Edit beat settings', ctx, id);
    // A null edit represents the full source. Split windows are preserved in the stored
    // edit key; an older pre-split snapshot may refer to the same clip with no window.
    const defaults = segmentDefaults({ ...row, editState: null });
    const from = parseEdit(now.clips.find((c) => c.id === id)?.editKey) ?? defaults;
    const to = parseEdit(target) ?? defaults;
    const changes = (
      [
        [from.startMs !== to.startMs || from.endMs !== to.endMs, 'Trim beat'],
        [from.speed !== to.speed, 'Change speed'],
        [from.rotation !== to.rotation, 'Rotate beat'],
        [from.flipped !== to.flipped, 'Flip beat'],
        [from.muted !== to.muted, 'Change beat audio'],
        [JSON.stringify(from.crop) !== JSON.stringify(to.crop), 'Crop beat'],
      ] as const
    ).filter(([changed]) => changed);
    const title = changes.length === 1 ? changes[0][1] : 'Edit beat settings';
    if (title === 'Trim beat') {
      const i = ctx.clips.findIndex((c) => c.id === id);
      if (i >= 0) {
        const end = ctx.layout.starts[i + 1] ?? ctx.layout.totalMs;
        const at = timeAtSource(
          ctx.clips[i].edit,
          ctx.layout.starts[i],
          from.startMs === to.startMs
            ? Math.min(to.endMs, from.endMs)
            : Math.max(to.startMs, from.startMs),
          ctx.frameMs[i],
        );
        return beatEntry(title, ctx, id, Math.min(at, end - 1));
      }
    }
    const entry = beatEntry(title, ctx, id);
    if (entry.atMs === null && row.label && !ctx.clips.some((c) => c.id === id))
      entry.location = `Beat ${row.label} absent from this timeline`;
    return entry;
  }
  if (diff.order) {
    const current = now.clips.map((c) => c.id);
    const target = diff.order;
    const first = current.findIndex((id, i) => id !== target[i]);
    // Either the first mismatching beat moved away or a later beat moved into its
    // place. Find the move that leaves all other beats in the same relative order.
    const candidates = [current[first], target[first]];
    const id = candidates.find((candidate) => {
      const others = current.filter((c) => c !== candidate);
      return target.filter((c) => c !== candidate).every((c, i) => c === others[i]);
    });
    return beatEntry('Reorder beats', ctx, id ?? current[first]);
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
  // A deeper state edit may concern a beat which an earlier row would put back.
  // Keep its source defaults/label available even when there is no live jump target.
  const sources = new Map(ctx.segments.map((s) => [s.id, s]));
  const spans = clipSpans(ctx.segments, ctx.layout);
  let now: Present = ctx;
  for (let i = stack.length - 1; i >= 0; i--) {
    const step = stack[i];
    let entry: Entry | null;
    if (step.kind === 'state') {
      const diff = diffSnapshot(step.snapshot, now);
      entry = stateEntry(diff, now, ctx, sources, spans);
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
      const restored =
        direction === 'undo' ? step.splits?.flatMap((s) => s.before.rows) : step.taken?.rows;
      for (const row of restored ?? []) sources.set(row.id, row);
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
        const undo = direction === 'undo';
        const words = changedWords(
          undo ? step.after : step.before,
          undo ? step.before : step.after,
          take.filename,
          source?.words ?? null,
        );
        const spans = take.parts.map((part) => voiceoverSpan(part, ctx.layout.totalMs));
        const at = words ? captionTime(words, spans) : spans.find((s) => s.lengthMs > 0)?.offsetMs;
        const id = at != null && ctx.clips[clipIndexAt(ctx.layout.starts, at)]?.id;
        entry = id
          ? beatEntry(title, ctx, id, at, words ? undefined : 'Narration start')
          : { title, location: 'Narration location unavailable', atMs: null };
      }
    }
    rows.push({ key: `${direction}-${i}`, ...entry });
  }
  return rows;
}
