import { Directory, File } from 'expo-file-system';

import { documentDir } from '@/utils/storage-root';

/** A library backup's database, staged by `restoreLibraryBackup` for the next launch. */
export const PENDING_RESTORE = 'restore-pending.db';
/**
 * A library backup's files that differ from ones already on the phone, staged by
 * `restoreLibraryBackup` and moved into place at launch, after the database, so the library never
 * pairs old rows with a restored file (or the reverse). Laid out like the documents folder.
 */
export const pendingMediaDir = () => new Directory(documentDir(), '.pulse-pending-media');
/** The applied backup still needs its previous private documents moved out of discovery. */
export const pendingDocumentRetirement = () => new File(documentDir(), '.pulse-pending-documents');
