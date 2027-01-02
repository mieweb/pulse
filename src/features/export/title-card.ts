import type { MergeClip } from '@mieweb/pulse-editor';
import { Buffer } from 'buffer';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

import { checkedTitleCardJpeg, TITLE_CARD_MAX_BYTES } from '@/core/title-card-jpeg';
import type { ResolvedTitleCard } from '@/db/title-card';
import { deleteQuietly, toFileUri } from '@/utils/file-store';

// Fit the same endpoint budget for a camera frame, a detailed screenshot or a noisy photo.
const sizes = [
  { side: 1280, quality: 82 },
  { side: 960, quality: 72 },
  { side: 640, quality: 65 },
];

export async function titleCardFrameJpeg(
  outputPath: string,
  timeMs: number,
  preview?: { clip: MergeClip; small: boolean },
): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- restored Sends and photo cards need no native decoder
  const { thumbnail } = require('@mieweb/pulse-editor') as typeof import('@mieweb/pulse-editor');
  for (const { side, quality } of preview?.small ? [{ side: 256, quality: 80 }] : sizes) {
    const frame = await thumbnail(toFileUri(outputPath), {
      // Media3 seeks forward from an integer millisecond. AVFoundation accepts
      // the same fractional time as the editor, including just before a cut.
      timeMs: Platform.OS === 'android' ? Math.floor(timeMs) : timeMs,
      ...(preview && {
        rotation: preview.clip.rotation,
        flipped: preview.clip.flipped,
        crop: preview.clip.crop,
      }),
      maxWidth: side,
      maxHeight: side,
      quality: quality / 100,
    });
    const file = new File(toFileUri(frame.uri));
    try {
      if (file.size <= TITLE_CARD_MAX_BYTES) return checkedTitleCardJpeg(file.bytesSync());
    } finally {
      deleteQuietly(file.uri);
    }
  }
  throw new Error('This frame is too large. Choose another frame.');
}

/** Decode the upright picture and paint only its pixels onto a fresh, opaque sRGB surface. */
export async function titleCardImage(uri: string): Promise<string> {
  const { Skia, FilterMode, MipmapMode, ImageFormat } = await import('@shopify/react-native-skia');
  const encoded = await Skia.Data.fromURI(toFileUri(uri));
  const image = Skia.Image.MakeImageFromEncoded(encoded);
  encoded.dispose();
  if (!image) throw new Error('Couldn’t open this picture. Choose another image.');
  try {
    const width = image.width();
    const height = image.height();
    for (const { side, quality } of sizes) {
      const scale = Math.min(1, side / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const surface = Skia.Surface.Make(w, h);
      if (!surface) throw new Error('Couldn’t prepare this picture.');
      try {
        const canvas = surface.getCanvas();
        canvas.clear(Skia.Color('black'));
        canvas.drawImageRectOptions(
          image,
          Skia.XYWHRect(0, 0, width, height),
          Skia.XYWHRect(0, 0, w, h),
          FilterMode.Linear,
          MipmapMode.None,
        );
        const snapshot = surface.makeImageSnapshot();
        try {
          const bytes = snapshot.encodeToBytes(ImageFormat.JPEG, quality);
          if (bytes.length <= TITLE_CARD_MAX_BYTES)
            return checkedTitleCardJpeg(bytes).toString('base64');
        } finally {
          snapshot.dispose();
        }
      } finally {
        surface.dispose();
      }
    }
    throw new Error('This picture is too large. Choose another image.');
  } finally {
    image.dispose();
  }
}

/** Use the final render, including every crop, callout and burned caption. */
export async function renderTitleCard(
  card: ResolvedTitleCard | null,
  outputPath: string,
): Promise<Buffer | undefined> {
  if (!card) return;
  if (card.kind === 'cut')
    throw new Error('The title card frame was cut. Choose another or clear it.');
  return card.kind === 'image'
    ? checkedTitleCardJpeg(Buffer.from(card.jpegBase64, 'base64'))
    : titleCardFrameJpeg(outputPath, card.timeMs);
}
