import { useEffect, useState } from 'react';

import { readTitleCardPreview } from '@/db/title-card';
import { toMergeClip } from '@/features/export/editor-merge';
import { titleCardFrameJpeg } from '@/features/export/title-card';

async function previewUri(draftId: string, small: boolean) {
  const card = await readTitleCardPreview(draftId);
  if (!card) return null;
  if (card.kind === 'image') return 'data:image/jpeg;base64,' + card.jpegBase64;
  const clip = toMergeClip(card.segment);
  const jpeg = await titleCardFrameJpeg(clip.uri, card.timeMs, { clip, small });
  return 'data:image/jpeg;base64,' + jpeg.toString('base64');
}

/** undefined while loading, null when there is no usable picture. A slow decode
 * must never replace a newer choice or show up in a different draft's row. */
export function useTitleCardPreview(
  draftId: string | undefined,
  lastModified: number | undefined,
  size: 'thumbnail' | 'preview',
) {
  const key = draftId && `${draftId}:${lastModified}:${size}`;
  const [result, setResult] = useState<{ key: string; uri: string | null }>();
  useEffect(() => {
    if (!draftId || !key) return;
    let active = true;
    void previewUri(draftId, size === 'thumbnail')
      .catch(() => null)
      .then((uri) => {
        if (active) setResult({ key, uri });
      });
    return () => {
      active = false;
    };
  }, [draftId, key, size]);
  return !key ? null : result?.key === key ? result.uri : undefined;
}
