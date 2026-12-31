import { eq, sql } from 'drizzle-orm';

import { readPictureLayout, savePictureLayout } from '@/core/media/voiceover-layout';
import {
  validTitleCard,
  type ResolvedTitleCard,
  type StoredTitleCard,
  type TitleCardChoice,
} from '@/core/title-card';
import type { TitleCardStep } from '@/core/types/editor-history';
import { acceptUndoAddition } from '@/core/undo-additions';
import { clipRender, effMs, renderKey } from '@/utils/segment-window';
import { additionHistoryBefore, checkpointHistoryStacks } from './addition-history';
import { db, expoDb } from './client';
import { dropHistoryFiles, readUploadLock, segmentsForDraft } from './drafts';
import { assertEditable } from './host-context';
import { drafts, type Segment } from './schema';
import { cancelJobForChangeInTransaction } from './upload-jobs';

export type { ResolvedTitleCard, TitleCardChoice };
export type TitleCardLayout = { starts: readonly number[]; totalMs: number };

/** A peer can reorder even two identical copies of a clip while the frame picker is open. */
export function titleCardCutKey(rows: readonly Segment[]): string {
  return JSON.stringify(
    rows.filter((s) => effMs(s) > 0).map((s) => [s.id, s.voiceoverLineage, renderKey(s), effMs(s)]),
  );
}

export function titleCardQuery(draftId: string) {
  return db
    .select({ titleCard: drafts.titleCard, voiceoverLayout: drafts.voiceoverLayout })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

// The editor watches this row on every draft write. Keep large imported pictures in SQLite
// until the picker actually displays the JPEG or a publication needs the full selection.
export function titleCardStatusQuery(draftId: string) {
  const prefix = '{"kind":"image"';
  const image = sql`substr(${drafts.titleCard}, 1, ${prefix.length}) = ${prefix}`;
  return db
    .select({
      frame: sql<string | null>`CASE WHEN ${image} THEN NULL ELSE ${drafts.titleCard} END`,
      image: sql<boolean>`coalesce(${image}, 0)`.mapWith(Boolean),
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

/** Map measured slots onto retained source intervals. A split owns its start, never its end. */
function windows(segments: readonly Segment[], measured?: TitleCardLayout) {
  const clips = segments.filter((s) => effMs(s) > 0);
  const layout = measured?.starts.length === clips.length ? measured : undefined;
  let endMs = 0;
  const spans = clips.flatMap((s, i) => {
    const { inMs, outMs } = clipRender(s);
    const startMs = endMs;
    endMs = layout ? (layout.starts[i + 1] ?? layout.totalMs) : startMs + effMs(s);
    const hold = s.holdEndMs ?? 0;
    const lineage = s.voiceoverLineage ?? s.id;
    const motion = {
      lineage,
      inMs,
      outMs,
      startMs,
      endMs: endMs - hold,
      holdAtMs: undefined,
    };
    return hold
      ? [motion, { lineage, inMs: 0, outMs: hold, startMs: endMs - hold, endMs, holdAtMs: outMs }]
      : [motion];
  });
  return { spans, totalMs: endMs };
}

function encodeChoice(
  choice: TitleCardChoice | null,
  segments: readonly Segment[],
  layout?: TitleCardLayout,
  durationMs?: number,
) {
  if (!choice) return null;
  let card: StoredTitleCard;
  if (choice.kind === 'image') card = { kind: 'image', jpegBase64: choice.jpegBase64 };
  else {
    const { spans, totalMs } = windows(segments, layout);
    const position =
      durationMs && durationMs > 0 ? (choice.timeMs * totalMs) / durationMs : choice.timeMs;
    const w = spans.find((s) => s.startMs <= position && position < s.endMs);
    if (!w) throw new Error('Choose a frame in this cut.');
    const fraction = (position - w.startMs) / (w.endMs - w.startMs);
    card = {
      kind: 'frame',
      lineage: w.lineage,
      sourceMs: w.inMs + fraction * (w.outMs - w.inMs),
      holdAtMs: w.holdAtMs,
    };
  }
  const raw = JSON.stringify(card);
  if (!validTitleCard(raw)) throw new Error('Choose another title card.');
  return raw;
}

export function resolveTitleCard(
  raw: string | null | undefined,
  segments: readonly Segment[],
  layout?: TitleCardLayout,
  durationMs?: number,
): ResolvedTitleCard | null {
  if (raw == null) return null;
  if (!validTitleCard(raw)) return { kind: 'cut' };
  const card = JSON.parse(raw) as StoredTitleCard;
  if (card.kind === 'image') return card;
  const { spans, totalMs } = windows(segments, layout);
  const w = spans.find(
    (s) =>
      s.lineage === card.lineage &&
      s.holdAtMs === card.holdAtMs &&
      s.inMs <= card.sourceMs &&
      card.sourceMs < s.outMs,
  );
  if (!w) return { kind: 'cut' };
  const fraction = (card.sourceMs - w.inMs) / (w.outMs - w.inMs);
  const position = w.startMs + fraction * (w.endMs - w.startMs);
  const duration = durationMs && durationMs > 0 ? durationMs : totalMs;
  // Round within this clip (or hold). After retiming, the closest millisecond can
  // belong to a different clip on either side of a fractional boundary.
  const first = Math.max(0, Math.ceil((w.startMs * duration) / totalMs));
  const last = Math.ceil(Math.min(duration, (w.endMs * duration) / totalMs)) - 1;
  if (last < first) return { kind: 'cut' };
  return {
    kind: 'frame',
    timeMs: Math.max(first, Math.min(Math.round((position * duration) / totalMs), last)),
  };
}

export async function readTitleCard(
  draftId: string,
  segments?: readonly Segment[],
  durationMs?: number,
): Promise<ResolvedTitleCard | null> {
  const draft = titleCardQuery(draftId).get();
  if (!draft?.titleCard) return null;
  const rows = segments ?? segmentsForDraft(draftId).all();
  return resolveTitleCard(
    draft.titleCard,
    rows,
    readPictureLayout(rows, draft.voiceoverLayout),
    durationMs,
  );
}

type Change =
  | {
      choice: TitleCardChoice | null;
      layout?: TitleCardLayout;
      durationMs?: number;
      cutKey?: string;
    }
  | { step: TitleCardStep; direction: 'undo' | 'redo' };

/** Save the selection and its reciprocal step in the same transaction, including on replay. */
export async function commitTitleCard(draftId: string, change: Change, pending?: () => boolean) {
  assertEditable();
  const committed = db.transaction((tx) => {
    const draft = titleCardQuery(draftId).get();
    if (!draft) throw new Error('This project no longer exists.');
    const before = draft.titleCard;
    const history = additionHistoryBefore(expoDb, draftId);
    const stacks = { past: history?.past ?? [], future: history?.future ?? [] };
    let step: TitleCardStep;
    let after: string | null;
    let voiceoverLayout: string | undefined;
    if ('choice' in change) {
      const rows = segmentsForDraft(draftId).all();
      if (
        change.choice?.kind === 'frame' &&
        change.cutKey !== undefined &&
        titleCardCutKey(rows) !== change.cutKey
      )
        throw new Error('The cut changed. Reopen the title card picker to choose a frame.');
      const layout = change.layout ?? readPictureLayout(rows, draft.voiceoverLayout);
      after = encodeChoice(change.choice, rows, layout, change.durationMs);
      if (before === after) return;
      if (change.choice?.kind === 'frame' && change.layout)
        voiceoverLayout = savePictureLayout(rows, change.layout);
      step = { kind: 'titleCard', before, after };
      stacks.past = [...stacks.past, step];
      stacks.future = [];
    } else {
      const undo = change.direction === 'undo';
      const from = undo ? 'past' : 'future';
      const to = undo ? 'future' : 'past';
      const top = stacks[from].at(-1);
      if (
        top?.kind !== 'titleCard' ||
        change.step.before !== top.before ||
        change.step.after !== top.after ||
        before !== (undo ? top.after : top.before)
      )
        throw new Error('The title card changed. Try again.');
      step = top;
      after = undo ? step.before : step.after;
      stacks[from] = stacks[from].slice(0, -1);
      stacks[to] = [...stacks[to], step];
    }
    const job = readUploadLock(draftId, tx);
    tx.update(drafts)
      .set({ titleCard: after, voiceoverLayout, lastModified: Date.now() })
      .where(eq(drafts.id, draftId))
      .run();
    return {
      ...checkpointHistoryStacks(expoDb, tx, draftId, history, stacks, step, pending?.()),
      notify: job ? cancelJobForChangeInTransaction(tx, draftId, 'edited') : undefined,
    };
  });
  if (!committed) return;
  committed.notify?.();
  acceptUndoAddition(draftId, committed.stacks);
  if (committed.removed.length)
    await dropHistoryFiles(committed.removed).catch((error) =>
      console.warn('[undo] title card cleanup', error),
    );
}
