import { asc, eq, getTableColumns } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import { copyCallouts } from '@/core/media/callout';
import { holdMediaPaths } from '@/core/media-holds';
import { projectEditLayout } from '@/core/media/voiceover-layout';
import {
  audibleVoiceoverParts,
  captureVoiceoverAnchor,
  continuousVoiceoverParts,
  narratedVideoEnd,
  voiceoverHoldCuts,
  EMPTY_VOICEOVER_ANCHOR,
  type VoiceoverHoldCut,
  type VoiceoverPart,
  placeVoiceoverTakes,
  validVoiceoverAnchor,
} from '@/core/media/voiceover-placement';
import { takeDuration } from '@/core/media/voiceover-timing';
import { compactCaptionWords, compactTranscriptWords } from '@/utils/bulk-transcript-cut';
import { copyRelFile, deleteDraftDir, relFileExists } from '@/utils/file-store';
import { voiceoverRelPath } from '@/utils/media-paths';
import {
  retainedBaseWindow,
  canonicalEdit,
  clipRender,
  effMs,
  type ClipWindow,
} from '@/utils/segment-window';
import { parseCaptionEdit } from './captions';
import { db } from './client';
import { commitTimelineCuts, type TimelineCutPlan } from './drafts';
import { legacyCaptionsOffRow } from './legacy-captions-off';
import { assertEditable } from './host-context';
import { setCutAnchors } from './voiceovers';
import {
  clipTranscripts,
  drafts,
  segments,
  settings,
  voiceoverTakes,
  type ClipTranscript,
  type Segment,
  type VoiceoverTake,
} from './schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function readSource(tx: Tx, draftId: string) {
  const draft = tx.select().from(drafts).where(eq(drafts.id, draftId)).get();
  if (!draft) throw new Error('The source project is no longer available.');
  const picture = tx
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(asc(segments.order))
    .all();
  const takes = tx
    .select()
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .orderBy(asc(voiceoverTakes.sequence))
    .all();
  const transcripts = tx
    .select(getTableColumns(clipTranscripts))
    .from(clipTranscripts)
    .innerJoin(segments, eq(segments.id, clipTranscripts.segmentId))
    .where(eq(segments.draftId, draftId))
    .orderBy(asc(segments.order), asc(clipTranscripts.model))
    .all();
  const signature = JSON.stringify([
    draft.name,
    draft.tutorFormat,
    draft.captionY,
    draft.burnCaptions,
    draft.captionsOff,
    draft.sourceAudioMuted,
    draft.voiceoverMuted,
    draft.voiceoverLayout,
    picture,
    takes,
    transcripts,
  ]);
  return { draft, segments: picture, takes, transcripts, signature };
}

/** Capture every input the deterministic plan and its derived mix will use at one SQLite revision. */
export function readProjectCutSource(draftId: string) {
  return db.transaction((tx) => readSource(tx, draftId));
}

type Source = ReturnType<typeof readProjectCutSource>;
type Piece = {
  segment: Segment;
  source: ClipWindow;
  timeline: ClipWindow;
  outputMs: number;
  holdEndMs: number;
};
type Layout = ReturnType<typeof projectEditLayout>;

function picturePieces(source: Source, windows: readonly ClipWindow[], layout: Layout) {
  const picture = source.segments.filter((s) => effMs(s) > 0);
  const total = layout?.totalMs ?? picture.reduce((n, s) => n + effMs(s), 0);
  let lastEnd = 0;
  for (const { startMs, endMs } of windows) {
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs < lastEnd ||
      endMs <= startMs ||
      endMs > total + 0.001
    )
      throw new Error('Choose valid, ordered project cut ranges.');
    lastEnd = endMs;
  }
  const pieces: Piece[] = [];
  let offset = 0;
  let cursor = 0;
  let outputMs = 0;
  for (const [i, segment] of picture.entries()) {
    const render = clipRender(segment);
    const start = layout?.starts[i] ?? offset;
    offset = layout ? (layout.starts[i + 1] ?? total) : start + effMs(segment);
    // Native measurement may end this beat a little earlier or later than the file metadata.
    const playableEnd = Math.min(offset, start + effMs(segment));
    while (cursor < windows.length && windows[cursor].endMs <= start) cursor++;
    for (let j = cursor; j < windows.length && windows[j].startMs < playableEnd; j++) {
      const a = Math.max(start, windows[j].startMs);
      const b = Math.min(playableEnd, windows[j].endMs);
      if (b <= a) continue;
      const motionEnd = start + (render.outMs - render.inMs) / render.speed;
      const holdEndMs = segment.holdEndMs ? Math.round(Math.max(0, b - Math.max(a, motionEnd))) : 0;
      const sourceWindow = {
        startMs: render.inMs + (a - start) * render.speed,
        endMs: Math.min(render.outMs, render.inMs + (b - start) * render.speed),
      };
      // A boundary crossing can leave a sub-millisecond sliver in the adjacent beat. The
      // persisted timeline rounds to milliseconds; never publish a beat with zero duration.
      const length = (sourceWindow.endMs - sourceWindow.startMs) / render.speed;
      if (Math.round(length) <= 0) {
        if (holdEndMs > 0)
          throw new Error('Include the end of the moving picture when keeping its held frame.');
        continue;
      }
      pieces.push({
        segment,
        source: sourceWindow,
        timeline: { startMs: a, endMs: b },
        outputMs,
        holdEndMs,
      });
      outputMs += length + holdEndMs;
    }
  }
  if (!pieces.length) throw new Error('The edit contains no playable picture.');
  return { pieces, durationMs: outputMs };
}

function mapCaption(json: string | null, from: string, to: string): string | null {
  const edit = parseCaptionEdit(json);
  return edit?.file === from ? JSON.stringify({ ...edit, file: to }) : null;
}

function pictureRows(
  pieces: readonly Piece[],
  draftId: string,
  files: Map<string, string>,
  transcripts: ClipTranscript[],
  muteSource: boolean,
) {
  const rows: Segment[] = [];
  const words: ClipTranscript[] = [];
  for (const [index, piece] of pieces.entries()) {
    const { segment, source } = piece;
    const { file, ...settings } = clipRender(segment);
    const id = Crypto.randomUUID();
    const destination = files.get(file)!;
    const editState = canonicalEdit(
      JSON.stringify({
        ...settings,
        ...source,
        muted: muteSource || settings.muted,
        baseWindow: retainedBaseWindow(segment, source, piece.holdEndMs),
      }),
    )!;
    rows.push({
      ...segment,
      // Ordered windows keep each beat's pieces together. Only its first can inherit the hook.
      isHook: pieces[index - 1]?.segment.id === segment.id ? null : segment.isHook,
      id,
      draftId,
      order: rows.length,
      label: String(rows.length + 1),
      voiceoverLineage: null,
      holdEndMs: piece.holdEndMs || null,
      originalFilename: destination,
      stabilizationSource: segment.stabilizationSource
        ? files.get(segment.stabilizationSource)!
        : null,
      stillImage: segment.stillImage ? files.get(segment.stillImage)! : null,
      durationMs: segment.editedFilename
        ? (segment.editedDurationMs ?? segment.durationMs)
        : segment.durationMs,
      editedFilename: null,
      editedDurationMs: Math.round((source.endMs - source.startMs) / settings.speed),
      editState,
      thumbnail: null,
      callouts: copyCallouts(
        segment,
        Crypto.randomUUID,
        { ...source, holdEndMs: piece.holdEndMs },
        id,
      ),
      captionEdit: mapCaption(
        compactCaptionWords(segment.captionEdit, file, source),
        file,
        destination,
      ),
    });
    for (const row of transcripts) {
      if (row.segmentId === segment.id && row.file === file)
        words.push({
          ...row,
          segmentId: id,
          file: destination,
          words: compactTranscriptWords(row.words, source),
        });
    }
  }
  return { rows, words };
}

function narrationRows(
  source: Source,
  layout: Layout,
  pieces: readonly Piece[],
  picture: Segment[],
  draftId: string,
  files: Map<string, string>,
) {
  // A cut crossing two beats keeps one continuous narration range when there is no gap between them.
  const runs: { startMs: number; endMs: number; outputMs: number }[] = [];
  for (const { timeline, outputMs } of pieces) {
    const prior = runs.at(-1);
    if (prior && prior.endMs === timeline.startMs) prior.endMs = timeline.endMs;
    else runs.push({ ...timeline, outputMs });
  }
  const rows: VoiceoverTake[] = [];
  for (const { parts, ...take } of placeVoiceoverTakes(source.takes, source.segments, layout)) {
    const owner = narratedVideoEnd(take.pictureAnchor);
    // Keep the link across disjoint windows and later copies, even if media paths change.
    const recordingId = take.recordingId ?? Crypto.randomUUID();
    let firstPart = 0;
    for (const run of runs) {
      const groups: VoiceoverPart[][] = [];
      while (
        firstPart < parts.length &&
        parts[firstPart].startMs + takeDuration(parts[firstPart]) <= run.startMs
      )
        firstPart++;
      for (let i = firstPart; i < parts.length && parts[i].startMs < run.endMs; i++) {
        const part = parts[i];
        const a = Math.max(part.startMs, run.startMs);
        const b = Math.min(part.startMs + takeDuration(part), run.endMs);
        if (b <= a) continue;
        const trimStartMs = part.trimStartMs + (a - part.startMs) * part.playbackRate;
        const trimEndMs = Math.min(
          part.trimEndMs,
          part.trimStartMs + (b - part.startMs) * part.playbackRate,
        );
        if (trimEndMs <= trimStartMs) continue;
        const piece = {
          startMs: run.outputMs + a - run.startMs,
          trimStartMs,
          trimEndMs,
          playbackRate: part.playbackRate,
        };
        const group = groups.at(-1);
        if (group && continuousVoiceoverParts(group[group.length - 1], piece)) group.push(piece);
        else groups.push([piece]);
      }
      for (const group of groups) {
        const first = group[0];
        const last = group[group.length - 1];
        const id = Crypto.randomUUID();
        const filename =
          files.get(take.filename) ??
          voiceoverRelPath(draftId, id, /\.([a-z0-9]+)$/i.exec(take.filename)?.[1] ?? 'caf');
        files.set(take.filename, filename);
        const row: VoiceoverTake = {
          ...take,
          recordingId,
          muted: source.draft.voiceoverMuted || take.muted,
          id,
          draftId,
          filename,
          startMs: first.startMs,
          recordStartMs: first.startMs,
          trimStartMs: first.trimStartMs,
          trimEndMs: last.trimEndMs,
          sequence: rows.length + 1,
          replacedSequence: null,
          replacedTrimEndMs: null,
          captionEdit: mapCaption(take.captionEdit, take.filename, filename),
        };
        // Keep one editable take across rate changes. True gaps in the mic or picture
        // remain separate, even when removing a picture range joins two cuts in the copy.
        const a = run.startMs + first.startMs - run.outputMs;
        const b = run.startMs + last.startMs + takeDuration(last) - run.outputMs;
        const ownerIndex = owner
          ? pieces.findIndex(
              (piece) =>
                (piece.segment.voiceoverLineage ?? piece.segment.id) === owner.lineage &&
                piece.source.endMs === owner.outMs &&
                piece.holdEndMs > 0 &&
                a < piece.timeline.endMs &&
                b > piece.timeline.endMs - piece.holdEndMs,
            )
          : -1;
        row.pictureAnchor = captureVoiceoverAnchor(
          row,
          picture,
          undefined,
          {
            pictureRate: first.playbackRate / take.playbackRate,
            pictureRateChanges: group
              .slice(1)
              .flatMap((part, i) =>
                part.playbackRate === group[i].playbackRate
                  ? []
                  : [{ atMs: part.startMs, rate: part.playbackRate / take.playbackRate }],
              ),
          },
          picture[ownerIndex]?.id,
        );
        if (!row.pictureAnchor) throw new Error('The narration could not be placed on this edit.');
        rows.push(row);
      }
    }
  }
  return rows;
}

/** Copy just the narration heard during the opening beat. Anchor it to the copied picture
 * so it follows that hook through reordering, including a recorded final-frame hold. */
export async function copyOpeningNarration(source: Source, draftId: string, copyId: string) {
  if (!source.takes.length) return [];
  const segment = source.segments[0];
  const layout = projectEditLayout(source.segments, source.takes, source.draft.voiceoverLayout);
  const { inMs, outMs } = clipRender(segment);
  const endMs = layout?.starts[1] ?? layout?.totalMs ?? effMs(segment);
  const piece: Piece = {
    segment,
    source: { startMs: inMs, endMs: outMs },
    timeline: { startMs: 0, endMs },
    outputMs: 0,
    holdEndMs: segment.holdEndMs ?? 0,
  };
  const picture = { ...segment, draftId, id: copyId, voiceoverLineage: null };
  const files = new Map<string, string>();
  const takes = narrationRows(source, layout, [piece], [picture], draftId, files);
  const release = holdMediaPaths(files.keys());
  try {
    for (const [from, to] of files) {
      if (!(await copyRelFile(from, to)))
        throw new Error('A hook’s narration is missing. Restore it and try again.');
    }
    return takes;
  } finally {
    release();
  }
}

type ProjectCutRequest = {
  sourceDraftId: string;
  expectedSourceSignature: string;
  windows: readonly ClipWindow[];
  mode: 'narration' | 'cue';
  signal?: AbortSignal;
};

function checkCutRequest(request: ProjectCutRequest, source: Source) {
  if (request.signal?.aborted) throw new Error('AI edit cancelled.');
  if (source.signature !== request.expectedSourceSignature)
    throw new Error('The source project changed. Preview the edit again.');
}

/** Keep immutable microphone windows for the picture before and after this cut. */
function cutAnchors(source: Source, layout: Layout, pieces: readonly Piece[]) {
  const limits = new Map<string, { outMs: number; holdMs: number }[]>();
  for (const piece of pieces) {
    const { segment } = piece;
    const outMs = clipRender(segment).outMs;
    if (piece.source.endMs !== outMs || piece.holdEndMs >= (segment.holdEndMs ?? 0)) continue;
    const lineage = segment.voiceoverLineage ?? segment.id;
    limits.set(lineage, [...(limits.get(lineage) ?? []), { outMs, holdMs: piece.holdEndMs }]);
  }
  const before: Record<string, string | null> = {};
  const holds: Record<string, VoiceoverHoldCut[]> = {};
  let legacy: string | null = null;
  for (const take of source.takes) {
    let anchor = take.pictureAnchor;
    if (!anchor || !validVoiceoverAnchor(anchor)) {
      const total = layout?.totalMs ?? source.segments.reduce((sum, row) => sum + effMs(row), 0);
      legacy ??= captureVoiceoverAnchor(
        { startMs: 0, recordStartMs: 0, durationMs: total, trimStartMs: 0 },
        source.segments,
        layout,
      );
      if (!legacy) throw new Error('The narration could not be placed on this edit.');
      before[take.id] = anchor;
      anchor = legacy;
    }
    const cuts = voiceoverHoldCuts(anchor, limits);
    if (cuts.length) holds[take.id] = cuts;
  }
  if (!legacy && !Object.keys(holds).length) return;
  return {
    before,
    after: legacy ?? EMPTY_VOICEOVER_ANCHOR,
    ...(Object.keys(holds).length && { holds }),
  };
}

/** Keep the original recordings and track settings. Each replaced beat and its captions are
 * held by one structural Undo receipt; anchored microphone takes follow the retained picture. */
export async function applyProjectCut(request: ProjectCutRequest) {
  assertEditable();
  const { sourceDraftId: draftId, windows, mode } = request;
  const source = readProjectCutSource(draftId);
  checkCutRequest(request, source);
  const layout = projectEditLayout(source.segments, source.takes, source.draft.voiceoverLayout);
  const { pieces, durationMs } = picturePieces(source, windows, layout);
  const keptById = new Map<string, (ClipWindow & { holdEndMs: number })[]>();
  const files = new Set<string>();
  for (const piece of pieces) {
    const id = piece.segment.id;
    if (!keptById.has(id)) keptById.set(id, []);
    keptById.get(id)!.push({ ...piece.source, holdEndMs: piece.holdEndMs });
    files.add(clipRender(piece.segment).file);
  }
  const narration = placeVoiceoverTakes(source.takes, source.segments, layout).filter(
    (take) =>
      !source.draft.voiceoverMuted &&
      audibleVoiceoverParts(take).some((part) =>
        pieces.some(
          ({ timeline }) =>
            timeline.endMs > part.startMs && timeline.startMs < part.startMs + takeDuration(part),
        ),
      ),
  );
  if (mode === 'narration' && !narration.length)
    throw new Error('The edit contains no audible placed narration.');
  narration.forEach((take) => files.add(take.filename));
  const plans = new Map<string, TimelineCutPlan>();
  for (const segment of source.segments) {
    const kept = keptById.get(segment.id) ?? [];
    const { inMs, outMs, speed, muted } = clipRender(segment);
    // Muting only the retained beats leaves future recordings alone and makes the cut undoable.
    const muteSource = mode === 'narration' && !muted;
    if (
      kept.length === 1 &&
      kept[0].startMs === inMs &&
      kept[0].endMs === outMs &&
      kept[0].holdEndMs === (segment.holdEndMs ?? 0) &&
      !muteSource
    )
      continue;
    const retainedMs = kept.reduce(
      (sum, w) => sum + (w.endMs - w.startMs) / speed + w.holdEndMs,
      0,
    );
    plans.set(segment.id, {
      plan: { kept, removedMs: effMs(segment) - retainedMs },
      transcripts: source.transcripts.filter((row) => row.segmentId === segment.id),
      muteSource,
    });
  }
  if (!plans.size) throw new Error('This project already matches the edit.');
  const legacyAnchors = cutAnchors(source, layout, pieces);
  await commitTimelineCuts(
    draftId,
    (tx) => {
      checkCutRequest(request, readSource(tx, draftId));
      if ([...files].some((file) => !relFileExists(file)))
        throw new Error('A recording used by this edit is missing. Restore it and try again.');
      if (legacyAnchors) setCutAnchors(tx, draftId, legacyAnchors, 'apply');
      return { plans, legacyAnchors };
    },
    'This edit cannot keep Undo and Redo for this project. Choose “Create edited copy” instead.',
  );
  return { draftId, clipCount: pieces.length, durationMs: Math.round(durationMs) };
}

/** Copy only the effective media used by the reviewed windows. The source survives edits to the derived project. */
export async function createProjectCut(request: ProjectCutRequest & { name: string }) {
  assertEditable();
  const { sourceDraftId, name, windows, mode, signal } = request;
  const checkCancelled = () => {
    if (signal?.aborted) throw new Error('AI edit cancelled.');
  };
  checkCancelled();
  const source = readProjectCutSource(sourceDraftId);
  checkCutRequest(request, source);
  const draftId = Crypto.randomUUID();
  const layout = projectEditLayout(source.segments, source.takes, source.draft.voiceoverLayout);
  const { pieces, durationMs } = picturePieces(source, windows, layout);
  const files = new Map<string, string>();
  for (const { segment } of pieces) {
    for (const file of [
      clipRender(segment).file,
      segment.stillImage,
      segment.stabilizationSource,
    ]) {
      if (!file || files.has(file)) continue;
      const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1] ?? 'mp4';
      files.set(file, `drafts/${draftId}/segments/${Crypto.randomUUID()}.${ext}`);
    }
  }
  const { rows, words } = pictureRows(
    pieces,
    draftId,
    files,
    source.transcripts,
    mode === 'narration' || source.draft.sourceAudioMuted,
  );
  const narration = narrationRows(source, layout, pieces, rows, draftId, files);
  if (mode === 'narration' && !narration.some((take) => !take.muted))
    throw new Error('The edit contains no audible placed narration.');
  const release = holdMediaPaths(files.keys());
  try {
    for (const [from, to] of files) {
      checkCancelled();
      if (!(await copyRelFile(from, to)))
        throw new Error('A recording used by this edit is missing. Restore it and try again.');
    }
    db.transaction((tx) => {
      checkCutRequest(request, readSource(tx, sourceDraftId));
      tx.insert(drafts)
        .values({
          id: draftId,
          name,
          createdVia: source.draft.createdVia,
          tutorFormat: source.draft.tutorFormat,
          captionY: source.draft.captionY,
          burnCaptions: source.draft.burnCaptions,
          captionsOff: source.draft.captionsOff,
          lastClipNumber: rows.length,
        })
        .run();
      if (source.draft.captionsOff) tx.insert(settings).values(legacyCaptionsOffRow(draftId)).run();
      for (const row of rows) tx.insert(segments).values(row).run();
      for (const row of words) tx.insert(clipTranscripts).values(row).run();
      for (const row of narration) tx.insert(voiceoverTakes).values(row).run();
    });
    return { draftId, clipCount: rows.length, durationMs: Math.round(durationMs) };
  } catch (error) {
    deleteDraftDir(draftId);
    throw error;
  } finally {
    release();
  }
}
