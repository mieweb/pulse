import { router } from 'expo-router';

import { anchorToRouteParam } from '@/core/clip-anchor';
import type { RecorderCloseResult, RecorderEditAt } from '@/features/recorder/contract';

export type ExportCheck = 'checking' | 'retry' | 'ready' | { projectId: string };

const POLICY = { allowShare: true, allowSaveToPhotos: true };
const NO_NEW_OUTPUTS = { allowShare: false, allowSaveToPhotos: false };

/** Keep progress, Cancel and locked Close available even if the upload itself
 * prevents newer edits from reaching the timeline. Only a verified cut can be shared. */
export function exportDestination(check: ExportCheck, uploading: boolean) {
  if (check === 'ready') return { policy: POLICY };
  if (uploading) return { policy: NO_NEW_OUTPUTS };
  return check;
}

/** The stack as this route sees it: enough to tell which screen is under this one. */
type StackState = { index: number; routes: readonly { name: string; params?: object }[] };

/** Whether the screen right under the one on top is an editor for `draftId`. */
export function editorBelow(state: StackState | undefined, draftId: string): boolean {
  const below = state?.routes[state.index - 1];
  return (
    below?.name === 'editor' &&
    (below.params as { draftId?: string } | undefined)?.draftId === draftId
  );
}

/**
 * Close a presented screen (recorder / export) reliably.
 *
 * `router.back()` dispatches GO_BACK, which throws "The action 'GO_BACK' was not
 * handled by any navigator" when the screen is the ROOT of the stack — e.g. a cold
 * start or dev fast-refresh that lands straight on /recorder, with no /index beneath
 * it to pop to. Guard on canGoBack() and otherwise reset to home so the X always works.
 */
export function closeToHome() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

/** Finish a new project in Edit. Closing that editor should lead back to the library. */
export function closeBlankProject({ draftId, hasClips }: RecorderCloseResult) {
  if (draftId && hasClips) router.replace({ pathname: '/editor', params: { draftId } });
  else closeToHome();
}

/** Preserve a visible recorder's draft and insert point. Coalesce taps queued from another screen. */
export function openRecorderFromControl(pathname: string) {
  if (pathname !== '/recorder' && pathname !== '/capture-beat') router.navigate('/capture-beat');
}

/**
 * The params of an editor the recorder's Edit opens (src/app/editor.tsx reads them): on the clip
 * tapped, else at the insert cursor (`anchorToRouteParam`).
 */
export function editorParams(draftId: string, at: RecorderEditAt): Record<string, string> {
  // Play the full project. A clipId by itself would zoom the editor in on just one beat.
  if ('play' in at) return { draftId, playOnOpen: '1' };
  return 'clipId' in at
    ? { draftId, clipId: at.clipId, ...(at.voiceover ? { narrateStillId: at.clipId } : {}) }
    : { draftId, anchor: anchorToRouteParam(at.anchor) };
}
