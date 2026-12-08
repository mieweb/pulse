import {
  BlurStyle,
  FontWeight,
  PaintStyle,
  Skia,
  StrokeJoin,
  type SkCanvas,
  type SkFont,
} from '@shopify/react-native-skia';
import type { TranscriptLine } from '@/core/types/transcription';
import { advance, fallbackText, lacksGlyphs, type FallbackText } from './caption-font';
import type { CaptionStyle } from './caption-style';
import { captionRows } from './caption-track';
import { wordGap } from './group-lines';
import { drawMovedCallout, prepareCallouts, type OverlayRect } from './overlay-callout';
import { sampleAt, type OverlayCallout } from './overlay-timing';

// Both render targets use this logical height. A font's hinting, its metrics, paragraph wrapping
// and the caption box therefore agree even when previewing a 1920-pixel movie at 400 points.
export const OVERLAY_HEIGHT = 1000;
export const captionFontSize = (style: CaptionStyle) => style.size * OVERLAY_HEIGHT;

/** The paints a word is drawn with, one pass each. */
const WORD_PAINTS = ['shadow', 'outline', 'spoken', 'active', 'future'] as const;

/** One word as drawn: the space before it and its text, with their widths at the font (dp); a
 * word the font can't draw comes as paragraphs in the system's fonts (`fallback`). */
type DrawnWord = {
  lead: string;
  text: string;
  t0: number;
  t1: number;
  lw: number;
  tw: number;
  /** Its left edge in its row (dp at the font): rows in a right-to-left script run from the right. */
  x: number;
  fallback: FallbackText<(typeof WORD_PAINTS)[number]> | null;
};
/** One caption, ready to draw: its rows of words, and the widest row's width. */
type DrawnLine = { t0: number; t1: number; rows: DrawnWord[][]; widths: number[]; widest: number };

// Strongly right-to-left letters (Hebrew, Arabic, Syriac, Thaana, N'Ko and their presentation
// forms) and strongly left-to-right ones (Latin through CJK, without the surrogates).
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR = /[A-Za-z\u00C0-\u058F\u0900-\u1FFF\u2C00-\uD7FF\uF900-\uFB1C]/;

/** Whether a row reads right to left: its first strongly directional letter is (Unicode's
 * "first strong" rule; words in it keep their own order inside, drawn by their paragraphs). */
function rightToLeft(text: string): boolean {
  for (const ch of text) {
    if (RTL.test(ch)) return true;
    if (LTR.test(ch)) return false;
  }
  return false;
}

const clampW = (v: number, lo: number, hi: number) => {
  'worklet';
  return Math.min(hi, Math.max(lo, v));
};

/** The caption's box on the picture (dp) for line `line`, at `y` (the box's centre). */
function boxOf(
  line: DrawnLine,
  y: number,
  w: number,
  h: number,
  size: number,
  style: CaptionStyle,
  scale: number,
) {
  'worklet';
  const padX = style.padX * size * scale;
  const padY = style.padY * size * scale;
  const lh = style.lineHeight * size * scale;
  const bw = line.widest * scale + padX * 2;
  const bh = line.rows.length * lh + padY * 2;
  const cy = clampW(y * h, bh / 2, h - bh / 2);
  return { x: (w - bw) / 2, y: cy - bh / 2, w: bw, h: bh, padX, padY, lh };
}

function captionPaints(style: CaptionStyle, size: number) {
  const p = (c: string) => {
    const x = Skia.Paint();
    x.setAntiAlias(true);
    x.setColor(Skia.Color(c));
    return x;
  };
  // The outline: a stroke round each letter, half of it outside, `outline` × size wide there.
  const outline = p(style.outlineColor);
  outline.setStyle(PaintStyle.Stroke);
  outline.setStrokeWidth(style.outline * size * 2);
  outline.setStrokeJoin(StrokeJoin.Round);
  // The shadow: the text blurred, a little below it (the blur follows the drawing's scale).
  const shadow = p(style.shadowColor);
  shadow.setMaskFilter(Skia.MaskFilter.MakeBlur(BlurStyle.Normal, style.shadowBlur * size, true));
  return {
    bg: p(style.background),
    spoken: p(style.color),
    active: p(style.activeColor),
    future: p(style.futureColor),
    outline,
    shadow,
  };
}

export function prepareOverlay(
  width: number,
  font: SkFont,
  lines: readonly TranscriptLine[],
  callouts: readonly OverlayCallout[],
  style: CaptionStyle,
) {
  const size = captionFontSize(style);
  const outlineGap = style.outline * size * 2;
  const paints = captionPaints(style, size);
  const drawn: DrawnLine[] = lines.map((line) => {
    const rows = captionRows(line).map((row) =>
      row.map((w, i) => {
        const lead = i > 0 ? wordGap(row[i - 1].text, w.text) : '';
        const fallback = lacksGlyphs(font, w.text)
          ? fallbackText(w.text, size, FontWeight.ExtraBold, paints, WORD_PAINTS)
          : null;
        return {
          lead,
          text: w.text,
          t0: w.t0,
          t1: w.t1,
          // The space, widened by what the outline covers of it on both words' sides, so
          // the gap between outlined words reads as an ordinary space.
          lw: lead ? advance(font, lead) + outlineGap : 0,
          tw: fallback ? fallback.width : advance(font, w.text),
          x: 0,
          fallback,
        };
      }),
    );
    const widths = rows.map((r) => r.reduce((n, w) => n + w.lw + w.tw, 0));
    rows.forEach((row, r) => {
      const rtl = rightToLeft(row.map((w) => w.text).join(' '));
      let at = 0;
      for (const w of row) {
        at += w.lw;
        w.x = rtl ? widths[r] - at - w.tw : at;
        at += w.tw;
      }
    });
    return { t0: line.t0, t1: line.t1, rows, widths, widest: Math.max(0, ...widths) };
  });
  return {
    width,
    style,
    size,
    font,
    paints,
    metrics: font.getMetrics(),
    lines: drawn,
    callouts: prepareCallouts(callouts, width, OVERLAY_HEIGHT),
    room: width - style.margin * size * 2 - style.padX * size * 2,
  };
}

type Overlay = ReturnType<typeof prepareOverlay>;

function captionLineAt(lines: readonly DrawnLine[], timeMs: number) {
  'worklet';
  const cs = timeMs / 10;
  let lo = 0;
  let hi = lines.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cs < lines[mid].t0) hi = mid - 1;
    else if (cs >= lines[mid].t1) lo = mid + 1;
    else return lines[mid];
  }
  return null;
}

function placement(overlay: Overlay, line: DrawnLine, y: number) {
  'worklet';
  const { width, room, size, style } = overlay;
  const scale = line.widest > room && line.widest > 0 ? room / line.widest : 1;
  return { scale, box: boxOf(line, y, width, OVERLAY_HEIGHT, size, style, scale) };
}

export function captionHitRect(overlay: Overlay, timeMs: number, y: number) {
  'worklet';
  const line = captionLineAt(overlay.lines, timeMs);
  return line ? placement(overlay, line, y).box : null;
}

function union(a: OverlayRect | null, b: OverlayRect): OverlayRect {
  'worklet';
  if (!a) return b;
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** Single paint traversal for the editor, export preview and completed movie. The optional
 * crop the traversal returns encloses the callouts plus room for glyph overhang and shadows. */
export function drawOverlay(
  c: SkCanvas,
  overlay: Overlay,
  timeMs: number,
  y: number,
  moved?: { id: string; x: number; y: number } | null,
): OverlayRect | null {
  'worklet';
  let bounds: OverlayRect | null = null;
  for (const callout of overlay.callouts) {
    if (timeMs >= callout.startMs && timeMs < callout.endMs) {
      const sampled = callout.motion && sampleAt(callout.motion, timeMs);
      if (sampled && !sampled.visible) continue;
      const position = moved && callout.id === moved.id ? moved : sampled;
      if (position) {
        const rect = drawMovedCallout(
          c,
          callout,
          position.x,
          position.y,
          overlay.width,
          OVERLAY_HEIGHT,
        );
        bounds = union(bounds, rect);
      } else {
        c.drawPicture(callout.picture);
        bounds = union(bounds, callout.bounds);
      }
    }
  }
  const line = captionLineAt(overlay.lines, timeMs);
  if (!line) return bounds;
  const { font, paints, metrics, size, style, width } = overlay;
  const { scale, box: b } = placement(overlay, line, y);
  let active = -1,
    index = 0;
  for (const row of line.rows) {
    for (const word of row) {
      if (timeMs >= word.t0 * 10) active = index;
      index++;
    }
  }
  if (style.box) {
    const r = style.radius * size * scale;
    c.drawRRect(Skia.RRectXY(Skia.XYWHRect(b.x, b.y, b.w, b.h), r, r), paints.bg);
  }

  // Baseline of each row: centred in its line height by the font's ascent and descent.
  const ascent = -metrics.ascent * scale;
  const descent = metrics.descent * scale;
  // Three passes over the words, as outlined captions are drawn: every shadow, then every
  // outline, then every word's fill on top. A word's outline never covers its neighbour's
  // letters, so the spaces keep the font's own width.
  for (let pass = 0; pass < 3; pass++) {
    if (pass === 0 && !(style.shadowBlur > 0)) continue;
    if (pass === 1 && !(style.outline > 0)) continue;
    let at = 0;
    for (let r = 0; r < line.rows.length; r++) {
      const row = line.rows[r];
      const rowTop = b.y + b.padY + r * b.lh;
      const baseline = rowTop + (b.lh - (ascent + descent)) / 2 + ascent;
      const left = (width - line.widths[r] * scale) / 2;
      for (let k = 0; k < row.length; k++) {
        const w = row[k];
        const x = left + w.x * scale;
        const isActive = at === active;
        // The spoken word a touch larger, about its own middle (the line doesn't move).
        const pop = isActive ? style.activeScale : 1;
        c.save();
        c.translate(x + (w.tw * scale) / 2, baseline);
        c.scale(scale * pop, scale * pop);
        c.translate(-w.tw / 2, 0);
        const kind =
          pass === 0
            ? 'shadow'
            : pass === 1
              ? 'outline'
              : isActive
                ? 'active'
                : at < active
                  ? 'spoken'
                  : 'future';
        const dy = pass === 0 ? style.shadowDrop * size : 0;
        if (w.fallback) w.fallback.by[kind].paint(c, 0, dy - w.fallback.baseline);
        else c.drawText(w.text, 0, dy, paints[kind], font);
        c.restore();
        at++;
      }
    }
  }

  // Allow fallback glyphs, active-word growth, antialiasing, and the blurred shadow to extend
  // beyond their line metrics. PNG encoding is restricted to this band.
  const pad = size * scale * (1 + style.outline + 4 * style.shadowBlur + style.shadowDrop);
  return union(bounds, { x: 0, width, y: b.y - pad, height: b.h + pad * 2 });
}
