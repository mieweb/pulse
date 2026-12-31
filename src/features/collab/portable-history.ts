import * as z from 'zod/v4-mini';

import { beatRestorations, deletedBeat, findRestorableDeletion } from '@/core/deleted-beat';
import type { Snapshot, Step } from '@/core/types/editor-history';
import {
  assertHistoryOwnership,
  HISTORY_MAX_JSON_BYTES,
  HISTORY_MAX_STEPS,
  parsePersistedHistory,
  remapPersistedHistory,
  requiredHistoryMediaPaths,
  takenFrom,
  type HistoryOwners,
  type PersistedHistory,
} from '@/db/persisted-history';
import { beatDisplayName } from '@/utils/beat-name';
import { bakedAudioEdit, canonicalEdit, clipRender, parseEdit } from '@/utils/segment-window';
import {
  anchor,
  includeBeatAssets,
  spot,
  stabilization,
  validAssetId,
  words,
} from './editor-metadata';
import { validateSharedHistory, type SharedActivity } from './shared-activity';

type Stacks = Pick<PersistedHistory, 'past' | 'future'> & { current?: Snapshot };
export type PortableHistory = Stacks & { assets: string[]; earlier?: SharedActivity[] };
type Ids = { clip(id: string): string; take(id: string): string };
const identity = (id: string) => id;
const shared = 'shared';
const invalid = () => new Error('This Pulse has damaged or unsupported edit history.');
const caption = z.strictObject({ file: z.string(), words });

const lineage = /^(?:original:)?[\w-]{1,128}$/;
const mediaName = /^[\w.-]+\.[a-z0-9]{1,10}$/i;
// A narration caption can outlive its recording. Never ask for audio from a text-only
// receipt. The wire marker is an empty string, valid only in a narration caption.
const missingTake = 'drafts/shared/voiceovers/unavailable';

/** Pick only fields needed to compare the first Undo/Redo with the cut at enrollment.
 * In particular the checkpoint's original and edited filenames never go on the wire. */
function currentSnapshot(history: PersistedHistory): Snapshot | undefined {
  if (![...history.past, ...history.future].some((step) => step.kind === 'state')) return;
  const [captionY, clips] = JSON.parse(history.checkpoint) as [
    number | null,
    {
      id: string;
      editedFilename: string | null;
      editState: string | null;
      captionEdit: string | null;
    }[],
  ];
  return {
    captionY,
    order: clips.map((row) => row.id),
    edits: Object.fromEntries(
      clips.map((row) => [row.id, row.editedFilename ? null : canonicalEdit(row.editState)]),
    ),
    captions: Object.fromEntries(clips.map((row) => [row.id, row.captionEdit])),
  };
}

function withCurrent(history: Stacks): Step[] {
  const all = [...history.past, ...history.future];
  if (history.current) all.push({ kind: 'state', snapshot: history.current });
  return all;
}

function readCaption(value: string, file: (path: string) => string) {
  const data = caption.parse(JSON.parse(value));
  return JSON.stringify({ file: file(data.file), words: data.words });
}

/** Translate every source, including files nested inside caption JSON. Operates only on a
 * freshly parsed copy. The local parser checks the complete shape and cross-row identities. */
function translateFiles(history: Stacks, file: (path: string, narration?: boolean) => string) {
  for (const step of withCurrent(history)) {
    if (step.kind === 'state') {
      for (const [id, raw] of Object.entries(step.snapshot.captions)) {
        if (raw !== null) step.snapshot.captions[id] = readCaption(raw, file);
      }
    } else if (step.kind === 'narrationCaption') {
      for (const key of ['before', 'after'] as const) {
        const raw = step[key];
        if (raw !== null) step[key] = readCaption(raw, (path) => file(path, true));
      }
    }
    for (const taken of takenFrom(step)) {
      for (const row of [...taken.rows, ...(taken.replaced ?? [])]) {
        row.originalFilename = file(row.originalFilename);
        if (row.editedFilename !== null) row.editedFilename = file(row.editedFilename);
        if (row.stillImage != null) row.stillImage = file(row.stillImage);
        if (row.stabilizationSource != null)
          row.stabilizationSource = file(row.stabilizationSource);
        if (row.captionEdit !== null) row.captionEdit = readCaption(row.captionEdit, file);
      }
      for (const transcript of taken.transcripts) transcript.file = file(transcript.file);
    }
  }
}

function checkedAnchor(raw: string) {
  const data = anchor.parse(JSON.parse(raw));
  const clocks = [
    ...data.beats,
    ...(data.measured ?? []),
    ...(data.videoEnd ? [data.videoEnd] : []),
  ];
  if (clocks.some((clock) => !lineage.test(clock.lineage))) throw invalid();
}

/** The persisted parser intentionally accepts legacy opaque strings. Only the explicit
 * rendering fields can be published. Incoming archives must already be in this form. */
function checkNested(history: Stacks, incoming: boolean) {
  const receiptIds = new Set<string>();
  function edit(value: string | null) {
    const clean = canonicalEdit(value);
    if ((value !== null && !clean) || (incoming && clean !== value)) throw invalid();
    return clean;
  }
  function checkSpot(value: unknown) {
    const mark = spot.parse(value);
    if (mark.sourceLineage !== undefined && !lineage.test(mark.sourceLineage)) throw invalid();
  }
  for (const step of withCurrent(history)) {
    if (step.kind === 'state') {
      for (const [id, value] of Object.entries(step.snapshot.edits))
        step.snapshot.edits[id] = edit(value);
    } else if (step.kind === 'callout') {
      if (step.before) checkSpot(step.before);
      if (step.after) checkSpot(step.after);
    } else if (step.kind === 'added') {
      if (incoming && step.batchKey !== undefined) throw invalid();
      for (const split of step.splits ?? []) {
        if (receiptIds.has(split.rightId)) throw invalid();
        receiptIds.add(split.rightId);
      }
      const legacy = step.legacyAnchors;
      if (legacy) {
        checkedAnchor(legacy.after);
        for (const raw of Object.values(legacy.before)) if (raw !== null) checkedAnchor(raw);
        for (const cuts of Object.values(legacy.holds ?? {}))
          if (cuts.some((cut) => !lineage.test(cut.lineage))) throw invalid();
      }
    }
    for (const taken of takenFrom(step)) {
      for (const row of [...taken.rows, ...(taken.replaced ?? [])]) {
        if (incoming && row.thumbnail !== null) throw invalid();
        row.thumbnail = null;
        if (row.editedFilename) {
          const mute = bakedAudioEdit({ ...row, editState: null }, clipRender(row).muted);
          if (incoming && row.editState !== mute) throw invalid();
          row.editState = mute;
        } else {
          row.editState = edit(row.editState);
          const parsed = parseEdit(row.editState);
          if (parsed && (parsed.baseWindow?.endMs ?? parsed.endMs) > row.durationMs)
            throw invalid();
        }
        const render = clipRender(row);
        if (render.outMs <= render.inMs) throw invalid();
        if (row.captionEdit !== null && JSON.parse(row.captionEdit).file !== render.file)
          throw invalid();
        if (row.callouts != null) JSON.parse(row.callouts).forEach(checkSpot);
        if (row.stabilization != null) {
          const recipe = stabilization.parse(JSON.parse(row.stabilization));
          if (incoming && (recipe.originBeatId !== undefined || recipe.originDraftId !== undefined))
            throw invalid();
          delete recipe.originBeatId;
          delete recipe.originDraftId;
          for (const key of [
            recipe.algorithm.name,
            recipe.trackingDetails?.algorithm.name,
            recipe.coordinateSpace,
          ])
            if (key !== undefined && !/^[\w .-]+$/.test(key)) throw invalid();
          row.stabilization = JSON.stringify(recipe);
        }
      }
      for (const transcript of taken.transcripts) {
        if (!/^[\w .-]+$/.test(transcript.model)) throw invalid();
        if (transcript.words !== null) words.parse(JSON.parse(transcript.words));
      }
    }
  }
}

/** Validate the exact owner snapshot before the caller stages a single dormant file. */
export function portableHistorySource(
  raw: string | null | undefined,
  draftId: string,
  checkpoint: string,
  owners: HistoryOwners,
) {
  try {
    const saved = parsePersistedHistory(raw, draftId);
    if (!saved || (!saved.past.length && !saved.future.length)) return;
    if (saved.checkpoint !== checkpoint) throw invalid();
    const history = { ...saved, current: currentSnapshot(saved) };
    assertHistoryOwnership(history, draftId, owners);
    translateFiles(history, (path, narration) => {
      const prefix = 'drafts/' + draftId + (narration ? '/voiceovers/' : '/segments/');
      if (!path.startsWith(prefix) || !mediaName.test(path.slice(prefix.length))) throw invalid();
      return path;
    });
    checkNested(history, false);
    const paths = requiredHistoryMediaPaths({ ...history, past: withCurrent(history), future: [] });
    // Deleted takes retain their caption text only. Existing takes already travel as live media.
    for (const step of [...history.past, ...history.future]) {
      if (step.kind !== 'narrationCaption') continue;
      const take = owners.takes.get(step.takeId);
      if (take) {
        paths.add(take.filename);
        continue;
      }
      for (const key of ['before', 'after'] as const) {
        const raw = step[key];
        if (raw !== null) step[key] = readCaption(raw, () => missingTake);
      }
    }
    return { history, paths };
  } catch {
    throw invalid();
  }
}

/** Share the two stacks and their sanitized comparison state. Never send the raw checkpoint. */
export function encodePortableHistory(
  history: PersistedHistory & Stacks,
  assets: ReadonlyMap<string, string>,
  ids?: Ids,
  earlier?: SharedActivity[],
): string {
  const remap: Parameters<typeof remapPersistedHistory>[1] = {
    draftId: shared,
    checkpoint: '',
    mapId: ids?.clip ?? identity,
    mapTakeId: ids?.take ?? identity,
    mapPath(path) {
      if (path === missingTake) return '';
      const id = assets.get(path);
      if (!id || !validAssetId(id)) throw invalid();
      return id;
    },
  };
  const { past, future } = remapPersistedHistory(history, remap);
  const baseline =
    history.current &&
    remapPersistedHistory(
      { ...history, past: [{ kind: 'state', snapshot: history.current }], future: [] },
      remap,
    ).past[0];
  const current = baseline?.kind === 'state' ? baseline.snapshot : undefined;
  const raw = JSON.stringify({ version: 1, past, future, current, earlier });
  // Exercise the same gate as a recipient before publishing the archive.
  decodePortableHistory(raw);
  return raw;
}

/** The local parser requires draft-relative paths. Substitute compact, inert names in memory
 * and keep a bijection with validated asset IDs. No peer string is ever resolved on disk. */
function parseArchive(raw: string) {
  if (typeof raw !== 'string' || raw.length > 5 * HISTORY_MAX_JSON_BYTES) throw invalid();
  const wire = JSON.parse(raw);
  if (
    wire?.version !== 1 ||
    Object.keys(wire).some(
      (key) => !['version', 'past', 'future', 'current', 'earlier'].includes(key),
    ) ||
    (wire.current !== undefined && !wire.current) ||
    !Array.isArray(wire.past) ||
    !Array.isArray(wire.future) ||
    wire.past.length + wire.future.length > HISTORY_MAX_STEPS
  )
    throw invalid();
  const paths = new Map<string, string>();
  const assets = new Map<string, string>();
  translateFiles(wire, (id, narration) => {
    if (narration && id === '') return missingTake;
    if (!validAssetId(id)) throw invalid();
    const existing = paths.get(id);
    if (existing) return existing;
    const path = 'drafts/s/segments/' + paths.size + id.slice(64);
    paths.set(id, path);
    assets.set(path, id);
    return path;
  });
  const { current, earlier, ...stacks } = wire;
  validateSharedHistory({ activity: earlier });
  const checked = parsePersistedHistory(JSON.stringify({ ...stacks, checkpoint: '' }), shared);
  if (!checked) throw invalid();
  if (current)
    parsePersistedHistory(
      JSON.stringify({
        version: 1,
        checkpoint: '',
        past: [{ kind: 'state', snapshot: current }],
        future: [],
      }),
      shared,
    );
  const history = { ...checked, current: current as Snapshot | undefined };
  checkNested(history, true);
  return { history, assets, earlier: earlier as SharedActivity[] | undefined };
}

export function decodePortableHistory(raw: string): PortableHistory {
  try {
    const { history, assets, earlier } = parseArchive(raw);
    const inventory = new Set(assets.values());
    for (const entry of earlier ?? []) {
      if (!entry.deleted) throw invalid();
      includeBeatAssets(inventory, entry.deleted);
    }
    translateFiles(history, (path) => (path === missingTake ? '' : assets.get(path)!));
    return {
      past: history.past,
      future: history.future,
      current: history.current,
      assets: [...inventory],
      earlier,
    };
  } catch {
    throw invalid();
  }
}

/** Restore through the same checked, draft-relative aliases used when reading the wire
 * format. In particular, remapPersistedHistory validates filenames inside caption JSON. */
export function restorePortableHistory(
  saved: PortableHistory,
  target: Parameters<typeof remapPersistedHistory>[1],
) {
  const { past, future, current } = saved;
  const { history, assets } = parseArchive(JSON.stringify({ version: 1, past, future, current }));
  return remapPersistedHistory(history, {
    ...target,
    mapPath: (path) => {
      const asset = assets.get(path);
      if (!asset) throw invalid();
      return target.mapPath(asset);
    },
  });
}

export function portableDeletion(history: Pick<Stacks, 'past'>, receiptId: string) {
  return findRestorableDeletion(history.past, receiptId);
}

export type PortableHistoryEntry = {
  id: string;
  title: string;
  detail?: string;
  beatId?: string;
  receiptId?: string;
};

function stateChange(snapshot: Snapshot, next?: Snapshot) {
  if (next) {
    if (snapshot.captionY !== next.captionY) return { title: 'Move captions' };
    for (const beatId of snapshot.order) {
      if (!(beatId in next.edits)) continue;
      if (snapshot.captions[beatId] !== next.captions[beatId])
        return { title: 'Edit captions', beatId };
      if (snapshot.edits[beatId] !== next.edits[beatId]) {
        const a = parseEdit(snapshot.edits[beatId]);
        const b = parseEdit(next.edits[beatId]);
        const operations = [
          [(a?.speed ?? 1) !== (b?.speed ?? 1), 'Change speed'],
          [!!a?.muted !== !!b?.muted, 'Change beat audio'],
          [!!a?.flipped !== !!b?.flipped, 'Flip beat'],
          [(a?.rotation ?? 0) !== (b?.rotation ?? 0), 'Rotate beat'],
          [JSON.stringify(a?.crop ?? null) !== JSON.stringify(b?.crop ?? null), 'Crop beat'],
          [(a?.startMs ?? 0) !== (b?.startMs ?? 0) || (a && b && a.endMs !== b.endMs), 'Trim beat'],
        ] as const;
        const changed = operations.filter(([diff]) => diff);
        return { title: changed.length === 1 ? changed[0][1] : 'Edit beat settings', beatId };
      }
    }
    if (
      snapshot.order.filter((id) => id in next.edits).join() !==
      next.order.filter((id) => id in snapshot.edits).join()
    )
      return { title: 'Reorder beats' };
  }
  return { title: 'Edit timeline' };
}

/** Immutable activity rows. Only an unsuperseded standalone removal in the applied stack
 * can offer an explicit restore, even if the same beat was deleted and restored repeatedly. */
export function portableHistoryEntries(
  history: Stacks,
  liveBeatNames: ReadonlyMap<string, string>,
): PortableHistoryEntry[] {
  const rows: PortableHistoryEntry[] = [];
  const names = new Map(liveBeatNames);
  const { deleted } = beatRestorations(history.past);
  const { restores } = beatRestorations(history.past.concat(history.future.slice().reverse()));
  for (const step of [...history.past, ...history.future]) {
    for (const taken of takenFrom(step))
      for (const row of [...taken.rows, ...(taken.replaced ?? [])])
        if (!liveBeatNames.has(row.id))
          names.set(row.id, beatDisplayName(row.label || String(row.order + 1), row.title));
  }
  for (const direction of ['past', 'future'] as const) {
    const stack = history[direction];
    let comparison = history.current;
    for (let i = stack.length - 1; i >= 0; i--) {
      const step = stack[i];
      const id = direction + '-' + i;
      let row: PortableHistoryEntry;
      if (step.kind === 'state') {
        row = { id, ...stateChange(step.snapshot, comparison) };
        comparison = step.snapshot;
      } else if (step.kind === 'narrationCaption') row = { id, title: 'Edit narration captions' };
      else if (step.kind === 'titleCard')
        row = { id, title: step.after ? 'Set title card' : 'Clear title card' };
      else if (step.kind === 'callout')
        row = {
          id,
          title: !step.before
            ? 'Add spotlight'
            : !step.after
              ? 'Remove spotlight'
              : 'Edit spotlight',
          beatId: step.clipId,
        };
      else {
        const receipt = deletedBeat(step);
        const split = step.splits?.[0];
        if (receipt) {
          const beatId = receipt.before.rows[0].id;
          row = { id, title: 'Delete beat', beatId };
          if (direction === 'past' && deleted.get(beatId) === receipt && !liveBeatNames.has(beatId))
            row.receiptId = receipt.rightId;
        } else if (split) {
          row = {
            id,
            title: split.hook
              ? 'Choose hook'
              : split.appliedIds
                ? 'Cut video ranges'
                : split.firstInsertedId
                  ? 'Split and insert beats'
                  : 'Split beat',
            beatId: split.before.rows[0].id,
          };
        } else if (step.ids.length === 1) {
          row = {
            id,
            title: restores.has(step) ? 'Restore beat' : 'Add beat',
            beatId: step.ids[0],
          };
        } else row = { id, title: 'Add ' + step.ids.length + ' beats' };
      }
      if (row.beatId) row.detail = names.get(row.beatId);
      if (direction === 'future') row.title = 'Redo · ' + row.title;
      rows.push(row);
    }
  }
  return rows;
}
