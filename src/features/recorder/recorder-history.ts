import type { Present, SnapshotDiff } from '@/core/types/editor-history';
import { captionYQuery } from '@/db/captions';
import {
  reorderSegments,
  resetEdit,
  segmentsForDraft,
  setDraftCaptionEdits,
  setDraftCaptionY,
  setEditState,
} from '@/db/drafts';
import {
  hasPendingDraftWrites,
  trackAtomicDraftWrite,
  trackDraftWrite,
} from '@/features/editor/draft-writes';
import type { EditorHistoryStore } from '@/features/editor/editor-history-store';
import { canonicalEdit, effMs } from '@/utils/segment-window';

/** Camera controls read the committed timeline at the tap, including writes whose live query
 * hasn't redrawn yet. The editor builds the same snapshot from its optimistic controls. */
export async function runRecorderHistory(
  draftId: string,
  store: EditorHistoryStore,
  action: 'undo' | 'redo' | readonly string[],
  failed: (error: unknown) => void,
): Promise<boolean> {
  const state = store.getState();
  if (state.busy || state.batchOpen || hasPendingDraftWrites(draftId)) return false;
  try {
    const draft = captionYQuery(draftId).get();
    if (!draft) return false;
    const rows = segmentsForDraft(draftId).all();
    const visible = rows.filter((row) => effMs(row) > 0);
    const present: Present = {
      clips: visible.map((row) => ({
        id: row.id,
        editKey: row.editedFilename ? null : canonicalEdit(row.editState),
      })),
      captions: new Map(visible.map((row) => [row.id, row.captionEdit])),
      captionY: draft.captionY,
    };
    // The recorder has no optimistic edit controls. A repeat tap waits until each write that
    // was issued here has landed before it reads the reciprocal snapshot.
    const save = (write: Promise<void>) => void trackDraftWrite(draftId, write).catch(failed);
    if (typeof action !== 'string') {
      // A drag can end without moving. A clip could also land while it was being dragged.
      // Compare and write only the slots the surviving dragged ids occupy.
      const here = new Set(rows.map((row) => row.id));
      const proposed = [...new Set(action)].filter((id) => here.has(id));
      const wanted = new Set(proposed);
      const current = rows.filter((row) => wanted.has(row.id));
      if (current.every((row, index) => row.id === proposed[index])) return true;
      await trackAtomicDraftWrite(draftId, async () => {
        await reorderSegments(proposed);
        store.record(present, null);
      });
      return true;
    }
    const apply = (diff: SnapshotDiff) => {
      for (const [id, edit] of diff.edits) {
        save(edit === null ? resetEdit(id) : setEditState(id, edit));
      }
      if (diff.captions.size) save(setDraftCaptionEdits(draftId, diff.captions));
      if (diff.captionY !== undefined) save(setDraftCaptionY(draftId, diff.captionY));
      if (diff.order) save(reorderSegments(diff.order));
    };
    store[action](present, apply);
    return true;
  } catch (error) {
    failed(error);
    return false;
  }
}
