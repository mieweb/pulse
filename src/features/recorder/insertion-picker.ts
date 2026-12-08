import { anchorAtSlot, anchorSlot, isEnd, sameAnchor, type ClipAnchor } from '@/core/clip-anchor';
import type { Segment } from '@/db/schema';
import { beatDisplayName } from '@/utils/beat-name';
import { renderKey } from '@/utils/segment-window';

export type InsertionPickerConfiguration = {
  titles: string[];
  selectedIndex: number;
  revision: string;
  selectionId?: number;
};

export type InsertionSelection = { index: number; revision: string; selectionId: number };

/** The system picker and the strip use the same order, including a drop awaiting its DB write. */
export function insertionPicker(
  ids: readonly string[],
  segments: readonly Segment[],
  cursor: ClipAnchor,
  editorCursor?: ClipAnchor,
) {
  if (ids.length === 0) return null;
  const byId = new Map(segments.map((s) => [s.id, s]));
  const titles = ids.map((id, index) => {
    if (index === 0) return 'Start';
    const beat = byId.get(id);
    return `Before ${beatDisplayName(beat?.label || String(index + 1), beat?.title)}`;
  });
  titles.push('End');

  // A playhead inside a clip is between two wheel stops. Keep its own stop until the right
  // half exists, so merely opening the picker (or moving back to it) preserves the exact cut.
  const candidate = !isEnd(cursor) && cursor.split ? cursor : editorCursor;
  const exact =
    candidate && !isEnd(candidate) && candidate.split && !ids.includes(candidate.split.rightId)
      ? candidate
      : null;
  const source = exact ? ids.indexOf(exact.before) : -1;
  const original = exact && byId.get(exact.before);
  const matchesSource = original && renderKey(original) === exact.split?.sourceKey;
  const exactIndex = source >= 0 && matchesSource ? source + 1 : -1;
  if (exactIndex >= 0) titles.splice(exactIndex, 0, 'Editor position');
  // An edit that removed the source leaves its pending split invalid until explicitly replaced.
  // Hide the wheel instead of advertising that this take will be added at the end.
  if (exact && exactIndex < 0 && sameAnchor(exact, cursor)) return null;

  const indexFor = (anchor: ClipAnchor) => {
    if (exactIndex >= 0 && exact && sameAnchor(anchor, exact)) return exactIndex;
    const slot = anchorSlot(anchor, ids);
    return exactIndex >= 0 && slot >= exactIndex ? slot + 1 : slot;
  };
  const revision = JSON.stringify([ids, exactIndex >= 0 ? exact?.split?.rightId : null]);
  const config: InsertionPickerConfiguration = {
    titles,
    selectedIndex: indexFor(cursor),
    revision,
  };
  return {
    config,
    /** Ignore a stale wheel and echoes of the current position, including exact editor cuts. */
    selection({ index, revision: fromWheel }: InsertionSelection, current: ClipAnchor) {
      if (
        fromWheel !== revision ||
        !Number.isInteger(index) ||
        index < 0 ||
        index >= titles.length ||
        index === indexFor(current)
      )
        return null;
      if (index === exactIndex) return exact;
      return anchorAtSlot(exactIndex >= 0 && index > exactIndex ? index - 1 : index, ids);
    },
  };
}
