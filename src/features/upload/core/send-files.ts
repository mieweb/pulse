import * as Crypto from 'expo-crypto';
import { Directory, File } from 'expo-file-system';

import { TITLE_CARD_MAX_BYTES } from '@/core/title-card-jpeg';
import type { TranscriptLine } from '@/core/types/transcription';
import type { PublishedMetadata } from '@/features/export/published-xmp';
import { writePublishedMp4 } from '@/features/export/published-mp4';
import { renderTitleCard } from '@/features/export/title-card';
import { segmentsForDraft } from '@/db/drafts';
import { readTitleCard } from '@/db/title-card';
import type { UploadPart } from '@/db/upload-jobs';
import { getDraftCaptions } from '@/features/transcription/draft-captions';
import { linesToVtt } from '@/features/transcription/vtt';
import { absolutize, exportRelPath, toFileUri } from '@/utils/file-store';
import { documentDir } from '@/utils/storage-root';

import { buildBeatManifest } from './beat-manifest';
import { readPublishedMetadata } from './published-metadata';
import { writeUploadThumbnail } from './upload-thumbnail';

// The files a Send or anonymous Publish uploads, written at PREPARING into the draft's own folder
// (pulse-schema.md §3.2): the captions, the beat manifest and the cover, next to the export they
// go with (`drafts/<id>/export.mp4`, usually sent in place). A resume sends the original cut.
// The folder goes with the draft when it retires or is deleted; no `.pulse` document references it.

/** The send folder, relative to the documents root. */
export function sendDirRelPath(draftId: string): string {
  return `drafts/${draftId}/send`;
}

/** The parts of a Send and the bytes its progress counts (the video's). */
export type SendFiles = { parts: UploadPart[]; bytesTotal: number };

function sendDir(draftId: string): Directory {
  return new Directory(documentDir(), 'drafts', draftId, 'send');
}

/** Write `name` in the send folder; returns its relative path and size. */
function writeText(draftId: string, name: string, text: string): { file: string; bytes: number } {
  const file = new File(sendDir(draftId), name);
  file.write(text);
  return { file: `${sendDirRelPath(draftId)}/${name}`, bytes: file.size ?? 0 };
}

function part(
  role: UploadPart['role'],
  artifactId: string | null,
  written: { file: string; bytes: number },
): UploadPart {
  return { role, artifactId, ...written, tusUrl: null, done: false };
}

/**
 * Write the draft's send files for its export of `durationMs` (merged before this), and list the
 * parts in the order they go: captions (only when it has some), the beat manifest, the cover (when
 * one can be made), then the video. The related parts get new artifact ids; the video's comes from
 * the host's upload target. Files of an earlier Send are replaced. Throws when the export is gone.
 */
export async function writeSendFiles(
  draftId: string,
  durationMs: number,
  renderedPath?: string,
): Promise<SendFiles> {
  let videoRel = exportRelPath(draftId);
  const stablePath = absolutize(videoRel);
  let video = new File(renderedPath ? toFileUri(renderedPath) : stablePath);
  if (!video.exists) throw new Error(`Draft ${draftId} has no export to send.`);
  const videoBytes = video.size ?? 0;

  const dir = sendDir(draftId);
  if (dir.exists) dir.delete();
  dir.create({ intermediates: true, idempotent: true });

  // A merge can return a cache file if writing export.mp4 failed. Freeze the exact cut the
  // person saw; an older export.mp4 can still exist in that case.
  if (renderedPath && video.uri !== new File(stablePath).uri) {
    const copy = new File(dir, 'video.mp4');
    await video.copy(copy);
    video = copy;
    videoRel = sendDirRelPath(draftId) + '/video.mp4';
  }

  const parts: UploadPart[] = [];
  // Captions composed from the clips as they are at Send: on the merged timeline, through each
  // clip's trim, speed and order.
  const captions = await getDraftCaptions(draftId);
  if (captions.lines.length > 0) {
    const vtt = writeText(draftId, 'captions.vtt', linesToVtt(captions.lines, captions.y));
    parts.push(part('captions', Crypto.randomUUID(), vtt));
  }

  const segments = await segmentsForDraft(draftId);
  const manifest = buildBeatManifest(segments, durationMs);
  parts.push(
    part(
      'manifest',
      Crypto.randomUUID(),
      writeText(draftId, 'beats.pulse', JSON.stringify(manifest)),
    ),
  );

  const titleCard = await renderTitleCard(
    await readTitleCard(draftId, segments, durationMs),
    video.uri,
  );
  const thumb = new File(dir, 'thumbnail.jpg');
  if (await writeUploadThumbnail(thumb, video.uri, titleCard)) {
    parts.push(
      part('thumbnail', Crypto.randomUUID(), {
        file: `${sendDirRelPath(draftId)}/thumbnail.jpg`,
        bytes: thumb.size ?? 0,
      }),
    );
  }

  // The host supplies the endpoint later. Freeze just the public inputs now so the published
  // file and legacy parts describe the same Send, even if the app is killed before negotiation.
  const metadata = await readPublishedMetadata(draftId, Crypto.randomUUID(), durationMs, segments);
  const lines = captions.lines.map(({ t0, t1, text, words }) => ({
    t0,
    t1,
    text,
    words: words?.map(({ t0, t1, text }) => ({ t0, t1, text })),
  }));
  const snapshot: PublicationSnapshot = {
    metadata,
    captions: { y: captions.y, lines },
  };
  writeText(draftId, 'publication.json', JSON.stringify(snapshot));
  parts.push({
    ...part('video', null, { file: videoRel, bytes: videoBytes }),
    ...(titleCard && { hasTitleCard: true }),
    publication: { mode: 'pending' },
  });
  return { parts, bytesTotal: videoBytes };
}

type PublicationSnapshot = {
  metadata: PublishedMetadata;
  captions: { lines: TranscriptLine[]; y: number | null };
};

// A killed process leaves its file but releases this in-memory ownership. Use absolute URIs so
// another draft or account packing at the same time has an independent working file.
const activePackingFiles = new Set<string>();

/** Legacy hosts still need their related files. Their MP4 gets just the approved artwork. */
export async function packSendFile(
  draftId: string,
  video: UploadPart,
  signal: AbortSignal,
  mode: 'mp4-v1' | 'cover' = 'mp4-v1',
) {
  const dir = sendDir(draftId);
  for (const entry of dir.list()) {
    if (
      entry instanceof File &&
      /^packing-.*\.tmp$/.test(entry.name) &&
      !activePackingFiles.has(entry.uri)
    ) {
      entry.delete();
    }
  }
  const { metadata, captions } = JSON.parse(
    new File(dir, 'publication.json').textSync(),
  ) as PublicationSnapshot;
  const name = `${mode === 'cover' ? 'cover' : 'published'}-${metadata.publicationId}.mp4`;
  const destination = new File(dir, name);
  if (!destination.exists) {
    // A final name means the complete file was closed and renamed. A kill during packing leaves
    // only a temporary file. Never resume a TUS upload from partially written publication bytes.
    const temporary = new File(dir, `packing-${Crypto.randomUUID()}.tmp`);
    const temporaryUri = temporary.uri; // Expo updates the File's URI when moveSync succeeds.
    activePackingFiles.add(temporaryUri);
    try {
      const thumb = new File(dir, 'thumbnail.jpg');
      if (video.hasTitleCard && (!thumb.exists || thumb.size > TITLE_CARD_MAX_BYTES))
        throw new Error('The saved title card is missing or too large.');
      const titleCard = video.hasTitleCard ? thumb.bytesSync() : undefined;
      if (mode === 'cover' && !titleCard) throw new Error('Missing title card.');
      await writePublishedMp4({
        ...(mode === 'cover' && titleCard ? { titleCard } : { ...metadata, captions, titleCard }),
        source: new File(absolutize(video.file)),
        destination: temporary,
        signal,
      });
      if (signal.aborted) throw new Error('MP4 publication was cancelled.');
      if (destination.exists) temporary.delete();
      else temporary.moveSync(destination);
    } catch (error) {
      if (temporary.exists) temporary.delete();
      throw error;
    } finally {
      activePackingFiles.delete(temporaryUri);
    }
  }
  return {
    mode,
    file: `${sendDirRelPath(draftId)}/${name}`,
    bytes: destination.size,
  };
}
