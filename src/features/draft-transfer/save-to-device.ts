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
const DOCUMENTS_URI =
  'content://com.android.externalstorage.documents/document/primary%3ADocuments';

/** Bytes per read and write: a backup can be gigabytes, so it's copied a piece at a time. */
const CHUNK_BYTES = 4 * 1024 * 1024;

/** expo-file-system's `PickerCancelledException` message, the same in every build. */
const PICKER_CANCELLED_MESSAGE = 'The file picker was cancelled by the user';

/**
 * Whether the folder picker rejected because the person backed out of it. Expo infers the code
 * from the exception's class name, so a minified (release) build reports a renamed code such as
 * `ERR_Z`; the message survives minification, so it is matched too. Expo wraps it as
 * "Call to function … has been rejected.\n→ Caused by: <message>", so it's the message's end.
 */
export function isPickerCancel(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === 'ERR_PICKER_CANCELLED' ||
    (typeof code === 'string' &&
      typeof message === 'string' &&
      message.endsWith(PICKER_CANCELLED_MESSAGE))
  );
}

/** Android's own storage provider: its document ids are `<volume>:<path>`. */
const EXTERNAL_STORAGE = 'content://com.android.externalstorage.documents/';

/**
 * The last name in a document or tree URI, as the person sees it. A storage URI's id is encoded
 * whole (`primary%3ADocuments%2Fpulse-x.pulse`), so it's decoded, then the part after the last
 * `/` (or after the volume's `:` at the top of an external-storage volume) is the name. Other
 * providers may use opaque ids (`msf:123`), which aren't names: `null` then.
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
  let name: string;
  if (slash >= 0) name = decoded.slice(slash + 1);
  else if (uri.startsWith(EXTERNAL_STORAGE)) name = decoded.slice(decoded.indexOf(':') + 1);
  else if (uri.startsWith('file:')) name = decoded;
  else return null;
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
 *
 * Each piece is appended with `write`, which opens and closes its own stream, not through a write
 * handle: on a `content://` document, expo-file-system 57's handle keeps only the channel and
 * drops the file descriptor's owner, so a garbage collection during a long copy closes the
 * descriptor under it ("Bad file descriptor"). The source is a cache file, whose handle is safe.
 */
export async function saveIntoFolder(sourceUri: string, folder: Directory): Promise<string> {
  const source = new File(sourceUri);
  const expected = source.size;
  const target = folder.createFile(source.name, SAVE_MIME_TYPE);
  try {
    const reader = source.open(FileMode.ReadOnly);
    try {
      let copied = 0;
      for (;;) {
        const bytes = reader.readBytes(CHUNK_BYTES);
        if (bytes.length === 0) break;
        target.write(bytes, { append: true });
        copied += bytes.length;
        await nextTick();
      }
      if (copied !== expected) throw new Error('The file was not saved whole. Try again.');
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

/** What was saved, for the toast: the file's name and the folder's, when it has one. */
export type Saved = { name: string; folder: string | null };

/**
 * Pick a folder, then build the `.pulse` file and save it there. The folder comes first, so
 * backing out of it costs nothing and leaves no file: `null` then. The built file in the cache is
 * removed afterwards, saved or not: a library backup can be as large as the library.
 */
export async function saveToDevice(build: () => Promise<string>): Promise<Saved | null> {
  const folder = await pickSaveFolder();
  if (!folder) return null;
  const uri = await build();
  try {
    const name = await saveIntoFolder(uri, folder);
    return { name, folder: displayName(folder.uri) };
  } finally {
    try {
      const built = new File(uri);
      if (built.exists) built.delete();
    } catch {}
  }
}

/** The success toast: where it went, then the file's name. */
export const savedToast = ({ name, folder }: Saved) => ({
  title: folder ? `Saved to ${folder}` : 'Saved to device',
  message: name,
});
