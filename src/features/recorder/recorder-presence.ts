import type { ClipAnchor } from '@/core/clip-anchor';
import type { DraftContext } from '@/db/drafts';
import { createPresence } from '@/utils/presence';

/** What a mounted recorder screen says of itself, read when asked (never cached). */
export type MountedRecorder = {
  /** Stop and save the take. False keeps the recorder mounted for photo review or retry. */
  finalize(): Promise<boolean>;
  /** A photo or its narration still needs review, recording or saving before leaving. */
  hasPendingStill(): boolean;
  /** The place a link opened it for, if one did. */
  place(): DraftContext | null;
  /** The draft it is on; `null` while it hasn't made one yet. */
  draftId(): string | null;
  /** The draft it is on, made now if it hasn't made one yet. */
  ensureDraft(): Promise<string>;
  /** Where its clips go in the draft now (its insert cursor). */
  insertAnchor(): ClipAnchor;
  /** Whether it is the screen on top, with nothing presented over it. */
  focused(): boolean;
};

/**
 * The recorder screens mounted right now — for navigation that replaces the recorder from outside
 * it (a link opening its place's recorder, see `open-recorder.ts`): to save its in-flight take
 * first, the way the recorder's close button does, to wait for its camera to be released, and to
 * tell when the recorder a link asks for is the one already on screen.
 */
const presence = createPresence();
const recorders = new Set<MountedRecorder>();

/** Called by a mounted recorder; the returned function unregisters it on unmount. */
export function registerRecorder(recorder: MountedRecorder): () => void {
  recorders.add(recorder);
  const leave = presence.enter();
  return () => {
    recorders.delete(recorder);
    leave();
  };
}

/** External navigation can leave only once every mounted recorder says it is safe. */
export async function finalizeRecorders(): Promise<boolean> {
  const results = await Promise.allSettled([...recorders].map((recorder) => recorder.finalize()));
  return results.every((result) => result.status === 'fulfilled' && result.value);
}

export function recorderHasPendingStill(): boolean {
  return [...recorders].some((recorder) => recorder.hasPendingStill());
}

/** Resolves once no recorder is mounted (its camera released), or after `timeoutMs`. */
export function recordersGone(timeoutMs: number): Promise<void> {
  return presence.whenGone(timeoutMs);
}

/** The recorder on top of the stack, if one is: its place and the draft it is on. */
export function recorderOnScreen(): {
  place: DraftContext | null;
  draftId: string | null;
  ensureDraft: () => Promise<string>;
  insertAnchor: () => ClipAnchor;
} | null {
  for (const recorder of recorders) {
    if (recorder.focused()) {
      return {
        place: recorder.place(),
        draftId: recorder.draftId(),
        ensureDraft: () => recorder.ensureDraft(),
        insertAnchor: () => recorder.insertAnchor(),
      };
    }
  }
  return null;
}
