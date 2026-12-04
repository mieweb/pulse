import { getSetting, setSetting } from '@/db/settings';

const KEY = 'pairing.handledLinks';

/** How many upload ids are remembered: far more than a person opens between two launches. */
const MAX_REMEMBERED = 200;

/** What a link for a place came to: it was paired, or its server refused its token. */
export type LinkOutcome = 'paired' | 'refused';

/** How a refused link's upload id is stored; a paired one is stored as it is. */
const REFUSED = 'refused:';
const entryFor = (artifactId: string, outcome: LinkOutcome) =>
  outcome === 'refused' ? REFUSED + artifactId : artifactId;
/** How a link whose native return the person declined is stored, beside its outcome. */
const RETURN_DECLINED = 'return-declined:';

/** The stored list, oldest first; anything unreadable is an empty one. */
export function parseHandled(value: string | null | undefined): string[] {
  try {
    const list: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** `list` with `entry` as its newest, the oldest dropped past `MAX_REMEMBERED`. */
export function withHandled(list: readonly string[], entry: string): string[] {
  return [...list.filter((id) => id !== entry), entry].slice(-MAX_REMEMBERED);
}

/**
 * What became of the link with this upload id, if it was a link for a place that Pulse paired or
 * that its server refused; `null` for one it has never dealt with. Kept across launches, in the
 * settings table, because the link an app was launched with can be handed to it again: Android
 * gives a relaunch from Recents the intent that first started the app, long after that link was
 * used. Such a link is not paired a second time (see `screenLink`).
 *
 * An upload id is in the link and in `upload_destinations` in the clear; it is no secret.
 */
export async function handledLinkOutcome(artifactId: string): Promise<LinkOutcome | null> {
  const list = parseHandled(await getSetting(KEY));
  if (list.includes(artifactId)) return 'paired';
  return list.includes(REFUSED + artifactId) ? 'refused' : null;
}

/**
 * Whether the person chose "Connect without return" for the link with this upload id. Kept with
 * the outcomes, for the same reason: a link the place holds asks about a native return it never
 * registered (`screenLink`), and Android hands the launch link back on every relaunch from
 * Recents, so without this the same question came back each time after it was answered.
 */
export async function returnDeclined(artifactId: string): Promise<boolean> {
  return parseHandled(await getSetting(KEY)).includes(RETURN_DECLINED + artifactId);
}

// Each write reads the list and writes it back, so they go one at a time.
let writeQueue: Promise<unknown> = Promise.resolve();

/** Add `entry` to the stored list, dropping `replaces` if it is there. */
function remember(entry: string, replaces?: string): Promise<void> {
  const result = writeQueue.then(async () => {
    const list = parseHandled(await getSetting(KEY));
    if (list[list.length - 1] === entry) return;
    const rest = replaces === undefined ? list : list.filter((id) => id !== replaces);
    await setSetting(KEY, JSON.stringify(withHandled(rest, entry)));
  });
  writeQueue = result.catch(() => {});
  return result;
}

/** Remember what the link for this upload id came to. */
export function rememberHandledLink(artifactId: string, outcome: LinkOutcome): Promise<void> {
  const other = outcome === 'paired' ? 'refused' : 'paired';
  return remember(entryFor(artifactId, outcome), entryFor(artifactId, other));
}

/**
 * Remember that the person declined the native return of the link with this upload id. It sits
 * beside the link's outcome and changes neither.
 */
export function rememberReturnDeclined(artifactId: string): Promise<void> {
  return remember(RETURN_DECLINED + artifactId);
}
