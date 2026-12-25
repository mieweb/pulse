import type { Segment, VoiceoverTake } from '@/db/schema';
import { canonicalEdit } from '@/utils/segment-window';

import { diffSnapshot, restoreOrder, type Present, type Step } from './editor-history';

type Rows = {
  captionY: number | null;
  clips: Segment[];
  takes: Pick<VoiceoverTake, 'id' | 'filename' | 'captionEdit' | 'pictureAnchor'>[];
};

const editKey = (row: Segment) => (row.editedFilename ? null : canonicalEdit(row.editState));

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
  const order = [...live.keys()];
  const reordered =
    [...old.keys()].filter((id) => live.has(id)).join() !==
    order.filter((id) => old.has(id)).join();
  const changed = new Set<string>();
  const edits = new Map<string, string | null>();
  const captions = new Map<string, string | null>();
  for (const id of new Set([...old.keys(), ...live.keys()])) {
    const a = old.get(id);
    const b = live.get(id);
    if (!a || !b) {
      changed.add(id);
      continue;
    }
    const source =
      a.originalFilename !== b.originalFilename ||
      a.editedFilename !== b.editedFilename ||
      a.durationMs !== b.durationMs ||
      a.stillImage !== b.stillImage ||
      a.stabilizationSource !== b.stabilizationSource;
    if (source || editKey(a) !== editKey(b) || a.holdEndMs !== b.holdEndMs)
      edits.set(id, editKey(b));
    if (source || a.captionEdit !== b.captionEdit) captions.set(id, b.captionEdit);
    if (JSON.stringify({ ...a, thumbnail: null }) !== JSON.stringify({ ...b, thumbnail: null }))
      changed.add(id);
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
          order: reordered ? restoreOrder(ids, order) : ids,
          edits: Object.fromEntries(
            ids.map((id) => [id, edits.has(id) ? edits.get(id)! : snapshot.edits[id]]),
          ),
          captions: Object.fromEntries(
            ids.map((id) => [id, captions.has(id) ? captions.get(id)! : snapshot.captions[id]]),
          ),
          captionY: before.captionY === after.captionY ? snapshot.captionY : after.captionY,
          fixedStillEnds: snapshot.fixedStillEnds?.filter(
            (id) => ids.includes(id) && !edits.has(id),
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
        if (changed.size || JSON.stringify(before.takes) !== JSON.stringify(after.takes)) break;
        kept.push(step);
      } else if (!step.ids.some((id) => changed.has(id))) {
        kept.push(step);
      }
    }
    return kept.reverse();
  };
}
