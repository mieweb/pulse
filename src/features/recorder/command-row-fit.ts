/**
 * How the recorder's bottom row (Close, Edit, Tools, Export) lays out at the current width and
 * text size:
 * - `zones`: three zones (Close + Edit | Tools | Export), which centres Tools under Record. The side
 *   zones share the space left by Tools equally, so each must hold the wider side's commands.
 * - `group`: when the zones don't fit (narrow screens, large text), one centred group.
 * - `narrow`: when that group doesn't fit on one line either (a 320 dp screen at the largest text
 *   size), the same group with less padding inside each button, so it stays one line instead of
 *   dropping Export to a second one. The group still wraps if even that doesn't fit, which keeps
 *   every target on screen.
 *
 * Widths come from the buttons' fixed geometry plus their labels' widths at 15 pt semibold, scaled
 * by the text size up to the labels' `maxFontSizeMultiplier` (1.3). The label widths are measured
 * ones rounded up, so a borderline row takes the next layout rather than clipping.
 */
export type CommandRowLayout = 'zones' | 'group' | 'narrow';

/** The labels' `maxFontSizeMultiplier`: larger text sizes draw them no bigger. */
export const COMMAND_TEXT_SCALE_CAP = 1.3;

/** RecorderCommandButton's side padding. */
export const COMMAND_PADDING = 12;
/** Its side padding in the `narrow` layout; ExportButton's `narrow` padding is 8 too. */
export const NARROW_COMMAND_PADDING = 8;
/** ExportButton's side padding. */
const EXPORT_PADDING = 14;

// Label widths at 15 pt semibold and text size 1, measured on device (Edit 76, Tools 86 and Export
// 75.3 pt wide in all on iOS; Tools 85.8 dp on Android) and rounded up.
const LABEL = { edit: 28, tools: 38, export: 48 };
const CLOSE = 44;
/** RecorderCommandButton's content: a 20 pt icon and a 4 pt gap before the label. */
const COMMAND_CONTENT = 20 + 4;
/** Export's slot in the group: reserved so the row doesn't shift when the first take adds Export. */
export const EXPORT_SLOT = 80;
/** The row's gap between commands (Spacing.one) and its side padding (Spacing.two). */
const GAP = 4;
const PADDING = 8;

/** The layout for a row `rowWidth` wide (the row's own width, padding included). */
export function commandRowLayout(rowWidth: number, fontScale: number): CommandRowLayout {
  const scale = Math.min(fontScale, COMMAND_TEXT_SCALE_CAP);
  const widths = (commandPadding: number, exportPadding: number) => ({
    edit: 2 * commandPadding + COMMAND_CONTENT + LABEL.edit * scale,
    tools: 2 * commandPadding + COMMAND_CONTENT + LABEL.tools * scale,
    exportButton: 2 * exportPadding + LABEL.export * scale,
  });
  const regular = widths(COMMAND_PADDING, EXPORT_PADDING);
  // Edit keeps its place before the first take, so the start side always holds Close and Edit.
  const side = Math.max(CLOSE + GAP + regular.edit, regular.exportButton);
  if (2 * side + regular.tools + 2 * GAP + 2 * PADDING <= rowWidth) return 'zones';

  const groupWidth = ({ edit, tools, exportButton }: typeof regular) =>
    CLOSE + edit + tools + Math.max(exportButton, EXPORT_SLOT) + 3 * GAP + 2 * PADDING;
  if (groupWidth(regular) <= rowWidth) return 'group';
  return 'narrow';
}
