import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { Modal } from 'react-native';

import { anchorFromRouteParam, anchorToRouteParam, type ClipAnchor } from '@/core/clip-anchor';
import { ScreenFocusProvider } from '@/core/navigation/focus';
import type { EditorView } from '@/db/settings';
import { sharing } from '@/features/collab/sharing';
import { personalHistory } from '@/features/collab/working-documents';
import { SharingScreen, type SharingEntry } from '@/features/collab/sharing-screen';
import {
  isLinked,
  projectForDraft,
  sharingIssue,
  sharingLabel,
} from '@/features/collab/sharing-view';
import { usePairedMac } from '@/features/desktop-remote/use-paired-mac';
import type { TitleCardEntry } from '@/features/editor/contract';
import { TitleCardPicker } from '@/features/editor/title-card-picker';
import { EditorScreen } from '@/features/editor/editor-screen';
import { isAiEditingEnabled } from '@/features/ai-edit/enabled';
import { rememberCaptureProject } from '@/features/screen-capture/active-project';
import { screenCapturePort } from '@/features/screen-capture/screen-capture';
import { usePlaceLabels } from '@/features/upload/pairing/use-destinations';
import { useMediaClipboard } from '@/shell/standalone/media-clipboard';
import { automaticPictureInPicture } from '@/shell/standalone/picture-in-picture';

/** Back to the library or the recorder that opened this editor; links fall back to Home. */
const close = () => (router.canGoBack() ? router.back() : router.replace('/'));
const openSource = (draftId: string, clipId: string) =>
  router.push({ pathname: '/editor', params: { draftId, clipId, playOnOpen: '1' } });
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

function useSharedEditorPresence(
  roomId: string | undefined,
  draftId: string,
  showingSharing: boolean,
) {
  const presence = useMemo(
    () => (roomId ? sharing.editorPresence(roomId, draftId) : undefined),
    [roomId, draftId],
  );
  // The sheet belongs to this editor, but covers the timeline and pauses its transport.
  useLayoutEffect(() => {
    if (!presence || !showingSharing) return;
    presence.port.setLocal({ activity: 'viewing' });
    return () => presence.port.setLocal(null);
  }, [presence, showingSharing]);
  return presence;
}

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
  const { projects } = useSyncExternalStore(
    sharing.subscribe,
    sharing.getSnapshot,
    sharing.getSnapshot,
  );
  const project = projectForDraft(projects, draftId);
  const privateHistory = useMemo(
    () => (draftId && (!project || !isLinked(project)) ? personalHistory(draftId) : undefined),
    [draftId, project],
  );
  const [cardEntry, setCardEntry] = useState<TitleCardEntry | null>(null);
  const [access, setAccess] = useState<SharingEntry | null>(null);
  const roomId = project && !project.left && !project.recovered ? project.id : undefined;
  const presence = useSharedEditorPresence(roomId, draftId, focused && !!access);
  const showSharing = useCallback(
    (title: string) => {
      // Re-read after the editor has flushed its writes. Access may have changed in the meantime.
      const current = projectForDraft(sharing.getSnapshot().projects, draftId);
      setAccess(
        current && isLinked(current)
          ? { kind: 'manage', projectId: current.id }
          : { kind: 'create', draftId, title },
      );
    },
    [draftId],
  );
  const closeSharing = useCallback(() => setAccess(null), []);
  const mediaClipboard = useMediaClipboard(focused);
  const pairedMac = usePairedMac();
  useEffect(() => {
    if (focused && draftId && !project?.recovered) rememberCaptureProject(draftId);
  }, [focused, draftId, project?.recovered]);
  const openModelSheet = useCallback(
    () => router.push({ pathname: '/on-device-ai', params: { draftId } }),
    [draftId],
  );
  const placeLabels = usePlaceLabels();
  const aiEditing = isAiEditingEnabled();
  const reviewDurationMs = Number(reviewMs);
  // A beat link or restored route can bypass Home's read-only recovery card.
  if (project?.recovered)
    return (
      <SharingScreen
        entry={{ kind: 'manage', projectId: project.id }}
        onClose={close}
        onOpenDraft={close}
      />
    );
  return (
    <ScreenFocusProvider focused={focused && !access && cardEntry === null}>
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
        onOpenSource={openSource}
        onExport={openExport}
        onTitleCard={setCardEntry}
        documentHistory={
          project?.hasSharedHistory
            ? {
                rows: () => sharing.historyRows(project.id),
                restore: (key) => sharing.restoreBeat(project.id, key),
              }
            : privateHistory
        }
        collaboration={
          sharing.available
            ? {
                label: project && sharingLabel(project),
                presence: presence?.port,
                blockedExport: !!project && !!sharingIssue(project),
                onPress: showSharing,
              }
            : undefined
        }
        onAiEdit={aiEditing ? openAiEdit : undefined}
        onAddClips={addClips}
        onRecordMac={pairedMac ? recordMac : undefined}
        // Screen recording is the Pulse app's: the embed's editor has no Record screen.
        mediaClipboard={mediaClipboard}
        screenCapture={screenCapturePort}
        onOpenModelSheet={openModelSheet}
        placeLabels={placeLabels}
      />
      {cardEntry !== null && (
        <TitleCardPicker draftId={draftId} entry={cardEntry} onClose={() => setCardEntry(null)} />
      )}
      {access && (
        <Modal transparent onRequestClose={closeSharing}>
          <SharingScreen
            entry={access}
            onClose={closeSharing}
            onOpenDraft={closeSharing}
            presence={
              (access.kind === 'manage' && access.projectId === roomId) ||
              (access.kind === 'create' && access.draftId === draftId)
                ? presence
                : undefined
            }
          />
        </Modal>
      )}
    </ScreenFocusProvider>
  );
}
