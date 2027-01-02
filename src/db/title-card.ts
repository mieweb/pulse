import { eq, sql } from 'drizzle-orm';

import { REELS_TARGET } from '@/core/media/merge-signature';
import {
  readPictureLayout,
  savePictureLayout,
  titleCardLayout,
  titleCardWindow,
  type PictureLayout,
} from '@/core/media/voiceover-layout';
import {
  validTitleCard,
  type ResolvedTitleCard,
  type StoredTitleCard,
  type TitleCardChoice,
} from '@/core/title-card';
import type { TitleCardStep } from '@/core/types/editor-history';
import { acceptUndoAddition } from '@/core/undo-additions';
import { absolutize } from '@/utils/file-store';
import { clipRender, effMs, renderKey } from '@/utils/segment-window';
import { loadFrameRate } from '@/utils/video-frame-rates';
import { additionHistoryBefore, checkpointHistoryStacks } from './addition-history';
import { db, expoDb } from './client';
import { dropHistoryFiles, readUploadLock, segmentsForDraft } from './drafts';
import { assertEditable } from './host-context';
import { drafts, type Segment } from './schema';
import { cancelJobForChangeInTransaction } from './upload-jobs';

export type { ResolvedTitleCard, TitleCardChoice };
export type TitleCardLayout = PictureLayout;

/** A peer can reorder even two identical copies of a clip while the preview settles. */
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
// until a preview or publication needs the full selection.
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
  return clips.flatMap((s, i) => {
    const render = clipRender(s);
    const { outMs, speed } = render;
    const startMs = endMs;
    endMs = layout ? (layout.starts[i + 1] ?? layout.totalMs) : startMs + effMs(s);
    const hold = s.holdEndMs ?? 0;
    const lineage = s.voiceoverLineage ?? s.id;
    const duration = s.editedFilename ? outMs : s.durationMs;
    const { originMs, sourceEndMs, motionMs } = titleCardWindow(
      render,
      duration,
      layout?.frameMs?.[i] ?? 0,
    );
    const slotMs = endMs - hold - startMs;
    // Flooring playback to whole ms can shorten the final source frame without cutting it.
    // Prefer the measured interval if the engine reported a different length altogether.
    const measuredMismatch = layout && (slotMs <= 0 || slotMs !== motionMs);
    const motion = {
      segment: s,
      lineage,
      inMs: originMs,
      outMs: measuredMismatch ? originMs + slotMs * speed : sourceEndMs,
      speed,
      startMs,
      endMs: endMs - hold,
      holdAtMs: undefined,
    };
    return hold
      ? [
          motion,
          {
            segment: s,
            lineage,
            inMs: 0,
            outMs: hold,
            speed: 1,
            startMs: endMs - hold,
            endMs,
            holdAtMs: outMs,
          },
        ]
      : [motion];
  });
}

function encodeChoice(
  choice: TitleCardChoice | null,
  segments: readonly Segment[],
  layout?: TitleCardLayout,
) {
  if (!choice) return null;
  let card: StoredTitleCard;
  if (choice.kind === 'image') card = { kind: 'image', jpegBase64: choice.jpegBase64 };
  else {
    const spans = windows(segments, layout);
    const w = spans.find((s) => s.startMs <= choice.timeMs && choice.timeMs < s.endMs);
    if (!w) throw new Error('Choose a frame in this cut.');
    card = {
      kind: 'frame',
      lineage: w.lineage,
      sourceMs: w.inMs + (choice.timeMs - w.startMs) * w.speed,
      holdAtMs: w.holdAtMs,
    };
  }
  const raw = JSON.stringify(card);
  if (!validTitleCard(raw)) throw new Error('Choose another title card.');
  return raw;
}

function cardWindow(
  card: Extract<StoredTitleCard, { kind: 'frame' }>,
  spans: ReturnType<typeof windows>,
) {
  return spans.find(
    (s) =>
      s.lineage === card.lineage &&
      s.holdAtMs === card.holdAtMs &&
      s.inMs <= card.sourceMs &&
      card.sourceMs < s.outMs,
  );
}

async function probeFrameMs(file: string) {
  return 1000 / (await loadFrameRate(absolutize(file)));
}

/** Only mounted Home cards and the open sheet need a picture. Decode a single source
 * frame with its current edit, without merging the draft or keeping a second selection. */
export async function readTitleCardPreview(draftId: string) {
  const draft = titleCardQuery(draftId).get();
  if (!draft || !validTitleCard(draft.titleCard)) return null;
  const card = JSON.parse(draft.titleCard) as StoredTitleCard;
  if (card.kind === 'image') return card;
  // A source preview doesn't need the timing of unrelated clips before the chosen beat.
  const rows = segmentsForDraft(draftId)
    .all()
    .filter((s) => (s.voiceoverLineage ?? s.id) === card.lineage);
  const spans = windows(rows, await titleCardLayout(rows, draft.voiceoverLayout, probeFrameMs));
  const w = cardWindow(card, spans);
  if (!w) return null;
  let timeMs = card.sourceMs;
  if (w.holdAtMs !== undefined) {
    // A hold's stored time is an offset into the freeze. The picture is the
    // preceding motion's final output frame, including any speed change.
    const motion = spans[spans.indexOf(w) - 1];
    const tick = 1000 / REELS_TARGET.targetFps;
    const last = Math.max(0, Math.ceil((motion.endMs - motion.startMs) / tick - 1e-7) - 1);
    timeMs = motion.inMs + last * tick * motion.speed;
  }
  return { kind: 'frame' as const, segment: w.segment, timeMs };
}

export function resolveTitleCard(
  raw: string | null | undefined,
  segments: readonly Segment[],
  layout?: TitleCardLayout,
): ResolvedTitleCard | null {
  if (raw == null) return null;
  if (!validTitleCard(raw)) return { kind: 'cut' };
  const card = JSON.parse(raw) as StoredTitleCard;
  if (card.kind === 'image') return card;
  const w = cardWindow(card, windows(segments, layout));
  if (!w) return { kind: 'cut' };
  const position = w.startMs + (card.sourceMs - w.inMs) / w.speed;
  // Keep picture time independent of audio padding at the end of the MP4.
  // Clamp to whole milliseconds inside this clip, preserving fractional frame times between them.
  const first = Math.ceil(w.startMs);
  const last = Math.ceil(w.endMs) - 1;
  if (last < first) return { kind: 'cut' };
  return { kind: 'frame', timeMs: Math.max(first, Math.min(position, last)) };
}

/** The Export screen and every delivery path must agree about retained frames. */
export async function resolveSavedTitleCard(
  raw: string | null | undefined,
  segments: readonly Segment[],
  savedLayout: string | null | undefined,
): Promise<ResolvedTitleCard | null> {
  const layout = raw?.startsWith('{"kind":"frame"')
    ? await titleCardLayout(segments, savedLayout, probeFrameMs)
    : undefined;
  return resolveTitleCard(raw, segments, layout);
}

export async function readTitleCard(
  draftId: string,
  segments?: readonly Segment[],
): Promise<ResolvedTitleCard | null> {
  const draft = titleCardQuery(draftId).get();
  if (!draft?.titleCard) return null;
  const rows = segments ?? segmentsForDraft(draftId).all();
  return resolveSavedTitleCard(draft.titleCard, rows, draft.voiceoverLayout);
}

type Change =
  | {
      choice: TitleCardChoice | null;
      layout?: TitleCardLayout;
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
        throw new Error('The cut changed. Choose the frame again in the editor.');
      const layout = change.layout ?? readPictureLayout(rows, draft.voiceoverLayout);
      after = encodeChoice(change.choice, rows, layout);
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
