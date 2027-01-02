import { eq } from 'drizzle-orm';
import { Directory, File } from 'expo-file-system';
import { uuidv4 } from 'lib0/random';

import { holdMediaPaths } from '@/core/media-holds';
import { mergedSignature } from '@/core/media/merge-signature';
import { parseCaptionEdit, serializeCaptionEdit } from '@/db/captions';
import { db, expoDb } from '@/db/client';
import { queueMissingCovers } from '@/db/drafts';
import { isEditorMediaPath } from '@/db/editor-link';
import { historyCheckpoint, historyOwners } from '@/db/undo-history';
import { assertEditable } from '@/db/host-context';
import {
  APP_SCHEMA_VERSION,
  assertSchemaCoverage,
  checkProject,
  commitCopy,
  planCopy,
  PROJECT_FORMAT,
  PROJECT_VERSION,
} from '@/db/project';
import {
  clipTranscripts,
  drafts,
  draftTranscripts,
  segments,
  voiceoverTakes,
  type ClipTranscript,
  type Segment,
} from '@/db/schema';
import { absolutize, deleteDraftDir } from '@/utils/file-store';
import {
  bakedAudioEdit,
  clipRender,
  editTimelineMs,
  parseEdit,
  segmentDefaults,
  segmentSignature,
} from '@/utils/segment-window';
import { documentDir } from '@/utils/storage-root';
import { clipSpans, wordOnTimeline } from '../transcription/compose';
import { joinWords } from '../transcription/group-lines';
import { PulseDocument } from './document';
import {
  beatMetadata,
  checkedBeat,
  holdDuration,
  projectMetadata,
  referencedAssets,
  type BeatMetadata,
  type ProjectMetadata,
} from './editor-metadata';
import { encodePortableHistory, portableHistorySource } from './portable-history';
import { originalUri, projectFolder, stageOriginal, verifyOriginal } from './originals';
import { digest, type EditorRevision as Revision, type Manifest, type Owner } from './replica';

const json = (value: unknown) => (value == null ? null : JSON.stringify(value));
function decoded(value: string | null) {
  if (value === null) return null;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Could not read the saved captions or editor settings.');
  }
}

function captionWords(raw: string | null, file: string) {
  if (raw === null) return null;
  const edit = parseCaptionEdit(raw);
  if (!edit || edit.file !== file)
    throw new Error('A caption edit no longer matches its recording.');
  return edit.words;
}

// The editable plain text covers only the words visible on the original cut.
// Preserve source clocks and words outside it, even if the cut subsequently changes.
function captionSeed(s: Segment, file: string) {
  const words = captionWords(s.captionEdit, file);
  if (!words) return null;
  const span = clipSpans([s]).get(s.id);
  if (!span) throw new Error('This beat has no playable caption range.');
  const visible = words.map((w) => wordOnTimeline(w, span) !== null);
  const from = visible.indexOf(true);
  if (from < 0) {
    const index = words.filter((w) => w.t1 * 10 <= span.inMs).length;
    return { words, from: index, to: index };
  }
  const to = visible.lastIndexOf(true) + 1;
  if (visible.slice(from, to).includes(false))
    throw new Error('These captions have overlapping source times.');
  return { words, from, to };
}
const captionText = (c: BeatMetadata['captionEdit']) =>
  c ? joinWords(c.words.slice(c.from, c.to)) : '';

function materializeCaption(b: Revision['beats'][number], seed: BeatMetadata['captionEdit']) {
  if (b.caption === captionText(seed)) return seed?.words;
  const { words = [], from = 0, to = 0 } = seed ?? {};
  const prefix = words.slice(0, from),
    suffix = words.slice(to);
  if (!b.caption) return [...prefix, ...suffix];
  const tokens = b.caption.split(/\s+/).map((text) => ({ text }));
  if (tokens.length === to - from && joinWords(tokens) === b.caption)
    return [...prefix, ...tokens.map(({ text }, i) => ({ ...words[from + i], text })), ...suffix];
  // A new sentence has no word timings. Keep the old cue's extent where available,
  // otherwise bind the sentence to the cut, leaving adjacent hidden words intact.
  const t0 = from < to ? words[from].t0 : Math.max(b.startMs / 10, prefix.at(-1)?.t1 ?? 0);
  const t1 = from < to ? words[to - 1].t1 : Math.min(b.endMs / 10, suffix[0]?.t0 ?? Infinity);
  if (t0 >= t1) throw new Error('A shared caption would overwrite hidden caption edits.');
  return [...prefix, { text: b.caption, t0, t1, start: true }, ...suffix];
}

// Synchronous reads also work inside the projection transaction.
export function readEditorRows(draftId: string) {
  const draft = db.select().from(drafts).where(eq(drafts.id, draftId)).get();
  if (!draft) throw new Error('This draft no longer exists.');
  const clips = db
    .select()
    .from(segments)
    .where(eq(segments.draftId, draftId))
    .orderBy(segments.order)
    .all();
  const takes = db
    .select()
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, draftId))
    .orderBy(voiceoverTakes.sequence, voiceoverTakes.id)
    .all();
  const merged = db
    .select()
    .from(draftTranscripts)
    .where(eq(draftTranscripts.draftId, draftId))
    .get();
  const transcripts = db
    .select({ row: clipTranscripts })
    .from(clipTranscripts)
    .innerJoin(segments, eq(clipTranscripts.segmentId, segments.id))
    .where(eq(segments.draftId, draftId))
    .orderBy(clipTranscripts.segmentId, clipTranscripts.model)
    .all();
  return { draft, clips, takes, merged, transcripts: transcripts.map((t) => t.row) };
}

// Old merged captions are in project time. Bind them to their exact cut, without
// exposing any local file paths from the legacy signature.
const timeline = (beats: Revision['beats']) =>
  digest(JSON.stringify(beats.map((b) => [b.id, b.assetId, b.startMs, b.endMs, b.editor])));

export function sharedBeat(
  s: Segment,
  transcripts: ClipTranscript[],
  asset: (path: string) => string,
  id = s.id,
) {
  const render = clipRender(s);
  // A baked movie already includes its visual edits. Only its live mute belongs
  // in the shared snapshot, never the opaque history inside the mute marker.
  const parsed = s.editedFilename ? null : parseEdit(s.editState);
  if (
    s.editState !== null &&
    !(s.editedFilename && render.muted) &&
    (!parsed || parsed.startMs !== render.inMs || parsed.endMs !== render.outMs)
  ) {
    throw new Error('This beat has an unsupported or damaged saved edit.');
  }
  // parseEdit returns just the live render settings, even for older saves with nested Undo.
  const { startMs, endMs, ...settings } = parsed ?? segmentDefaults(s);
  const data: BeatMetadata = {
    addedAt: s.addedAt,
    label: s.label,
    voiceoverLineage: s.voiceoverLineage ?? null,
    ...(s.isHook && { isHook: true }),
    ...(s.sourceDraftId &&
      s.sourceSegmentId && { source: { draftId: s.sourceDraftId, segmentId: s.sourceSegmentId } }),
    edit: parsed ? settings : null,
    hold: s.holdEndMs == null ? null : { atMs: render.outMs, ms: s.holdEndMs },
    bakedFrom: s.editedFilename
      ? {
          assetId: asset(s.originalFilename),
          durationMs: s.durationMs,
          ...(render.muted && { muted: true }),
        }
      : null,
    stillImage: s.stillImage ? asset(s.stillImage) : null,
    stabilizationSource: s.stabilizationSource ? asset(s.stabilizationSource) : null,
    stabilization: decoded(s.stabilization ?? null),
    spotlights: decoded(s.callouts ?? null),
    captionEdit: captionSeed(s, render.file),
    transcripts: transcripts
      .filter((t) => t.segmentId === s.id && t.file === render.file)
      .map((t) => ({
        model: t.model,
        status: t.status,
        createdAt: t.createdAt,
        words: decoded(t.words),
      })),
  };
  return {
    id,
    title: s.title ?? '',
    assetId: asset(render.file),
    caption: captionText(data.captionEdit),
    sourceDurationMs: s.editedFilename ? render.outMs : s.durationMs,
    startMs,
    endMs,
    editor: JSON.stringify(data),
  };
}

export function sharedRevision(
  source: ReturnType<typeof readEditorRows>,
  projectId: string,
  assets: Map<string, string>,
  ids?: { clips: Map<string, string>; takes: Map<string, string> },
): Revision {
  const { draft, clips, takes, transcripts, merged } = source;
  const asset = (path: string) => assets.get(path)!;
  const beats = clips.map((s) => sharedBeat(s, transcripts, asset, ids?.clips.get(s.id)));
  const current =
    merged &&
    (merged.signature === segmentSignature(clips) ||
      merged.signature === mergedSignature(clips, 2));
  if (merged?.editedLines && !current)
    throw new Error(
      'Open this draft in the editor to review its outdated merged captions before sharing.',
    );
  // The current cut and the history archive have separate allowlists. Neither
  // includes upload credentials, host callbacks, local paths or derived covers.
  const data: ProjectMetadata = {
    description: draft.description,
    descriptionGenerated: draft.descriptionGenerated,
    isSummary: draft.isSummary,
    summaryCutoffAt: draft.summaryCutoffAt,
    ...(draft.tutorFormat && { tutorFormat: draft.tutorFormat }),
    captionY: draft.captionY,
    burnCaptions: draft.burnCaptions,
    captionsOff: draft.captionsOff,
    sourceAudioMuted: draft.sourceAudioMuted,
    voiceoverMuted: draft.voiceoverMuted,
    lastClipNumber: draft.lastClipNumber,
    createdAt: draft.createdAt,
    voiceovers: takes.map((t) => ({
      id: ids?.takes.get(t.id) ?? t.id,
      name: t.name,
      pictureAnchor: decoded(t.pictureAnchor),
      assetId: asset(t.filename),
      startMs: t.startMs,
      recordStartMs: t.recordStartMs,
      durationMs: t.durationMs,
      trimStartMs: t.trimStartMs,
      trimEndMs: t.trimEndMs,
      playbackRate: t.playbackRate,
      ...(t.muted && { muted: true }),
      ...(t.recordingId != null && { recordingId: t.recordingId }),
      transcriptModel: t.transcriptModel,
      transcriptStatus: t.transcriptStatus,
      transcriptWords: decoded(t.transcriptWords),
      captionEdit: captionWords(t.captionEdit, t.filename),
      replacedSequence: t.replacedSequence,
      replacedTrimEndMs: t.replacedTrimEndMs,
      sequence: t.sequence,
      createdAt: t.createdAt,
    })),
    merged: current
      ? {
          timeline: timeline(beats),
          model: merged.model,
          status: merged.status,
          lines: decoded(merged.lines),
          editedLines: decoded(merged.editedLines),
          durationMs: merged.durationMs,
          createdAt: merged.createdAt,
        }
      : null,
    // Keep pre-title-card document stamps byte-identical until a card is chosen.
    ...(draft.titleCard != null && { titleCard: draft.titleCard }),
  };
  return { id: projectId, title: draft.name ?? '', beats, editor: JSON.stringify(data) };
}

function reserve(id: string) {
  const folder = projectFolder(id);
  if (folder.exists || db.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, id)).get())
    throw new Error('This project already exists.');
  new Directory(documentDir(), 'drafts').create({ intermediates: true, idempotent: true });
  folder.create();
  return folder;
}

export function draftMedia(source: { clips: Segment[]; takes: { filename: string }[] }) {
  const paths = new Set<string>();
  for (const clip of source.clips)
    for (const path of [
      clip.originalFilename,
      clip.editedFilename,
      clip.stillImage,
      clip.stabilizationSource,
    ])
      if (path != null) {
        if (!path.startsWith('drafts/' + clip.draftId + '/segments/'))
          throw new Error('This draft contains an invalid recording path.');
        paths.add(path);
      }
  for (const take of source.takes) paths.add(take.filename);
  for (const path of paths) {
    if (!isEditorMediaPath(path)) throw new Error('This draft contains an invalid recording path.');
  }
  return paths;
}

export function historyForSharing({ id, undoHistory }: typeof drafts.$inferSelect) {
  if (undoHistory === null) return;
  return portableHistorySource(
    undoHistory,
    id,
    historyCheckpoint(expoDb, id),
    historyOwners(expoDb),
  );
}

/** Capture the exact baseline that was staged, even if recording continues during the copy. */
export async function prepareSharedDraft(draftId: string, projectId: string, owner: Owner) {
  assertEditable();
  assertSchemaCoverage(expoDb, 'selection');
  const { source, prior } = db.transaction(() => {
    const source = readEditorRows(draftId);
    return { source, prior: historyForSharing(source.draft) };
  });
  if (!source.clips.length && !prior) throw new Error('Add a beat before sharing this draft.');
  const paths = draftMedia(source);
  for (const path of prior?.paths ?? []) paths.add(path);
  const folder = reserve(projectId);
  const release = holdMediaPaths(paths);
  try {
    const assets = new Map<string, string>();
    for (const path of paths) assets.set(path, await stageOriginal(projectId, absolutize(path)));
    const initial = sharedRevision(source, projectId, assets);
    // Enforce the same editor compatibility gate in both directions before publishing.
    forEditor(initial);
    const priorHistory = prior && encodePortableHistory(prior.history, assets);
    const staged = new Set(assets.values());
    const doc = PulseDocument.create(
      folder,
      { ...initial, owner, shareHistory: true, priorHistory, writerId: projectId },
      [...staged].map((id) => 'media/' + id),
    );
    return { doc, initial, assets, source, prior: prior?.history };
  } catch (error) {
    deleteDraftDir(projectId); // Retains any history or manifest left by interrupted publication.
    throw error;
  } finally {
    release();
  }
}

export async function shareDraft(draftId: string, projectId: string, owner: Owner) {
  return (await prepareSharedDraft(draftId, projectId, owner)).doc;
}

function legacyBeat(
  b: Revision['beats'][number],
  draftId: string,
  order: number,
  path: (asset: string) => string,
): Segment {
  const meta = checkedBeat(b);
  const { startMs, endMs, sourceDurationMs } = b;
  const trimmed = startMs !== 0 || endMs !== sourceDurationMs;
  const editState =
    meta?.edit || trimmed
      ? JSON.stringify({
          v: 1,
          rotation: 0,
          flipped: false,
          muted: false,
          speed: 1,
          crop: null,
          ...meta?.edit,
          startMs,
          endMs,
        })
      : null;
  const file = path(b.assetId);
  const words = materializeCaption(b, meta?.captionEdit ?? null);
  const row: Segment = {
    id: b.id,
    draftId,
    order,
    voiceoverLineage: meta?.voiceoverLineage ?? b.id,
    isHook: meta?.isHook || null,
    sourceDraftId: meta?.source?.draftId ?? null,
    sourceSegmentId: meta?.source?.segmentId ?? null,
    addedAt: meta?.addedAt ?? 0,
    label: meta?.label ?? null,
    title: b.title || null,
    thumbnail: null,
    originalFilename: meta?.bakedFrom ? path(meta.bakedFrom.assetId) : file,
    durationMs: meta?.bakedFrom?.durationMs ?? sourceDurationMs,
    editedFilename: meta?.bakedFrom ? file : null,
    editState,
    editedDurationMs: meta?.bakedFrom
      ? sourceDurationMs
      : editState
        ? editTimelineMs(editState)
        : null,
    holdEndMs: holdDuration(meta, endMs) || null,
    stillImage: meta?.stillImage ? path(meta.stillImage) : null,
    stabilizationSource: meta?.stabilizationSource ? path(meta.stabilizationSource) : null,
    stabilization: json(meta?.stabilization),
    callouts: json(meta?.spotlights),
    captionEdit: words ? serializeCaptionEdit(file, words) : null,
  };
  if (meta?.bakedFrom?.muted) row.editState = bakedAudioEdit(row, true);
  return row;
}

// The ordinary editor keeps stable, installation-local row IDs and recording paths.
// Selection copies and live updates share the same validation and metadata conversion.
export function forEditor(
  revision: Revision,
  target?: {
    draftId: string;
    clip: (id: string) => string;
    take: (id: string) => string;
    path: (asset: string, dir: string) => string;
  },
) {
  const { beats } = revision;
  const draftId = target?.draftId ?? revision.id;
  const sources = new Map<string, string>();
  const path = (asset: string, dir = 'segments') => {
    const rel = target?.path(asset, dir) ?? 'drafts/' + draftId + '/' + dir + '/' + asset;
    sources.set(rel, asset);
    return rel;
  };
  const {
    voiceovers = [],
    merged,
    titleCard = null,
    ...settings
  } = projectMetadata(revision.editor) ?? {};
  const clips = beats.map((b, i) => ({
    ...legacyBeat(b, draftId, i, path),
    id: target?.clip(b.id) ?? b.id,
  }));
  const transcripts = beats.flatMap((b, i) =>
    (beatMetadata(b.editor)?.transcripts ?? []).map((t) => ({
      ...t,
      segmentId: clips[i].id,
      file: clipRender(clips[i]).file,
      words: json(t.words),
    })),
  );
  const takes = voiceovers.map(({ assetId, captionEdit, ...t }) => {
    const filename = path(assetId, 'voiceovers');
    return {
      ...t,
      id: target?.take(t.id) ?? t.id,
      draftId,
      filename,
      pictureAnchor: json(t.pictureAnchor),
      transcriptWords: json(t.transcriptWords),
      captionEdit: captionEdit ? serializeCaptionEdit(filename, captionEdit) : null,
    };
  });
  const sameCut = merged && merged.timeline === timeline(beats);
  if (merged?.editedLines && (!sameCut || beats.some((b) => b.caption)))
    throw new Error(
      'These older merged captions cannot be moved onto a changed timeline. Review them in the original draft first.',
    );
  const now = Date.now();
  const tables = {
    drafts: [
      {
        ...settings,
        titleCard,
        id: draftId,
        name: revision.title || null,
        lastModified: now,
        // Like Duplicate, this copy must not advance the recipient’s summary cutoff.
        summaryCutoffAt: null,
      },
    ],
    segments: clips,
    clip_transcripts: transcripts,
    voiceover_takes: takes,
    draft_transcripts:
      merged && sameCut
        ? [
            {
              draftId,
              signature: segmentSignature(clips),
              model: merged.model,
              status: merged.status,
              lines: json(merged.lines),
              editedLines: json(merged.editedLines),
              createdAt: merged.createdAt,
              durationMs: merged.durationMs,
            },
          ]
        : [],
  };
  const project = checkProject({
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    scope: 'selection',
    schemaVersion: APP_SCHEMA_VERSION,
    exportedAt: now,
    tables,
    media: [...sources].map(([path, asset]) => {
      const byteLength = new File(originalUri(revision.id, asset)).size;
      if (!byteLength)
        throw new Error('Wait for all original recordings to arrive before making a draft.');
      return { path, byteLength };
    }),
  });
  return { project, sources, tables };
}

/** Recover only the last agreed cut. Competing proposals remain in the untouched history. */
export async function recoverPrivateDraft(revision: Manifest) {
  const id = await copyToDraft({
    ...revision,
    title: (revision.title || 'Untitled') + ' (Recovered)',
    beats: revision.beats.map((beat) => ({ ...beat, conflicts: [] })),
  });
  queueMissingCovers(
    readEditorRows(id).clips.map((clip) => clip.id),
    'projection',
  );
  return id;
}

/** Make an independent, editable local draft. Never publish rows pointing at missing media. */
export async function copyToDraft(revision: Manifest): Promise<string> {
  assertEditable();
  if (!revision.beats.length) throw new Error('Add a beat before making a draft.');
  if (revision.beats.some((b) => b.conflicts.length))
    throw new Error('Resolve conflicting cuts before making a draft.');
  referencedAssets(revision);
  const { project, sources } = forEditor(revision);
  const plan = planCopy(project, uuidv4);
  const [id] = plan.draftIds;
  reserve(id);
  try {
    for (const [next, old] of plan.files) {
      const asset = sources.get(old)!;
      const source = new File(originalUri(revision.id, asset));
      const dest = new File(absolutize(next));
      dest.parentDirectory.create({ intermediates: true, idempotent: true });
      await source.copy(dest);
      await verifyOriginal(revision.id, asset, dest.uri);
    }
    commitCopy(expoDb, plan);
    return id;
  } catch (error) {
    deleteDraftDir(id);
    throw error;
  }
}
