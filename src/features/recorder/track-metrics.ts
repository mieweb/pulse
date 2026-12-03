import { Spacing } from '@/constants/theme';
import style from './recorder-style.json';

// The recorder's clip bar geometry, and the record button's size (the drag-to-trash target sits
// where the record button is).

export const THUMB_HEIGHT = style.thumbHeight;
export const THUMB_WIDTH = style.thumbWidth;
export const TRACK_GAP = Spacing.two;
/** Record-button diameter + its gap above the bar — shared so the drag-to-trash button can
 *  sit exactly where the record button is (clean swap as one fades out and the other in). */
export const RECORD_BUTTON_SIZE = style.shutterSize;
export const RECORD_BAR_GAP = Spacing.three;
/** Room above and below the thumbs inside the bar's viewport: the insert cursor's tags ride it. */
export const BAR_LANE = 12;
/** The insert cursor's grab tags (insert-cursor.tsx): width, height. */
export const CURSOR_TAG_WIDTH = 18;
export const CURSOR_TAG_HEIGHT = 12;
/** The clips' inset at each end of the strip, so the cursor's tags before the first clip and after
 *  the last (centred in this inset's outer gap) aren't clipped by the viewport. */
export const CURSOR_INSET = CURSOR_TAG_WIDTH / 2 + TRACK_GAP / 2;
/** Ordinal badge-pill diameter. Half of it rides above the thumb's top edge; POP_LANE (the
 *  vertical breathing room inside the scroll frame) must be at least BADGE_SIZE / 2. */
export const BADGE_SIZE = style.badgeSize;
/** Vertical breathing room added inside the scroll content (top + bottom) so the badge pill
 *  riding half above the thumb's top edge (9pt) isn't clipped by the ScrollView's bounds.
 *  Symmetric → thumbs stay vertically centered. */
export const POP_LANE = 10;
