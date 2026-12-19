import { Platform } from 'react-native';

import { Spacing } from '@/constants/theme';
import type { StripGeometry } from './insert-point';

// The in-app camera uses a compact strip. Neither the editor nor the locked camera uses this layout.
export const RECORD_BUTTON_SIZE = 66;
export const RECORD_BAR_GAP = Spacing.two;
export const BADGE_SIZE = 15;
export const PREVIEW_WIDTH = 54;
export const CURSOR_TAG_WIDTH = 10;

const gap = 6;
/** The grid and its gestures use the same full-height targets. Only the images are inset. */
export const STRIP: StripGeometry = {
  // Leave room for the cursor's end caps before the first and after the last beat.
  pad: CURSOR_TAG_WIDTH / 2 + gap / 2,
  gap,
  tileWidth: 48,
  tileTop: 0,
  tileHeight: Platform.OS === 'android' ? 48 : 44,
};
