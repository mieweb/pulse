/**
 * Whether the recorder's bottom row fits as three zones (Close + Edit | Tools | Export), which
 * centres Tools under Record. The side zones share the space left by Tools equally, so each must
 * hold the wider side's commands; when they can't (narrow screens, large text), the screen falls
 * back to one centred group that wraps, which keeps every target on screen.
 *
 * Widths come from the buttons' fixed geometry plus their labels' widths at 15 pt semibold, scaled
 * by the text size up to the labels' `maxFontSizeMultiplier` (1.3). The label widths are measured
 * ones rounded up, so a borderline row takes the fallback rather than clipping.
 */

/** The labels' `maxFontSizeMultiplier`: larger text sizes draw them no bigger. */
export const COMMAND_TEXT_SCALE_CAP = 1.3;

// Label widths at 15 pt semibold and text size 1, measured on device (Edit 76, Tools 86 and Export
// 75.3 pt wide in all on iOS; Tools 85.8 dp on Android) and rounded up.
const LABEL = { edit: 28, tools: 38, export: 48 };
const CLOSE = 44;
/** RecorderCommandButton: 12 pt padding each side, a 20 pt icon and a 4 pt gap before the label. */
const COMMAND_CHROME = 12 * 2 + 20 + 4;
/** ExportButton: 14 pt padding each side. */
const EXPORT_CHROME = 14 * 2;
/** The row's gap between commands (Spacing.one) and its side padding (Spacing.two). */
const GAP = 4;
const PADDING = 8;

/** True when the three-zone row fits in `rowWidth` (the row's own width, padding included). */
export function commandZonesFit(rowWidth: number, fontScale: number): boolean {
  const scale = Math.min(fontScale, COMMAND_TEXT_SCALE_CAP);
  const edit = COMMAND_CHROME + LABEL.edit * scale;
  const tools = COMMAND_CHROME + LABEL.tools * scale;
  const exportButton = EXPORT_CHROME + LABEL.export * scale;
  // Edit keeps its place before the first take, so the start side always holds Close and Edit.
  const start = CLOSE + GAP + edit;
  const side = Math.max(start, exportButton);
  return 2 * side + tools + 2 * GAP + 2 * PADDING <= rowWidth;
}
