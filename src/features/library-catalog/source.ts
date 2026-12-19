import { asc, desc } from 'drizzle-orm';

import { db } from '@/db/client';
import { liveSegmentMediaPaths } from '@/db/media-refs';
import { clipTranscripts, drafts, segments, voiceoverTakes } from '@/db/schema';
import { beatDisplayName } from '@/utils/beat-name';

import type { CatalogAsset, CatalogBeat, CatalogSource } from './catalog';

// Legacy rows have no asset IDs. Use their exact relative paths only within this projection.
// A document source can retain an ID even before its local file has arrived.
function reference(path: string): CatalogAsset {
  return { id: path, path };
}

/** Select only project and media summary fields. Never open an editor, repair media or read host data. */
export const currentProjects: CatalogSource = async () =>
  db.transaction((tx) => {
    const projects = tx
      .select({ id: drafts.id, name: drafts.name, modified: drafts.lastModified })
      .from(drafts)
      .orderBy(desc(drafts.lastModified), asc(drafts.id))
      .all();
    const clips = tx
      .select({
        id: segments.id,
        draftId: segments.draftId,
        title: segments.title,
        label: segments.label,
        duration: segments.durationMs,
        edited: segments.editedDurationMs,
        hold: segments.holdEndMs,
        originalFilename: segments.originalFilename,
        editedFilename: segments.editedFilename,
        stillImage: segments.stillImage,
        stabilizationSource: segments.stabilizationSource,
        thumbnail: segments.thumbnail,
        captionEdit: segments.captionEdit,
      })
      .from(segments)
      .orderBy(asc(segments.draftId), asc(segments.order))
      .all();
    const timed = new Map<string, string[]>();
    for (const { id, path } of tx
      .select({ id: clipTranscripts.segmentId, path: clipTranscripts.file })
      .from(clipTranscripts)
      .all()) {
      const paths = timed.get(id) ?? [];
      paths.push(path);
      timed.set(id, paths);
    }
    const takes = new Map<string, CatalogAsset[]>();
    for (const { id, path } of tx
      .select({ id: voiceoverTakes.draftId, path: voiceoverTakes.filename })
      .from(voiceoverTakes)
      .all()) {
      const assets = takes.get(id) ?? [];
      assets.push(reference(path));
      takes.set(id, assets);
    }
    const beats = new Map<string, CatalogBeat[]>();
    for (const clip of clips) {
      const list = beats.get(clip.draftId) ?? [];
      const paths = liveSegmentMediaPaths([clip], timed.get(clip.id));
      const required = [
        clip.originalFilename,
        clip.editedFilename,
        clip.stillImage,
        clip.stabilizationSource,
      ];
      list.push({
        id: clip.id,
        title: beatDisplayName(clip.label || String(list.length + 1), clip.title),
        durationMs: (clip.edited ?? clip.duration) + (clip.hold ?? 0),
        assets: Array.from(paths, (path) => ({
          ...reference(path),
          optional: !required.includes(path),
        })),
      });
      beats.set(clip.draftId, list);
    }
    return projects.map(({ id, name, modified }) => ({
      id,
      title: name || 'Untitled',
      location: `drafts/${id}`,
      revision: String(modified),
      beats: beats.get(id) ?? [],
      assets: takes.get(id) ?? [],
    }));
  });
