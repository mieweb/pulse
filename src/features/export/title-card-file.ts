import { randomUUID } from 'expo-crypto';
import { Directory, File } from 'expo-file-system';
import { Platform } from 'react-native';

import { readTitleCard } from '@/db/title-card';
import { deleteQuietly, toFileUri } from '@/utils/file-store';
import { cacheDir } from '@/utils/storage-root';

import { writePublishedMp4 } from './published-mp4';
import { renderTitleCard } from './title-card';

/** Keep the merged render reusable if the creator changes or clears the card. Android's chooser
 * can finish before the recipient opens its content URI. Leave that copy in the OS cache and
 * prune abandoned and previously shared files on a subsequent export. */
export async function withTitleCardFile(
  draftId: string,
  outputPath: string,
  durationMs: number,
  deliver: (uri: string) => Promise<void>,
  action: 'save' | 'share' = 'save',
): Promise<void> {
  const source = new File(toFileUri(outputPath));
  const card = await readTitleCard(draftId, undefined, durationMs);
  const titleCard = await renderTitleCard(card, source.uri);
  if (!titleCard) return deliver(source.uri);

  const directory = new Directory(cacheDir(), 'title-card-exports');
  directory.create({ intermediates: true, idempotent: true });
  const oldest = Date.now() - 24 * 60 * 60 * 1000;
  for (const entry of directory.list()) {
    if (entry instanceof File && entry.modificationTime && entry.modificationTime < oldest)
      deleteQuietly(entry.uri);
  }
  const destination = new File(directory, `Pulse-${randomUUID()}.mp4`);
  let keepForReader = false;
  try {
    await writePublishedMp4({ source, destination, titleCard });
    await deliver(destination.uri);
    keepForReader = action === 'share' && Platform.OS === 'android';
  } finally {
    if (!keepForReader) deleteQuietly(destination.uri);
  }
}
