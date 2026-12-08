import {
  FontWeight,
  PaintStyle,
  Skia,
  StrokeCap,
  StrokeJoin,
  TextAlign,
  type SkCanvas,
  type SkPaint,
  type SkParagraph,
  type SkPicture,
} from '@shopify/react-native-skia';

import { DEFAULT_CALLOUT_TEXT } from '@/core/media/callout';
import {
  bubbleGeometry,
  calloutBounds,
  outlineGeometry,
  type CalloutHitRegion,
  type OverlayRect,
} from './callout-geometry';
import type { OverlayCallout } from './overlay-timing';

export type { OverlayRect } from './callout-geometry';

const YELLOW = '#ffd440';
const INK = '#28200e';

function outline(color: string, width: number) {
  const paint = Skia.Paint();
  paint.setColor(Skia.Color(color));
  paint.setAntiAlias(true);
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeCap(StrokeCap.Round);
  paint.setStrokeJoin(StrokeJoin.Round);
  paint.setStrokeWidth(width);
  return paint;
}

type Body =
  | {
      type: 'text';
      paragraph: SkParagraph;
      fill: SkPaint;
      pad: number;
      width: number;
      height: number;
      scale: number;
    }
  | {
      type: 'arrow' | 'rectangle' | 'circle';
      outer: SkPaint;
      inner: SkPaint;
      strokeRadius: number;
    };

export type PreparedCallout = {
  id?: string;
  x: number;
  y: number;
  startMs: number;
  endMs: number;
  motion: OverlayCallout['motion'];
  body: Body;
  hit: CalloutHitRegion;
  bounds: OverlayRect;
  picture: SkPicture;
};

function prepareBubble(text: string | undefined, width: number, height: number): Body {
  const unit = Math.min(width, height);
  const pad = unit * 0.025;
  const paragraph = Skia.ParagraphBuilder.Make({
    textAlign: TextAlign.Left,
    textStyle: {
      color: Skia.Color(INK),
      fontSize: unit * 0.053,
      fontStyle: { weight: FontWeight.Bold },
    },
  })
    .addText(text?.trim() || DEFAULT_CALLOUT_TEXT)
    .build();
  paragraph.layout(width * 0.8 - 2 * pad);
  const w = Math.min(width * 0.8, Math.ceil(paragraph.getLongestLine()) + 2 * pad);
  const h = paragraph.getHeight() + 2 * pad;
  const scale = Math.min(1, (height / 2 - 2 * pad) / h);
  const fill = Skia.Paint();
  fill.setAntiAlias(true);
  fill.setColor(Skia.Color(YELLOW));
  return { type: 'text', paragraph, fill, pad, width: w * scale, height: h * scale, scale };
}

/** Draw from the same coordinates the hit test uses. All positions and dimensions are logical canvas units. */
function paintCallout(
  c: SkCanvas,
  body: Body,
  x: number,
  y: number,
  width: number,
  height: number,
): CalloutHitRegion {
  'worklet';
  const builder = Skia.PathBuilder.Make();
  try {
    if (body.type === 'text') {
      const hit = bubbleGeometry(
        { x, y },
        width,
        height,
        body.pad,
        body.width,
        body.height,
        body.scale,
      );
      const path = builder
        .moveTo(hit.tip.x, hit.tip.y)
        .lineTo(hit.left.x, hit.left.y)
        .lineTo(hit.right.x, hit.right.y)
        .close()
        .detach();
      try {
        c.drawPath(path, body.fill);
      } finally {
        path.dispose();
      }
      c.drawRRect({ rect: hit.body, rx: hit.radius, ry: hit.radius }, body.fill);
      c.save();
      c.translate(hit.body.x, hit.body.y);
      c.scale(body.scale, body.scale);
      body.paragraph.paint(c, body.pad, body.pad);
      c.restore();
      return hit;
    }
    const hit = outlineGeometry(body.type, x, y, width, height, body.strokeRadius);
    if (hit.type === 'circle') {
      builder.addCircle(hit.center.x, hit.center.y, hit.radius);
    } else if (hit.type === 'rectangle') {
      builder.addRect(hit.body);
    } else {
      builder.moveTo(hit.tail.x, hit.tail.y).lineTo(hit.tip.x, hit.tip.y);
      builder
        .moveTo(hit.left.x, hit.left.y)
        .lineTo(hit.tip.x, hit.tip.y)
        .lineTo(hit.right.x, hit.right.y);
    }
    const path = builder.detach();
    try {
      c.drawPath(path, body.outer);
      c.drawPath(path, body.inner);
    } finally {
      path.dispose();
    }
    return hit;
  } finally {
    builder.dispose();
  }
}

/** On a drag frame, keep the shaft's origin or the bubble's clamped label tied to the picture. */
export function drawMovedCallout(
  c: SkCanvas,
  item: PreparedCallout,
  x: number,
  y: number,
  width: number,
  height: number,
): OverlayRect {
  'worklet';
  return calloutBounds(paintCallout(c, item.body, x * width, y * height, width, height));
}

/** Settled frames replay the cached picture. The drag reuses its prepared text and paints. */
export function prepareCallouts(
  items: readonly OverlayCallout[],
  width: number,
  height: number,
): PreparedCallout[] {
  const unit = Math.min(width, height);
  const strokeRadius = unit * 0.011;
  const outer = outline(INK, 2 * strokeRadius);
  const inner = outline(YELLOW, unit * 0.012);
  const recorder = Skia.PictureRecorder();
  try {
    return items.map((item) => {
      const body: Body =
        item.type === 'text'
          ? prepareBubble(item.text, width, height)
          : { type: item.type ?? 'arrow', strokeRadius, outer, inner };
      const c = recorder.beginRecording({ x: 0, y: 0, width, height });
      const hit = paintCallout(c, body, item.x * width, item.y * height, width, height);
      return {
        id: item.id,
        x: item.x,
        y: item.y,
        startMs: item.startMs,
        endMs: item.endMs,
        motion: item.motion,
        body,
        hit,
        bounds: calloutBounds(hit),
        picture: recorder.finishRecordingAsPicture(),
      };
    });
  } finally {
    recorder.dispose();
  }
}
