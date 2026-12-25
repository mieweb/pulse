import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';

import { anchorFromRouteParam, anchorToRouteParam, type ClipAnchor } from '@/core/clip-anchor';
import { ScreenFocusProvider } from '@/core/navigation/focus';
import type { EditorView } from '@/db/settings';
import { usePairedMac } from '@/features/desktop-remote/use-paired-mac';
import { EditorScreen } from '@/features/editor/editor-screen';
import { isAiEditingEnabled } from '@/features/ai-edit/enabled';
import { rememberCaptureProject } from '@/features/screen-capture/active-project';
import { screenCapturePort } from '@/features/screen-capture/screen-capture';
import { usePlaceLabels } from '@/features/upload/pairing/use-destinations';
import { useMediaClipboard } from '@/shell/standalone/media-clipboard';
import { automaticPictureInPicture } from '@/shell/standalone/picture-in-picture';

/** Back to the library or the recorder that opened this editor; links fall back to Home. */
const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
const openExport = (draftId: string) => router.push({ pathname: '/export', params: { draftId } });
/** Record a clip here: the recorder for this draft, its cursor at `anchor`; its Edit comes back. */
const addClips = (draftId: string, anchor: ClipAnchor) =>
  router.push({
    pathname: '/recorder',
    params: { draftId, returnTo: 'editor', anchor: anchorToRouteParam(anchor) },
  });
const recordMac = (draftId: string, anchor: ClipAnchor) =>
  router.push({
    pathname: '/desktop-remote',
    params: { draftId, returnTo: 'editor', anchor: anchorToRouteParam(anchor) },
  });
const openAiEdit = (draftId: string) => router.push({ pathname: '/ai-edit', params: { draftId } });

const asView = (v: string | undefined): EditorView | undefined =>
  v === 'clips' || v === 'timeline' ? v : undefined;

/**
 * The editor route: reads the params (`anchor`, `anchorToRouteParam`'s, is where the recorder's
 * insert cursor was on its Edit; `clipId` a clip tapped there), maps the screen's exits to router pushes (stable, so a
 * re-render never hands the screen new callbacks) and tells it whether it is the one on top.
 */
export default function EditorRoute() {
  const { draftId, clipId, narrateStillId, playOnOpen, view, anchor, reviewCut, reviewMs } =
    useLocalSearchParams<{
      draftId: string;
      clipId?: string;
      narrateStillId?: string;
      playOnOpen?: string;
      view?: string;
      anchor?: string;
      reviewCut?: string;
      reviewMs?: string;
    }>();
  // Read once, as the editor places its playhead once.
  const [openAnchor] = useState(() => (anchor ? anchorFromRouteParam(anchor) : undefined));
  const focused = useIsFocused();
  const mediaClipboard = useMediaClipboard(focused);
  const pairedMac = usePairedMac();
  useEffect(() => {
    if (focused && draftId) rememberCaptureProject(draftId);
  }, [focused, draftId]);
  const openModelSheet = useCallback(
    () => router.push({ pathname: '/on-device-ai', params: { draftId } }),
    [draftId],
  );
  const placeLabels = usePlaceLabels();
  const aiEditing = isAiEditingEnabled();
  const reviewDurationMs = Number(reviewMs);
  return (
    <ScreenFocusProvider focused={focused}>
      <EditorScreen
        draftId={draftId}
        allowEmpty
        automaticPictureInPicture={automaticPictureInPicture}
        clipId={clipId}
        narrateStillId={narrateStillId}
        playOnOpen={playOnOpen === '1' || playOnOpen === 'fullScreen'}
        startFullScreen={playOnOpen === 'fullScreen'}
        anchor={openAnchor}
        view={asView(view)}
        reviewCut={
          aiEditing && reviewCut && Number.isFinite(reviewDurationMs) && reviewDurationMs > 0
            ? { id: reviewCut, durationMs: reviewDurationMs }
            : undefined
        }
        onClose={close}
        onExport={openExport}
        onAiEdit={aiEditing ? openAiEdit : undefined}
        onAddClips={addClips}
        onRecordMac={pairedMac ? recordMac : undefined}
        // Screen recording is the Pulse app's: the embed's editor has no Record screen.
        mediaClipboard={mediaClipboard}
        screenCapture={screenCapturePort}
        onOpenModelSheet={openModelSheet}
        placeLabels={placeLabels}
      />
    </ScreenFocusProvider>
  );
}
