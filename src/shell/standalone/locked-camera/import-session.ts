import { eq } from 'drizzle-orm';
import { Directory, File } from 'expo-file-system';

import { db } from '@/db/client';
import { insertImportedDraft } from '@/db/drafts';
import { drafts, localSettings } from '@/db/schema';
import { getRecorderFormat } from '@/features/recorder/recorder-format';
import { conformToContract } from '@/utils/contract-gate';
import {
  absolutize,
  copyIntoSegments,
  deleteDraftDir,
  deleteQuietly,
  thumbRelPath,
} from '@/utils/file-store';
import type { RecorderFormat } from '@/utils/import-normalization';
import { generateThumbnailFile, getDurationMs } from '@/utils/video';

// The extension moves finalized movies into the session under this name. A future or
// unexpected format must survive until a version capable of importing it is installed.
const MOVIE = /^(\d{13})-([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\.mov$/i;

function captureFiles(url: string) {
  const entries = new Directory(url).list();
  const names = entries.map((entry) => entry.name);
  const movies = entries
    .flatMap((entry) => {
      const recording = entry instanceof Directory && entry.name === 'Recording';
      return (recording ? entry.list() : [entry]).map((file) => {
        const match = MOVIE.exec(file.name);
        if (!(file instanceof File) || !match) throw new Error('Unrecognized locked camera file.');
        if (recording) names.push(`Recording/${file.name}`);
        return { file, recording, timestamp: Number(match[1]), id: match[2].toLowerCase() };
      });
    })
    .sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
  return { movies, names };
}

/** Probe the picture after conversion. A suspended writer can leave an unplayable fragment. */
async function readMovie(uri: string, target: RecorderFormat, signal: AbortSignal) {
  const converted = await conformToContract(uri, target, signal);
  const source = converted?.path ?? uri;
  try {
    const durationMs = await getDurationMs(source);
    if (signal.aborted) throw new Error('Import cancelled');
    if (durationMs <= 0) throw new Error('No readable picture in the locked camera recording.');
    return { source, durationMs, converted };
  } catch (error) {
    if (converted) deleteQuietly(converted.path);
    throw error;
  }
}

export async function importLockedSession(
  url: string,
  acknowledge: (url: string, files: string[]) => Promise<void>,
  signal: AbortSignal,
): Promise<number> {
  const { movies, names } = captureFiles(url);
  if (!movies.length) {
    await acknowledge(url, names);
    return 0;
  }

  const key = `lockedCamera.${movies[0].id}`;
  const receipt = db.select().from(localSettings).where(eq(localSettings.key, key)).get();
  const committed: unknown = receipt ? JSON.parse(receipt.value ?? 'null') : [];
  if (!Array.isArray(committed) || !committed.every((id) => typeof id === 'string')) {
    throw new Error('The locked camera import receipt is unreadable.');
  }
  const pending = movies.filter((movie) => !committed.includes(movie.id));
  let unreadable = false;
  const rows = [];
  let draftId: string | undefined;
  try {
    if (pending.length) {
      const target = await getRecorderFormat();
      for (const { file, recording, id, timestamp } of pending) {
        let movie;
        try {
          movie = await readMovie(file.uri, target, signal);
        } catch (error) {
          // The system may have suspended the extension before its writer could finalize.
          // Keep its original and still import the other, playable takes from the session.
          if (signal.aborted || !recording) throw error;
          unreadable = true;
          continue;
        }
        let originalFilename: string;
        try {
          if (!draftId) {
            // Retry a killed copy in the same staging folder. Only an unowned folder can be reused.
            if (db.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, id)).get()) {
              throw new Error(
                'The locked camera project already exists without its import receipt.',
              );
            }
            draftId = id;
          }
          originalFilename = await copyIntoSegments(movie.source, draftId, id);
        } finally {
          if (movie.converted) deleteQuietly(movie.converted.path);
        }
        const cover = thumbRelPath(draftId, id);
        const thumbnail = (await generateThumbnailFile(
          absolutize(originalFilename),
          absolutize(cover),
        ))
          ? cover
          : null;
        if (signal.aborted) throw new Error('Import cancelled');
        rows.push({
          id,
          draftId,
          originalFilename,
          durationMs: movie.durationMs,
          thumbnail,
          addedAt: timestamp,
          order: rows.length,
          label: String(rows.length + 1),
        });
      }
    }
    if (draftId) {
      await insertImportedDraft(
        {
          id: draftId,
          createdAt: rows[0].addedAt,
          lastModified: rows[rows.length - 1].addedAt,
          lastClipNumber: rows.length,
        },
        rows,
        { key, value: JSON.stringify([...committed, ...rows.map((row) => row.id)]) },
      );
    }
  } catch (error) {
    if (draftId) deleteDraftDir(draftId);
    throw error;
  }

  // A kill or transient failure here leaves a committed receipt. The next delivery only
  // retries acknowledgment, even if the user already edited or deleted the imported project.
  if (unreadable) throw new Error('The interrupted locked camera recording is not readable yet.');
  await acknowledge(url, names);
  db.delete(localSettings).where(eq(localSettings.key, key)).run();
  return rows.length;
}
