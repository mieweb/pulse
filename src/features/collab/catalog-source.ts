import { File } from 'expo-file-system';

import { readEditorLink } from '@/db/editor-link';
import type { CatalogSource } from '@/features/library-catalog/catalog';
import { withDocuments, type DocumentReader } from '@/features/library-catalog/documents';
import { beatDisplayName } from '@/utils/beat-name';
import { documentDir } from '@/utils/storage-root';
import { PulseDocument } from './document';
import { beatMetadata, liveAssets, referencedAssets } from './editor-metadata';
import { digest } from './replica';

const documentMarker = /^format: pulse-document\r?$/m;

// Only a live local checkpoint for this exact personal revision can open the ordinary
// editor. Ignore stale or damaged links, and never derive row IDs from folder names.
function personalEditor(id: string, revision: string) {
  return () => {
    try {
      const link = readEditorLink(id);
      if (
        link?.personal &&
        !link.left &&
        link.writerId === id &&
        digest([...link.history].sort().join('')) === revision
      )
        return { draftId: link.draftId, clips: new Map(link.clips) };
    } catch {
      // Keep the verified document browsable without allowing edits.
    }
  };
}

// This reader is scoped to working documents identified by the scanner. Transfer archives
// have their own supplemental pulse.yaml. Neither loose files nor backups grant edit access.
export const readDocument: DocumentReader = (location, id, previous) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || location !== `drafts/${id}/pulse.yaml`)
    throw new Error('Invalid document location');
  const file = new File(documentDir(), location);
  const readCurrent = () => (file.exists ? file.textSync() : null);
  const yaml = readCurrent();
  if (yaml === null || !documentMarker.test(yaml)) {
    // A truncated manifest may have lost even its marker. The previous marker
    // only identifies a candidate. PulseDocument.open still verifies the cut.
    const recovery = new File(file.parentDirectory, 'pulse.yaml.previous');
    if (!recovery.exists || !documentMarker.test(recovery.textSync())) return null;
  }
  // Hash the exact manifest. A hand-edited title can leave the history digest unchanged.
  const revision = yaml === null ? null : digest(yaml);
  if (revision === previous) return 'unchanged';
  const doc = PulseDocument.open(file.parentDirectory);
  if (readCurrent() !== yaml) throw new Error('Unverified document revision');
  // Ask the transfer/replication enumerator for each owner separately. Narration belongs
  // to the project, while stills, baked originals and stabilization sources belong to beats.
  const manifest = doc.revision;
  return {
    id: manifest.id,
    title: manifest.title || 'Untitled',
    revision: doc.recovered || revision === null ? manifest.revision : revision,
    recovered: doc.recovered,
    localEditor:
      !manifest.owner && !doc.recovered ? personalEditor(id, manifest.revision) : undefined,
    assetIds: referencedAssets({ ...manifest, beats: [] }),
    beats: manifest.beats.map((beat, index) => ({
      id: beat.id,
      title:
        beat.title.trim() || beatDisplayName(beatMetadata(beat.editor)?.label || String(index + 1)),
      durationMs: beat.durationMs,
      // Early local documents used opaque IDs before editor metadata and hashed media.
      assetIds:
        !manifest.owner && beat.editor === undefined
          ? [beat.assetId]
          : liveAssets({ ...manifest, editor: undefined, beats: [beat] }),
    })),
  };
};

// Asset IDs name immutable files inside this document. Never look for a matching basename
// elsewhere in the library. A remote asset can be listed before the corresponding file arrives.
const projectsWithDocuments = withDocuments(readDocument, (assetId, id) =>
  /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(assetId) ? `drafts/${id}/media/${assetId}` : null,
);

export const librarySource: CatalogSource = async (files, signal, scan) => {
  const projects = await projectsWithDocuments(files, signal, scan);
  // Keep the local editor's row as a fallback if the working document is
  // unavailable. Once verified, the document supplies the authoritative beats.
  const projections = new Set<string>();
  for (const project of projects) {
    if (!project.location.endsWith('/pulse.yaml')) continue;
    try {
      const link = readEditorLink(project.id);
      if (link && !link.left) projections.add(link.draftId);
    } catch {
      // Without a verified checkpoint, keep the document and all potential editor rows.
    }
  }
  return projects.filter(
    (project) => project.location.endsWith('/pulse.yaml') || !projections.has(project.id),
  );
};
