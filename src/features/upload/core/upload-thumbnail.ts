import type { File } from 'expo-file-system';

import { toFileUri } from '@/utils/file-store';
import { generateCoverFile } from '@/utils/video';

/** An explicit card wins. Only the final render can supply a fallback: the editor's small
 * cached thumbnail may show a discarded frame or content outside the approved crop. */
export async function writeUploadThumbnail(
  output: File,
  videoPath: string,
  titleCard?: Uint8Array,
): Promise<boolean> {
  if (titleCard) {
    output.write(new Uint8Array(titleCard.buffer, titleCard.byteOffset, titleCard.byteLength));
    return true;
  }
  return (
    (await generateCoverFile(toFileUri(videoPath), output.uri).catch(() => false)) && output.exists
  );
}
