import type { Segment, VoiceoverTake } from '@/db/schema';
import { canonicalEdit, parseEdit, segmentDefaults, type ParsedEdit } from '@/utils/segment-window';

import { diffSnapshot, restoreOrder, type Present, type Step } from './editor-history';

type Rows = {
  captionY: number | null;
  clips: Segment[];
  takes: Pick<VoiceoverTake, 'id' | 'filename' | 'captionEdit' | 'pictureAnchor'>[];
};

const editKey = (row: Segment) => (row.editedFilename ? null : canonicalEdit(row.editState));

/** Compute the peer's patch once, then apply it to each local Undo and Redo snapshot. */
function projectEdit(a: Segment, b: Segment, sourceChanged: boolean) {
  const key = editKey(b);
  const defaults = segmentDefaults(b);
  const before = parseEdit(editKey(a)) ?? segmentDefaults(a);
  const after = parseEdit(key) ?? defaults;
  // A split window identifies a new source in the shared document. Old edits no longer apply.
  if (
    sourceChanged ||
    b.editedFilename ||
    JSON.stringify(before.baseWindow) !== JSON.stringify(after.baseWindow)
  )
    return { windowChanged: true, apply: () => key };

  const patch: Partial<ParsedEdit> = {};
  // Trims are one interval. A hold also belongs to a particular out-point.
  const windowChanged =
    before.startMs !== after.startMs || before.endMs !== after.endMs || a.holdEndMs !== b.holdEndMs;
  if (windowChanged) {
    patch.startMs = after.startMs;
    patch.endMs = after.endMs;
  }
  if (before.speed !== after.speed) patch.speed = after.speed;
  if (before.muted !== after.muted) patch.muted = after.muted;
  // Crops use the rotated and flipped frame. Never replay a saved crop on another orientation.
  const rotated = before.rotation !== after.rotation;
  const flipped = before.flipped !== after.flipped;
  const cropped = JSON.stringify(before.crop) !== JSON.stringify(after.crop);
  if (rotated || flipped || cropped) {
    patch.crop = after.crop;
    if (rotated || after.crop) patch.rotation = after.rotation;
    if (flipped || after.crop) patch.flipped = after.flipped;
  }

  const defaultKey = canonicalEdit(JSON.stringify(defaults));
  return {
    windowChanged,
    apply(value: string | null) {
      const saved = parseEdit(value) ?? defaults;
      const merged = canonicalEdit(JSON.stringify({ ...saved, ...patch }));
      // Keep the live representation of an explicit default, so Reset cannot create a no-op step.
      return merged === defaultKey && !defaults.baseWindow && key !== defaultKey ? null : merged;
    },
  };
}

// Undo takes a simple addition out of the live rows, capturing its current title and
// position for Redo. A projection can also fill in a recording's implicit lineage.
function additionContent(row: Segment) {
  return JSON.stringify({
    ...row,
    thumbnail: null,
    title: null,
    order: 0,
    voiceoverLineage: row.voiceoverLineage ?? row.id,
    editState: editKey(row) ?? row.editState,
  });
}

function projectOrder(before: string[], after: string[]) {
  if (before.every((id, i) => id === after[i])) return (ids: string[]) => ids;
  const prior = new Map(before.map((id, i) => [id, i]));
  return (ids: string[]) => {
    // Start in the collaborator's order. Restore each snapshot inversion only if
    // the pair didn't cross remotely. Stop at a conflict rather than displacing a
    // third beat to force an overlapping local move back into place.
    const snapshot = new Map(ids.map((id, i) => [id, i]));
    const placed: string[] = [];
    for (const id of after) {
      const rank = snapshot.get(id);
      if (rank === undefined) continue;
      let at = placed.length;
      while (at > 0) {
        const left = placed[at - 1];
        if (snapshot.get(left)! < rank || prior.get(left)! > prior.get(id)!) break;
        placed[at] = left;
        at--;
      }
      placed[at] = id;
    }
    // Dormant beats on the Redo stack stay with their snapshot neighbours.
    return placed.length === ids.length ? placed : restoreOrder(ids, placed);
  };
}

/**
 * State steps are full snapshots. Mask a collaborator's changes in BOTH directions,
 * otherwise even undoing an unrelated local edit would restore old values. A compound
 * cut replaces whole rows, so a stale cut is a boundary for the rest of that stack.
 */
export function projectHistorySteps(before: Rows, after: Rows) {
  const old = new Map(before.clips.map((row) => [row.id, row]));
  const live = new Map(after.clips.map((row) => [row.id, row]));
  const priorTakes = new Map(before.takes.map((row) => [row.id, row]));
  const takes = new Map(after.takes.map((row) => [row.id, row]));
  const rebaseOrder = projectOrder(
    [...old.keys()].filter((id) => live.has(id)),
    [...live.keys()].filter((id) => old.has(id)),
  );
  const changedContent = new Set<string>();
  let renamedOrMoved = false;
  const edits = new Map<string, ReturnType<typeof projectEdit>>();
  const captions = new Map<string, string | null>();
  for (const id of new Set([...old.keys(), ...live.keys()])) {
    const a = old.get(id);
    const b = live.get(id);
    if (!a || !b) {
      changedContent.add(id);
      continue;
    }
    const source =
      a.originalFilename !== b.originalFilename ||
      a.editedFilename !== b.editedFilename ||
      a.durationMs !== b.durationMs ||
      a.stillImage !== b.stillImage ||
      a.stabilizationSource !== b.stabilizationSource;
    if (source || editKey(a) !== editKey(b) || a.holdEndMs !== b.holdEndMs)
      edits.set(id, projectEdit(a, b, source));
    if (source || a.captionEdit !== b.captionEdit) captions.set(id, b.captionEdit);
    if (a.title !== b.title || a.order !== b.order) renamedOrMoved = true;
    if (additionContent(a) !== additionContent(b)) changedContent.add(id);
  }
  const present: Present = {
    clips: after.clips.map((row) => ({ id: row.id, editKey: editKey(row) })),
    captions: new Map(after.clips.map((row) => [row.id, row.captionEdit])),
    captionY: after.captionY,
  };
  return (stack: Step[]) => {
    const kept: Step[] = [];
    for (let i = stack.length - 1; i >= 0; i--) {
      const step = stack[i];
      if (step.kind === 'state') {
        const snapshot = step.snapshot;
        // Forget removed IDs, and never apply a stale snapshot to an arriving ID.
        const ids = snapshot.order.filter((id) => old.has(id) === live.has(id));
        const next = {
          order: rebaseOrder(ids),
          edits: Object.fromEntries(
            ids.map((id) => {
              const edit = edits.get(id);
              return [id, edit ? edit.apply(snapshot.edits[id]) : snapshot.edits[id]];
            }),
          ),
          captions: Object.fromEntries(
            ids.map((id) => [id, captions.has(id) ? captions.get(id)! : snapshot.captions[id]]),
          ),
          captionY: before.captionY === after.captionY ? snapshot.captionY : after.captionY,
          fixedStillEnds: snapshot.fixedStillEnds?.filter(
            (id) => ids.includes(id) && !edits.get(id)?.windowChanged,
          ),
        };
        if (!kept.length) {
          const diff = diffSnapshot(next, present);
          if (
            !diff.edits.length &&
            !diff.captions.size &&
            diff.captionY === undefined &&
            !diff.order
          )
            continue;
        }
        kept.push({ kind: 'state', snapshot: next });
      } else if (step.kind === 'narrationCaption') {
        const a = priorTakes.get(step.takeId);
        const b = takes.get(step.takeId);
        if (a && b && a.filename === b.filename && a.captionEdit === b.captionEdit) kept.push(step);
      } else if (step.kind === 'callout') {
        const a = old.get(step.clipId);
        const b = live.get(step.clipId);
        if (a && b && a.callouts === b.callouts && !edits.has(step.clipId)) kept.push(step);
      } else if (step.splits?.length) {
        // A split receipt can replay an entire picture, its transcripts and narration anchors.
        if (
          renamedOrMoved ||
          changedContent.size ||
          JSON.stringify(before.takes) !== JSON.stringify(after.takes)
        )
          break;
        kept.push(step);
      } else if (!step.ids.some((id) => changedContent.has(id))) {
        kept.push(step);
      }
    }
    return kept.reverse();
  };
}
