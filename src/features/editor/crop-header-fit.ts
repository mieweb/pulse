import { MaxTextScale } from '@/constants/theme';

/** The header's side padding and the gaps around the title, pt. */
const HEADER_CHROME = 48;
/**
 * The header's text per unit of text scale, pt: "Crop" (17 pt semibold, about 40) and two sides
 * each holding "Cancel" (17 pt, about 53) with a fifth to spare, for text drawn wider than it was
 * measured (Android's Bold text, #375) and for longer words in other fonts.
 */
const ROW_TEXT = 40 + 2 * 53 * 1.2;
/** Less room than this per unit of text scale and the title goes under Cancel and Done. */
const ROW_MIN = 175;

/**
 * Whether the Crop screen's title goes on its own line under Cancel and Done: true where the
 * three, at this text size (no larger than the app's text ceiling), wouldn't fit on one line of
 * this width with room to spare.
 */
export function cropHeaderStacked(width: number, fontScale: number): boolean {
  const scale = Math.min(Math.max(fontScale, 1), MaxTextScale);
  return (width - HEADER_CHROME) / scale < Math.max(ROW_MIN, ROW_TEXT);
}
