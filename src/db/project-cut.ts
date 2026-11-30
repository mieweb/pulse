import { asc, eq, getTableColumns } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';

import { holdMediaPaths } from '@/core/media-holds';
import { projectEditLayout } from '@/core/media/voiceover-layout';
import { captureVoiceoverAnchor, placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import { takeDuration } from '@/core/media/voiceover-timing';
import { compactCaptionWords, compactTranscriptWords } from '@/utils/bulk-transcript-cut';
import { copyRelFile, deleteDraftDir } from '@/utils/file-store';
import { voiceoverRelPath } from '@/utils/media-paths';
import { canonicalEdit, clipRender, effMs, type ClipWindow } from '@/utils/segment-window';
import { parseCaptionEdit } from './captions';
import { db } from './client';
import { assertEditable } from './host-context';
import {
  clipTranscripts,
  drafts,
  segments,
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
    draft.captionY,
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
type Piece = { segment: Segment; source: ClipWindow; timeline: ClipWindow; outputMs: number };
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
      const sourceWindow = {
        startMs: render.inMs + (a - start) * render.speed,
        endMs: Math.min(render.outMs, render.inMs + (b - start) * render.speed),
      };
      // A boundary crossing can leave a sub-millisecond sliver in the adjacent beat. The
      // persisted timeline rounds to milliseconds; never publish a beat with zero duration.
      const length = (sourceWindow.endMs - sourceWindow.startMs) / render.speed;
      if (Math.round(length) <= 0) continue;
      pieces.push({ segment, source: sourceWindow, timeline: { startMs: a, endMs: b }, outputMs });
      outputMs += length;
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
) {
  const rows: Segment[] = [];
  const words: ClipTranscript[] = [];
  for (const piece of pieces) {
    const { segment, source } = piece;
    const { file, ...settings } = clipRender(segment);
    const id = Crypto.randomUUID();
    const destination = files.get(file)!;
    const editState = canonicalEdit(
      JSON.stringify({ ...settings, ...source, baseWindow: source }),
    )!;
    rows.push({
      ...segment,
      id,
      draftId,
      order: rows.length,
      label: String(rows.length + 1),
      voiceoverLineage: null,
      originalFilename: destination,
      durationMs: segment.editedFilename
        ? (segment.editedDurationMs ?? segment.durationMs)
        : segment.durationMs,
      editedFilename: null,
      editedDurationMs: Math.round((source.endMs - source.startMs) / settings.speed),
      editState,
      thumbnail: null,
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
    for (const part of parts) {
      for (const run of runs) {
        const a = Math.max(part.startMs, run.startMs);
        const b = Math.min(part.startMs + takeDuration(part), run.endMs);
        if (b <= a) continue;
        const trimStartMs = part.trimStartMs + (a - part.startMs) * part.playbackRate;
        const trimEndMs = Math.min(
          part.trimEndMs,
          part.trimStartMs + (b - part.startMs) * part.playbackRate,
        );
        if (trimEndMs <= trimStartMs) continue;
        const id = Crypto.randomUUID();
        const filename =
          files.get(take.filename) ??
          voiceoverRelPath(draftId, id, /\.([a-z0-9]+)$/i.exec(take.filename)?.[1] ?? 'caf');
        files.set(take.filename, filename);
        const startMs = run.outputMs + a - run.startMs;
        const row: VoiceoverTake = {
          ...take,
          id,
          draftId,
          filename,
          startMs,
          recordStartMs: startMs,
          trimStartMs,
          trimEndMs,
          playbackRate: part.playbackRate,
          sequence: rows.length + 1,
          replacedSequence: null,
          replacedTrimEndMs: null,
          captionEdit: mapCaption(take.captionEdit, take.filename, filename),
        };
        row.pictureAnchor = captureVoiceoverAnchor(row, picture);
        if (!row.pictureAnchor) throw new Error('The narration could not be placed on this edit.');
        rows.push(row);
      }
    }
  }
  return rows;
}

/** Copy only the effective media used by the reviewed windows. The source survives edits to the derived project. */
export async function createProjectCut({
  sourceDraftId,
  expectedSourceSignature,
  name,
  windows,
  mode,
  signal,
}: {
  sourceDraftId: string;
  expectedSourceSignature: string;
  name: string;
  windows: readonly ClipWindow[];
  mode: 'narration' | 'cue';
  signal?: AbortSignal;
}) {
  assertEditable();
  const checkCancelled = () => {
    if (signal?.aborted) throw new Error('AI edit cancelled.');
  };
  checkCancelled();
  const source = readProjectCutSource(sourceDraftId);
  const checkSignature = (signature: string) => {
    if (signature !== expectedSourceSignature)
      throw new Error('The source project changed. Preview the edit again.');
  };
  checkSignature(source.signature);
  const draftId = Crypto.randomUUID();
  const layout = projectEditLayout(source.segments, source.takes, source.draft.voiceoverLayout);
  const { pieces, durationMs } = picturePieces(source, windows, layout);
  const files = new Map<string, string>();
  for (const { segment } of pieces) {
    const file = clipRender(segment).file;
    if (!files.has(file)) {
      const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1] ?? 'mp4';
      files.set(file, `drafts/${draftId}/segments/${Crypto.randomUUID()}.${ext}`);
    }
  }
  const { rows, words } = pictureRows(pieces, draftId, files, source.transcripts);
  const narration = narrationRows(source, layout, pieces, rows, draftId, files);
  if (mode === 'narration' && (!narration.length || source.draft.voiceoverMuted))
    throw new Error('The edit contains no audible placed narration.');
  const release = holdMediaPaths(files.keys());
  try {
    for (const [from, to] of files) {
      checkCancelled();
      if (!(await copyRelFile(from, to)))
        throw new Error('A recording used by this edit is missing. Restore it and try again.');
    }
    db.transaction((tx) => {
      checkCancelled();
      checkSignature(readSource(tx, sourceDraftId).signature);
      tx.insert(drafts)
        .values({
          id: draftId,
          name,
          createdVia: source.draft.createdVia,
          captionY: source.draft.captionY,
          sourceAudioMuted: mode === 'narration' || source.draft.sourceAudioMuted,
          voiceoverMuted: source.draft.voiceoverMuted,
          lastClipNumber: rows.length,
        })
        .run();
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
