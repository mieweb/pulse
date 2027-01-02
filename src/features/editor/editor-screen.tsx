import { PulsePreview } from '@mieweb/pulse-editor';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { setAudioModeAsync } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Dimensions,
  KeyboardAvoidingView,
  PixelRatio,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ExportButton } from '@/components/export-button';
import { Icon } from '@/components/icon';
import { Announce } from '@/constants/screen-reader';
import { beatDisplayName } from '@/utils/beat-name';
import { anchorAtSlot, END, timeAtAnchor } from '@/core/clip-anchor';
import { useScreenFocused, useScreenFocusEffect } from '@/core/navigation/focus';
import { useStatusBarStyle } from '@/core/status-bar/status-bar';
import Sortable from 'react-native-sortables';

import { CaptionStatus, CaptionTools, CaptionWordPicker } from '@/features/editor/caption-tools';
import { ADD_INSET, ADD_SIZE, EditorAddMenu, TrackButton } from '@/features/editor/editor-add-menu';
import {
  CalloutControls,
  PlacementControls,
  PlacementRecovery,
  type Aim,
  type CalloutAppearance,
} from './callout-controls';
import { CalloutPlacement } from './callout-placement';
import {
  calloutAnchor,
  calloutTimeAtOffset,
  inCalloutReviewRange,
  layoutCallouts,
  timelineFollowSample,
  type CalloutAnchor,
} from './callout-timing';
import { useCallouts } from './use-callouts';
import { ClipRow } from '@/features/editor/clip-row';
import { CommandButton, RibbonButton, ViewSwitcher } from '@/features/editor/editor-controls';
import {
  hasSourceAudio,
  loadPictureFrameMs,
  useFrameRates,
} from '@/features/editor/use-frame-rates';
import {
  flushDraftWrites,
  trackAtomicDraftWrite,
  trackDraftWrite,
} from '@/features/editor/draft-writes';
import {
  CaptionTextBar,
  ClipToolbar,
  MainToolbar,
  SpeedRow,
  TOOLBAR_HEIGHT,
} from '@/features/editor/clip-toolbar';
import { StabilizationEditor } from './stabilization-editor';
import { CropEditor } from '@/features/editor/crop-editor';
import { EditorTextSheet, type EditorTextField } from '@/features/editor/editor-text-sheet';
import { historyPreviewRows } from './history-preview';
import { HistoryButtons, HistoryPreviewSheet, type HistoryTab } from './history-preview-sheet';
import { TitleCardSheet } from './title-card-sheet';
import { restoreDeletedBeat, saveTitleCard } from './persistent-editor-history';
import { CaptionBurnCheckbox } from '@/features/transcription/caption-burn-checkbox';
import { SkiaCaption } from '@/features/transcription/skia-caption';
import {
  resetTimelineZoom,
  CALLOUT_LANE_HEIGHT,
  RULER_HEIGHT,
  STRIP_HEIGHT,
  timelineStripHeight,
  TimelineStrip,
  type TrimInfo,
  type TrimSide,
} from '@/features/editor/timeline-strip';
import {
  captionZoom,
  clamp,
  clipIndexAt,
  clipZoom,
  draftZoom,
  type ZoomRequest,
  flippedEdit,
  rotated,
  playheadSnapTargets,
  timelineLayout,
} from '@/features/editor/timeline-geometry';
import {
  allSegments,
  copyBeat,
  cutSegmentRange,
  cutTranscriptRanges,
  draftDisplayName,
  editBeatTranscripts,
  editorDraftQuery,
  promoteHook,
  segmentsForDraft,
  setDraftCaptionY,
  setBakedClipMuted,
  splitSegment,
  type BeatTranscriptEdit,
  type TranscriptCutRequest,
} from '@/db/drafts';
import { resolveTitleCard, titleCardCutKey, titleCardStatusQuery } from '@/db/title-card';
import { libraryNewerSchema } from '@/db/host-context';
import { pruneFrameCache } from '@/features/editor/filmstrip';
import { toMergeClip } from '@/features/export/editor-merge';
import {
  getEditorView,
  getPlayheadSnap,
  getVoiceoverExtendBeat,
  setEditorView,
  setPlayheadSnap,
  setVoiceoverExtendBeat,
  type EditorView,
} from '@/db/settings';
import { useEditorDraft, type EditorClip } from '@/features/editor/use-editor-draft';
import { useEditorAdditions } from '@/features/editor/use-editor-additions';
import { useEditorHistory } from '@/features/editor/use-editor-history';
import { useEditorBack } from '@/features/editor/use-editor-back';
import { keepEmptyEditorOpen, shouldLeaveEmptyEditor } from '@/features/editor/editor-history';
import { useCanSplitAtPlayhead, usePlayheadClip } from '@/features/editor/use-playhead-clip';
import {
  clipSplitAnchor,
  keptAtSplit,
  lastFrameAt,
  placeKept,
  settleKept,
  sourceFrameMs,
} from '@/features/editor/clip-split';
import {
  currentEditorPlayhead,
  registerEditorPlayhead,
  type EditorPlayhead,
} from './projection-playhead';
import { EditorAvatars, SameBeatHint } from './presence-markers';
import { EditorActivity, useEditorPresence } from './use-editor-presence';
import { MAX_PREVIEW_SCALE } from './preview-zoom-geometry';
import {
  FullScreenControls,
  PreviewSurface,
  usePlaybackRow,
  usePreviewGestures,
} from './full-screen-controls';
import {
  Mode,
  previewBuildFailed,
  usePreviewTransport,
} from '@/features/editor/use-preview-transport';
import { useWaveforms } from '@/features/editor/use-waveforms';
import { useVoiceover } from '@/features/editor/use-voiceover';
import { VoiceoverTranscriptSheet } from './voiceover-transcript-sheet';
import { stillForVoiceover, stillPreviewTime } from './voiceover-timing';
import { VoiceoverControls, VOICEOVER_CONTROLS_HEIGHT } from '@/features/editor/voiceover-controls';
import { loadCustomSpeeds, speedMenu } from '@/features/editor/editor-speeds';
import { TipAnchor } from '@/features/tips/tip-anchor';
import { TipLayer } from '@/features/tips/tip-callout';
import type { RibbonHelpId } from '@/features/tips/tips';
import { useTip } from '@/features/tips/use-tip';
import { useToast } from '@/features/toast/toast-provider';
import { captionStyleFor } from '@/features/transcription/caption-style';
import {
  mergeWithNext,
  removeWord,
  replaceWordText,
  setTimes,
  splitAt,
  type CaptionWord,
} from '@/features/transcription/caption-edits';
import {
  clipSpans,
  seedCaptionWords,
  clipWords,
  lineAt,
  timelineCs,
  toFileCs,
  wordGripLimits,
  voiceoverWords,
} from '@/features/transcription/compose';
import { useDraftCaptions } from '@/features/transcription/use-draft-captions';
import { useTextSizeKey } from '@/hooks/use-text-size-key';
import { usePlaybackRate } from '@/hooks/use-playback-rate';
import { useTheme } from '@/hooks/use-theme';
import { claimAudioSession } from '@/utils/audio-session';
import { haptics } from '@/utils/haptics';
import { userMessage } from '@/utils/user-message';
import { clipAudio } from './track-audio';
import { TILE_HEIGHT } from '@/features/editor/clip-tile';
import {
  canNarrateStill,
  canStabilizeBeat,
  clipRender,
  sourceAtTime,
  type ClipCrop,
  type ParsedEdit,
} from '@/utils/segment-window';
import { interiorCutWindow } from '@/utils/transcript-cut';
import { TranscriptEditorSheet, type TranscriptSource } from './transcript-editor-sheet';

import { beatWarning, tutorFormat } from '@/core/tutor';
import { TutorLesson } from '@/features/tutor/lessons';
import { useTutorEnabled } from '@/features/tutor/use-tutor';
import { effMs } from '@/utils/segment-window';
import type { EditorScreenProps } from './contract';

/** Tries at the preview's playback session while the camera underneath still holds the mic. */
const PLAYBACK_SESSION_ATTEMPTS = 20;
const PLAYBACK_SESSION_RETRY_MS = 250;

/**
 * The preview's playback session again, each time the editor is back on top after the first
 * time (usePreviewTransport sets it up on mount). A recorder opened over the editor (Add clips)
 * is the last screen to set the session, and its leave-time restore (no silent-mode playback,
 * mixed with other apps) would otherwise stay: the preview muted by the silent switch. Claimed
 * first, so that restore, if it's still to run, leaves the session alone.
 */
function usePlaybackSessionOnReturn(enabled = true) {
  const returned = useRef(false);
  useScreenFocusEffect(
    useCallback(() => {
      if (!enabled) return;
      if (!returned.current) {
        returned.current = true;
        return;
      }
      claimAudioSession();
      // Refused while the camera underneath still holds the mic: retried until it lets go.
      let live = true;
      let retry: ReturnType<typeof setTimeout> | undefined;
      const apply = (attempt: number) => {
        setAudioModeAsync({
          playsInSilentMode: true,
          allowsRecording: false,
          interruptionMode: 'doNotMix',
        }).catch(() => {
          if (live && attempt < PLAYBACK_SESSION_ATTEMPTS)
            retry = setTimeout(() => apply(attempt + 1), PLAYBACK_SESSION_RETRY_MS);
        });
      };
      apply(1);
      return () => {
        live = false;
        clearTimeout(retry);
      };
    }, [enabled]),
  );
}

/**
 * The timeline editor: the draft playing as it will export (<PulsePreview>), a strip of its
 * clips under a centre playhead, and a bottom bar of tools. Every edit applies at once (no Save),
 * with Close, undo/redo and Export in the bottom toolbar; trims snap to source frames as the
 * engine does.
 *
 * The bottom bar offers Split directly; Edit and Captions open a mode until its ✓.
 * Edit (or a tap on a clip) edits the clip
 * under the playhead, and moving the playhead onto another clip moves the selection with it
 * (nothing is selected on open). Captions picks and downloads a model (every clip is then
 * transcribed in the background); a tapped word is edited or deleted, and sentences are split or
 * merged at the playhead. Captions show over the preview (drag one to move them all) and on a
 * lane under the clips; their edits are kept per clip, so trims and reorders carry them along.
 *
 * The sticky right-edge "+" inserts at the nearest beat boundary in Cards view (a midpoint goes
 * after), or at the exact playhead in Tracks view, splitting metadata when inside a clip.
 * At the end it appends. It offers recordings, imports and screen takes;
 * the playhead then sits after the addition. One undo reverses the split and insertion together.
 * Split, on the main toolbar and in Edit, cuts at the exact playhead in either view without
 * adding media;
 * one Undo rejoins its halves and Redo restores them.
 *
 * No router: where Close, Export, Capture and the captions model go is the caller's
 * (`EditorScreenProps`), and whether the screen is the one on top comes through the focus port.
 */
export function EditorScreen({
  draftId,
  allowEmpty = false,
  automaticPictureInPicture = false,
  clipId,
  narrateStillId,
  playOnOpen,
  startFullScreen = false,
  anchor: openAnchor,
  view: openView,
  reviewCut,
  onClose,
  onExport,
  onOpenSource,
  collaboration,
  documentHistory,
  onAiEdit,
  onAddClips,
  onRecordMac,
  onOpenModelSheet,
  mediaClipboard,
  screenCapture,
  placeLabels,
}: EditorScreenProps) {
  // Not compiled by the React Compiler (as before): its memoization here leaves the track's
  // animated opacity stale until a re-render. To be turned on as a change of its own, tested.
  'use no memo';
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const draft = useEditorDraft(draftId);
  const { clips, covers, options } = draft;
  // Titles are editor metadata. A rename must not replace the clips driving native playback.
  const beatTitles = useMemo(
    () => new Map(draft.segments.map((segment) => [segment.id, segment.title?.trim() || null])),
    [draft.segments],
  );
  const [mode, setMode] = useState<'main' | 'edit' | 'captions' | 'voiceover' | 'callout'>('main');
  const timelineTitles = useMemo(
    () =>
      new Map(
        draft.segments.map((s) => [
          s.id,
          s.stabilization
            ? ['🔒 Stabilized', s.title].filter(Boolean).join(' · ')
            : (s.title ?? null),
        ]),
      ),
    [draft.segments],
  );
  const callouts = useCallouts(draftId, draft.segments, draft.ready);
  const [placement, setPlacement] = useState<CalloutAnchor | null>(null);
  const [followPlacement, setFollowPlacement] = useState(false);
  // A retry uses the picture that was tapped, even if the playhead moved during tracking.
  const followAttempt = useRef<{ id: string; where: CalloutAnchor } | null>(null);
  const [selectedArrow, setSelectedArrow] = useState<string | null>(null);
  const [shapeEdit, setShapeEdit] = useState<{
    draftId: string;
    id: string;
    appearance: CalloutAppearance;
  } | null>(null);
  const [aim, setAim] = useState<Aim | null>(null);
  const placing = mode === 'callout' && placement !== null;
  const focused = useScreenFocused();
  const [confirmation] = useState(() => new CalloutPlacement(setAim));
  const activePlacement =
    placing &&
    focused &&
    clips.some((c) => c.id === placement.clip.id && c.sourceKey === placement.clip.sourceKey)
      ? placement
      : null;
  useLayoutEffect(() => {
    confirmation.setAnchor(activePlacement);
    return () => confirmation.setAnchor(null);
  }, [activePlacement, confirmation]);
  const wantCaptions = useRef(false);
  const [narrationTranscript, setNarrationTranscript] = useState(false);
  const [pendingStill, setPendingStill] = useState(narrateStillId);
  const [stillTarget, setStillTarget] = useState<string>();
  const voiceoverMode = mode === 'voiceover';
  const [extendBeat, setExtendBeat] = useState(getVoiceoverExtendBeat);
  const narratingStill = voiceoverMode && extendBeat ? stillTarget : undefined;
  const { rate, chooseRate } = usePlaybackRate();
  const { ctl, values, playing, holding, status, pictureInPicture } = usePreviewTransport(
    voiceoverMode,
    focused,
    rate,
    automaticPictureInPicture,
  );
  usePlaybackSessionOnReturn(!voiceoverMode);
  const {
    data: draftRows,
    updatedAt: draftRowUpdatedAt,
    error: draftRowError,
  } = useLiveQuery(editorDraftQuery(draftId), [draftId]);
  const project = draftRows[0]?.id === draftId ? draftRows[0] : undefined;
  const coaching = useTutorEnabled() && !!onOpenSource;
  const format = tutorFormat(project?.tutorFormat);
  const [showCardOptions, setShowCardOptions] = useState(false);
  const [showBrevity, setShowBrevity] = useState(false);
  const tutorCues = useMemo(
    () =>
      onOpenSource
        ? new Map(
            draft.segments.map((s) => [
              s.id,
              {
                hook: !!s.isHook,
                warning: coaching ? beatWarning(effMs(s), format) : null,
              },
            ]),
          )
        : undefined,
    [coaching, format, draft.segments, onOpenSource],
  );
  const captionYValue = project?.captionY;
  const [textField, setTextField] = useState<EditorTextField | null>(null);
  const history = useEditorHistory(
    draftId,
    draft.ready && draftRowUpdatedAt !== undefined && draftRowError === undefined,
    clips,
    draft.setValue,
    draft.reorder,
    draft.captionEdits,
    draft.setCaptions,
    captionYValue ?? null,
    (y) => void trackDraftWrite(draftId, setDraftCaptionY(draftId, y)).catch(() => {}),
  );
  // The same object until the place changes, so the caption on the video doesn't re-render.
  const captionStyle = useMemo(() => captionStyleFor(captionYValue), [captionYValue]);
  const { showToast } = useToast();
  const fpsOf = useFrameRates(clips.map((c) => c.uri));
  // Each clip's source frame, ms (NaN until probed: no cut then). The preview cuts on whole source
  // frames, so Split and an exact + treat a cut within a frame of a clip edge as that edge.
  const frameRates = clips.map((c) => fpsOf(c.uri) ?? 0).join(',');
  const frameMs = useMemo(
    () => (frameRates ? frameRates.split(',').map((fps) => sourceFrameMs(Number(fps))) : []),
    [frameRates],
  );
  const peaks = useWaveforms(
    clips.filter((c) => !c.stillImage).map((c) => c.uri),
    !!status?.ready,
  );

  // Cards (thumbnails, for picking and reordering) or Tracks (lengths, scrub, trim): the one
  // last switched to, remembered across sessions (Cards the first time).
  const [view, setView] = useState<EditorView>(() => getEditorView() ?? openView ?? 'clips');
  // Full screen changes the layout around the mounted player, never the saved editor view.
  const [fullScreen, setFullScreen] = useState(startFullScreen);
  const focusScreenButton = useRef(false);
  const cardsReorderActive = useSharedValue(false);
  const exitFullScreen = useCallback(() => {
    ctl.endHold();
    focusScreenButton.current = true;
    setFullScreen(false);
  }, [ctl]);
  useStatusBarStyle(focused && fullScreen ? 'hidden' : null);
  const [snapEnabled, setSnapEnabled] = useState(getPlayheadSnap);
  const [ribbonHelp, setRibbonHelp] = useState<RibbonHelpId | null>(null);
  const dismissRibbonHelp = useCallback(() => setRibbonHelp(null), []);
  const textSizeKey = useTextSizeKey();
  const toggleSnap = () => {
    const enabled = !snapEnabled;
    haptics.tap();
    setSnapEnabled(enabled);
    void setPlayheadSnap(enabled).catch(() => {
      showToast({
        kind: 'error',
        title: 'Couldn’t remember the Snap setting',
        message: 'Your choice still applies in this editor.',
      });
    });
  };
  const [tools, setTools] = useState<'clip' | 'speed'>('clip');
  const splitting = useRef(false);
  const [splitBusy, setSplitBusy] = useState(false);
  const [transcriptSession, setTranscriptSession] = useState<{
    sources: TranscriptSource[];
    initialClipId: string | null;
  } | null>(null);
  const audition = useRef<ReturnType<typeof setTimeout> | null>(null);
  const auditionSequence = useRef(0);
  const stopTranscriptPreview = useCallback(() => {
    auditionSequence.current++;
    if (audition.current) clearTimeout(audition.current);
    audition.current = null;
    ctl.pause();
  }, [ctl]);
  useEffect(() => () => stopTranscriptPreview(), [stopTranscriptPreview]);
  // Each editor opens the timeline at its usual scale (a pinch's scale is kept across views).
  useState(resetTimelineZoom);
  // The bottom bar: the main tools, edit mode (the tools of the clip under the playhead) or the
  // captions tools (for the caption under it). Always the main tools on open (a clip tapped in the
  // recorder opens paused on it, nothing selected).
  const captionTools = mode === 'captions';
  // The word being typed (its clip and index in the clip's words), and its text as it was.
  const [typing, setTyping] = useState<{ clipId: string; i: number; text: string } | null>(null);
  // What's typed so far (the text bar keeps its own state): a tap elsewhere keeps it.
  const typed = useRef<string | null>(null);
  // A scale for the timeline to zoom to (opening, a caption or a clip to edit), and how to ask.
  const [zoomTo, setZoomTo] = useState<(ZoomRequest & { seq: number }) | null>(null);
  const requestZoom = (req: ZoomRequest) => setZoomTo((z) => ({ ...req, seq: (z?.seq ?? 0) + 1 }));
  const [cropping, setCropping] = useState<{
    id: string;
    timeMs: number;
    stabilize?: boolean;
  } | null>(null);
  const [trimmingId, setTrimmingId] = useState<string | null>(null);
  const [customSpeeds, setCustomSpeeds] = useState<readonly number[]>([]);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [surfaceViewport] = useState(() => Dimensions.get('screen'));
  useEffect(() => {
    void loadCustomSpeeds().then(setCustomSpeeds);
  }, []);

  // The preview's clips: the draft's, with the clip being trimmed played whole so the handle can
  // show frames past the current trim. Stable while those don't change (a new array rebuilds).
  const previewClips = useMemo(
    () =>
      clips.map((c) =>
        c.id === trimmingId
          ? {
              ...c.merge,
              startMs: c.edit.baseWindow?.startMs ?? 0,
              endMs: c.edit.baseWindow?.endMs ?? 0,
            }
          : c.merge,
      ),
    [clips, trimmingId],
  );

  // The engine reports after each rebuild, so a status describes the clips the preview had when
  // it came in. Once they change, it's the old clips' until the rebuild reports: lengths alone
  // can't tell (a one-frame trim moves a clip by less than the layout's tolerance).
  const [statusOf, setStatusOf] = useState({ status, clips: previewClips });
  if (statusOf.status !== status) setStatusOf({ status, clips: previewClips });
  const builtStatus = statusOf.clips === previewClips ? status : null;

  // Positions come from the engine once its status describes these clips (see timelineLayout).
  const layout = useMemo(
    () =>
      timelineLayout(
        clips.map((c) => c.lengthMs),
        builtStatus,
      ),
    [clips, builtStatus],
  );
  const measuredPicture =
    !!builtStatus?.ready &&
    trimmingId === null &&
    builtStatus.durationMs === layout.totalMs &&
    builtStatus.clipStartsMs.length === layout.starts.length &&
    layout.starts.every((start, i) => start === builtStatus.clipStartsMs[i]);
  const arrows = useMemo(
    () => layoutCallouts(callouts.values, clips, layout, frameMs),
    [callouts.values, clips, layout, frameMs],
  );
  const laneArrows = useMemo(
    () => (callouts.previewId ? arrows.filter((item) => item.id !== callouts.previewId) : arrows),
    [arrows, callouts.previewId],
  );
  const arrow =
    mode === 'callout' && !placing ? arrows.find((item) => item.id === selectedArrow) : undefined;
  const { failedPlacement, tracking, cancelTracking } = callouts;
  useEffect(() => {
    const attempt = followAttempt.current;
    if (!attempt) return;
    if (
      !focused ||
      mode !== 'callout' ||
      selectedArrow !== attempt.id ||
      !clips.some(
        (c) => c.id === attempt.where.clip.id && c.sourceKey === attempt.where.clip.sourceKey,
      )
    ) {
      if (tracking === attempt.id || failedPlacement?.id === attempt.id) cancelTracking();
      followAttempt.current = null;
    } else if (tracking !== attempt.id && failedPlacement?.id !== attempt.id) {
      followAttempt.current = null;
    }
  }, [focused, mode, selectedArrow, clips, tracking, failedPlacement, cancelTracking]);
  const appearance =
    shapeEdit?.draftId === draftId && shapeEdit.id === arrow?.id ? shapeEdit.appearance : null;
  if (shapeEdit && !appearance) setShapeEdit(null);
  const choosingShape = appearance !== null;
  const cancelShape = useCallback(() => setShapeEdit(null), []);
  const startOfShape = arrow?.startMs;
  const endOfShape = arrow?.endMs;
  // A detector can shorten the interval while the picker is open. Keep a frame of this
  // callout visible while its shape changes, including if the user had scrubbed past its end.
  useLayoutEffect(() => {
    if (!choosingShape || startOfShape === undefined || endOfShape === undefined) return;
    ctl.pause();
    const ms = ctl.getPlayheadMs();
    if (ms < startOfShape || ms >= endOfShape) ctl.seekTo(startOfShape);
  }, [choosingShape, startOfShape, endOfShape, ctl]);
  const showShortcuts = !voiceoverMode && !placing && !typing && !choosingShape;
  const showCallouts = view === 'timeline' && laneArrows.length > 0;
  const laneHeight = showCallouts ? CALLOUT_LANE_HEIGHT : 0;
  // Both edges share three 44 pt targets, even when the optional tracks are empty.
  const topButtonY = showCallouts ? RULER_HEIGHT + laneHeight / 2 : ADD_SIZE / 2;
  const middleButtonY = showCallouts
    ? RULER_HEIGHT + laneHeight + TILE_HEIGHT / 2
    : STRIP_HEIGHT / 2;
  // Captions at the clips' places on this timeline (the preview's), so they sit on the waveform.
  const captions = useDraftCaptions(draftId, draft.segments, layout);
  const { description } = captions;
  const modelId = captions.model?.id ?? null;

  const canvasFrameMs = options ? 1000 / options.fps : 0;
  const { data: cardRows } = useLiveQuery(titleCardStatusQuery(draftId), [draftId]);
  const pictureLayout = useMemo(() => ({ ...layout, frameMs }), [layout, frameMs]);
  const hasFrameCard = !!cardRows[0]?.frame;
  const voiceover = useVoiceover(
    draftId,
    ctl,
    voiceoverMode,
    focused,
    hasFrameCard ? pictureLayout : layout,
    draft.segments,
    { measuredPicture, hasTimedOverlays: !!(arrows.length || captions.lines.length), hasFrameCard },
    narratingStill,
    extendBeat,
    (index) => lastFrameAt(clips[index].edit, layout.starts[index], frameMs[index], canvasFrameMs),
  );
  // End the capture composition on the starting beat so its final frame stays on screen. The displayed timeline and its measurements still cover every beat.
  const recordingClips = useMemo(
    () =>
      voiceover.previewBeatCount == null
        ? previewClips
        : previewClips.slice(0, voiceover.previewBeatCount),
    [previewClips, voiceover.previewBeatCount],
  );
  const [historyDirection, setHistoryDirection] = useState<HistoryTab | null>(null);
  const [restoringBeat, setRestoringBeat] = useState(false);
  const historyRows = useMemo(
    () =>
      historyDirection === 'shared'
        ? (documentHistory?.rows() ?? [])
        : historyDirection
          ? historyPreviewRows(historyDirection, history.stacks, {
              clips,
              layout,
              captions: draft.captionEdits,
              captionY: captionYValue ?? null,
              segments: draft.segments,
              frameMs,
              clipWords: captions.clipRows,
              modelId,
              takes: voiceover.takes,
              narration: {
                takes: voiceover.recordings,
                sourceMuted: voiceover.sourceMuted,
                voiceoverMuted: voiceover.voiceoverMuted,
              },
            })
          : [],
    [
      historyDirection,
      documentHistory,
      history.stacks,
      clips,
      layout,
      draft.captionEdits,
      captionYValue,
      draft.segments,
      frameMs,
      captions.clipRows,
      modelId,
      voiceover.takes,
      voiceover.recordings,
      voiceover.sourceMuted,
      voiceover.voiceoverMuted,
    ],
  );
  const snapTargets = useMemo(
    () => (snapEnabled ? playheadSnapTargets(layout, voiceover.takes) : []),
    [layout, snapEnabled, voiceover.takes],
  );
  const previewOptions = useMemo(
    () => (options ? { ...options, ...voiceover.mix } : null),
    [options, voiceover.mix],
  );
  // The playhead's range is the layout's, known as soon as the clips are (before the preview is up).
  useLayoutEffect(() => ctl.setTotal(layout.totalMs), [ctl, layout.totalMs]);
  // In edit mode the clip being edited is the one under the playhead: scrubbing, flinging or
  // playing onto another clip moves the selection (and its red frame) with it.
  const showBeatOverlay =
    view === 'timeline' && !fullScreen && !placing && !choosingShape && !cropping;
  const tracked = usePlayheadClip(
    layout.starts,
    values.timeMs,
    mode === 'edit' || showBeatOverlay || (voiceoverMode && extendBeat && !playing),
  );
  const previewBeat = showBeatOverlay ? clips[tracked] : undefined;
  const previewBeatName =
    previewBeat &&
    beatDisplayName(previewBeat.label || String(tracked + 1), beatTitles.get(previewBeat.id)) +
      (draft.segments.find((s) => s.id === previewBeat.id)?.stabilization ? ' · Stabilized' : '');
  const candidate = draft.segments[tracked];
  const candidateId = candidate && canNarrateStill(candidate) ? candidate.id : undefined;
  // Follow the scrubber between takes. Keep the target of a recording or failed save
  // selected until it finishes so its controls continue to describe that beat.
  if (
    voiceoverMode &&
    extendBeat &&
    !playing &&
    tracked >= 0 &&
    !voiceover.busy &&
    voiceover.phase !== 'failed' &&
    candidateId !== stillTarget
  ) {
    setStillTarget(candidateId);
  }

  const toggleExtendBeat = () => {
    if (!voiceover.canChangeRecording()) return;
    ctl.pause();
    haptics.tap();
    const next = !extendBeat;
    setStillTarget(
      next ? stillForVoiceover(draft.segments, layout, ctl.getPlayheadMs()) : undefined,
    );
    setExtendBeat(next);
    void setVoiceoverExtendBeat(next).catch(() =>
      showToast({
        kind: 'error',
        title: 'Couldn’t remember narration timing',
        message: 'Your choice still applies in this editor.',
      }),
    );
  };
  // Entering edit mode on a known clip (tapped, moved, or under the playhead): that clip until
  // the playhead's own answer arrives, so the clip's tools show at once, not the main ones first.
  const [editOn, setEditOn] = useState(-1);
  const current =
    mode !== 'edit' ? -1 : tracked >= 0 ? tracked : editOn < clips.length ? editOn : -1;
  // After a reorder, the moved clip is still at its old index in this render.
  const enterEdit = (i: number, clip = clips[i]) => {
    // Selecting the beat under the playhead enters its tools without sending a seek.
    ctl.cancelPendingPreview();
    setEditOn(i);
    setMode('edit');
    const label = clip?.label || String(i + 1);
    const title = clip && beatTitles.get(clip.id);
    const name = view === 'clips' && title ? `${label}, ${title}` : title || label;
    AccessibilityInfo.announceForAccessibility(Announce.editingClip(name));
  };
  if (current < 0 && tools !== 'clip') setTools('clip');

  // Help belongs to the ribbon where it was opened. Close it when that editor context changes.
  useEffect(
    () => dismissRibbonHelp,
    [
      dismissRibbonHelp,
      focused,
      draftId,
      mode,
      cropping,
      choosingShape,
      historyDirection,
      textField,
      transcriptSession,
      narrationTranscript,
    ],
  );

  // Android back leaves crop, typing, the speed row or a mode first, then the editor (only while
  // the editor is on screen: a screen pushed over it handles its own back).
  useEditorBack({
    busy: splitBusy || voiceover.busy,
    cropping: cropping !== null,
    typing: typing !== null,
    cancelShape: choosingShape ? cancelShape : undefined,
    dismissHelp: ribbonHelp ? dismissRibbonHelp : undefined,
    exitFullScreen: fullScreen ? exitFullScreen : undefined,
    tools,
    mode,
    setCropping,
    setTyping,
    setTools,
    setMode,
  });

  // Once per app run: the filmstrip's disk cache keeps only frames of files a clip still plays.
  useEffect(() => {
    allSegments()
      .then((rows) => pruneFrameCache(rows.map((s) => toMergeClip(s).uri)))
      .catch(() => {});
  }, []);

  // The standalone library keeps persisted empty drafts editable through Add. Other callers
  // leave once empty, except when history retains clips for Redo. Wait for the draft row as well
  // as its clips so a loading query cannot close a valid empty draft. Only close while on top:
  // otherwise a recorder over this editor would be closed instead.
  const left = useRef(false);
  const retainedEmpty = useRef(false);
  useEffect(() => {
    retainedEmpty.current = keepEmptyEditorOpen(
      retainedEmpty.current,
      clips.length,
      history.keepEmptyOpen,
    );
    // Drizzle can retain an earlier error after a successful read; updatedAt marks usable rows.
    const draftExists = draftRowUpdatedAt === undefined ? undefined : draftRows.length > 0;
    if (
      left.current ||
      !focused ||
      !draft.loaded ||
      !shouldLeaveEmptyEditor(clips.length, retainedEmpty.current, allowEmpty, draftExists)
    )
      return;
    left.current = true;
    onClose();
  }, [
    focused,
    draft.loaded,
    clips.length,
    history.keepEmptyOpen,
    allowEmpty,
    draftRows.length,
    draftRowUpdatedAt,
    onClose,
  ]);

  // Opened on a clip or at a boundary: the playhead starts there. Placed once the clips are known,
  // before the strip or row is shown (they stay hidden until then, on the UI thread, so no frame
  // shows 0 first).
  const opensPlaced = clipId != null || openAnchor != null;
  const placed = useSharedValue(opensPlaced ? 0 : 1);
  const placedOnce = useRef(!opensPlaced);
  useLayoutEffect(() => {
    if (placedOnce.current) return;
    if (clips.length === 0) {
      // An allowed empty draft still needs its Add button, even with an opening anchor/clip id.
      if (allowEmpty && draft.loaded) placed.set(1);
      return;
    }
    placedOnce.current = true;
    const ids = clips.map((c) => c.id);
    const i = clipId ? ids.indexOf(clipId) : -1;
    // Opened from a clip in the recorder: paused at that clip's start. From its Edit: at its
    // insert cursor, the end on the last frame (as a seek there lands).
    const at = clipId
      ? i > 0
        ? (layout.starts[i] ?? 0)
        : 0
      : timeAtAnchor(openAnchor ?? END, ids, layout.starts, layout.totalMs);
    ctl.place(Math.min(at, Math.max(0, layout.totalMs - 1)));
    placed.set(1);
  }, [
    clips,
    clipId,
    openAnchor,
    ctl,
    layout.starts,
    layout.totalMs,
    placed,
    allowEmpty,
    draft.loaded,
  ]);
  // Capture-and-narrate follows the still by ID while queued additions settle on return.
  useEffect(() => {
    if (!pendingStill || !focused || !draft.loaded) return;
    let live = true;
    const open = async () => {
      const i = draft.segments.findIndex((s) => s.id === pendingStill && canNarrateStill(s));
      if (i < 0) {
        // The recorder committed before returning, but its live-query notification may still
        // be queued. A deleted or trimmed beat can never become ready for this request.
        const rows = await segmentsForDraft(draftId);
        if (!rows.some((s) => s.id === pendingStill && canNarrateStill(s)))
          throw new Error('This still is no longer available to narrate.');
        return;
      }
      if (builtStatus?.error) throw new Error(builtStatus.error);
      if (!builtStatus?.ready || builtStatus.clipStartsMs.length !== clips.length) return;
      ctl.pause();
      ctl.seekTo(
        extendBeat
          ? stillPreviewTime(builtStatus.clipStartsMs[i], draft.segments[i].durationMs)
          : builtStatus.clipStartsMs[i],
      );
      if (!(await ctl.waitUntilSettled()))
        throw new Error('Select the still and choose + → Narrate to try again.');
      if (!live) return;
      setPendingStill(undefined);
      setStillTarget(extendBeat ? pendingStill : undefined);
      setView('timeline');
      setMode('voiceover');
    };
    void open().catch((error: unknown) => {
      if (!live) return;
      setPendingStill(undefined);
      showToast({
        kind: 'error',
        title: 'Couldn’t show the still',
        message: userMessage(error, 'Select the still and try again.', 'open still narration'),
      });
    });
    return () => {
      live = false;
    };
  }, [
    pendingStill,
    extendBeat,
    focused,
    draft.loaded,
    draft.segments,
    draftId,
    builtStatus,
    clips.length,
    ctl,
    showToast,
  ]);
  // The scale the timeline opens at, once the clips are known: the clip it was opened on fitted
  // (`clipZoom`, ready to trim), or the whole draft when it's short (`draftZoom`).
  const openedZoom = useRef(false);
  useLayoutEffect(() => {
    if (openedZoom.current || clips.length === 0 || layout.totalMs <= 0) return;
    openedZoom.current = true;
    const w = Dimensions.get('window').width;
    const c = clipId ? clips.find((x) => x.id === clipId) : undefined;
    const target = c
      ? clipZoom(c.lengthMs, layout.totalMs, w).target
      : draftZoom(layout.totalMs, w);
    requestZoom({ min: target, max: target, target, instant: true });
  }, [clips, clipId, layout.totalMs]);
  // Apply pops back to this mounted editor. Its live rows and durable Undo owner already
  // publish the cut. Reset the previous playhead and zoom just once for this particular result.
  const lastReviewed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focused || !reviewCut || lastReviewed.current === reviewCut.id) return;
    lastReviewed.current = reviewCut.id;
    setView('timeline');
    setMode('main');
    ctl.seekTo(0);
    const target = draftZoom(reviewCut.durationMs, Dimensions.get('window').width);
    requestZoom({ min: target, max: target, target, instant: true });
  }, [focused, reviewCut, ctl]);
  const trackStyle = useAnimatedStyle(() => ({ opacity: placed.get() }));
  const coverStyle = useAnimatedStyle(() => ({ opacity: values.covered.get() }));

  /** Off-clip space was tapped: edit mode ends, or the selected caption word is let go (the
   * captions tools stay until ✓). */
  const deselect = () => {
    if (mode === 'edit') setMode('main');
    else if (captionTools) setPicked(null);
  };
  /** A reorder let go: store the new order (clip ids, slot by slot) if it changed; edit mode, on
   * the moved clip at its new place (the playhead just inside its start, so a slightly different
   * start from the engine still finds it there). */
  const commitOrder = (ids: string[], held: string) => {
    if (ids.length !== clips.length || ids.every((id, i) => id === clips[i].id)) return;
    haptics.drop();
    history.record(null);
    draft.reorder(ids);
    enterEdit(
      ids.indexOf(held),
      clips.find((c) => c.id === held),
    );
    let at = 0;
    for (const id of ids) {
      if (id === held) break;
      at += clips.find((c) => c.id === id)?.lengthMs ?? 0;
    }
    const heldMs = clips.find((c) => c.id === held)?.lengthMs ?? 0;
    ctl.seekTo(at + Math.min(100, heldMs / 2));
  };

  /** A picture tap switches from the caption or voiceover tools to the clip at the tapped time. */
  const tapClip = (i: number, ms?: number) => {
    const c = clips[i];
    if (!c) {
      deselect();
      return;
    }
    if (voiceoverMode && !voiceover.leaveForPicture()) return;
    haptics.tap();
    keepTyped();
    const fromTranscript = captionTools || voiceoverMode;
    wantCaptions.current = false;
    if (fromTranscript) {
      ctl.pause();
      setPicked(null);
    }
    enterEdit(i);
    zoomToClip(i);
    if ((fromTranscript && ms != null) || i !== clipIndexAt(layout.starts, ctl.lastMs)) {
      ctl.seekTo(ms ?? layout.starts[i] ?? 0);
    }
  };

  const slotOf = (i: number) => {
    const start = layout.starts[i] ?? 0;
    const end = i + 1 < layout.starts.length ? layout.starts[i + 1] : layout.totalMs;
    return { start, end };
  };

  /** The clip the tools act on: the one under the playhead, in edit mode. */
  const target = (): { clip: EditorClip; index: number } | null =>
    current >= 0 ? { clip: clips[current], index: current } : null;

  // A change to a clip's length (speed, Reset, undo/redo) moves every later clip, so the playhead
  // would land in another one (and edit mode with it). It stays on the same moment of its source
  // (`playheadAtSource`), placed once the new layout is known (as a trim's end is), and again
  // once the rebuilt preview reports its clip starts, which sit on whole source frames: the first
  // layout's are the clips' exact lengths. A Split places it on its cut the same way, on both.
  const keepOn = useRef<EditorPlayhead | null>(null);
  const presence = collaboration?.presence;
  const presenceTimeline = useMemo(() => ({ clips, layout, frameMs }), [clips, layout, frameMs]);
  const localPresence = useEditorPresence(
    presence,
    presenceTimeline,
    focused,
    transcriptSession || narrationTranscript || textField?.kind === 'project-details'
      ? 'project'
      : captionTools
        ? 'captions'
        : mode === 'main' && !textField
          ? 'viewing'
          : 'editing',
    trimmingId,
    ctl,
    keepOn,
  );
  // Only a committed incoming timeline can arm this path. Local gestures and
  // narration retain their own placement, including during a preview rebuild.
  const stationary =
    !playing &&
    !holding &&
    !voiceoverMode &&
    !voiceover.busy &&
    !trimmingId &&
    !cropping &&
    !history.busy;
  useLayoutEffect(() => {
    if (!focused) return;
    return registerEditorPlayhead(draftId, {
      key: draft.timelineKey,
      clips,
      layout,
      frameMs,
      keepOn,
      ctl,
      idle: () => stationary && !splitting.current && values.mode.get() === Mode.idle,
    });
  }, [focused, draftId, draft.timelineKey, clips, layout, frameMs, ctl, stationary, values.mode]);
  const keepPlayhead = () => {
    ctl.cancelPendingPreview();
    const t = target();
    if (!t) return;
    const { start } = slotOf(t.index);
    keepOn.current = {
      id: t.clip.id,
      uri: t.clip.uri,
      index: t.index,
      sourceMs: sourceAtTime(t.clip.edit, start, Math.max(start, ctl.lastMs), frameMs[t.index]),
      // The change shows on the next render; one that changed no clip (a caption undo) lapses.
      until: Date.now() + 1000,
      placedMs: null,
    };
  };
  useEffect(() => {
    const k = currentEditorPlayhead(draftId, keepOn.current);
    if (!k) {
      keepOn.current = null;
      return;
    }
    const { keep, at } = placeKept(k, clips, layout, frameMs, Date.now(), canvasFrameMs);
    keepOn.current = keep;
    if (at !== null) ctl.endTrim(at);
    // Only a change of the clips places it (the layout follows them).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips]);
  useEffect(() => {
    const k = currentEditorPlayhead(draftId, keepOn.current);
    // Wait for the preview's positions of these clips (`builtStatus` describes them).
    if (!k || !builtStatus) return;
    const step = settleKept(
      k,
      clips,
      layout,
      frameMs,
      Date.now(),
      values.timeMs.get(),
      canvasFrameMs,
    );
    keepOn.current = step.keep;
    if (step.at !== null) ctl.seekTo(step.at);
    // Only a new layout places it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  const edit = (opKey: string | null, change: (e: ParsedEdit) => ParsedEdit) => {
    const t = target();
    if (!t || !t.clip.editable) return;
    haptics.tap();
    history.record(opKey && `${opKey}:${t.clip.id}`);
    const next = change(t.clip.edit);
    if (next.speed !== t.clip.edit.speed) keepPlayhead();
    draft.setEdit(t.clip.id, next);
  };

  const onTap = (ms: number) => {
    if (ms < 0 || ms > layout.totalMs) {
      deselect();
      return;
    }
    tapClip(clipIndexAt(layout.starts, ms), ms);
  };

  const sel = current >= 0 ? clips[current] : null;
  const selectedSegment = draft.segments[current];
  const canStabilize = draft.options && selectedSegment && canStabilizeBeat(selectedSegment);
  const canSplit = useCanSplitAtPlayhead(clips, layout, values.timeMs, frameMs);
  const selFps = sel ? fpsOf(sel.uri) : null;
  const trim: TrimInfo | null =
    sel?.editable && selFps
      ? {
          startMs: sel.edit.startMs,
          endMs: sel.edit.endMs,
          sourceMs: sel.sourceMs,
          sourceStartMs: sel.edit.baseWindow?.startMs,
          sourceEndMs: sel.edit.baseWindow?.endMs,
          speed: sel.edit.speed,
          slotStartMs: slotOf(current).start,
          frameMs: 1000 / selFps,
        }
      : null;

  // The clip whose grip was grabbed, and its trim then: the release applies to it even if the
  // clip under the playhead changed meanwhile.
  const trimmed = useRef<{ clip: EditorClip; trim: TrimInfo } | null>(null);
  const onTrimStart = () => {
    if (!sel || !trim) return;
    haptics.pickUp();
    trimmed.current = { clip: sel, trim };
    setTrimmingId(sel.id);
    ctl.beginDrag();
  };

  const onTrimEnd = (side: TrimSide, ms: number) => {
    setTrimmingId(null);
    const grabbed = trimmed.current;
    trimmed.current = null;
    const sel = grabbed ? clips.find((c) => c.id === grabbed.clip.id) : undefined;
    const trim = grabbed?.trim;
    if (!sel || !trim || !sel.editable) {
      ctl.endScrub(ctl.lastMs);
      return { leftMs: 0, lengthMs: 0 };
    }
    const e = sel.edit;
    const next = side === 1 ? { ...e, startMs: Math.round(ms) } : { ...e, endMs: Math.round(ms) };
    if (next.startMs !== e.startMs || next.endMs !== e.endMs) {
      history.record(`trim:${sel.id}`);
      history.close();
      draft.setEdit(sel.id, next);
    }
    const lengthMs = (next.endMs - next.startMs) / next.speed;
    const start = trim.slotStartMs;
    // The playhead goes to the new start, or to the last frame played before the new end.
    ctl.endTrim(side === 1 ? start : lastFrameAt(next, start, trim.frameMs, canvasFrameMs));
    return { leftMs: start, lengthMs };
  };

  const startCrop = (stabilize = false) => {
    const t = target();
    if (!t || !t.clip.editable || (stabilize && !canStabilize)) return;
    ctl.pause();
    haptics.tap();
    const { start } = slotOf(t.index);
    const e = t.clip.edit;
    const at =
      ctl.lastMs >= start && ctl.lastMs < slotOf(t.index).end
        ? e.startMs + (ctl.lastMs - start) * e.speed
        : e.startMs;
    setCropping({
      id: t.clip.id,
      stabilize,
      timeMs: clamp(at, e.startMs, Math.max(e.startMs, e.endMs - 1)),
    });
  };

  const finishCrop = (crop: ClipCrop | null) => {
    const c = clips.find((x) => x.id === cropping?.id);
    setCropping(null);
    if (!c) return;
    const same = JSON.stringify(crop) === JSON.stringify(c.edit.crop);
    if (same) return;
    history.record(null);
    draft.setEdit(c.id, { ...c.edit, crop });
  };

  /** Delete the clip under the playhead (edit mode stays, on the clip that comes there next: the
   * playhead goes to the deleted clip's start). One at a time: a second tap while one is going
   * would delete the clip that's under the playhead for a moment, not the next. */
  const deleting = useRef<string | null>(null);
  useEffect(() => {
    if (deleting.current && !clips.some((c) => c.id === deleting.current)) deleting.current = null;
  }, [clips]);
  const remove = () => {
    const t = target();
    if (!t || deleting.current) return;
    haptics.drop();
    deleting.current = t.clip.id;
    const { start } = slotOf(t.index);
    ctl.seekTo(start);
    void draft.remove(t.clip.id).then((deleted) => {
      // Deleted: the guard goes once the clip is gone from the clips (above).
      if (!deleted) deleting.current = null;
      else AccessibilityInfo.announceForAccessibility(Announce.clipDeleted);
    });
  };

  // Export and the recorder (Add clips) read the stored clips: each opens once every edit asked for
  // is stored (a cover renders first, up to about half a second), and one screen opens per tap
  // until the editor is back on screen.
  const opening = useRef(false);
  useScreenFocusEffect(
    useCallback(() => {
      opening.current = false;
    }, []),
  );
  const openOver = (go: () => void, beforeRead?: () => Promise<void>) => {
    if (opening.current) return;
    opening.current = true;
    ctl.pause();
    void (beforeRead?.() ?? Promise.resolve()).then(flushDraftWrites).then(go);
  };
  const openSharing = () => {
    if (collaboration)
      openOver(() => collaboration.onPress(projectTitle), callouts.waitForDetection);
  };
  const openBrevity = () => {
    ctl.pause();
    setShowBrevity(true);
  };
  const openSource = () => {
    const source = selectedSegment?.sourceDraftId;
    const beat = selectedSegment?.sourceSegmentId;
    if (!source || !beat || !onOpenSource) return;
    if (editorDraftQuery(source).get()?.uploadStatus === 'uploading') {
      showToast({ kind: 'error', title: 'Wait for this project to finish uploading.' });
      return;
    }
    if (
      source === draftId ||
      !segmentsForDraft(source)
        .all()
        .some((s) => s.id === beat)
    ) {
      showToast({
        kind: 'error',
        title: 'Original unavailable',
        message: 'This copy still plays in your stand-up.',
      });
      return;
    }
    openOver(() => onOpenSource(source, beat));
  };
  const openExport = () => {
    if (voiceoverMode || voiceover.busy || splitting.current) return;
    if (clips.length > 0) openOver(() => onExport(draftId), callouts.waitForDetection);
  };

  // --- Adding clips (the "+") ---------------------------------------------------------------
  const add = useEditorAdditions({
    draftId,
    clips,
    frameMs,
    layout,
    timeMs: values.timeMs,
    focused,
    view,
    previewReady:
      !!builtStatus?.ready &&
      !builtStatus.error &&
      builtStatus.clipStartsMs.length === clips.length,
    playOnOpen,
    getTransportIntent: ctl.getTransportIntent,
    pause: ctl.pause,
    seekTo: ctl.seekTo,
    onNarrateStill: setPendingStill,
    recordAdded: history.recordAdded,
    beginBatch: history.beginBatch,
    endBatch: history.endBatch,
    leaveEditMode: () => setMode((m) => (m === 'edit' ? 'main' : m)),
    openOver,
    onAddClips,
    onRecordMac,
    screenCapture,
    placeLabels,
  });
  const clipboard = useRef<Awaited<ReturnType<typeof copyBeat>> | null>(null);
  const [copiedRevision, setCopiedRevision] = useState<string>();
  const copyGeneration = useRef(0);
  const [clipboardDraft, setClipboardDraft] = useState<string | null>(null);
  if (clipboardDraft !== null && clipboardDraft !== draftId) setClipboardDraft(null);
  useEffect(
    () => () => {
      copyGeneration.current++;
      clipboard.current?.dispose();
      clipboard.current = null;
    },
    [draftId],
  );
  const canPasteBeat = clipboardDraft === draftId && copiedRevision === mediaClipboard?.revision;
  const copySelected = async () => {
    if (!sel) return;
    const generation = ++copyGeneration.current;
    try {
      const snapshot = await copyBeat(draftId, sel.id);
      if (generation !== copyGeneration.current) {
        snapshot.dispose();
        return;
      }
      clipboard.current?.dispose();
      clipboard.current = snapshot;
      setCopiedRevision(mediaClipboard?.revision);
      setClipboardDraft(draftId);
      showToast({ kind: 'success', title: 'Beat copied' });
    } catch (error) {
      showToast({
        kind: 'error',
        title: 'Couldn’t copy beat',
        message: userMessage(error, 'Try again.', 'copy beat'),
      });
    }
  };
  const insertBeat = async (operation: 'paste' | 'duplicate') => {
    if (splitting.current || history.busy || add.busy) return;
    const copied = clipboard.current;
    if (operation === 'paste' && copied?.draftId !== draftId) return;
    if (operation === 'duplicate' && !sel) return;
    ctl.pause();
    const anchor =
      operation === 'duplicate'
        ? anchorAtSlot(
            current + 1,
            clips.map((clip) => clip.id),
          )
        : add.anchorNow();
    const key = randomUUID();
    splitting.current = true;
    setSplitBusy(true);
    try {
      await history.beginBatch(key);
      if (operation === 'duplicate' && sel) {
        const snapshot = await copyBeat(draftId, sel.id);
        try {
          await snapshot.paste(anchor);
        } finally {
          snapshot.dispose();
        }
      } else {
        await copied?.paste(anchor);
      }
    } catch (error) {
      showToast({
        kind: 'error',
        title: operation === 'duplicate' ? 'Couldn’t duplicate beat' : 'Couldn’t paste beat',
        message: userMessage(error, 'Try again.', operation + ' beat'),
      });
    } finally {
      history.endBatch(key);
      splitting.current = false;
      setSplitBusy(false);
    }
  };
  const { screen, screenLive } = add;

  /** Split the current source window without adding media; one history step rejoins it. */
  const split = () => {
    if (splitting.current || history.busy || add.busy) return;
    ctl.pause();
    const timeMs = values.timeMs.get();
    const anchor = clipSplitAnchor(clips, layout, timeMs, randomUUID, frameMs);
    if (!anchor) return;
    splitting.current = true;
    setSplitBusy(true);
    haptics.tap();
    const key = randomUUID();
    void (async () => {
      // Finish an Undo already in flight and keep further history taps out until the receipt
      // owns the committed halves. The database also waits for pending clip edits.
      await history.beginBatch(key);
      // Onto the cut, the right half's first frame: on the halves' lengths as soon as their rows
      // show (before or after the receipt), then on the boundary the rebuilt preview reports.
      const kept = keptAtSplit(anchor.split!);
      keepOn.current = kept;
      try {
        const receipt = await splitSegment(draftId, anchor);
        history.recordAdded([], [receipt]);
        if (keepOn.current === kept) keepOn.current = { ...kept, until: Date.now() + 3000 };
        AccessibilityInfo.announceForAccessibility(Announce.clipSplit);
      } catch (error) {
        if (keepOn.current === kept) keepOn.current = null;
        showToast({
          kind: 'error',
          title: 'Couldn’t split the clip',
          message: userMessage(error, 'Try another position inside the clip.', 'split clip'),
        });
      } finally {
        history.endBatch(key);
        splitting.current = false;
        setSplitBusy(false);
      }
    })();
  };

  const reset = () => {
    const t = target();
    if (!t) return;
    haptics.tap();
    // A legacy baked edit can't come back once its file is gone.
    if (t.clip.editable) history.record(null);
    keepPlayhead();
    draft.setValue(t.clip.id, null);
  };

  // --- Captions ---------------------------------------------------------------------------
  // Captions with no model opens the model picker; once one is picked, the captions tools open
  // and its download starts here (the person asked for captions).
  const captionStatus = captions.state.status;
  const { download: downloadCaptionsModel } = captions;
  useEffect(() => {
    if (!wantCaptions.current || captionStatus === 'no-model') return;
    wantCaptions.current = false;
    if (captionStatus === 'needs-download') downloadCaptionsModel();
    setMode('captions');
  }, [captionStatus, downloadCaptionsModel]);

  // The microphone is visible again after leaving Narrate. Only teach it after a menu entry.
  const [usedNarrateMenu, setUsedNarrateMenu] = useState(false);
  const narrateTip = useTip(
    'narrate',
    usedNarrateMenu &&
      focused &&
      showShortcuts &&
      view === 'timeline' &&
      mode === 'main' &&
      !fullScreen &&
      !ribbonHelp &&
      !playing &&
      !cropping &&
      !textField &&
      !add.busy,
  );
  const captionsTip = useTip(
    'captions',
    focused &&
      !ribbonHelp &&
      !fullScreen &&
      draft.loaded &&
      clips.length > 0 &&
      mode === 'main' &&
      captionStatus === 'no-model',
    { delayMs: 800 },
  );

  const openCaptions = () => {
    ctl.cancelPendingPreview();
    haptics.tap();
    captionsTip.retire();
    if (captionStatus === 'no-model') {
      wantCaptions.current = true;
      onOpenModelSheet();
      return;
    }
    if (captionStatus === 'needs-download') captions.download();
    setMode('captions');
    setPicked(null);
    // The sentence under the playhead (or the next one) at a scale its words can be edited at.
    const pos = values.timeMs.get() / 10;
    const at = lineAt(captions.lines, pos);
    zoomToCaption(at >= 0 ? at : captions.lines.findIndex((l) => l.t0 > pos));
  };

  // Editing captions: the timeline (where the captions lane is), zoomed so the sentence's words
  // can be read and grabbed (`captionZoom`).
  const zoomToCaption = (i: number, word = -1) => {
    const line = captions.lines[i];
    if (!line?.words?.length) return;
    if (view !== 'timeline') setView('timeline');
    requestZoom(captionZoom(line.words, Dimensions.get('window').width, word));
  };
  /** Editing clip `i` on the timeline: zoomed so the whole clip and its grips are in view. */
  const zoomToClip = (i: number) => {
    const c = clips[i];
    if (!c || view !== 'timeline') return;
    requestZoom(clipZoom(c.lengthMs, layout.totalMs, Dimensions.get('window').width));
  };

  // --- Caption selection and editing (the lane) ---------------------------------------
  const lines = captions.lines;
  // A word is selected by tapping it (on the lane or on the video), and stays selected while the
  // playhead moves or plays, until another is tapped, the lane's or the screen's empty space is,
  // or it's deleted. Edit and Delete act on it (off until one is tapped); Split and Merge act at
  // the playhead (`CaptionTools`).
  /** The selected word (clip id and index in the clip's words), while the captions tools are
   * open. */
  const [picked, setPicked] = useState<{ clipId: string; i: number } | null>(null);
  /** The selected word's sentence (its index in `lines`), and the word's index in its words. */
  const selLine =
    captionTools && picked
      ? lines.findIndex((l) => l.clipId === picked.clipId && picked.i >= l.from && picked.i < l.to)
      : -1;
  const selWord = selLine >= 0 && picked ? picked.i - lines[selLine].from : -1;
  // A selection (and typing) is an index in the clip's words: once the words are others (undo,
  // redo, Reset, another model), it's let go rather than moved onto another word.
  const letGo = () => {
    setPicked(null);
    setTyping(null);
  };
  const [pickedModel, setPickedModel] = useState(modelId);
  if (pickedModel !== modelId) {
    setPickedModel(modelId);
    letGo();
  }
  const openHistory = (direction: HistoryTab) => {
    ctl.pause();
    setHistoryDirection(direction);
  };
  const jumpToHistoryEntry = (ms: number) => {
    setHistoryDirection(null);
    keepOn.current = null;
    letGo();
    setView('timeline');
    ctl.seekTo(ms);
  };
  const restoreFromHistory = async (receiptId: string) => {
    const shared = historyDirection === 'shared';
    if (
      restoringBeat ||
      history.stacks.batchOpen ||
      history.busy ||
      (shared ? !documentHistory : !history.canUndo) ||
      add.busy ||
      splitting.current
    )
      return;
    setRestoringBeat(true);
    setHistoryDirection(null);
    letGo();
    keepPlayhead();
    callouts.cancelTracking();
    try {
      if (shared) await documentHistory!.restore(receiptId);
      else await restoreDeletedBeat(draftId, receiptId);
      showToast({ kind: 'success', title: 'Clip restored' });
    } catch (error) {
      showToast({
        kind: 'error',
        title: 'Couldn’t restore clip',
        message: userMessage(error, 'Check the edit history and try again.', 'restore clip'),
      });
    } finally {
      setRestoringBeat(false);
    }
  };
  const undo = () => {
    if (!history.canUndo) return;
    letGo();
    keepPlayhead();
    callouts.cancelTracking();
    history.undo();
  };
  const redo = () => {
    if (!history.canRedo) return;
    letGo();
    keepPlayhead();
    callouts.cancelTracking();
    history.redo();
  };

  /** A tap on a caption selects the word tapped and moves the playhead to its start (in a gap:
   * lets the selection go, the playhead to where it was tapped). On the lane (`toggle`), a tap on
   * the selected word lets it go. */
  const onCaptionTap = (ms: number, toggle = false) => {
    if (voiceoverMode) {
      seekVoiceover(ms);
      return;
    }
    // A tap while typing finishes the word (keeping what's typed); the next tap selects.
    if (keepTyped()) return;
    if (!captionTools) setMode('captions');
    ctl.pause();
    const i = lineAt(lines, ms / 10);
    if (i < 0) {
      setPicked(null);
      ctl.seekTo(ms);
      return;
    }
    haptics.tap();
    const ws = lines[i].words ?? [];
    let k = 0;
    for (let j = 0; j < ws.length; j++) if (ms / 10 >= ws[j].t0) k = j;
    zoomToCaption(i, k);
    const again = toggle && selLine === i && selWord === k;
    setPicked(again ? null : { clipId: lines[i].clipId, i: lines[i].from + k });
    ctl.seekTo((ws[k] ?? lines[i]).t0 * 10);
  };

  const segmentOf = (id: string) => draft.segments.find((s) => s.id === id);
  const narrationOf = (id: string) => voiceover.takes.find((t) => t.id === id);
  /** A clip's caption words as they are now (its edit, else the model's with the sentences shown
   * marked, so the first edit keeps them). */
  const wordsOf = (clipId: string): CaptionWord[] => {
    const seg = segmentOf(clipId);
    const take = narrationOf(clipId);
    const own = take ? voiceoverWords(take, modelId) : seg && clipWords(seg, captions.clipRows);
    if (!own) return [];
    return seedCaptionWords(clipId, own.words, lines);
  };

  // Use the selected word's source timing, never its composed (trimmed/speed-adjusted)
  // position. The first pass keeps footage on both sides, sharing the existing split receipt.
  const speechSegment = captionTools && picked ? segmentOf(picked.clipId) : undefined;
  const speechClip = speechSegment && clips.find((c) => c.id === speechSegment.id);
  const speechWord =
    speechSegment && picked
      ? clipWords(speechSegment, captions.clipRows)?.words[picked.i]
      : undefined;
  const speechFps = speechClip && fpsOf(speechClip.uri);
  const speechWindow =
    speechSegment && speechWord && speechFps && selWord >= 0
      ? interiorCutWindow(
          clipRender(speechSegment),
          speechWord.t0 * 10,
          speechWord.t1 * 10,
          speechFps,
        )
      : null;
  const speechCut =
    speechClip && speechWord && speechFps && speechWindow
      ? { clip: speechClip, word: speechWord, fps: speechFps, window: speechWindow }
      : null;

  const cutSpeech = () => {
    if (!speechCut || splitting.current || history.busy || add.busy) return;
    const { clip, word, fps, window } = speechCut;
    const cutTimeMs =
      (layout.starts[clips.findIndex((c) => c.id === clip.id)] ?? 0) +
      (window.startMs - clip.merge.startMs) / clip.merge.speed;
    ctl.pause();
    splitting.current = true;
    setSplitBusy(true);
    haptics.tap();
    const key = randomUUID();
    void (async () => {
      try {
        await history.beginBatch(key);
        const receipt = await cutSegmentRange(draftId, {
          clipId: clip.id,
          sourceKey: clip.sourceKey,
          startMs: word.t0 * 10,
          endMs: word.t1 * 10,
          rightId: randomUUID(),
          fps,
        });
        history.recordAdded([], [receipt]);
        letGo();
        ctl.seekTo(cutTimeMs);
        showToast({
          kind: 'success',
          title: `Cut “${word.text}” from video`,
          message: 'Undo restores the audio, video and captions.',
        });
      } catch (error) {
        showToast({
          kind: 'error',
          title: 'Couldn’t cut the word',
          message: userMessage(error, 'Select a word inside the beat and try again.', 'cut speech'),
        });
      } finally {
        history.endBatch(key);
        splitting.current = false;
        setSplitBusy(false);
      }
    })();
  };

  const openTranscript = () => {
    if (splitting.current || history.busy || add.busy || voiceover.busy) return;
    ctl.pause();
    const sources: TranscriptSource[] = clips.flatMap((clip, index) => {
      const segment = segmentOf(clip.id);
      if (!segment) return [];
      const own = clipWords(segment, captions.clipRows);
      const row = captions.clipRows.get(clip.id);
      const recording =
        row && !row.failed && row.file === clipRender(segment).file ? row : undefined;
      return [
        {
          segment: { ...segment },
          sourceKey: clip.sourceKey,
          uri: clip.uri,
          sourceMuted: voiceover.sourceMuted,
          label: beatDisplayName(clip.label || String(index + 1), segment.title),
          hasTranscript: !!own && !own.failed,
          words: wordsOf(clip.id),
          recordedWords: recording?.words,
          fps: fpsOf(clip.uri),
          transcript:
            recording && captions.model
              ? {
                  model: captions.model.id,
                  file: recording.file,
                  words: JSON.stringify(recording.words),
                }
              : undefined,
        },
      ];
    });
    setTranscriptSession({
      sources,
      initialClipId: picked?.clipId ?? clips[clipIndexAt(layout.starts, ctl.lastMs)]?.id ?? null,
    });
  };

  const previewTranscriptCut = (clipId: string, startMs: number, endMs: number) => {
    stopTranscriptPreview();
    const clip = clips.find((c) => c.id === clipId);
    const frozen = transcriptSession?.sources.find((s) => s.segment.id === clipId);
    if (!clip || clip.sourceKey !== frozen?.sourceKey) {
      showToast({
        kind: 'error',
        title: 'The beat changed',
        message: 'Close and reopen the transcript.',
      });
      return;
    }
    const index = clips.indexOf(clip);
    const start = Math.max(clip.merge.startMs, startMs - 300);
    const end = Math.min(clip.merge.endMs, endMs + 300);
    const seq = auditionSequence.current;
    ctl.seekTo((layout.starts[index] ?? 0) + (start - clip.merge.startMs) / clip.merge.speed);
    void ctl.waitUntilSettled().then((ready) => {
      if (!ready || seq !== auditionSequence.current) return;
      ctl.play();
      audition.current = setTimeout(
        stopTranscriptPreview,
        Math.min(5000, (end - start) / clip.merge.speed),
      );
    });
  };

  const applyTranscriptCuts = async (requests: TranscriptCutRequest[]) => {
    if (splitting.current || history.busy || add.busy)
      throw new Error('Wait for the current edit to finish.');
    stopTranscriptPreview();
    splitting.current = true;
    setSplitBusy(true);
    const key = randomUUID();
    try {
      await history.beginBatch(key);
      const result = await cutTranscriptRanges(draftId, requests);
      history.recordAdded(result.ids, result.splits);
      letGo();
      // Review the new sequence from its start; cuts may be before or after the old playhead.
      ctl.seekTo(0);
      showToast({
        kind: 'success',
        title: `Removed ${(result.removedMs / 1000).toFixed(1)} seconds from video`,
        message: 'One Undo restores all of these cuts.',
      });
    } finally {
      history.endBatch(key);
      splitting.current = false;
      setSplitBusy(false);
    }
  };
  const saveTranscriptCaptions = async (edits: BeatTranscriptEdit[]) => {
    if (splitting.current || history.busy || add.busy)
      throw new Error('Wait for the current edit to finish.');
    await trackAtomicDraftWrite(draftId, (otherWritesPending) =>
      editBeatTranscripts(draftId, edits, otherWritesPending),
    );
    letGo();
  };
  const reportNarrationCaptionError = (error: unknown) =>
    showToast({
      kind: 'error',
      title: 'Couldn’t save narration captions',
      message: userMessage(error, 'Try again.', 'narration captions'),
    });
  /** Store a clip's caption words, in the file it plays (one undo step). */
  const saveCaptionWords = (clipId: string, words: CaptionWord[]) => {
    const take = narrationOf(clipId);
    if (take) {
      void history
        .editNarrationCaption(
          take.id,
          JSON.stringify({ file: take.filename, words }),
          take.captionEdit,
        )
        .catch(reportNarrationCaptionError);
      return;
    }
    const seg = segmentOf(clipId);
    if (!seg) return;
    history.record(null);
    draft.setCaptions(new Map([[clipId, JSON.stringify({ file: clipRender(seg).file, words })]]));
  };

  // What the selected word's grips may do (timeline ms): its box and how far each edge can go
  // (each edge moves only its own word).
  const spans = clipSpans(draft.segments, layout);
  const captionDrag = wordGripLimits(lines, selLine, selWord, spans);

  /** A selected word's grip let go: `side` 1 its start, 2 its end, at timeline `ms` (that word
   * only). Saved in the clip's file time, one undo step. */
  const onCaptionDragEnd = (side: number, ms: number) => {
    const line = selLine >= 0 ? lines[selLine] : null;
    const span = line?.span ?? (line ? spans.get(line.clipId) : undefined);
    if (!line || !span || !captionDrag) {
      ctl.endScrub(ctl.lastMs);
      return;
    }
    // The word's edges as they'll be drawn (timeline ms): saved (if moved) and mapped back as the
    // captions are, so the playhead lands inside the word.
    let t0 = captionDrag.box.t0;
    let t1 = captionDrag.box.t1;
    if (Math.abs(ms - (side === 1 ? t0 : t1)) >= 1) {
      const i = line.from + selWord;
      const cs = toFileCs(span, ms);
      const words = setTimes(wordsOf(line.clipId), i, side === 1 ? { t0: cs } : { t1: cs });
      haptics.drop();
      saveCaptionWords(line.clipId, words);
      t0 = timelineCs(span, words[i].t0) * 10;
      t1 = timelineCs(span, words[i].t1) * 10;
    }
    // The preview and the playhead on the edge that was moved (for its end, a hair inside, so a
    // word that starts right there isn't the one under it).
    ctl.endScrub(side === 1 ? t0 : Math.max(t0, t1 - 1));
  };

  const editCaption = () => {
    if (selLine < 0) return;
    ctl.pause();
    const line = lines[selLine];
    const w = line.words?.[selWord];
    typed.current = null;
    setTyping({ clipId: line.clipId, i: line.from + selWord, text: w?.text ?? '' });
  };
  const deleteCaption = () => {
    if (selLine < 0) return;
    haptics.tap();
    const line = lines[selLine];
    setPicked(null);
    saveCaptionWords(line.clipId, removeWord(wordsOf(line.clipId), line.from + selWord));
  };
  /** A new sentence from word `i` of the clip's words on. */
  const splitCaption = (clipId: string, i: number) => {
    haptics.tap();
    saveCaptionWords(clipId, splitAt(wordsOf(clipId), i));
  };
  /** The sentence ending before word `to` of the clip's words joined with the next. */
  const mergeCaption = (clipId: string, to: number) => {
    haptics.tap();
    saveCaptionWords(clipId, mergeWithNext(wordsOf(clipId), to));
  };
  const pickedTake = picked && narrationOf(picked.clipId);
  const captionsEdited = pickedTake
    ? pickedTake.captionEdit != null
    : [...draft.captionEdits.values()].some((v) => v != null);
  const resetCaptions = () => {
    if (pickedTake) {
      haptics.tap();
      letGo();
      void history
        .editNarrationCaption(pickedTake.id, null, pickedTake.captionEdit)
        .catch(reportNarrationCaptionError);
      return;
    }
    const edited = [...draft.captionEdits].filter(([, v]) => v != null);
    if (!edited.length) return;
    haptics.tap();
    letGo();
    history.record(null);
    draft.setCaptions(new Map(edited.map(([id]) => [id, null])));
  };
  const moveCaptions = (y: number) => {
    // One undo step per drag (it reports once, when let go).
    history.record('captionY');
    history.close();
    return trackDraftWrite(draftId, setDraftCaptionY(draftId, y)).catch((e: unknown) => {
      showToast({ kind: 'error', title: 'Couldn’t move the captions', message: 'Try again.' });
      throw e;
    });
  };

  /** Typing interrupted by a tap elsewhere: what's typed is kept, as ✓ would. True if typing. */
  const keepTyped = () => {
    if (!typing) return false;
    finishTyping(typed.current ?? typing.text);
    return true;
  };
  /** Typing done: the word's new text (several words if typed as several; none deletes it). */
  const finishTyping = (text: string) => {
    const t = typing;
    typed.current = null;
    setTyping(null);
    if (!t) return;
    const clean = text.trim();
    // Emptied: the word is gone, and so is the selection.
    if (!clean) setPicked(null);
    if (clean !== t.text)
      saveCaptionWords(t.clipId, replaceWordText(wordsOf(t.clipId), t.i, clean));
  };

  function seekVoiceover(ms: number) {
    if (voiceover.busy) return;
    voiceover.selectAt(ms);
    ctl.seekTo(ms, { allowEnd: true });
  }
  // Nothing to play until an edit (or Undo) builds a timeline again (#365). Pause still works.
  const playBlocked = previewBuildFailed(status) && !playing;
  const togglePreview = () => {
    if (playBlocked) return;
    if (voiceoverMode) {
      if (voiceover.busy) return;
      voiceover.selectAt(ctl.getPlayheadMs());
    }
    ctl.toggle();
  };
  const addBusy = add.busy || history.busy || splitBusy;
  const voiceoverEntryDisabled = addBusy || voiceover.busy;
  const showVoiceovers = voiceoverMode || voiceover.takes.length > 0;
  const audioFor = (clip: EditorClip) =>
    clipAudio(clip.edit.muted, !clip.stillImage && hasSourceAudio(clip.uri));
  const audioDisabled =
    voiceoverEntryDisabled ||
    (voiceoverMode && voiceover.phase === 'failed') ||
    libraryNewerSchema() ||
    !!trimmingId ||
    placing ||
    choosingShape ||
    !!typing;
  const audioFailure = (error: unknown) =>
    showToast({
      kind: 'error',
      title: 'Couldn’t change audio',
      message: userMessage(error, 'Try again.', 'change audio'),
    });
  const toggleClipMute = (clip: EditorClip) => {
    if (audioDisabled || !voiceover.canChangeRecording() || audioFor(clip) === 'missing') return;
    haptics.tap();
    ctl.pause();
    if (!clip.editable) {
      // Saving a regular edit would discard a legacy clip's rendered picture.
      void trackAtomicDraftWrite(draftId, () => setBakedClipMuted(clip.id, !clip.edit.muted)).catch(
        audioFailure,
      );
      return;
    }
    history.record(null);
    draft.setEdit(clip.id, { ...clip.edit, muted: !clip.edit.muted });
  };
  const toggleTakeMute = (takeId: string) => {
    if (audioDisabled || !voiceover.canChangeRecording()) return;
    haptics.tap();
    void voiceover.toggleTakeMute(takeId).catch(audioFailure);
  };
  const stripHeight = timelineStripHeight(laneHeight, showVoiceovers);
  const card = useMemo(
    () => resolveTitleCard(cardRows[0]?.frame, draft.segments, pictureLayout),
    [cardRows, draft.segments, pictureLayout],
  );
  const savedCard =
    card?.kind === 'frame' ? card.timeMs : (card?.kind ?? (cardRows[0]?.image ? 'image' : null));
  const metadataEditable = !libraryNewerSchema() && !voiceoverEntryDisabled;
  const canSetOpening = metadataEditable && !history.stacks.batchOpen && clips.length > 0;
  const makeHook = async () => {
    if (!canSetOpening || splitting.current) return;
    // The UI clock can cross a beat boundary before React hears about the new selection.
    const beat = clips[clipIndexAt(layout.starts, ctl.pauseAtPlayhead())];
    if (!beat) return;
    splitting.current = true;
    setSplitBusy(true);
    try {
      await promoteHook(draftId, beat.id, undefined, beat.sourceKey);
      keepOn.current = null;
      setMode('main');
      ctl.seekTo(0);
      showToast({ kind: 'success', title: 'Your hook is first' });
    } catch (error) {
      showToast({
        kind: 'error',
        title: 'Couldn’t set the hook',
        message: userMessage(error, 'Choose the beat again.', 'promote hook'),
      });
    } finally {
      splitting.current = false;
      setSplitBusy(false);
    }
  };
  const hookAction = onOpenSource && { onPress: makeHook, disabled: !canSetOpening };
  const saveCurrentFrame = async () => {
    if (!canSetOpening || splitting.current) return;
    splitting.current = true;
    setSplitBusy(true);
    try {
      // Freeze this tap before waiting for the seek and any outstanding source probes.
      const cutKey = titleCardCutKey(draft.segments);
      const timeMs =
        measuredPicture && !builtStatus?.error && layout.totalMs > 0
          ? await ctl.pauseAtFrame()
          : null;
      if (timeMs === null) {
        showToast({ kind: 'info', title: 'Wait for the preview, then tap Title card again' });
        return;
      }
      const frame = { kind: 'frame' as const, timeMs: clamp(timeMs, 0, layout.totalMs - 1) };
      const sourceFrames = await loadPictureFrameMs(clips, frameMs);
      await saveTitleCard(draftId, frame, { ...layout, frameMs: sourceFrames }, cutKey);
      showToast({ kind: 'success', title: 'Title card saved' });
    } catch (error) {
      showToast({
        kind: 'error',
        title: 'Couldn’t save the title card',
        message: userMessage(error, 'Try again.', 'save title card'),
      });
    } finally {
      splitting.current = false;
      setSplitBusy(false);
    }
  };
  const canEditDetails = metadataEditable && !!project && description !== undefined && draft.ready;
  const placeLabel = project
    ? (placeLabels?.(project.contextServer, project.contextRef) ?? project.contextLabel)
    : null;
  const projectTitle = draftDisplayName(project?.name ?? null, placeLabel);
  const openDetails = (focus: 'title' | 'description') => {
    if (!canEditDetails || !project || description === undefined) return;
    ctl.pause();
    setTextField({
      kind: 'project-details',
      draftId,
      focus,
      name: project.name,
      fallback: draftDisplayName(null, placeLabel),
      description,
      generated: captions.descriptionGenerated,
      beats: draft.orderedRows.map((beat, i) => ({
        segmentId: beat.id,
        label: beat.label || String(i + 1),
        title: beat.title ?? null,
      })),
    });
  };
  const canEditBeatTitle = !!sel && metadataEditable;
  const openBeatTitle = () => {
    if (!sel || !canEditBeatTitle) return;
    ctl.pause();
    setTextField({
      kind: 'beat-title',
      draftId,
      segmentId: sel.id,
      label: sel.label || String(current + 1),
      initial: beatTitles.get(sel.id) ?? null,
    });
  };
  /** Narrate selects the take at the playhead. Recording needs a separate press. */
  const openVoiceover = (at?: number, takeId?: string) => {
    if (voiceoverEntryDisabled) return;
    keepTyped();
    ctl.pause();
    setStillTarget(
      extendBeat ? stillForVoiceover(draft.segments, layout, at ?? ctl.getPlayheadMs()) : undefined,
    );
    setMode('voiceover');
    setView('timeline');
    if (at != null && takeId) voiceover.selectCorrection(takeId, at);
    else voiceover.selectAt(ctl.getPlayheadMs());
  };

  const stabilizationInput = cropping?.stabilize
    ? draft.segments.find((s) => s.id === cropping.id)
    : undefined;
  const cropClip = cropping ? clips.find((c) => c.id === cropping.id) : null;
  const inlineStabilize = !!stabilizationInput && !stabilizationInput.stabilization;
  const stabilizationEditor = cropping?.stabilize &&
    stabilizationInput &&
    cropClip &&
    draft.options && (
      <StabilizationEditor
        key={cropClip.id}
        inline={inlineStabilize}
        draftId={draftId}
        clip={cropClip}
        segment={stabilizationInput}
        options={draft.options}
        nextId={clips[clips.indexOf(cropClip) + 1]?.id}
        referenceMs={cropping.timeMs}
        onClose={() => setCropping((current) => (current === cropping ? null : current))}
      />
    );
  // Crop draws over the editor. VoiceOver stays inside it (`accessibilityViewIsModal`); TalkBack
  // has no equivalent, so the editor underneath leaves the accessibility tree while cropping.
  const behindCrop = cropping ? 'no-hide-descendants' : 'auto';
  const aspect = options ? options.width / options.height : 9 / 16;
  const picture = useMemo(() => {
    const width = Math.min(stage.width, stage.height * aspect);
    return { width, height: width / aspect };
  }, [stage, aspect]);
  // The iOS engine chooses its resolution from the player size at build time. Give it
  // enough pixels for zoom, up to the canvas resolution. Keep the Android surface stable
  // across keyboard and panel resizes to avoid Media3 clipping a paused frame.
  const surfaceWidth = Math.min(surfaceViewport.width, surfaceViewport.height * aspect);
  const playerWidth =
    Platform.OS === 'android'
      ? surfaceWidth
      : Math.min(surfaceWidth * MAX_PREVIEW_SCALE, (options?.width ?? 0) / PixelRatio.get());
  const playerSize = { width: playerWidth, height: playerWidth / aspect };
  const fitScale = playerWidth > 0 ? picture.width / playerWidth : 1;
  const captionsBusy = captionStatus === 'downloading' || captionStatus === 'transcribing';
  // Created once the area is measured and the clips are known; dropped with no clips left.
  const showPreview = !!options && previewClips.length > 0 && picture.width > 0;
  const canNarrate = !voiceoverEntryDisabled && showPreview && !!status?.ready;
  const canAddCallout = callouts.ready && showPreview && !!status?.ready;
  const beginSpotlight = () => {
    callouts.cancelTracking();
    keepTyped();
    ctl.pause();
    const at = ctl.getPlayheadMs();
    const where = calloutAnchor(at, clips, layout);
    if (!where) {
      showToast({ kind: 'info', title: 'Move the playhead inside a beat' });
      return;
    }
    if (playing) ctl.seekTo(at);
    setFollowPlacement(callouts.canTrack);
    setPlacement(where);
    setSelectedArrow(null);
    setAim(null);
    setMode('callout');
    setView('timeline');
  };
  const selectCallout = (id: string, ms?: number) => {
    if (voiceoverMode && !voiceover.leaveForPicture()) return;
    if (selectedArrow !== id) callouts.cancelTracking();
    keepTyped();
    ctl.pause();
    if (ms !== undefined) ctl.seekTo(ms);
    setPlacement(null);
    setSelectedArrow(id);
    setMode('callout');
    setView('timeline');
  };
  const finishPlacement = (id: string) => {
    confirmation.setAnchor(null);
    setPlacement(null);
    setAim(null);
    setSelectedArrow(id);
  };
  const placeCallout = ({ x, y }: Aim) => {
    if (!placing || !placement || !showPreview) return;
    if (!confirmation.isActive(placement)) {
      setMode('main');
      showToast({ kind: 'info', title: 'The beat changed. Add the spotlight again.' });
      return;
    }
    const point = { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
    if (selectedArrow && !followPlacement) {
      callouts.update(selectedArrow, point);
      finishPlacement(selectedArrow);
      return;
    }
    let reference = placement;
    if (followPlacement) {
      if (
        !builtStatus?.ready ||
        builtStatus.error ||
        ctl.seeking() ||
        ctl.afterBuild != null ||
        ctl.placeMs != null
      ) {
        showToast({ kind: 'info', title: 'Wait for the preview frame, then choose the target' });
        return;
      }
      ctl.pause();
      const now = ctl.getPlayheadMs();
      const selected = arrows.find((item) => item.id === selectedArrow);
      const current = calloutAnchor(now, clips, layout);
      if (!current || current.clip.id !== placement.clip.id) {
        showToast({ kind: 'info', title: 'Choose a frame inside this beat' });
        return;
      }
      if (selectedArrow && (!selected || !inCalloutReviewRange(selected, now))) {
        showToast({ kind: 'info', title: 'Choose a frame inside the spotlight' });
        return;
      }
      reference = current;
    }
    const frame = frameMs[clips.findIndex((c) => c.id === reference.clip.id)];
    void confirmation.confirm(
      point,
      frame,
      (window, target) => {
        if (selectedArrow && followPlacement) {
          if (callouts.follow(selectedArrow, window, target.x, target.y, aspect))
            finishPlacement(selectedArrow);
          return;
        }
        const place = followPlacement ? callouts.placeSpotlight : callouts.placeFixed;
        const id = place(window, target.x, target.y, aspect);
        if (id) {
          if (followPlacement) followAttempt.current = { id, where: reference };
          finishPlacement(id);
        }
      },
      reference,
    );
  };
  const visibleArrows = useMemo(() => {
    if (appearance)
      return arrows.map((item) =>
        item.id === selectedArrow
          ? { ...item, type: appearance.type, text: appearance.text }
          : item,
      );
    return placing && aim
      ? [
          ...arrows.filter((a) => a.id !== selectedArrow),
          {
            type: 'arrow' as const,
            ...arrows.find((a) => a.id === selectedArrow),
            ...aim,
            motion: undefined,
            samples: undefined,
            review: undefined,
            id: 'aim',
            startMs: 0,
            endMs: layout.totalMs,
          },
        ]
      : arrows;
  }, [appearance, placing, aim, arrows, selectedArrow, layout.totalMs]);
  const trimArrow = (side: 'startMs' | 'endMs') => {
    if (!arrow) return;
    ctl.pause();
    const saved = callouts.values.find((v) => v.id === arrow.id);
    const i = clips.findIndex((c) => c.id === saved?.clipId);
    if (i < 0) return;
    const ms = ctl.getPlayheadMs();
    const origin = layout.starts[i];
    const beatEnd = layout.starts[i + 1] ?? layout.totalMs;
    if (ms < origin || ms > beatEnd) {
      showToast({ kind: 'info', title: 'Move the playhead inside the spotlight’s beat' });
      return;
    }
    callouts.trim(
      arrow.id,
      side,
      calloutTimeAtOffset(
        { clip: clips[i], offsetMs: ms - origin, beatMs: beatEnd - origin },
        saved?.frameMs ?? frameMs[i],
      ),
    );
  };
  useEffect(() => {
    if (!showPreview) {
      ctl.detach();
      if (clips.length === 0) {
        ctl.pause();
        ctl.seekTo(0);
      }
    }
  }, [showPreview, clips.length, ctl]);

  const previewBackground = fullScreen ? '#000' : theme.background;
  const previewTint = fullScreen ? '#fff' : theme.text;
  const canEditOverlay = !fullScreen && !voiceoverMode && !placing && !choosingShape;
  const playDisabled = (voiceoverMode && voiceover.busy) || playBlocked;
  // Placement and its nudge controls always refer to the full, fitted picture.
  const inspectable = showPreview && !placing && !choosingShape;
  const playPicture = inspectable && !playDisabled ? togglePreview : undefined;
  const [controlsHeight, setControlsHeight] = useState(0);
  const gestures = usePreviewGestures({
    id: draftId,
    enabled: inspectable,
    fullScreen,
    focused,
    holding,
    onPlay: playPicture,
    ctl,
    layout,
    viewport: stage,
    picture,
    fitScale,
    controlsHeight,
  });
  const { jumps, zoom } = gestures;
  const playback = {
    values,
    layout,
    zoom: gestures.zoomControls,
    playing,
    onPlay: togglePreview,
    rate,
    onRate: chooseRate,
    holding,
    disabled: playDisabled,
  };
  const { ribbonInset, rateWithTimer, wrapTransport, times, zoomButton, rateButton, play } =
    usePlaybackRow({
      ...playback,
      showRate: !voiceoverMode && !placing && !choosingShape,
      narration: voiceoverMode,
      rateDisabled: !playPicture || !!typing || !!trimmingId || !!cropping,
      dimmed: playBlocked,
    });
  const screenButton = (
    <CommandButton
      testID="editor.fullScreen"
      icon={fullScreen ? 'minimize' : 'maximize'}
      size={22}
      tintColor={previewTint}
      label={fullScreen ? 'Exit full screen' : 'Full screen'}
      onLayout={(event) => {
        // The toggle moves to a different control row. Restore focus after that row mounts.
        if (!focusScreenButton.current) return;
        focusScreenButton.current = false;
        AccessibilityInfo.sendAccessibilityEvent(event.currentTarget, 'focus');
      }}
      disabled={
        !fullScreen &&
        (!playPicture || addBusy || add.screenHere || !!typing || !!trimmingId || !!cropping)
      }
      onPress={
        fullScreen
          ? exitFullScreen
          : () => {
              // A hidden strip could miss the end of a drag or its momentum scroll.
              if (cardsReorderActive.get() || ctl.dragging || values.mode.get() !== Mode.idle)
                return;
              dismissRibbonHelp();
              focusScreenButton.current = true;
              setFullScreen(true);
            }
      }
    />
  );
  const help = { open: ribbonHelp, show: setRibbonHelp, dismiss: dismissRibbonHelp };
  const snap = (
    <RibbonButton
      id="snap"
      active={snapEnabled}
      onPress={toggleSnap}
      help={help}
      testID="editor.snap"
    />
  );
  const switcher = !voiceoverMode && !placing && !choosingShape && (
    <>
      {screenButton}
      <ViewSwitcher
        view={view}
        help={help}
        onChange={(v) => {
          setView(v);
          void setEditorView(v).catch(() => {});
        }}
      />
    </>
  );

  return (
    // The portal lifts a picked-up clip above everything (preview, controls) while it's dragged.
    <Sortable.PortalProvider>
      {localPresence && (
        <EditorActivity
          local={localPresence}
          values={values}
          targetId={
            textField?.kind === 'beat-title'
              ? textField.segmentId
              : (typing?.clipId ?? lines[selLine]?.clipId ?? cropping?.id)
          }
        />
      )}
      {/* Typing a caption lifts the strip and the text bar above the keyboard (the preview gives
          up the room). */}
      <KeyboardAvoidingView
        behavior="padding"
        enabled={textField === null}
        onAccessibilityEscape={
          fullScreen ? exitFullScreen : ribbonHelp ? dismissRibbonHelp : undefined
        }
        onStartShouldSetResponderCapture={() => {
          if (ribbonHelp) dismissRibbonHelp();
          return false;
        }}
        style={[
          styles.root,
          { paddingTop: fullScreen ? 0 : insets.top, backgroundColor: previewBackground },
        ]}>
        {!fullScreen && !voiceoverMode && !typing && !choosingShape && project && (
          <View
            style={styles.titleBar}
            importantForAccessibility={behindCrop}
            accessibilityElementsHidden={inlineStabilize}
            pointerEvents={inlineStabilize ? 'none' : 'auto'}>
            <Pressable
              accessible={false}
              importantForAccessibility="no"
              focusable={false}
              disabled={!canEditDetails || placing}
              onPress={() => openDetails('title')}
              style={({ pressed }) => [styles.titleRow, pressed && styles.titlePressed]}>
              <View style={styles.titleGroup}>
                <Text
                  key={textSizeKey}
                  testID="editor.title.heading"
                  accessible
                  accessibilityRole="header"
                  numberOfLines={1}
                  style={[styles.title, { color: theme.text }]}>
                  {projectTitle}
                </Text>
                {collaboration?.label && (
                  <Text
                    testID="editor.sharing.status"
                    accessibilityLiveRegion="polite"
                    numberOfLines={1}
                    style={[
                      styles.sharingStatus,
                      { color: collaboration.blockedExport ? theme.accent : theme.textSecondary },
                    ]}>
                    {collaboration.label}
                  </Text>
                )}
              </View>
              {canEditDetails && !placing && (
                <Pressable
                  testID="editor.title"
                  accessibilityRole="button"
                  accessibilityLabel="Edit project title"
                  accessibilityValue={{ text: projectTitle }}
                  onPress={() => openDetails('title')}
                  style={styles.editTitle}>
                  <Icon name="pencil" size={15} tintColor={theme.textSecondary} scalesWithText />
                </Pressable>
              )}
            </Pressable>
            {presence && (
              <EditorAvatars
                presence={presence}
                disabled={addBusy || placing || !!trimmingId || !!cropping}
                onPress={openSharing}
              />
            )}
          </View>
        )}
        {/* Keep the picker outside the playback zoom and gesture handlers.
            Hide the covered player and isolate the picker from the timeline. */}
        <View
          style={{ flex: 1 }}
          accessibilityViewIsModal={inlineStabilize}
          onAccessibilityEscape={inlineStabilize ? () => setCropping(null) : undefined}>
          <View
            importantForAccessibility={behindCrop}
            accessibilityElementsHidden={inlineStabilize}
            pointerEvents={inlineStabilize ? 'none' : 'auto'}
            style={[styles.preview, { backgroundColor: previewBackground }]}
            onLayout={({ nativeEvent: { layout } }) =>
              setStage({ width: layout.width, height: layout.height })
            }>
            <PreviewSurface
              gestures={gestures}
              playing={playing}
              beatName={previewBeatName}
              accessible={!choosingShape && !placing && !inlineStabilize}>
              {showPreview && (
                <Animated.View style={[playerSize, zoom.pictureStyle]} pointerEvents="box-none">
                  <View style={StyleSheet.absoluteFill} pointerEvents="none">
                    <PulsePreview
                      style={StyleSheet.absoluteFill}
                      clips={recordingClips}
                      options={previewOptions!}
                      automaticPictureInPicture={pictureInPicture}
                      onTime={voiceover.onTime}
                      onStatus={voiceover.onStatus}
                      onReady={ctl.onReady}
                    />
                  </View>
                  <Animated.View
                    style={[
                      StyleSheet.absoluteFill,
                      { backgroundColor: previewBackground },
                      coverStyle,
                    ]}
                    pointerEvents="none"
                  />
                  {(captions.lines.length > 0 || visibleArrows.length > 0) && (
                    <View
                      style={StyleSheet.absoluteFill}
                      pointerEvents={canEditOverlay ? 'box-none' : 'none'}
                      accessibilityElementsHidden={!canEditOverlay}
                      importantForAccessibility={canEditOverlay ? 'auto' : 'no-hide-descendants'}>
                      <SkiaCaption
                        lines={captions.lines}
                        callouts={visibleArrows}
                        calloutInteraction={
                          callouts.ready &&
                          canEditOverlay &&
                          !callouts.failedPlacement &&
                          !history.busy &&
                          !playBlocked
                            ? {
                                selectedId: arrow?.id,
                                pickUp: ctl.pause,
                                move: (id, x, y) => callouts.update(id, { x, y }),
                                select: selectCallout,
                                tapPicture: togglePreview,
                              }
                            : undefined
                        }
                        timeMs={values.timeMs}
                        style={captionStyle}
                        previewGesture={zoom.overlay}
                        width={playerSize.width}
                        height={playerSize.height}
                        onPickUp={ctl.pause}
                        onMove={canEditOverlay ? moveCaptions : undefined}
                        onTap={canEditOverlay ? () => onCaptionTap(values.timeMs.get()) : undefined}
                      />
                    </View>
                  )}
                </Animated.View>
              )}
            </PreviewSurface>
            {showPreview && previewBeatName && (
              <View pointerEvents="none" style={[styles.cover, picture, styles.previewBeatInset]}>
                <View testID="editor.preview-beat" style={styles.previewBeat}>
                  <Text style={styles.previewBeatTitle} numberOfLines={2}>
                    {previewBeatName}
                  </Text>
                </View>
              </View>
            )}
            {placing && showPreview && (
              <Pressable
                testID="callout.placement"
                style={[styles.cover, picture]}
                accessible={false}
                onPress={(event) => {
                  const { locationX, locationY } = event.nativeEvent;
                  placeCallout({ x: locationX / picture.width, y: locationY / picture.height });
                }}
              />
            )}
            {canEditOverlay && (
              <CaptionStatus
                captions={captions}
                open={captionTools}
                onOpenModelSheet={onOpenModelSheet}
              />
            )}
            {/* Over the foot of the preview, not under it: the picture fills the area, so text
                stacked below it ran over the time and Play row (#375). In Voiceover the panel
                already shows the message that stopped the take. */}
            {status?.error && !(voiceoverMode && voiceover.error) && (
              <Text
                accessibilityLiveRegion="polite"
                style={[
                  styles.error,
                  fullScreen && { bottom: Math.max(insets.bottom, 12) + controlsHeight + 4 },
                  { color: theme.textSecondary, backgroundColor: theme.background },
                ]}>
                {status.error}
              </Text>
            )}
          </View>
          {inlineStabilize && stabilizationEditor}
        </View>

        {fullScreen ? (
          <FullScreenControls
            {...playback}
            ctl={ctl}
            targets={snapTargets}
            disabled={!playPicture}
            onScrub={jumps.clear}
            onJump={jumps.onAction}
            onHeight={setControlsHeight}
            action={screenButton}
          />
        ) : (
          <Pressable
            importantForAccessibility={behindCrop}
            accessibilityElementsHidden={inlineStabilize}
            // Remounted on a text-size change, so its text re-measures (see useTextSizeKey).
            key={textSizeKey}
            style={[
              styles.transport,
              { paddingHorizontal: ribbonInset },
              wrapTransport && styles.wrappedTransport,
              choosingShape && styles.hidden,
            ]}
            pointerEvents={placing || inlineStabilize ? 'none' : 'auto'}
            onPress={deselect}
            accessible={false}>
            {rateWithTimer ? (
              <View style={styles.timeAndRate}>
                {times}
                {rateButton}
              </View>
            ) : (
              times
            )}
            {wrapTransport ? (
              // Equal groups on either side of Play keep it centered below the timecode.
              <View style={styles.wrappedRow}>
                <View style={styles.wrappedCellStart}>
                  {snap}
                  {zoomButton}
                  {!rateWithTimer && rateButton}
                </View>
                {play}
                <View style={styles.switchSlot}>{switcher}</View>
              </View>
            ) : (
              <>
                {zoomButton}
                {rateButton}
                {play}
                {snap}
                <View style={voiceoverMode ? styles.narrationSide : styles.switchSlot}>
                  {switcher}
                </View>
              </>
            )}
          </Pressable>
        )}

        {/* One container for both views: hidden until the playhead is placed (its style stays on one
            view, never moved between two). */}
        <Animated.View
          style={[
            { height: stripHeight },
            trackStyle,
            (fullScreen || choosingShape) && styles.hidden,
          ]}
          accessibilityElementsHidden={inlineStabilize || (voiceoverMode && voiceover.busy)}
          importantForAccessibility={
            voiceoverMode && voiceover.busy ? 'no-hide-descendants' : behindCrop
          }
          pointerEvents={
            placing || inlineStabilize || (voiceoverMode && voiceover.busy) ? 'none' : 'auto'
          }>
          {view === 'timeline' ? (
            <TimelineStrip
              presence={presence}
              clips={clips}
              audioFor={audioFor}
              audioDisabled={audioDisabled}
              onClipMute={toggleClipMute}
              onTakeMute={toggleTakeMute}
              frameMs={frameMs}
              canvasFrameMs={canvasFrameMs}
              covers={covers}
              tutorCues={tutorCues}
              onWarning={openBrevity}
              beatTitles={timelineTitles}
              peaks={peaks}
              snapTargets={snapTargets}
              layout={layout}
              selected={current}
              trim={trim}
              values={values}
              captions={captions.lines}
              showCallouts={showCallouts}
              callouts={laneArrows}
              selectedCalloutId={arrow?.id ?? null}
              onCalloutTap={selectCallout}
              voiceovers={voiceover.takes}
              selectedVoiceoverId={voiceoverMode ? voiceover.selectedTakeId : undefined}
              showVoiceovers={showVoiceovers}
              onVoiceoverTap={openVoiceover}
              voiceoversDisabled={voiceoverEntryDisabled}
              captionSelected={selLine}
              captionWord={selWord}
              captionDrag={captionDrag}
              onCaptionTap={(ms) => onCaptionTap(ms, true)}
              onCaptionDragStart={() => {
                ctl.pause();
                ctl.beginDrag();
              }}
              onCaptionDragEnd={onCaptionDragEnd}
              zoomTo={zoomTo}
              onDragStart={() => {
                if (voiceoverMode) voiceover.clearSelection();
                ctl.beginDrag();
              }}
              onScrubEnd={(ms) => {
                ctl.endScrub(ms);
                if (voiceoverMode) voiceover.selectAt(ms);
              }}
              onTap={placing || (voiceoverMode && voiceover.busy) ? undefined : onTap}
              onTrimStart={onTrimStart}
              onTrimEnd={onTrimEnd}
            />
          ) : (
            <ClipRow
              presence={presence}
              audioFor={audioFor}
              sideInset={ADD_SIZE + 2 * ADD_INSET}
              snapTargets={snapTargets}
              clips={clips}
              covers={covers}
              tutorCues={tutorCues}
              onWarning={openBrevity}
              beatTitles={timelineTitles}
              layout={layout}
              selected={current}
              values={values}
              onSelect={(id) => tapClip(clips.findIndex((c) => c.id === id))}
              onDragStart={ctl.beginDrag}
              onScrubEnd={ctl.endScrub}
              reorderActive={cardsReorderActive}
              onReorderStart={ctl.pause}
              onReorder={commitOrder}
              onBlankTap={deselect}
            />
          )}
          {showShortcuts && (
            <>
              {view === 'timeline' && (
                <TrackButton
                  centerY={topButtonY}
                  icon="scope"
                  plus
                  label="Add Spotlight"
                  hint="Tap a target in the video to highlight it."
                  testID="editor.track.addSpotlight"
                  disabled={addBusy || !canAddCallout}
                  onPress={beginSpotlight}
                />
              )}
              {add.cameraAction && (
                <TrackButton
                  centerY={middleButtonY}
                  icon={add.cameraAction.icon}
                  label={add.cameraAction.label}
                  hint="Take photos or record video for this project."
                  testID="editor.track.camera"
                  disabled={addBusy}
                  onPress={add.cameraAction.onPress}
                />
              )}
              {view === 'timeline' && (
                <TrackButton
                  centerY={stripHeight - ADD_SIZE / 2}
                  icon="mic.fill"
                  label="Narrate"
                  hint="Open narration controls at the playhead."
                  testID="editor.track.voiceover"
                  disabled={!canNarrate}
                  onPress={() => {
                    narrateTip.retire();
                    openVoiceover();
                  }}
                  tip={
                    narrateTip.mounted && (
                      <TipAnchor
                        id="narrate"
                        shown={narrateTip.shown}
                        onDismiss={narrateTip.dismiss}
                      />
                    )
                  }
                />
              )}
              {add.screenAction && (
                <TrackButton
                  edge="end"
                  centerY={topButtonY}
                  icon={add.screenAction.icon}
                  label={add.screenAction.label}
                  hint="Open the system screen recorder to add a recording here."
                  testID="editor.track.screen"
                  disabled={addBusy}
                  onPress={add.screenAction.onPress}
                />
              )}
              <TrackButton
                edge="end"
                centerY={middleButtonY}
                icon={add.mediaAction.icon}
                plus
                label={add.mediaAction.label}
                hint="Choose videos and photos to insert here."
                testID="editor.track.addVideo"
                disabled={addBusy}
                onPress={add.mediaAction.onPress}
              />
            </>
          )}
          {!voiceoverMode && !placing && (
            <View style={styles.add} pointerEvents="box-none">
              <EditorAddMenu
                videoActions={[
                  ...(canPasteBeat || (mediaClipboard && mediaClipboard.kind !== 'none')
                    ? [
                        {
                          key: 'paste',
                          label: 'Paste',
                          icon: 'doc.on.clipboard' as const,
                          onPress: () => {
                            ctl.pause();
                            if (canPasteBeat) void insertBeat('paste');
                            else if (mediaClipboard)
                              void add.importMediaAt(add.anchorNow(), mediaClipboard.read);
                          },
                        },
                      ]
                    : []),
                  ...add.actions,
                ]}
                onAddSpotlight={canAddCallout ? beginSpotlight : undefined}
                onOpenVoiceover={
                  canNarrate
                    ? () => {
                        setUsedNarrateMenu(true);
                        openVoiceover();
                      }
                    : undefined
                }
                view={view}
                busy={addBusy}
                progress={add.progress}
                progressText={add.progressText}
                progressCount={add.progressCount}
                onOpen={() => {
                  ctl.pause();
                  mediaClipboard?.refresh();
                }}
              />
            </View>
          )}
        </Animated.View>

        {presence && showShortcuts && !fullScreen && !cropping && (
          <SameBeatHint
            presence={presence}
            timeline={presenceTimeline}
            timeMs={values.timeMs}
            playing={playing}
          />
        )}

        {/* The take's Stop has its own lower row, clear of the clip gestures and sticky "+". */}
        {screenCapture && add.screenHere && (
          <View style={styles.screenStop}>
            <screenCapture.StopPill
              overVideo={false}
              began={screen.began}
              starting={screen.starting && !screenLive}
              stopping={screen.phase === 'stopping'}
              onStop={() => void screenCapture.stop()}
            />
          </View>
        )}

        {!fullScreen && captionTools && !typing && (
          <>
            <CaptionBurnCheckbox draftId={draftId} />
            <CaptionWordPicker
              lines={lines}
              picked={picked}
              timeMs={values.timeMs}
              busy={splitBusy || history.busy || add.busy}
              canCutSpeech={!!speechCut}
              onOpenTranscript={openTranscript}
              onPick={(lineIndex, wordIndex) => {
                const line = lines[lineIndex];
                const word = line?.words?.[wordIndex];
                if (!word) return;
                ctl.pause();
                setPicked({ clipId: line.clipId, i: line.from + wordIndex });
                zoomToCaption(lineIndex, wordIndex);
                ctl.seekTo(word.t0 * 10);
              }}
              onCutSpeech={cutSpeech}
            />
          </>
        )}

        <View
          importantForAccessibility={behindCrop}
          accessibilityElementsHidden={inlineStabilize}
          pointerEvents={inlineStabilize ? 'none' : 'auto'}
          // Full-width tools above the lower commands; caption entry replaces both rows.
          // Keep the home inset once and allow enlarged labels to grow without clipping.
          style={[
            styles.tools,
            fullScreen && styles.hidden,
            {
              minHeight:
                (voiceoverMode ? VOICEOVER_CONTROLS_HEIGHT : TOOLBAR_HEIGHT) +
                (typing ? 0 : insets.bottom),
              paddingBottom: typing ? 0 : insets.bottom,
            },
          ]}>
          {placing ? (
            <PlacementControls
              follow={followPlacement}
              canTrack={callouts.canTrack}
              onModeChange={
                selectedArrow
                  ? undefined
                  : (follow) => {
                      // A slow frame-rate probe must not commit under the previous mode.
                      confirmation.setAnchor(activePlacement);
                      setFollowPlacement(follow);
                    }
              }
              aim={aim}
              setAim={(point) => confirmation.changeAim(point)}
              onPlace={placeCallout}
              onCancel={() => {
                confirmation.setAnchor(null);
                setPlacement(null);
                setAim(null);
                setMode(selectedArrow ? 'callout' : 'main');
              }}
            />
          ) : arrow && failedPlacement?.id === arrow.id ? (
            <PlacementRecovery
              message={failedPlacement.message}
              onKeep={() => callouts.keepPlacementFixed(arrow.id)}
              onRetry={() => {
                const where = followAttempt.current?.where;
                callouts.cancelTracking();
                setSelectedArrow(null);
                setAim(null);
                const i = clips.findIndex(
                  (c) => c.id === where?.clip.id && c.sourceKey === where.clip.sourceKey,
                );
                if (!where || i < 0) {
                  setMode('main');
                  return;
                }
                ctl.pause();
                ctl.seekTo(layout.starts[i] + where.offsetMs);
                setFollowPlacement(true);
                setPlacement(where);
              }}
              onCancel={() => {
                callouts.cancelTracking();
                setSelectedArrow(null);
                setMode('main');
              }}
            />
          ) : arrow ? (
            <CalloutControls
              key={arrow.id}
              arrow={arrow}
              timeMs={values.timeMs}
              tracking={callouts.tracking === arrow.id}
              onCancelTracking={() => {
                callouts.cancelTracking();
                if (followAttempt.current?.id === arrow.id) {
                  setSelectedArrow(null);
                  setMode('main');
                }
              }}
              onFollow={() => {
                ctl.pause();
                if (!arrow.samples) {
                  const first = calloutAnchor(arrow.startMs, clips, layout);
                  if (first && callouts.followMarked(arrow.id, first, aspect))
                    ctl.seekTo(arrow.startMs);
                  return;
                }
                const now = ctl.getPlayheadMs();
                const at = inCalloutReviewRange(arrow, now) ? now : arrow.startMs;
                const where = calloutAnchor(at, clips, layout);
                if (!where) return;
                if (at !== now || playing) ctl.seekTo(at);
                setFollowPlacement(true);
                setPlacement(where);
                setAim(null);
              }}
              onFreeze={() => {
                ctl.pause();
                const now = ctl.getPlayheadMs();
                const at = inCalloutReviewRange(arrow, now) ? now : arrow.startMs;
                const point = timelineFollowSample(arrow, at);
                if (point?.visible) callouts.freeze(arrow.id, point.x, point.y);
                else
                  showToast({
                    kind: 'info',
                    title: 'Choose a frame where the spotlight is visible',
                  });
              }}
              onReview={() => {
                const intervals = arrow.review;
                if (!intervals?.length) return;
                ctl.pause();
                const at = ctl.getPlayheadMs();
                ctl.seekTo((intervals.find((r) => r.startMs > at + 0.001) ?? intervals[0]).startMs);
              }}
              appearance={appearance}
              onPreviewAppearance={(next) =>
                setShapeEdit({ draftId, id: arrow.id, appearance: next })
              }
              onFinishAppearance={(save) => {
                if (save && appearance) {
                  const text =
                    appearance.type === 'text' ? appearance.text?.trim() || undefined : undefined;
                  if (appearance.type !== arrow.type || text !== arrow.text) {
                    if (!callouts.update(arrow.id, { type: appearance.type, text })) return;
                  }
                }
                setShapeEdit(null);
              }}
              onMove={() => {
                setFollowPlacement(false);
                ctl.pause();
                ctl.seekTo(arrow.startMs);
                const where = calloutAnchor(arrow.startMs, clips, layout);
                if (where) {
                  setPlacement(where);
                  setAim({ x: arrow.x, y: arrow.y });
                }
              }}
              canTrack={callouts.canTrack}
              onKeepLoss={(keep) => callouts.setKeepLoss(arrow.id, keep)}
              onTrim={trimArrow}
              onRemove={() => {
                callouts.remove(arrow.id);
                setMode('main');
              }}
              onDone={() => setMode('main')}
            />
          ) : voiceoverMode ? (
            <>
              {narrationTranscript && (
                <VoiceoverTranscriptSheet
                  takes={voiceover.takes}
                  preferredTakeId={voiceover.selectedTakeId}
                  position={ctl.lastMs}
                  totalMs={layout.totalMs}
                  captions={captions}
                  onEditCaption={history.editNarrationCaption}
                  screenCapture={screenCapture}
                  onClose={() => setNarrationTranscript(false)}
                  onCorrect={(takeId, at) => {
                    setNarrationTranscript(false);
                    voiceover.selectCorrection(takeId, at);
                  }}
                />
              )}
              <VoiceoverControls
                extendBeat={extendBeat}
                onToggleExtendBeat={toggleExtendBeat}
                onTranscript={() => {
                  ctl.pause();
                  setNarrationTranscript(true);
                }}
                voiceover={voiceover}
                onMuteTake={audioDisabled ? undefined : toggleTakeMute}
                onDone={() => {
                  ctl.pause();
                  setMode('main');
                }}
              />
            </>
          ) : typing ? (
            <CaptionTextBar
              key={`${typing.clipId}:w${typing.i}`}
              initial={typing.text}
              onDone={finishTyping}
              onCancel={() => setTyping(null)}
              onChange={(t) => {
                typed.current = t;
              }}
            />
          ) : (
            <>
              <View style={styles.contextTools}>
                {captionTools ? (
                  <CaptionTools
                    lines={lines}
                    timeMs={values.timeMs}
                    hasWord={selWord >= 0}
                    busy={splitBusy || history.busy || add.busy}
                    edited={captionsEdited}
                    onDone={() => setMode('main')}
                    onEdit={editCaption}
                    onDelete={deleteCaption}
                    onSplit={splitCaption}
                    onMerge={mergeCaption}
                    onModel={onOpenModelSheet}
                    onReset={resetCaptions}
                  />
                ) : !sel ? (
                  <MainToolbar
                    hook={hookAction}
                    key={textSizeKey}
                    canEdit={clips.length > 0 && !splitBusy && !history.busy}
                    canSplit={canSplit && !add.busy && !splitBusy && !history.busy}
                    onSplit={split}
                    onEdit={() => {
                      haptics.tap();
                      const i = clipIndexAt(layout.starts, ctl.lastMs);
                      enterEdit(i);
                      zoomToClip(i);
                    }}
                    captionsBusy={captionsBusy}
                    onCaptions={openCaptions}
                    onTranscript={openTranscript}
                    sharing={
                      collaboration && {
                        label: collaboration.label ? 'Sharing' : 'Collaborate',
                        hint:
                          presence && collaboration.label
                            ? `${collaboration.label}. See who’s here and jump to their position.`
                            : (collaboration.label ?? 'Invite someone to edit this project'),
                        onPress: openSharing,
                        disabled: !project || add.busy || history.busy || splitBusy,
                      }
                    }
                    titleCard={
                      onOpenSource && {
                        selected: savedCard !== null,
                        cut: savedCard === 'cut',
                        disabled: !canSetOpening,
                        onPress: saveCurrentFrame,
                        onOptions: () => {
                          ctl.pauseAtPlayhead();
                          setShowCardOptions(true);
                        },
                      }
                    }
                    onDescription={canEditDetails ? () => openDetails('description') : undefined}
                    tip={
                      captionsTip.mounted && (
                        <TipAnchor
                          id="captions"
                          shown={captionsTip.shown}
                          onDismiss={captionsTip.dismiss}
                        />
                      )
                    }
                  />
                ) : tools === 'speed' ? (
                  <SpeedRow
                    speeds={speedMenu(customSpeeds)}
                    speed={sel.edit.speed}
                    onPick={(s) => edit('speed', (e) => ({ ...e, speed: s }))}
                    onDone={() => setTools('clip')}
                  />
                ) : (
                  <ClipToolbar
                    hook={hookAction}
                    onSource={
                      onOpenSource &&
                      selectedSegment?.sourceDraftId &&
                      selectedSegment.sourceSegmentId
                        ? openSource
                        : undefined
                    }
                    key={textSizeKey}
                    beatTitle={beatTitles.get(sel.id) ?? null}
                    onTitle={canEditBeatTitle ? openBeatTitle : undefined}
                    audio={audioFor(sel)}
                    muteDisabled={audioDisabled}
                    speed={sel.edit.speed}
                    editable={sel.editable}
                    edited={sel.canReset}
                    canSplit={canSplit && !add.busy}
                    busy={splitBusy || history.busy}
                    onSplit={split}
                    onFlip={() => edit(null, flippedEdit)}
                    onRotate={() => edit('rotate', rotated)}
                    onCrop={() => startCrop()}
                    stabilized={!!selectedSegment?.stabilization}
                    onStabilize={canStabilize ? () => startCrop(true) : undefined}
                    onMute={() => toggleClipMute(sel)}
                    onSpeed={() => setTools('speed')}
                    onCopy={copySelected}
                    onDuplicate={add.busy ? undefined : () => insertBeat('duplicate')}
                    onReset={reset}
                    onDelete={remove}
                    onDone={() => setMode('main')}
                  />
                )}
              </View>
              <View style={styles.toolbar}>
                <CommandButton
                  icon="xmark"
                  label="Close"
                  onPress={onClose}
                  disabled={splitBusy}
                  testID="editor.close"
                />
                {/* Keep command slots fixed when disabled, including an empty draft awaiting Redo. */}
                <HistoryButtons
                  hasSharedHistory={!!documentHistory}
                  canUndo={history.canUndo && !splitBusy}
                  canRedo={history.canRedo && !splitBusy}
                  onUndo={undo}
                  onRedo={redo}
                  onOpen={openHistory}
                />
                {onAiEdit && (
                  <CommandButton
                    icon="sparkles"
                    label="AI edit"
                    testID="editor.ai-edit"
                    disabled={clips.length === 0 || add.busy || history.busy || splitBusy}
                    onPress={() => openOver(() => onAiEdit(draftId))}
                  />
                )}
                <ExportButton
                  onPress={openExport}
                  disabled={clips.length === 0 || splitBusy}
                  testID="editor.export"
                  compact
                />
              </View>
            </>
          )}
        </View>

        {!inlineStabilize && stabilizationEditor}
        {cropping && !cropping.stabilize && cropClip && (
          <CropEditor
            uri={cropClip.uri}
            rotation={cropClip.merge.rotation}
            flipped={cropClip.edit.flipped}
            timeMs={cropping.timeMs}
            crop={cropClip.edit.crop}
            onCancel={() => setCropping(null)}
            onDone={finishCrop}
          />
        )}
        {showBrevity && <TutorLesson lesson="brevity" onClose={() => setShowBrevity(false)} />}
        {showCardOptions && (
          <TitleCardSheet
            draftId={draftId}
            lastModified={project?.lastModified}
            saved={savedCard}
            onClose={() => setShowCardOptions(false)}
          />
        )}
        {historyDirection && (
          <HistoryPreviewSheet
            hasSharedHistory={!!documentHistory}
            personalDocument={documentHistory?.personal}
            direction={historyDirection}
            onDirection={setHistoryDirection}
            rows={historyRows}
            onJump={jumpToHistoryEntry}
            onRestore={restoreFromHistory}
            restoreDisabled={
              restoringBeat ||
              history.stacks.batchOpen ||
              history.busy ||
              (historyDirection === 'shared' ? !documentHistory : !history.canUndo) ||
              add.busy ||
              splitBusy
            }
            hasRedo={history.stacks.future.length > 0}
            onClose={() => setHistoryDirection(null)}
            screenCapture={screenCapture}
          />
        )}
        {add.anotherPulseSheet}
        {textField?.draftId === draftId && (
          <EditorTextSheet
            screenCapture={screenCapture}
            field={textField}
            needsSpeechModel={
              description === null &&
              (captionStatus === 'no-model' || captionStatus === 'needs-download')
            }
            onClose={() => setTextField(null)}
          />
        )}
        {transcriptSession && (
          <TranscriptEditorSheet
            sources={transcriptSession.sources}
            initialClipId={transcriptSession.initialClipId}
            onApply={applyTranscriptCuts}
            onEdit={saveTranscriptCaptions}
            onPreview={previewTranscriptCut}
            onStopPreview={stopTranscriptPreview}
            screenCapture={screenCapture}
            onClose={() => {
              stopTranscriptPreview();
              setTranscriptSession(null);
            }}
          />
        )}
        {/* Ribbon help on all platforms, and onboarding callouts on Android. */}
        {!fullScreen && <TipLayer />}
      </KeyboardAvoidingView>
    </Sortable.PortalProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hidden: { display: 'none' },
  titleBar: { flexDirection: 'row', alignItems: 'center' },
  titleRow: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  editTitle: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  titlePressed: { opacity: 0.65 },
  titleGroup: { flexShrink: 1 },
  sharingStatus: { fontSize: 12, textAlign: 'center' },
  title: { flexShrink: 1, textAlign: 'center', fontSize: 17, fontWeight: '600' },
  toolbar: {
    minHeight: TOOLBAR_HEIGHT,
    paddingHorizontal: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    gap: 4,
  },
  contextTools: { minWidth: 0 },
  switchSlot: {
    flexBasis: 3 * 44,
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  add: { position: 'absolute', end: ADD_INSET, bottom: 0 },
  screenStop: { alignItems: 'center', paddingVertical: 4 },
  preview: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  cover: { position: 'absolute' },
  previewBeatInset: { alignItems: 'flex-start', padding: 8 },
  previewBeat: {
    maxWidth: '100%',
    backgroundColor: 'rgba(0,0,0,0.78)',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  previewBeatTitle: { color: '#fff', fontSize: 15, fontWeight: '500' },
  error: { position: 'absolute', left: 0, right: 0, bottom: 0, textAlign: 'center', padding: 16 },
  transport: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
  },
  narrationSide: { flex: 1 },
  wrappedTransport: { flexDirection: 'column', alignItems: 'stretch' },
  timeAndRate: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: 8,
  },
  wrappedCellStart: { flexBasis: 3 * 44, flexGrow: 1, flexDirection: 'row', alignItems: 'center' },
  wrappedRow: { flexDirection: 'row', alignItems: 'center' },
  tools: { justifyContent: 'center' },
});
