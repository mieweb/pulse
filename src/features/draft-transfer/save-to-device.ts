import { Directory, File, FileMode } from 'expo-file-system';

/**
 * Save to device is Android only. Android's share sheet has no Files target for a zip, so a
 * `.pulse` couldn't stay on the phone; iOS's share sheet already offers Save to Files.
 */
export const canSaveToDevice = (os: string): boolean => os === 'android';

/**
 * The type the new document is created with. Not `application/zip`: Android's storage provider
 * adds the type's own extension when the name's doesn't match it, so `x.pulse` would be saved as
 * `x.pulse.zip`. With the generic type it keeps the name as given.
 */
export const SAVE_MIME_TYPE = 'application/octet-stream';

/** The folder picker opens here: the root of storage and Download can't be picked on Android 11+. */
const DOCUMENTS_URI = 'content://com.android.externalstorage.documents/document/primary%3ADocuments';

/** Bytes per read and write: a backup can be gigabytes, so it's copied a piece at a time. */
const CHUNK_BYTES = 4 * 1024 * 1024;

/** The folder picker rejects with this code when the person backs out of it. */
export function isPickerCancel(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ERR_PICKER_CANCELLED'
  );
}

/**
 * The last name in a document or tree URI, as the person sees it. A storage URI's id is encoded
 * whole (`primary%3ADocuments%2Fpulse-x.pulse`), so it's decoded, then the part after the last
 * `/` (or after the volume's `:` at the top of a volume) is the name.
 */
export function displayName(uri: string): string | null {
  const segment = uri.replace(/\/+$/, '').split('/').pop() ?? '';
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  const slash = decoded.lastIndexOf('/');
  const name = slash >= 0 ? decoded.slice(slash + 1) : decoded.slice(decoded.indexOf(':') + 1);
  return name || null;
}

/** Ask for a folder to save into. `null` when the person cancels. */
export async function pickSaveFolder(): Promise<Directory | null> {
  try {
    return await Directory.pickDirectoryAsync(DOCUMENTS_URI);
  } catch (e) {
    if (isPickerCancel(e)) return null;
    throw e;
  }
}

/** Let the screen draw between pieces of a long copy. */
const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Copy a file into a picked folder as a new document of the same name, a piece at a time, never
 * the whole archive in memory. A copy that fails is removed, so no partial file is left. Returns
 * the saved name (the provider adds ` (1)` when the folder already has one).
 */
export async function saveIntoFolder(sourceUri: string, folder: Directory): Promise<string> {
  const source = new File(sourceUri);
  const expected = source.size;
  const target = folder.createFile(source.name, SAVE_MIME_TYPE);
  try {
    const reader = source.open(FileMode.ReadOnly);
    try {
      const writer = target.open(FileMode.WriteOnly);
      try {
        let copied = 0;
        for (;;) {
          const bytes = reader.readBytes(CHUNK_BYTES);
          if (bytes.length === 0) break;
          writer.writeBytes(bytes);
          copied += bytes.length;
          await nextTick();
        }
        if (copied !== expected) throw new Error('The file was not saved whole. Try again.');
      } finally {
        writer.close();
      }
    } finally {
      reader.close();
    }
  } catch (e) {
    try {
      target.delete();
    } catch {}
    throw e;
  }
  return displayName(target.uri) ?? source.name;
}
