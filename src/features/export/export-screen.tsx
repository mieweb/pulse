import { eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { File } from 'expo-file-system';
import { Icon } from '@/components/icon';
import { useVideoPlayer, VideoView } from 'expo-video';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  BackHandler,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { shareAsync } from 'expo-sharing';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PlaybackRateButton } from '@/components/playback-rate-button';
import { PrimaryButton } from '@/components/primary-button';
import { SectionHeader } from '@/components/section-header';
import { StateMessage } from '@/components/state-message';
import { ThemedText } from '@/components/themed-text';
import { CloseButton } from '@/features/recorder/close-button';
import { Announce } from '@/constants/screen-reader';
import {
  ButtonHeight,
  CardShadow,
  ControlScrim,
  MaxTextScale,
  Opacity,
  Radius,
  Spacing,
} from '@/constants/theme';
import { isOnline, subscribeNetwork } from '@/core/network';
import { usePlaybackRate } from '@/hooks/use-playback-rate';
import { useTheme, useThemeMode } from '@/hooks/use-theme';
import { db } from '@/db/client';
import { libraryNewerSchema } from '@/db/host-context';
import { renameDraft, segmentsForDraft, setDraftCaptionsOff } from '@/db/drafts';
import { drafts } from '@/db/schema';
import { resolveSavedTitleCard } from '@/db/title-card';
import type { ExportScreenProps } from '@/features/export/contract';
import { PublishSheet } from '@/features/export/publish-sheet';
import { exportActions } from '@/features/export/primary-action';
import { checkSend, TRIM_LABEL, uploadRulesOf } from '@/features/export/send-checks';
import { useExport } from '@/features/export/use-export';
import {
  confirmCopy,
  KEEP_DRAFT_LABEL,
  PREPARING_SEND_LABEL,
  runSend,
  sendLabel,
  stoppedSend,
  TRY_AGAIN_LABEL,
  type SendFlowDeps,
} from '@/features/export/send-flow';
import { mergeForSend } from '@/features/export/send-merge';
import { sendDraft } from '@/features/upload/core/outbox';
import { MergeProgressRing } from '@/features/export/merge-progress-ring';
import { useSaveToPhotos } from '@/features/export/use-save-to-photos';
import { useToast } from '@/features/toast/toast-provider';
import {
  CAPTION_BURN_HINT,
  CAPTION_BURN_LABEL,
  useCaptionBurnPreference,
} from '@/features/transcription/use-caption-burn-preference';
import { useCalloutFrameMs } from './callout-frame-rates';
import { makeExportOverlays } from './export-overlays';
import { captionsModelPolicy } from '@/features/transcription/model-policy';
import { type DraftCaptions, useDraftCaptions } from '@/features/transcription/use-draft-captions';
import { uploadPhaseLabel } from '@/features/upload/core/phase-label';
import { withTitleCardFile } from './title-card-file';
import { urlForSharing } from '@/features/upload/core/view-link';
import { useUploadTargets } from '@/features/upload/core/target-provider';
import { uploads } from '@/features/upload/core/upload-manager';
import { useUpload } from '@/features/upload/core/use-upload';
import { useUploadAnnouncement, usePlaybackLink } from '@/features/upload/core/use-uploads';
import { beatWarning, isShortPulse, tutorFormat } from '@/core/tutor';
import { useTutorEnabled } from '@/features/tutor/use-tutor';
import { TutorLesson } from '@/features/tutor/lessons';
import { exportPreviewSize } from '@/features/export/preview-layout';
import { useExportPlayback } from '@/features/export/use-export-playback';
import { DRAFT_NAME_MAX_LENGTH, dropSplitSurrogate } from '@/utils/draft-name';
import { toFileUri } from '@/utils/file-store';
import { formatClipCount, formatDuration, formatFileSize } from '@/utils/format';
import { effMs } from '@/utils/segment-window';
import { userMessage } from '@/utils/user-message';

/** No clips: a draft whose captions are off asks for none. */
const NO_CLIPS: readonly never[] = [];

/** How long after an upload finished its way back to the host is still offered here. */
const RETURN_OFFER_MS = 10 * 60_000;

/**
 * The draft's own name, its place's label and its host upload type (embedded drafts only): live,
 * for Send's checks and its button.
 */
function draftSendQuery(draftId: string) {
  return db
    .select({
      name: drafts.name,
      tutorFormat: drafts.tutorFormat,
      titleCard: drafts.titleCard,
      captionsOff: drafts.captionsOff,
      burnCaptions: drafts.burnCaptions,
      captionY: drafts.captionY,
      voiceoverLayout: drafts.voiceoverLayout,
      contextLabel: drafts.contextLabel,
      uploadTypeJson: drafts.uploadTypeJson,
    })
    .from(drafts)
    .where(eq(drafts.id, draftId));
}

/** The stored upload type, parsed, or null (no host context, or a column that doesn't parse). */
function uploadTypeOf(uploadTypeJson: string | null | undefined): unknown {
  if (!uploadTypeJson) return null;
  try {
    return JSON.parse(uploadTypeJson) as unknown;
  } catch {
    return null;
  }
}

/** The draft's `host_confirmed_at`: set once a type's confirm ran (the draft is clock-bound). */
function hostConfirmedAt(draftId: string): number | null {
  const row = db
    .select({ at: drafts.hostConfirmedAt })
    .from(drafts)
    .where(eq(drafts.id, draftId))
    .get();
  return row?.at ?? null;
}

/**
 * Where Export's Send is ('pulse' mode): ready, busy (the merge, then the host's confirm), or
 * stopped for a type with a confirm, with the words for it and whether [Try again] can help.
 */
type SendState =
  | { phase: 'idle' }
  | { phase: 'merging' | 'confirming' }
  | { phase: 'failed'; text: string; retry: boolean };

/** What Export says for a draft with no clip it can merge. */
const NOTHING_TO_EXPORT = {
  title: 'Nothing to export',
  message: 'This project has no clips that can be played. Go back to record or add clips.',
};

/** The merged file's size, or null when it can't be read. */
function fileBytes(path: string): number | null {
  try {
    const bytes = new File(toFileUri(path)).size;
    return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * Merges the draft into one video, previews it, and offers the primary action (the pool's Upload,
 * or handing the video back to a host), Share and Save to Photos. It never navigates: the shell
 * leaves from `onClose` and opens a web page from `onOpenWebReturn`.
 */
export function ExportScreen({
  draftId,
  primaryAction,
  policy,
  automaticPictureInPicture = false,
  photosAddPurpose = true,
  onClose,
  onTrim,
  onOpenWebReturn,
  onReady,
}: ExportScreenProps) {
  const insets = useSafeAreaInsets();
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [actionsHeight, setActionsHeight] = useState(0);
  const bottomPadding = Spacing.two;

  const { data: segments, updatedAt: segmentsRead } = useLiveQuery(segmentsForDraft(draftId), [
    draftId,
  ]);
  // Zero-length clips (failed native reads) can't be concatenated — drop them before merging.
  const clips = useMemo(() => segments.filter((s) => effMs(s) > 0), [segments]);

  // Stable ref (not a plain value) so `useUpload` can be called before the merge finishes. It's
  // read at enqueue time, once the merge is done. See the `useUpload` doc comment.
  const mergedRef = useRef<{ path: string; durationMs: number } | null>(null);
  const upload = useUpload(draftId, clips, mergedRef);
  // The shell's targets to pick from, its picker, and the one picked.
  const targets = useUploadTargets();

  // Embedded, the person can turn captions off for this video (O6): its clips aren't
  // transcribed for it from then on, and it goes without them (getDraftCaptions). The Pulse app
  // never shows the switch, so its drafts keep their captions as before.
  const captionsSwitch = captionsModelPolicy.embedded();
  const { data: sendRows } = useLiveQuery(draftSendQuery(draftId), [draftId]);
  const coach = useTutorEnabled() && primaryAction.kind === 'upload-pool';
  const [showLesson, setShowLesson] = useState(false);
  const longBeats = clips.filter(
    (s) => beatWarning(effMs(s), tutorFormat(sendRows[0]?.tutorFormat)) === 'long',
  );
  const captionsOff = sendRows[0]?.captionsOff === true;
  const toggleCaptions = () => {
    setDraftCaptionsOff(draftId, !captionsOff).catch((e) =>
      showToast({
        kind: 'error',
        title: captionsOff ? 'Couldn’t turn captions on' : 'Couldn’t turn captions off',
        message: userMessage(e, 'Try again.', 'captions'),
      }),
    );
  };

  // The draft's captions, composed from its clips (made and edited in the editor), where they
  // were moved to there. No wait for the merge. Turned off, none are asked for or shown.
  const captions = useDraftCaptions(
    draftId,
    captionsOff ? NO_CLIPS : clips,
    undefined,
    !captionsOff,
  );

  // Whether the share sheet is being presented, so we can disable the button and show a spinner.
  const [busy, setBusy] = useState(false);
  const [preparingSave, setPreparingSave] = useState(false);

  const { showToast } = useToast();
  const theme = useTheme();
  // Secondary buttons and the uploading bar: cards on the grouped background, lifted by a
  // shadow (no outline), like the app's other cards.
  const elementSurface = { backgroundColor: theme.card, ...CardShadow } as const;

  // The merge runs on mount: Share/Save/Preview and the upload all need the one video.
  const burn = useCaptionBurnPreference(draftId, sendRows[0]?.burnCaptions);
  const burnCaptions = !captionsOff && burn.enabled;
  const captionY = sendRows[0]?.captionY ?? null;
  const haveCaptions = uploadCarries(captions) && captions.lines.length > 0;
  const waitingForCaptions = clips.length > 0 && burnCaptions && !haveCaptions;
  const calloutFrames = useCalloutFrameMs(clips);
  const overlays = useMemo(
    () =>
      makeExportOverlays(
        clips,
        sendRows[0]?.voiceoverLayout,
        burnCaptions && haveCaptions ? captions.lines : [],
        captionY,
        calloutFrames,
      ),
    [clips, sendRows, burnCaptions, haveCaptions, captions.lines, captionY, calloutFrames],
  );
  const { state, run, exportKey } = useExport(
    draftId,
    clips,
    segmentsRead !== undefined,
    overlays,
    sendRows.length > 0 && overlays.ready && !waitingForCaptions && !burn.saving,
  );
  // Photos saves the packaged file. A different frame or JPEG needs a new save
  // even when the underlying video can be reused without another merge.
  const titleCard = sendRows[0]?.titleCard;
  const photosKey = useMemo(() => exportKey + ':' + (titleCard ?? ''), [exportKey, titleCard]);
  const photos = useSaveToPhotos(photosKey);
  // The upload reads `mergedRef.current` at enqueue time, not via a reactive prop — update it
  // whenever the merge's own state changes instead of threading `merged` through as a value.
  useEffect(() => {
    mergedRef.current =
      state.status === 'done' ? { path: state.outputPath, durationMs: state.durationMs } : null;
  }, [state]);
  // Tell the shell the video is ready from the merge's own state, a saved export used as is
  // included: that one writes nothing to the library, so the shell can't see it there.
  useEffect(() => {
    if (state.status === 'done') {
      onReady?.({ draftId, path: state.outputPath, durationMs: state.durationMs });
    }
  }, [state, draftId, onReady]);
  // A screen reader hears the merge end: the ring and its text are replaced where they were.
  const exportFailure = state.status === 'error' ? state.message : null;
  useEffect(() => {
    if (state.status === 'done') AccessibilityInfo.announceForAccessibility(Announce.videoReady);
    else if (state.status === 'empty') {
      AccessibilityInfo.announceForAccessibility(
        `${NOTHING_TO_EXPORT.title}. ${NOTHING_TO_EXPORT.message}`,
      );
    } else if (exportFailure) {
      AccessibilityInfo.announceForAccessibility(Announce.exportFailed(exportFailure));
    }
  }, [state.status, exportFailure]);

  const uploadType = useMemo(() => uploadTypeOf(sendRows[0]?.uploadTypeJson), [sendRows]);
  const rules = useMemo(() => uploadRulesOf(uploadType), [uploadType]);
  const draftName = sendRows[0]?.name ?? null;
  const contextLabel = sendRows[0]?.contextLabel ?? null;

  // Uploading needs the video, so the Upload button waits for the merge. It only shows a spinner
  // while the merge runs — a failed merge has its own Retry above, so the button just stays disabled.
  const saving = preparingSave || photos.status === 'saving';
  const savedLayout = sendRows[0]?.voiceoverLayout;
  const selection = useMemo(
    () => (titleCard ? { titleCard, clips, savedLayout } : null),
    [titleCard, clips, savedLayout],
  );
  const [checked, setChecked] = useState<{ selection: typeof selection; cut: boolean }>();
  useEffect(() => {
    if (!selection) return;
    let current = true;
    void resolveSavedTitleCard(selection.titleCard, selection.clips, selection.savedLayout)
      .then((card) => {
        if (current) setChecked({ selection, cut: card?.kind === 'cut' });
      })
      .catch(() => {
        if (current) setChecked({ selection, cut: true });
      });
    return () => {
      current = false;
    };
  }, [selection]);
  const checkingCard = !!selection && checked?.selection !== selection;
  const frameCut = !!selection && checked?.selection === selection && checked.cut;
  const uploadReady = state.status === 'done' && !busy && !saving && !checkingCard && !frameCut;
  // What the Upload button is called: the picked target's name (the provider's). Send ('pulse'
  // mode) is one button like "Use this video", named by the draft's upload type.
  const actions = exportActions({
    primaryAction:
      primaryAction.kind === 'send'
        ? { kind: 'use-video', label: sendLabel(rules, contextLabel) }
        : primaryAction,
    policy,
    photosAddPurpose,
    merging: state.status === 'merging',
    destination: targets.picked,
  });
  const pool = actions.primary.kind === 'upload';
  // Local const so TS narrows the discriminated union within the UPLOAD section below — property
  // chains like `upload.state` don't stay narrowed across nested JSX the way a plain const does.
  const uState = upload.state;
  // Tapping Upload LOCKS the draft (see `assertNotUploading`) until the run settles or is
  // cancelled: no caption edits here, and leaving skips the recorder underneath — an editable
  // timeline under a locked draft — for Home.
  const uploading = uState.status === 'uploading' || uState.status === 'paused';
  useEffect(() => {
    if (uState.status === 'uploading')
      AccessibilityInfo.announceForAccessibility(Announce.uploadStarted);
  }, [uState.status]);
  // A new completion also offers the originating page when the upload finishes on this screen.
  const announcement = useUploadAnnouncement(draftId || null);
  const [seqAtOpen] = useState(() => (draftId ? (uploads.getAnnouncement(draftId)?.seq ?? 0) : 0));
  const justFinished = announcement && announcement.seq > seqAtOpen ? announcement : null;
  // Keep the read-only link available when Export is reopened, including after a restart.
  const playbackLink = usePlaybackLink(pool && !uploading ? draftId || null : null);
  const finished = playbackLink?.shareable ? playbackLink : null;
  // The host page a place's link came from, to go back to once the upload is in. It rides the
  // upload's announcement, so it is still here after this screen was left and opened again while
  // the upload ran. The playback link can remain available after the browser return offer expires.
  const [openedAt] = useState(() => Date.now());
  const nativeReturn = pool && !uploading ? targets.nativeReturn : null;
  const web =
    onOpenWebReturn &&
    announcement &&
    (justFinished || announcement.at > openedAt - RETURN_OFFER_MS)
      ? targets.webReturn(announcement.returnTo)
      : null;
  const [showReturnActions, setShowReturnActions] = useState(false);
  const returnActions = !!finished && !!(nativeReturn || web) && showReturnActions;
  const webButton = web && onOpenWebReturn && (
    <PrimaryButton
      label={web.label}
      icon="link"
      variant={nativeReturn ? 'card' : 'filled'}
      truncate="middle"
      style={styles.footerButton}
      testID="export.webReturn"
      onPress={() =>
        void onOpenWebReturn(web.url).catch(() =>
          showToast({
            kind: 'error',
            title: 'Couldn’t open the web page',
            message: 'Your video was uploaded. You can try the web link again.',
          }),
        )
      }
    />
  );
  // Send ('pulse' mode, send-flow.ts). While it runs (the merge, the host's confirm) the screen
  // stays: X and Android back wait, so a clock action can't succeed behind a flow that ended.
  const [send, setSend] = useState<SendState>({ phase: 'idle' });
  const sending = send.phase === 'merging' || send.phase === 'confirming';
  const sendingRef = useRef(false);
  const close = useCallback(() => {
    if (sendingRef.current) return;
    if (returnActions) {
      setShowReturnActions(false);
      return;
    }
    onClose({ draftLocked: uploading });
  }, [onClose, returnActions, uploading, setShowReturnActions]);

  const online = useSyncExternalStore(subscribeNetwork, isOnline, isOnline);
  // A new render can replace export.mp4 at the same path. Read its size once per result.
  const exportBytes = useMemo(
    () => (state.status === 'done' ? fileBytes(state.outputPath) : null),
    [state],
  );
  // A library a newer Pulse migrated takes no name (only edits are refused; it still sends), so
  // the name field goes and requireName doesn't hold it back.
  const editable = !libraryNewerSchema();
  const burnDisabled =
    uploading ||
    sending ||
    busy ||
    saving ||
    !editable ||
    burn.saving ||
    (!haveCaptions && !burnCaptions);
  const sendCheck = checkSend({ rules, name: draftName, online, exportBytes, editable });
  // Checked again at the tap, with the network as it is then.
  const sendAllowedNow = () =>
    checkSend({ rules, name: draftName, online: isOnline(), exportBytes, editable }).block === null;
  const submitName = (input: string) => {
    const name = dropSplitSurrogate(input).trim() || null;
    if (name === draftName) return;
    renameDraft(draftId, name).catch((e) =>
      showToast({
        kind: 'error',
        title: 'Couldn’t name the video',
        message: userMessage(e, 'Try again.', 'rename'),
      }),
    );
  };
  // Android's back button would otherwise pop straight to the recorder.
  useEffect(() => {
    if (!uploading && !sending && !returnActions) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [uploading, sending, returnActions, close]);

  const copy = confirmCopy(uploadType);
  const startSend = async () => {
    if (primaryAction.kind !== 'send' || sendingRef.current) return;
    sendingRef.current = true;
    primaryAction.onSending?.(true);
    setSend({ phase: 'merging' });
    const deps: SendFlowDeps = {
      isOnline,
      sendDraft,
      merge: () => mergeForSend(draftId),
      confirmedAt: hostConfirmedAt,
    };
    const outcome = await runSend({ draftId, rules, name: draftName, editable }, deps, (phase) =>
      setSend({ phase }),
    );
    sendingRef.current = false;
    // A Send that went ends the flow (onSent); any other lets a held host close through.
    if (outcome.status !== 'sent') primaryAction.onSending?.(false);
    switch (outcome.status) {
      case 'sent':
        setSend({ phase: 'idle' });
        primaryAction.onSent(outcome.sent);
        return;
      case 'blocked':
        // The line under the button says why (sendCheck renders it with the network as it is).
        setSend({ phase: 'idle' });
        return;
      case 'confirmFailed':
      case 'tooLarge':
      case 'failed': {
        const message = outcome.status === 'tooLarge' ? outcome.text : outcome.message;
        // A type with a confirm stays on its failure (send-flow.ts `stoppedSend`); any other type
        // says why and stays ready to Send again.
        const stopped = stoppedSend(outcome, uploadType);
        if (stopped) {
          console.warn(`[export] Send stopped (${outcome.status}): ${message}`);
          setSend({ phase: 'failed', ...stopped });
          return;
        }
        setSend({ phase: 'idle' });
        showToast({
          kind: 'error',
          title: 'Couldn’t send the video',
          message:
            outcome.status === 'tooLarge' ? message : userMessage(message, 'Try again.', 'send'),
        });
        return;
      }
    }
  };

  const exportFile = async (action: 'share' | 'save') => {
    if (!uploadReady) return;
    const sharing = action === 'share';
    const setWorking = sharing ? setBusy : setPreparingSave;
    setWorking(true);
    try {
      await withTitleCardFile(
        draftId,
        state.outputPath,
        sharing ? (uri) => shareAsync(uri, { mimeType: 'video/mp4' }) : photos.save,
        action,
      );
    } catch (e) {
      showToast({
        kind: 'error',
        title: sharing ? 'Couldn’t share the video' : 'Couldn’t save the video',
        message: userMessage(e, 'Try again.', sharing ? 'share' : 'photos'),
      });
    } finally {
      setWorking(false);
    }
  };

  const runShareLink = async (url: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await targets.share(url);
    } catch {
      // Cancelling or failing to share leaves the preview paused.
    } finally {
      setBusy(false);
    }
  };

  const [choosingVault, setChoosingVault] = useState(false);
  const selectorAndUpload = targets.available && (
    <PrimaryButton
      label={actions.primary.label}
      icon="icloud.and.arrow.up"
      busy={state.status === 'merging'}
      onPress={() => {
        try {
          targets.beginPicking();
          setShowReturnActions(false);
          setChoosingVault(true);
        } catch {
          showToast({
            kind: 'error',
            title: 'Couldn’t load destinations',
            message: 'Reopen Publish to try again.',
          });
        }
      }}
      disabled={!uploadReady}
      style={styles.footerButton}
      accessibilityLabel={actions.primary.accessibilityLabel}
      testID="export.primary"
    />
  );

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[
        styles.fill,
        { backgroundColor: theme.groupedBackground, paddingTop: insets.top + Spacing.two },
      ]}>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[styles.center, { paddingBottom: bottomPadding }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustContentInsets={false}
        onLayout={({ nativeEvent: { layout } }) =>
          setViewport({ width: layout.width, height: layout.height })
        }
        testID="export.scroll">
        {state.status === 'done' && (
          <MergedPreview
            key={state.outputPath}
            uri={state.outputPath}
            width={Math.max(0, viewport.width - Spacing.three * 2)}
            availableHeight={viewport.height - actionsHeight - bottomPadding - Spacing.two}
            playbackBlocked={busy || sending || showLesson || (automaticPictureInPicture && saving)}
            automaticPictureInPicture={automaticPictureInPicture}
            meta={[
              formatClipCount(clips.length),
              formatDuration(state.durationMs),
              exportBytes === null ? null : formatFileSize(exportBytes),
            ]
              .filter(Boolean)
              .join(' · ')}
            note={captionsOff ? null : <CaptionsNote captions={captions} />}
          />
        )}
        {/* Natural-height controls reserve their space before the preview is sized. If they
            outgrow the viewport, scrolling keeps every action reachable and Close stays put. */}
        <View
          style={styles.controls}
          onLayout={({ nativeEvent: { layout } }) => setActionsHeight(layout.height)}>
          {coach &&
            !uploading &&
            state.status === 'done' &&
            (longBeats.length ? (
              <Pressable
                accessibilityRole="button"
                accessibilityHint="Play the shorter letter lesson"
                style={[styles.smallButton, elementSurface]}
                onPress={() => setShowLesson(true)}>
                <ThemedText type="subheadline">
                  Review {longBeats.length === 1 ? 'long beat' : 'long beats'}{' '}
                  {longBeats.map((s) => s.label ?? s.order + 1).join(', ')} · Why shorter?
                </ThemedText>
              </Pressable>
            ) : (
              isShortPulse(state.durationMs) && (
                <ThemedText type="subheadlineEmphasized" style={{ textAlign: 'center' }}>
                  {Math.ceil(state.durationMs / 1000)} seconds. Beautiful. Ship it.
                </ThemedText>
              )
            ))}
          {showLesson && <TutorLesson lesson="brevity" onClose={() => setShowLesson(false)} />}
          {!captionsOff && clips.length > 0 && (
            <Pressable
              testID="export.burnCaptions"
              accessibilityRole="switch"
              accessibilityLabel={CAPTION_BURN_LABEL}
              accessibilityHint={
                haveCaptions ? CAPTION_BURN_HINT : 'Add captions in the editor to enable burn-in.'
              }
              accessibilityState={{ checked: burnCaptions, disabled: burnDisabled }}
              disabled={burnDisabled}
              style={[styles.smallButton, elementSurface, burnDisabled && styles.disabled]}
              onPress={burn.toggle}>
              <ThemedText type="subheadline">
                {CAPTION_BURN_LABEL} · {burnCaptions ? 'On' : 'Off'}
              </ThemedText>
            </Pressable>
          )}
          {waitingForCaptions && (
            <ThemedText type="footnote">
              This export needs captions. Add them in the editor or turn burn-in off to finish.
            </ThemedText>
          )}
          {state.status === 'merging' && !waitingForCaptions && (
            <>
              {/* The ring stands in for StateMessage's icon: it's the progress itself. */}
              <MergeProgressRing progress={state.progress} />
              <View style={styles.stateWrap}>
                <StateMessage
                  title="Merging…"
                  message={`Stitching ${formatClipCount(clips.length)} into one video.`}
                />
              </View>
            </>
          )}

          {state.status === 'done' && (
            <>
              {/* Embedded: captions for this video, on unless the person turns them off. */}
              {captionsSwitch && (
                <Pressable
                  onPress={toggleCaptions}
                  disabled={uploading || !editable}
                  accessibilityRole="switch"
                  accessibilityLabel="Captions"
                  accessibilityState={{ checked: !captionsOff, disabled: uploading || !editable }}
                  testID="export.captions"
                  // Extra room around the 44pt control.
                  hitSlop={5}
                  style={({ pressed }) => [
                    styles.smallButton,
                    elementSurface,
                    (uploading || !editable) && styles.disabled,
                    pressed && styles.pressed,
                  ]}>
                  <Icon
                    name={captionsOff ? 'captions.bubble' : 'captions.bubble.fill'}
                    size={14}
                    tintColor={theme.text}
                    scalesWithText
                  />
                  <ThemedText type="subheadline">
                    {captionsOff ? 'Captions off' : 'Captions on'}
                  </ThemedText>
                </Pressable>
              )}

              {/* The host's type asks for a name: the field to give one. */}
              {rules?.requireName && editable && (
                <TextInput
                  defaultValue={draftName ?? ''}
                  placeholder="Name this video"
                  placeholderTextColor={theme.textSecondary}
                  maxLength={DRAFT_NAME_MAX_LENGTH}
                  maxFontSizeMultiplier={MaxTextScale}
                  returnKeyType="done"
                  accessibilityLabel="Video name"
                  onEndEditing={(e) => submitName(e.nativeEvent.text)}
                  style={[styles.nameInput, elementSurface, { color: theme.text }]}
                  testID="export.name"
                />
              )}

              {/* Over the host's size cap: said before Send, with the way to make it smaller. */}
              {sendCheck.tooLarge && (
                <View style={styles.sendNote} accessibilityLiveRegion="polite">
                  <ThemedText type="footnote" themeColor="warning" style={styles.sendNoteText}>
                    {sendCheck.tooLarge.text}
                  </ThemedText>
                  {/* Trim only where the shell can take the person to the editor (onTrim). A flow
                    opened straight on Export has none: the warning stays, Send isn't blocked. */}
                  {onTrim && (
                    <Pressable
                      onPress={onTrim}
                      accessibilityRole="button"
                      hitSlop={12}
                      testID="export.trim"
                      style={({ pressed }) => pressed && styles.pressed}>
                      <ThemedText type="footnote" themeColor="accent" style={styles.trimLabel}>
                        {TRIM_LABEL}
                      </ThemedText>
                    </Pressable>
                  )}
                </View>
              )}

              {/* Inside a host: hand the video back to it. */}
              {primaryAction.kind === 'use-video' && (
                <PrimaryButton
                  label={actions.primary.label}
                  icon="checkmark"
                  accessibilityLabel={actions.primary.accessibilityLabel}
                  accessibilityHint={sendCheck.blockText ?? undefined}
                  disabled={sendCheck.block !== null}
                  testID="export.primary"
                  onPress={() => {
                    if (!sendAllowedNow()) return;
                    primaryAction.onUse({
                      draftId,
                      path: state.outputPath,
                      durationMs: state.durationMs,
                    });
                  }}
                />
              )}
              {/* Inside a host, 'pulse' mode: Send through Pulse's outbox. */}
              {primaryAction.kind === 'send' && send.phase !== 'failed' && (
                <PrimaryButton
                  label={
                    send.phase === 'merging'
                      ? PREPARING_SEND_LABEL
                      : send.phase === 'confirming'
                        ? copy.confirming
                        : actions.primary.label
                  }
                  icon="icloud.and.arrow.up"
                  busy={sending}
                  accessibilityLabel={
                    send.phase === 'confirming'
                      ? copy.confirming
                      : actions.primary.accessibilityLabel
                  }
                  accessibilityHint={sendCheck.blockText ?? undefined}
                  disabled={sendCheck.block !== null || sending}
                  testID="export.primary"
                  onPress={() => void startSend()}
                />
              )}
              {/* The host's confirm failed: nothing was sent and the draft is kept as it is. */}
              {primaryAction.kind === 'send' && send.phase === 'failed' && (
                <View style={styles.sendFailed}>
                  <ThemedText
                    type="footnote"
                    themeColor="warning"
                    accessibilityLiveRegion="polite"
                    testID="export.sendFailed">
                    {send.text}
                  </ThemedText>
                  <View style={styles.finishedRow}>
                    {send.retry && (
                      <PrimaryButton
                        label={TRY_AGAIN_LABEL}
                        icon="arrow.clockwise"
                        disabled={sendCheck.block !== null}
                        accessibilityHint={sendCheck.blockText ?? undefined}
                        onPress={() => void startSend()}
                        style={styles.rowButton}
                        testID="export.sendRetry"
                      />
                    )}
                    <PrimaryButton
                      variant="card"
                      label={KEEP_DRAFT_LABEL}
                      onPress={primaryAction.onKeepDraft}
                      style={styles.rowButton}
                      testID="export.keepDraft"
                    />
                  </View>
                </View>
              )}
              {/* Why the primary action is held back: a name, or a connection. */}
              {sendCheck.blockText && (
                <ThemedText
                  type="footnote"
                  themeColor="textSecondary"
                  accessibilityLiveRegion="polite"
                  testID="export.sendBlocked">
                  {sendCheck.blockText}
                </ThemedText>
              )}

              {frameCut && (
                <ThemedText type="footnote" themeColor="warning" accessibilityLiveRegion="polite">
                  The frame you chose was cut. Tap Title card on another frame or clear the card in
                  Card options.
                </ThemedText>
              )}
              {/* Compact inline row — these are secondary actions; the upload button(s) below
                own the vertical space. */}
              {(actions.share || actions.saveToPhotos) && (
                <View style={styles.actionsRow}>
                  {actions.share && (
                    <Pressable
                      onPress={() => void exportFile('share')}
                      disabled={!uploadReady}
                      accessibilityRole="button"
                      accessibilityLabel={busy ? 'Sharing' : 'Share'}
                      testID="export.share"
                      accessibilityState={{ disabled: !uploadReady, busy }}
                      // Extra room around the 44pt control.
                      hitSlop={5}
                      // No disabled dimming while busy: the spinner stays at full strength, like
                      // Photos and Files beside it.
                      style={({ pressed }) => [
                        styles.smallButton,
                        elementSurface,
                        pressed && styles.pressed,
                      ]}>
                      {busy ? (
                        <ActivityIndicator size="small" color={theme.text} />
                      ) : (
                        <>
                          <Icon
                            name="square.and.arrow.up"
                            size={14}
                            tintColor={theme.text}
                            scalesWithText
                          />
                          <ThemedText type="subheadline">Share</ThemedText>
                        </>
                      )}
                    </Pressable>
                  )}

                  {actions.saveToPhotos && (
                    <Pressable
                      onPress={() => void exportFile('save')}
                      disabled={!uploadReady || photos.status !== 'idle'}
                      accessibilityRole="button"
                      accessibilityLabel={
                        photos.status === 'saved'
                          ? 'Saved to Photos'
                          : saving
                            ? 'Saving to Photos'
                            : 'Save to Photos'
                      }
                      accessibilityState={{
                        disabled: !uploadReady || photos.status !== 'idle',
                        busy: saving,
                      }}
                      testID="export.saveToPhotos"
                      // Extra room around the 44pt control.
                      hitSlop={5}
                      style={({ pressed }) => [
                        styles.smallButton,
                        elementSurface,
                        pressed && styles.pressed,
                      ]}>
                      {saving ? (
                        <ActivityIndicator size="small" color={theme.text} />
                      ) : photos.status === 'saved' ? (
                        <>
                          <Icon name="checkmark" size={14} tintColor={theme.text} scalesWithText />
                          <ThemedText type="subheadline">Saved</ThemedText>
                        </>
                      ) : (
                        <>
                          <Icon
                            name="square.and.arrow.down"
                            size={14}
                            tintColor={theme.text}
                            scalesWithText
                          />
                          <ThemedText type="subheadline">Photos</ThemedText>
                        </>
                      )}
                    </Pressable>
                  )}
                </View>
              )}
            </>
          )}

          {state.status === 'error' && (
            <View style={styles.stateWrap}>
              <StateMessage
                icon="exclamationmark.triangle.fill"
                tone="accent"
                title="Export failed"
                message={state.message}
                messageLines={4}>
                <PrimaryButton label="Try again" icon="arrow.clockwise" onPress={run} />
              </StateMessage>
            </View>
          )}

          {/* No clip can be merged (none, or each zero-length or unreadable): nothing to retry,
              so no button here. Close in the footer is the way back. */}
          {state.status === 'empty' && (
            <View style={styles.stateWrap}>
              <StateMessage
                icon="film"
                title={NOTHING_TO_EXPORT.title}
                message={NOTHING_TO_EXPORT.message}
              />
            </View>
          )}

          {pool && (uploading || finished) && (
            <View style={styles.uploadSection}>
              <SectionHeader
                title={finished ? 'Last published Pulse' : 'Publishing'}
                style={styles.uploadHeader}
              />
              {uState.status === 'paused' && (
                <>
                  <ThemedText type="headline">Upload paused</ThemedText>
                  <ThemedText type="footnote">{uState.server}</ThemedText>
                  <ThemedText type="footnote" accessibilityRole="alert">
                    {uState.message}
                  </ThemedText>
                </>
              )}
              {uState.status === 'uploading' && (
                <View style={[styles.uploadingBar, elementSurface]}>
                  <ActivityIndicator color={theme.text} />
                  <ThemedText style={styles.uploadingLabel}>{uploadPhaseLabel(uState)}</ThemedText>
                </View>
              )}
            </View>
          )}
          {web?.unusualHost && (!finished || returnActions) && (
            <ThemedText type="footnote" themeColor="warning">
              This address contains unusual characters. It may imitate another site’s name.
            </ThemedText>
          )}
        </View>
      </ScrollView>
      {choosingVault && (
        <PublishSheet
          targets={targets}
          claim={upload.claim}
          cancelClaim={upload.cancel}
          close={() => setChoosingVault(false)}
        />
      )}
      <View style={[styles.footer, { paddingBottom: insets.bottom + Spacing.two }]}>
        {pool && uState.status === 'paused' && (
          <PrimaryButton
            label="Retry upload"
            onPress={() => void uploads.retry(draftId)}
            style={styles.footerButton}
            testID="export.retryUpload"
          />
        )}
        {pool && uploading && (
          <PrimaryButton
            variant="card"
            label="Cancel upload"
            onPress={upload.cancel}
            style={styles.footerButton}
            testID="export.cancelUpload"
          />
        )}
        {finished && !returnActions && (
          <>
            <PrimaryButton
              variant="card"
              label="Player"
              icon="play.fill"
              onPress={() => void targets.openPlayer(finished.url)}
              style={styles.footerButton}
              testID="export.player"
            />
            <PrimaryButton
              label="Share link"
              icon="square.and.arrow.up"
              busy={busy}
              disabled={busy}
              onPress={() => void runShareLink(urlForSharing(finished))}
              style={styles.footerButton}
              testID="export.shareLink"
            />
          </>
        )}
        {finished && (nativeReturn || web) && !returnActions ? (
          <PrimaryButton
            variant="card"
            label="More actions"
            onPress={() => setShowReturnActions(true)}
            style={styles.footerButton}
            testID="export.moreActions"
          />
        ) : (
          pool && !uploading && selectorAndUpload
        )}
        {(!finished || returnActions) && !uploading && webButton}
        {nativeReturn && (!finished || returnActions) && (
          <PrimaryButton
            label={`Back to ${nativeReturn.app}`}
            icon="arrow.uturn.backward"
            truncate="never"
            style={styles.footerButton}
            testID="export.nativeReturn"
            onPress={() =>
              void nativeReturn.open().catch(() =>
                showToast({
                  kind: 'error',
                  title: `Couldn’t open ${nativeReturn.app}`,
                  message: `Video uploaded. Open the ${nativeReturn.app} app that started this project.`,
                }),
              )
            }
          />
        )}
        <CloseButton
          onClose={close}
          label={returnActions ? 'Back to published Pulse' : 'Back from export'}
          testID="export.close"
        />
      </View>
    </KeyboardAvoidingView>
  );
}

/**
 * Plays the merged output. Mounts only once the merge is done, so `uri` is known at first
 * render and the player never needs a source swap. Starts paused and plays once (no loop).
 * The visible Play/Pause button complements expo-video's native seek controls (#210).
 */
function MergedPreview({
  uri,
  width,
  availableHeight,
  playbackBlocked,
  automaticPictureInPicture,
  meta,
  note,
}: {
  uri: string;
  width: number;
  availableHeight: number;
  playbackBlocked: boolean;
  automaticPictureInPicture: boolean;
  /** Clip count, duration and rendered file size, just above the video. */
  meta: string;
  /** Over the top of the video: what's missing from the captions, if anything. */
  note?: ReactNode;
}) {
  const mode = useThemeMode();
  const player = useVideoPlayer(toFileUri(uri), (p) => {
    p.pause();
  });
  // The small speed label needs stronger contrast than an icon on the light backdrop.
  const playbackSurface = mode === 'light' ? styles.lightPlayback : ControlScrim.dark;
  const { rate, chooseRate } = usePlaybackRate();
  // Measure the metadata too: Dynamic Type and wrapping change its actual height.
  const [metadataHeight, setMetadataHeight] = useState(0);
  const [playbackHeight, setPlaybackHeight] = useState(0);
  const card = exportPreviewSize(
    width,
    availableHeight,
    metadataHeight + playbackHeight + META_GAP * 2,
  );
  const cardWidth = card.width;
  const cardHeight = card.height;
  const { isPlaying, togglePlay, pictureInPicture } = useExportPlayback(
    player,
    playbackBlocked,
    rate,
    chooseRate,
    automaticPictureInPicture && cardWidth > 0,
  );

  return (
    <View style={styles.previewFrame} testID="export.preview">
      <View
        style={styles.previewMeta}
        onLayout={({ nativeEvent: { layout } }) => setMetadataHeight(layout.height)}>
        <View style={[styles.metaPill, ControlScrim[mode]]}>
          <ThemedText maxFontSizeMultiplier={META_MAX_SCALE} style={styles.metaText}>
            {meta}
          </ThemedText>
        </View>
      </View>
      {cardWidth > 0 && (
        <View style={[styles.previewCard, { width: cardWidth, height: cardHeight }]}>
          <View style={styles.previewSurface}>
            <VideoView
              style={StyleSheet.absoluteFill}
              player={player}
              contentFit="contain"
              nativeControls
              fullscreenOptions={{ enable: false }}
              {...pictureInPicture}
              // Android: the default SurfaceView ignores the card's clipping, so the video would
              // draw square corners over the rounded card. A TextureView clips like any view.
              surfaceType="textureView"
            />
            {note}
          </View>
        </View>
      )}
      <View
        style={styles.previewPlayback}
        onLayout={({ nativeEvent: { layout } }) => setPlaybackHeight(layout.height)}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={isPlaying ? 'Pause preview' : 'Play preview'}
          accessibilityState={{ disabled: playbackBlocked }}
          disabled={playbackBlocked}
          onPress={togglePlay}
          testID="export.play"
          style={({ pressed }) => [
            styles.playButton,
            playbackSurface,
            playbackBlocked && styles.disabled,
            pressed && styles.pressed,
          ]}>
          <Icon name={isPlaying ? 'pause.fill' : 'play.fill'} size={20} tintColor="#fff" />
        </Pressable>
        <View style={[styles.rateButton, playbackSurface]}>
          <PlaybackRateButton
            rate={rate}
            onChange={chooseRate}
            tintColor="#fff"
            disabled={playbackBlocked}
            testID="export.playbackRate"
          />
        </View>
      </View>
    </View>
  );
}

/** Whether the upload carries the captions shown (getDraftCaptions' rule): every clip has its
 * words, or no model is chosen (the hand-edited captions alone go). */
function uploadCarries(captions: DraftCaptions): boolean {
  const st = captions.state.status;
  return st === 'ready' || st === 'no-model';
}

/**
 * What the upload's captions will be missing, over the video: captions still being made or
 * waiting for their model's download (an upload now goes without them), or clips the model
 * couldn't caption (no captions there; a tap tries them again). Nothing when they're complete,
 * or with no captions model chosen.
 */
function CaptionsNote({ captions }: { captions: DraftCaptions }) {
  const mode = useThemeMode();
  const st = captions.state.status;
  let text: string | null = null;
  let onPress: (() => void) | undefined;
  if (st === 'transcribing' || st === 'downloading') {
    text = 'Captions are still being made. Uploading now sends the video without them.';
  } else if (st === 'needs-download') {
    text = 'Captions need their model downloaded. Uploading now sends the video without them.';
  } else if (st === 'ready' && captions.failed.length) {
    text = 'Some speech couldn’t be captioned. Tap to try again.';
    onPress = captions.retry;
  }
  if (!text) return null;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'text'}
      style={[styles.captionsNote, ControlScrim[mode]]}>
      <ThemedText style={styles.captionsNoteText}>{text}</ThemedText>
    </Pressable>
  );
}

/** Metadata is measured in flow; its video text follows the recorder's 1.3× scale cap. */
const META_LINE_HEIGHT = 20;
const META_PILL_PAD_V = 4;
const META_GAP = Spacing.one + Spacing.one;
const META_MAX_SCALE = 1.3;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: {
    flexShrink: 0,
    paddingHorizontal: Spacing.three,
    alignItems: 'center',
    gap: Spacing.two,
  },
  footerButton: { alignSelf: 'stretch' },
  previewFrame: {
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewCard: {
    // Sized inline by MergedPreview to the largest 9:16 rect fitting the remaining space — exact
    // ratio, so the contained video fills the card with no pillarboxing. Same corners as the
    // captions editor's preview of this video.
    overflow: 'hidden',
    backgroundColor: '#000',
    borderRadius: Radius.row,
    borderCurve: 'continuous',
  },
  center: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    // Leave the same gutter as the lower return control.
    paddingHorizontal: Spacing.three,
    // Extra space before the fixed return footer; the footer owns the bottom safe area.
  },
  controls: { alignSelf: 'stretch', alignItems: 'center', gap: Spacing.two },
  previewMeta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    marginBottom: META_GAP,
  },
  previewPlayback: {
    marginTop: META_GAP,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  lightPlayback: { backgroundColor: 'rgba(0,0,0,0.56)', borderColor: 'transparent' },
  rateButton: { borderRadius: 22, borderWidth: StyleSheet.hairlineWidth },
  playButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  // Full width, so StateMessage's actions (Try again) span the column instead of hugging the
  // text.
  stateWrap: { alignSelf: 'stretch' },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: Spacing.two,
    marginTop: Spacing.one,
  },
  previewSurface: { flex: 1 },
  // Same chrome as the recorder's preview timer pill (recorder.tsx timerPill/previewTimerPill):
  // mode-aware scrim + hairline edge, matching the ✕ and captions buttons above it.
  metaPill: {
    minHeight: META_LINE_HEIGHT + META_PILL_PAD_V * 2,
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
    paddingVertical: META_PILL_PAD_V,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  captionsNote: {
    position: 'absolute',
    top: Spacing.two,
    alignSelf: 'center',
    maxWidth: '86%',
    paddingHorizontal: Spacing.two,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  captionsNoteText: { color: '#fff', fontSize: 13, textAlign: 'center' },
  metaText: {
    color: '#fff',
    fontSize: 16,
    lineHeight: META_LINE_HEIGHT,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.5,
  },
  smallButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one,
    // A full tap target even when this row wraps inside the scrolling fallback.
    minHeight: 44,
    paddingHorizontal: Spacing.three,
    borderRadius: 17,
  },
  uploadSection: { alignSelf: 'stretch', gap: Spacing.two, marginTop: Spacing.two },
  uploadHeader: { paddingHorizontal: 0 },
  // Match the Upload button's height unless the progress label needs more room.
  uploadingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: ButtonHeight,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.button,
    borderCurve: 'continuous',
  },
  uploadingLabel: { flex: 1, fontVariant: ['tabular-nums'] },
  pressed: { opacity: Opacity.pressed },
  disabled: { opacity: Opacity.disabled },
  // The host type's name field: a card like the secondary buttons, as tall as a row.
  nameInput: {
    alignSelf: 'stretch',
    minHeight: 44,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.button,
    borderCurve: 'continuous',
    fontSize: 17,
  },
  sendNote: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one,
  },
  sendNoteText: { textAlign: 'center' },
  trimLabel: { fontWeight: '600' },
  finishedRow: { flexDirection: 'row', gap: Spacing.two },
  rowButton: { flex: 1 },
  sendFailed: { alignSelf: 'stretch', gap: Spacing.two },
});
