/** A child's place in a horizontal row, as laid out (physical: from the row's left). */
export type Span = { x: number; width: number };

/**
 * Which children don't fit whole in the viewport at `offset` (logical: from the row's start), and
 * so are hidden: a tool cut at the edge beside More read "Rese" or "1.2". Spans are physical, as
 * laid out; in a right-to-left row they're mirrored to logical first. None while everything fits.
 */
export function partialChildren(
  spans: readonly (Span | undefined)[],
  offset: number,
  viewportWidth: number,
  contentWidth: number,
  rtl: boolean,
): boolean[] {
  const overflows = contentWidth > viewportWidth + 1;
  return spans.map((span) => {
    if (!overflows || !span) return false;
    const start = rtl ? contentWidth - span.x - span.width : span.x;
    return start < offset - 1 || start + span.width > offset + viewportWidth + 1;
  });
}

/**
 * Where More scrolls to (logical): the start of the first child that ends past the viewport, so it
 * opens the next page whole. Null when there's none past the viewport, or it hasn't been laid out.
 */
export function nextPageStart(
  spans: readonly (Span | undefined)[],
  offset: number,
  viewportWidth: number,
  contentWidth: number,
  rtl: boolean,
): number | null {
  for (const span of spans) {
    if (!span) continue;
    const start = rtl ? contentWidth - span.x - span.width : span.x;
    if (start + span.width > offset + viewportWidth + 1) return start > offset ? start : null;
  }
  return null;
}
