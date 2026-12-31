import { beatRestorations, deletedBeat } from '@/core/deleted-beat';
import { calloutLineage, matchesCalloutSource, retainedCalloutEnd } from '@/core/media/callout';
import type { PlacedVoiceoverTake } from '@/core/media/voiceover-placement';
import type { AddedStep, Present, SnapshotDiff, Step } from '@/core/types/editor-history';
import type { CaptionWord } from '@/core/types/transcription';
import { beatDisplayName } from '@/utils/beat-name';
import { parseCaptionEdit } from '@/db/captions';
import { clipWordsOf, type ClipWords } from '@/db/clip-transcripts';
import type { TakenOutClips } from '@/db/drafts';
import type { Segment } from '@/db/schema';
import {
  clipSpans,
  composeCaptions,
  seedCaptionWords,
  type CaptionLine,
  type NarrationCaptions,
  voiceoverCaptionSpans,
  wordOnTimeline,
  type ClipSpan,
} from '@/features/transcription/compose';
import type { History } from '@/features/transcription/edit-history';
import { isNarrationWordList, voiceoverWords } from '@/features/transcription/voiceover-words';
import {
  canonicalEdit,
  clipRender,
  effMs,
  originalVoiceoverLineage,
  renderKey,
  parseEdit,
  segmentDefaults,
  timeAtSource,
} from '@/utils/segment-window';

import { layoutCallouts } from './callout-timing';
import { diffSnapshot } from './editor-history';
import { clipIndexAt, formatTime, timelineLayout, type TimelineLayout } from './timeline-geometry';
import type { EditorClip } from './use-editor-draft';

export type HistoryDirection = 'undo' | 'redo';
export type HistoryPreviewRow = {
  key: string;
  title: string;
  location: string;
  atMs: number | null;
  restore?: { receiptId: string; name: string };
};
type Entry = Omit<HistoryPreviewRow, 'key'>;
type PreviewClip = Pick<EditorClip, 'id' | 'editKey' | 'edit' | 'label'> & {
  merge: Pick<EditorClip['merge'], 'endMs' | 'holdEndMs'>;
};
type Context = {
  clips: readonly PreviewClip[];
  segments: readonly Segment[];
  captions: Present['captions'];
  captionY: Present['captionY'];
  layout: TimelineLayout;
  frameMs: readonly number[];
  clipWords: ReadonlyMap<string, ClipWords>;
  modelId: string | null;
  takes: readonly PlacedVoiceoverTake[];
  narration?: Omit<NarrationCaptions, 'modelId'>;
};

/** All pieces of one source as they play today. A separately imported copy can share
 * its file but never its lineage. Index once, including for a whole-draft caption reset. */
function indexLiveFamilies(ctx: Context) {
  const spans = clipSpans(ctx.segments, ctx.layout);
  const groups = new Map<string, Map<string, Segment>>();
  const key = (row: Segment) => JSON.stringify([calloutLineage(row), clipRender(row).file]);
  for (const row of ctx.segments) {
    const name = key(row);
    const group = groups.get(name);
    if (group) group.set(row.id, row);
    else groups.set(name, new Map([[row.id, row]]));
  }
  const families = new Map(
    [...groups].map(([name, beats]) => {
      const windows = [...beats.keys()].flatMap((id) => spans.get(id) ?? []);
      return [name, { beats, locateCaption: captionLocator(windows) }] as const;
    }),
  );
  return (source: Segment) => families.get(key(source));
}

function beatEntry(
  title: string,
  ctx: Context,
  id?: string,
  atMs?: number | null,
  landmark?: 'Beat start' | 'Narration start',
): Entry {
  const i = ctx.clips.findIndex((c) => c.id === id);
  if (i < 0) return { title, location: 'Beat absent from this timeline', atMs: null };
  const beat = beatDisplayName(
    ctx.clips[i].label || String(i + 1),
    ctx.segments.find((row) => row.id === id)?.title,
  );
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

/** A saved row can name a missing beat, but only today's timeline can supply a jump target. */
function savedBeatEntry(title: string, ctx: Context, row: Segment): Entry {
  const entry = beatEntry(title, ctx, row.id);
  if (entry.atMs === null && !ctx.clips.some((c) => c.id === row.id))
    entry.location = `${beatDisplayName(row.label || String(row.order + 1), row.title)} absent from this timeline`;
  return entry;
}

/** Compare words in the same file clock, including the model's words before the first edit. */
function changedWords(
  from: string | null,
  to: string | null,
  file: string,
  original: readonly CaptionWord[] | null,
  seed: (words: readonly CaptionWord[]) => CaptionWord[],
) {
  const words = (raw: string | null) => {
    if (raw == null) return original;
    const edit = parseCaptionEdit(raw);
    return edit?.file === file && isNarrationWordList(edit.words) ? edit.words : null;
  };
  const a = words(from);
  const b = words(to);
  if (!a || !b) return null;
  // Timings belong to the source file, so an insertion or deletion does not change
  // the identity of a later word. Count duplicates without aligning every word pair.
  const compareStarts = from !== null && to !== null;
  const key = (w: CaptionWord) => `${w.t0}:${w.t1}:${compareStarts && !!w.start}:${w.text}`;
  const counts = new Map<string, number>();
  for (const w of a) counts.set(key(w), (counts.get(key(w)) ?? 0) + 1);
  for (const w of b) counts.set(key(w), (counts.get(key(w)) ?? 0) - 1);
  const unmatched = (list: readonly CaptionWord[], sign: number) =>
    list.filter((word) => {
      const k = key(word);
      const n = counts.get(k)!;
      if (n * sign <= 0) return false;
      counts.set(k, n - sign);
      return true;
    });
  // Currently visible versions of retimed words take precedence over the other side.
  const changed = [...unmatched(a, 1), ...unmatched(b, -1)];
  if (changed.length) return changed;
  if (compareStarts) return null;
  // The first edit freezes the model's automatic sentence starts. Compare those
  // only for a sentence-only edit so they do not mask concrete word changes.
  const oldStarts = from == null ? seed(a) : a;
  const newStarts = to == null ? seed(b) : b;
  const boundaries = oldStarts.filter((w, i) => !!w.start !== !!newStarts[i]?.start);
  return boundaries.length ? boundaries : null;
}

/** A reset can change thousands of words over many cuts. Index the union of source
 * windows once, then check words in priority order without comparing every word/part pair. */
function captionLocator(spans: readonly ClipSpan[]) {
  const ranges: { start: number; end: number }[] = [];
  for (const span of [...spans].sort((a, b) => a.inMs - b.inMs)) {
    if (span.lengthMs <= 0) continue;
    const last = ranges.at(-1);
    if (last && span.inMs <= last.end) last.end = Math.max(last.end, span.outMs);
    else ranges.push({ start: span.inMs, end: span.outMs });
  }
  return (words: readonly CaptionWord[]): number | null => {
    const word = words.find((w) => {
      const mid = (w.t0 + w.t1) * 5;
      let lo = 0;
      let hi = ranges.length;
      while (lo < hi) {
        const i = Math.floor((lo + hi) / 2);
        if (ranges[i].end <= mid) lo = i + 1;
        else hi = i;
      }
      return lo < ranges.length && ranges[lo].start <= mid;
    });
    if (!word) return null;
    // Preserve timeline order if the same source range plays in multiple parts.
    for (const span of spans) {
      const mapped = wordOnTimeline(word, span);
      if (mapped && span.lengthMs > 0) {
        const last = span.offsetMs + Math.max(0, span.lengthMs - 1);
        return Math.max(span.offsetMs, Math.min(last, mapped.t0 * 10));
      }
    }
    return null;
  };
}

function stateEntry(
  diff: SnapshotDiff,
  now: Present,
  ctx: Context,
  sources: ReadonlyMap<string, Segment>,
  baselines: ReadonlyMap<string, ClipWords>,
  liveFamily: ReturnType<typeof indexLiveFamilies>,
  seed: (id: string, words: readonly CaptionWord[]) => CaptionWord[],
): Entry | null {
  if (diff.captions.size) {
    // Prefer a visible edit anywhere in the group over the start of a beat whose
    // baseline is missing or the unavailable location of a word that was cut.
    const ids = new Set(ctx.clips.filter((c) => diff.captions.has(c.id)).map((c) => c.id));
    for (const id of diff.captions.keys()) ids.add(id);
    const title = ids.size === 1 ? 'Edit captions' : `Edit captions on ${ids.size} beats`;
    let fallback: string | undefined;
    let knownBeat: string | undefined;
    for (const id of ids) {
      const row = sources.get(id);
      const family = row && liveFamily(row);
      if (!row || !family) continue;
      const anchor = family.beats.has(id) ? id : family.beats.keys().next().value;
      knownBeat ??= anchor;
      const file = clipRender(row).file;
      const original = baselines.get(id);
      const words = changedWords(
        now.captions.get(id) ?? null,
        diff.captions.get(id) ?? null,
        file,
        original?.file === file && !original.failed && isNarrationWordList(original.words)
          ? original.words
          : null,
        (baseline) => seed(id, baseline),
      );
      if (!words) {
        fallback ??= anchor;
        continue;
      }
      const at = family.locateCaption(words);
      if (at !== null) {
        const liveId = ctx.clips[clipIndexAt(ctx.layout.starts, at)]?.id;
        return beatEntry(title, ctx, liveId, at);
      }
    }
    return fallback
      ? beatEntry(title, ctx, fallback, undefined, 'Beat start')
      : beatEntry(title, ctx, knownBeat ?? ids.values().next().value, null);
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
    return savedBeatEntry(title, ctx, row);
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
    const names = step.taken?.rows.map((r) =>
      beatDisplayName(r.label || String(r.order + 1), r.title),
    );
    const live = ctx.clips.find((c) => step.ids.includes(c.id));
    const entry = beatEntry(count === 1 ? 'Add beat' : `Add ${count} beats`, ctx, live?.id);
    if (!live && names?.length) {
      entry.location = `${names.join(', ')} absent from this timeline`;
    }
    return entry;
  }
  const [split] = step.splits;
  if (split.hook)
    return beatEntry(
      'Choose hook',
      ctx,
      direction === 'undo' ? now.clips[0]?.id : split.before.rows[0].id,
    );
  if (
    !step.ids.length &&
    step.splits.length === 1 &&
    split.fullyRemoved &&
    split.before.rows.length === 1
  )
    return savedBeatEntry('Delete clip', ctx, split.before.rows[0]);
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
  // Redo plays the future stack from its end. Include earlier deletions when naming restores.
  const { deleted, restores } = beatRestorations(
    direction === 'undo' ? history.past : history.past.concat(history.future.slice().reverse()),
  );
  const rows: HistoryPreviewRow[] = [];
  // A deeper state edit may concern a beat which an earlier row would put back.
  // Keep its source defaults/label available even when there is no live jump target.
  const sources = new Map(ctx.segments.map((s) => [s.id, s]));
  const baselines = new Map(ctx.clipWords);
  // A bulk cut compacts each descendant's transcript. When projecting a historical
  // state, use the exact clip/model/file's recognition from its receipt.
  const restoreSources = (receipt: TakenOutClips, compacted: boolean) => {
    const saved = clipWordsOf(receipt.transcripts.filter((t) => t.model === ctx.modelId));
    for (const row of receipt.rows) {
      sources.set(row.id, row);
      const transcript = saved.get(row.id);
      if (transcript) baselines.set(row.id, transcript);
      else if (compacted) baselines.delete(row.id);
    }
  };
  const recordings = new Map((ctx.narration?.takes ?? ctx.takes).map((t) => [t.id, t]));
  const measured = new Map(
    ctx.segments.map((row, i) => [
      row.id,
      {
        render: renderKey(row),
        lengthMs: (ctx.layout.starts[i + 1] ?? ctx.layout.totalMs) - ctx.layout.starts[i],
      },
    ]),
  );
  // Reconstruct the unedited side only for a sentence-only first edit/reset. Use
  // the same trim, speed, narration placement, overlays and seed rules as Captions.
  // The group shares one composition even when it resets many beats.
  const seedBaseline = (now: Present, unedited: (id: string) => boolean) => {
    let lines: CaptionLine[] | undefined;
    return (id: string, words: readonly CaptionWord[]) => {
      if (!lines) {
        const segments = now.clips.flatMap((clip) => {
          const source = sources.get(clip.id);
          if (!source) return [];
          const row =
            source.editedFilename && clip.editKey === null
              ? source
              : {
                  ...source,
                  editState: clip.editKey,
                  editedFilename: null,
                  voiceoverLineage: originalVoiceoverLineage(source),
                };
          return [
            { ...row, captionEdit: unedited(row.id) ? null : (now.captions.get(row.id) ?? null) },
          ];
        });
        // Keep native timings for matching clips, including after a reorder. A
        // historical trim that is no longer loaded uses its edited duration.
        const lengths = segments.map((row) => {
          const live = measured.get(row.id);
          return live?.render === renderKey(row) ? live.lengthMs : effMs(row);
        });
        lines = composeCaptions(segments, baselines, timelineLayout(lengths, null), {
          takes: [...recordings.values()].map((t) =>
            unedited(t.id) ? { ...t, captionEdit: null } : t,
          ),
          sourceMuted: ctx.narration?.sourceMuted ?? false,
          voiceoverMuted: ctx.narration?.voiceoverMuted ?? false,
          modelId: ctx.modelId,
        }).lines;
      }
      return seedCaptionWords(id, words, lines);
    };
  };
  const liveFamily = indexLiveFamilies(ctx);
  let now: Present = ctx;
  for (let i = stack.length - 1; i >= 0; i--) {
    const step = stack[i];
    let entry: Entry | null;
    if (step.kind === 'state') {
      const diff = diffSnapshot(step.snapshot, now);
      entry = stateEntry(
        diff,
        now,
        ctx,
        sources,
        baselines,
        liveFamily,
        seedBaseline(now, (id) => diff.captions.has(id)),
      );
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
      if (restores.has(step)) entry.title = 'Restore clip';
      const removal = deletedBeat(step);
      if (direction === 'undo' && removal) {
        const [row] = removal.before.rows;
        if (deleted.get(row.id) === removal && !measured.has(row.id)) {
          entry.restore = {
            receiptId: removal.rightId,
            name: beatDisplayName(row.label || String(row.order + 1), row.title),
          };
        }
      }
      now = next;
      if (direction === 'undo') {
        for (const split of step.splits ?? [])
          restoreSources(split.before, split.appliedIds !== undefined);
      } else if (step.taken) {
        restoreSources(step.taken, true);
      }
      if (step.legacyAnchors) {
        for (const [id, before] of Object.entries(step.legacyAnchors.before)) {
          const take = recordings.get(id);
          if (take)
            recordings.set(id, {
              ...take,
              pictureAnchor: direction === 'undo' ? before : step.legacyAnchors.after,
            });
        }
      }
    } else if (step.kind === 'titleCard') {
      entry = {
        title: step.after ? 'Set title card' : 'Clear title card',
        location: 'Project',
        atMs: null,
      };
    } else if (step.kind === 'callout') {
      const title = !step.before
        ? 'Add spotlight'
        : !step.after
          ? 'Remove spotlight'
          : 'Edit spotlight';
      const callout =
        (direction === 'undo' ? step.after : step.before) ?? step.before ?? step.after;
      const source = sources.get(step.clipId);
      entry = beatEntry(title, ctx, step.clipId, null);
      if (callout && source && matchesCalloutSource(callout, calloutLineage(source))) {
        for (const beat of liveFamily(source)?.beats.values() ?? []) {
          const { inMs, outMs } = clipRender(beat);
          // A native timeline slot can be padded to a frame. Only the retained source
          // interval owns the callout, including when it begins exactly on a split.
          const startMs = Math.max(inMs, callout.startMs);
          const endMs = retainedCalloutEnd(callout, outMs, beat.holdEndMs);
          if (endMs <= startMs) continue;
          const [visible] = layoutCallouts(
            [{ ...callout, clipId: beat.id, startMs, endMs }],
            ctx.clips,
            ctx.layout,
            ctx.frameMs,
          );
          if (visible) {
            entry = beatEntry(title, ctx, beat.id, visible.startMs);
            break;
          }
        }
      }
    } else {
      const title = 'Edit narration captions';
      const take = ctx.takes.find((t) => t.id === step.takeId);
      if (!take) {
        entry = { title, location: 'Narration absent from this timeline', atMs: null };
      } else {
        const source = voiceoverWords({ ...take, captionEdit: null }, take.transcriptModel);
        const undo = direction === 'undo';
        const seed = seedBaseline(now, (id) => id === step.takeId);
        const words = changedWords(
          undo ? step.after : step.before,
          undo ? step.before : step.after,
          take.filename,
          source?.words ?? null,
          (baseline) => seed(step.takeId, baseline),
        );
        const spans = voiceoverCaptionSpans(take.parts, ctx.layout.totalMs);
        const at = words
          ? captionLocator(spans)(words)
          : spans.find((s) => s.lengthMs > 0)?.offsetMs;
        const id = at != null && ctx.clips[clipIndexAt(ctx.layout.starts, at)]?.id;
        entry = id
          ? beatEntry(title, ctx, id, at, words ? undefined : 'Narration start')
          : { title, location: 'Narration location unavailable', atMs: null };
      }
      const recording = recordings.get(step.takeId);
      if (recording)
        recordings.set(step.takeId, {
          ...recording,
          captionEdit: direction === 'undo' ? step.before : step.after,
        });
    }
    rows.push({ key: `${direction}-${i}`, ...entry });
  }
  return rows;
}
