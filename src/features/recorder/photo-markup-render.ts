import {
  FontWeight,
  ImageFormat,
  PaintStyle,
  Skia,
  StrokeCap,
  StrokeJoin,
  TextAlign,
  type SkCanvas,
  type SkImage,
  type SkSurface,
} from '@shopify/react-native-skia';
import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';

import { deleteQuietly } from '@/utils/file-store';
import { cacheDir } from '@/utils/storage-root';

import { arrowPoints, contrastingInk, labelPlacement, type PhotoMark } from './photo-markup-model';

function drawLabel(
  canvas: SkCanvas,
  mark: Extract<PhotoMark, { tool: 'text' }>,
  width: number,
  height: number,
) {
  const shadow = Skia.Color(contrastingInk(mark.color));
  const paragraph = Skia.ParagraphBuilder.Make({
    textAlign: TextAlign.Center,
    textStyle: {
      color: Skia.Color(mark.color),
      fontStyle: { weight: FontWeight.Bold },
      fontSize: 76,
      shadows: [
        { color: shadow, offset: { x: 0, y: 3 }, blurRadius: 3 },
        { color: shadow, offset: { x: 1, y: 5 }, blurRadius: 9 },
      ],
    },
  })
    .addText(mark.text)
    .build();
  canvas.save();
  try {
    const wrap = width * 0.9;
    paragraph.layout(wrap);
    const h = paragraph.getHeight();
    const { x, y, scale } = labelPlacement(mark.at, width, height, paragraph.getLongestLine(), h);
    canvas.translate(x, y);
    canvas.scale(scale, scale);
    paragraph.paint(canvas, -wrap / 2, -h / 2);
  } finally {
    canvas.restore();
    paragraph.dispose();
  }
}

function drawStroke(
  canvas: SkCanvas,
  mark: Exclude<PhotoMark, { tool: 'text' }>,
  width: number,
  height: number,
) {
  const { tool, points } = mark;
  const start = points[0];
  const end = points.at(-1);
  if (!start || !end) return;
  const paint = Skia.Paint();
  const path = Skia.PathBuilder.Make();
  try {
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color(mark.color));
    paint.setStrokeCap(StrokeCap.Round);
    paint.setStrokeJoin(StrokeJoin.Round);
    paint.setStyle(PaintStyle.Stroke);
    paint.setStrokeWidth(tool === 'highlighter' ? 58 : 10);
    if (tool === 'highlighter') paint.setAlphaf(0.45);
    const x = start.x * width;
    const y = start.y * height;
    if (tool === 'circle') {
      const radius = Math.hypot(end.x * width - x, end.y * height - y);
      path.addCircle(x, y, radius < 12 ? 110 : radius);
    } else if (tool === 'arrow') {
      const { tail, tip, left, right } = arrowPoints(start, end, width, height);
      path.moveTo(tail.x, tail.y).lineTo(tip.x, tip.y);
      path.moveTo(left.x, left.y).lineTo(tip.x, tip.y).lineTo(right.x, right.y);
    } else {
      path.moveTo(x, y);
      for (let i = 1; i < points.length - 1; i++) {
        const p = points[i];
        const next = points[i + 1];
        path.quadTo(
          p.x * width,
          p.y * height,
          ((p.x + next.x) * width) / 2,
          ((p.y + next.y) * height) / 2,
        );
      }
      // A zero-length round-capped line draws a dot on tap.
      path.lineTo(end.x * width, end.y * height);
    }
    const stroke = path.detach();
    try {
      canvas.drawPath(stroke, paint);
    } finally {
      stroke.dispose();
    }
  } finally {
    path.dispose();
    paint.dispose();
  }
}

/** Use a fixed short side so a preview, keyboard resize and final JPEG wrap text identically. */
export function drawPhotoMarkup(
  canvas: SkCanvas,
  marks: readonly PhotoMark[],
  width: number,
  height: number,
) {
  const scale = Math.min(width, height) / 1000;
  if (!(scale > 0)) return;
  canvas.save();
  try {
    canvas.scale(scale, scale);
    for (const mark of marks) {
      if (mark.tool === 'text') drawLabel(canvas, mark, width / scale, height / scale);
      else drawStroke(canvas, mark, width / scale, height / scale);
    }
  } finally {
    canvas.restore();
  }
}

/** Both the interactive canvas and the JPEG use Skia's upright decoded image coordinates. */
export async function loadMarkupImage(uri: string) {
  const data = await Skia.Data.fromURI(uri);
  try {
    const image = Skia.Image.MakeImageFromEncoded(data);
    if (!image) throw new Error('Couldn’t read the photo.');
    return image;
  } finally {
    data.dispose();
  }
}

/** The caller owns the cache copy on success. The original exposure stays available for retry. */
export async function renderMarkedPhoto(uri: string, marks: readonly PhotoMark[]): Promise<string> {
  const photo = await loadMarkupImage(uri);
  let surface: SkSurface | null = null;
  let marked: SkImage | undefined;
  let file: File | undefined;
  try {
    const width = photo.width();
    const height = photo.height();
    surface = Skia.Surface.Make(width, height);
    if (!surface) throw new Error('Couldn’t prepare the photo for drawing.');
    const canvas = surface.getCanvas();
    canvas.drawImage(photo, 0, 0);
    drawPhotoMarkup(canvas, marks, width, height);
    marked = surface.makeImageSnapshot();
    const jpeg = marked.encodeToBytes(ImageFormat.JPEG, 95);
    if (!jpeg?.length) throw new Error('Couldn’t save the marked photo.');
    file = new File(cacheDir(), 'markup-' + randomUUID() + '.jpg');
    file.create();
    file.write(jpeg);
    return file.uri;
  } catch (error) {
    if (file) deleteQuietly(file.uri);
    throw error;
  } finally {
    marked?.dispose();
    surface?.dispose();
    photo.dispose();
  }
}
