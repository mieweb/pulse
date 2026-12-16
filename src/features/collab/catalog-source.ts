import { File } from 'expo-file-system';

import { withDocuments, type DocumentReader } from '@/features/library-catalog/documents';
import { documentDir } from '@/utils/storage-root';
import { PulseDocument } from './document';
import { digest } from './replica';

// This reader is scoped to working documents identified by the scanner. Transfer archives
// have their own supplemental pulse.yaml. Neither loose files nor backups grant edit access.
export const readDocument: DocumentReader = (location, id, previous) => {
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || location !== `drafts/${id}/pulse.yaml`)
    throw new Error('Invalid document location');
  const file = new File(documentDir(), location);
  const yaml = file.textSync();
  if (!/^format: pulse-document\r?$/m.test(yaml)) {
    if (previous) throw new Error('Document marker has disappeared');
    return null;
  }
  // Hash the exact manifest. A hand-edited title can leave the history digest unchanged.
  const revision = digest(yaml);
  if (revision === previous) return 'unchanged';
  const doc = PulseDocument.open(file.parentDirectory);
  if (doc.recovered || file.textSync() !== yaml) throw new Error('Unverified document revision');
  return { ...doc.revision, revision };
};

// Asset IDs name immutable files inside this document. Never look for a matching basename
// elsewhere in the library. A remote asset can be listed before the corresponding file arrives.
export const librarySource = withDocuments(readDocument, (assetId, id) =>
  /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(assetId) ? `drafts/${id}/media/${assetId}` : null,
);
