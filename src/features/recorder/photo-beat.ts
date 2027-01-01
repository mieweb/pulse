import type { PhotoVoiceTake } from './join-photo-voice';
import type { PhotoMark } from './photo-markup-model';

type Edit =
  { kind: 'voice'; take: PhotoVoiceTake; replace: boolean } | { kind: 'mark'; mark: PhotoMark };

/** One exposure owns its history. A retry is a single reversible replacement, even
 * when there are drawings between the original thought and its replacement. */
export type PhotoHistory = { edits: readonly Edit[]; cursor: number };
export const emptyPhotoHistory: PhotoHistory = { edits: [], cursor: 0 };

export function addPhotoEdit(history: PhotoHistory, edit: Edit): PhotoHistory {
  return { edits: [...history.edits.slice(0, history.cursor), edit], cursor: history.cursor + 1 };
}

export function photoContents({ edits, cursor }: PhotoHistory) {
  const thoughts: PhotoVoiceTake[] = [];
  const marks: PhotoMark[] = [];
  for (const edit of edits.slice(0, cursor)) {
    if (edit.kind === 'mark') marks.push(edit.mark);
    else {
      if (edit.replace) thoughts.pop();
      thoughts.push(edit.take);
    }
  }
  return { thoughts, marks };
}
