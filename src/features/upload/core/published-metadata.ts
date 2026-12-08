import * as Crypto from 'expo-crypto';

import { draftDescriptionQuery, getDraftName } from '@/db/drafts';
import { installationId } from '@/db/local-settings';
import type { Segment } from '@/db/schema';
import type { PublishedMetadata } from '@/features/export/published-xmp';

import { buildBeatManifest } from './beat-manifest';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Older imports can have local text keys. A SHA-256 name-based UUIDv8 keeps those keys private. */
async function publicId(localId: string, parentPulse?: string): Promise<string> {
  if (UUID.test(localId)) return localId.toLowerCase();
  // Unrelated legacy libraries can both contain e.g. "draft-1". Scope that ID to this install.
  // A beat can use the public Pulse UUID as its namespace, including after project transfer.
  const scope = parentPulse ? ['beat', parentPulse] : ['pulse', installationId()];
  const hash = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    JSON.stringify(['pulse-mp4-v1', ...scope, localId]),
  );
  const variant = ((parseInt(hash[16], 16) & 3) | 8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** A generated description can reflect speech from an earlier cut. Publish only an authored one. */
export async function readPublishedText(
  draftId: string,
): Promise<Pick<PublishedMetadata, 'title' | 'description'>> {
  const [title, [draft]] = await Promise.all([
    getDraftName(draftId),
    draftDescriptionQuery(draftId),
  ]);
  return { title, description: draft?.descriptionGenerated === false ? draft.description : null };
}

/** Only authored text and playable ranges on the finished movie belong in a publication. */
export async function readPublishedMetadata(
  draftId: string,
  publicationId: string,
  durationMs: number,
  segments: Segment[],
): Promise<PublishedMetadata> {
  const [pulseId, text] = await Promise.all([publicId(draftId), readPublishedText(draftId)]);
  const { beats } = buildBeatManifest(segments, durationMs);
  return {
    pulseId,
    publicationId,
    ...text,
    beats: await Promise.all(
      beats
        .filter((beat) => beat.endMs > beat.startMs)
        .map(async ({ segmentId, order, startMs, endMs }) => ({
          segmentId: await publicId(segmentId, pulseId),
          title: segments[order].title,
          startMs,
          endMs,
        })),
    ),
  };
}
