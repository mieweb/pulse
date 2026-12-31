import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedReaction, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Camera,
  type CameraDevice,
  type Constraint,
  useCameraDevices,
} from 'react-native-vision-camera';
import { scheduleOnRN } from 'react-native-worklets';

import { ThemedView } from '@/components/themed-view';
import { END, type ClipAnchor } from '@/core/clip-anchor';
import {
  insertChipForAnchor,
  orderShown,
  recorderClipInfo,
} from '@/features/recorder/insert-point';
import { insertionPicker, type InsertionSelection } from '@/features/recorder/insertion-picker';
import { useScreenFocusEffect, useScreenFocused } from '@/core/navigation/focus';
import { useStatusBarStyle } from '@/core/status-bar/status-bar';
import { beatWarning, type BeatWarning, TUTOR_FORMATS, tutorFormat } from '@/core/tutor';
import { editorDraftQuery } from '@/db/drafts';
import { useTutorEnabled } from '@/features/tutor/use-tutor';
import { TutorLesson, type LessonId } from '@/features/tutor/lessons';
import { captionsOffQuery } from '@/db/captions';
import { getSetting, setSetting } from '@/db/settings';
import type { Segment } from '@/db/schema';
import { GlassPill } from '@/components/glass-pill';
import { useTextSizeKey } from '@/hooks/use-text-size-key';
import { Accent, Spacing } from '@/constants/theme';
import { flushDraftWrites } from '@/features/editor/draft-writes';
import {
  CameraTools,
  FlipCameraButton,
  MicrophoneButton,
} from '@/features/recorder/camera-controls';
import recorderStyle from '@/features/recorder/recorder-style.json';
import { holdsCamera, releaseCamera, takeCamera } from '@/features/recorder/camera-holder';
import { RecorderMenu, StillReview, StillShortcuts } from './recorder-actions';
import { AddMenu } from '@/features/recorder/add-menu';
import { RecorderRoundButton } from './recorder-round-button';
import { useFromAnotherPulse } from '@/features/recorder/from-another-pulse';
import { CloseAction, CloseButton } from '@/features/recorder/close-button';
import { ContextBanner, RecorderNotice } from '@/features/recorder/context-banner';
import { HistoryButtons } from '@/features/recorder/history-buttons';
import {
  DEFAULT_LENS_LABEL,
  type LensPreset,
  LensSelector,
} from '@/features/recorder/lens-selector';
import { PermissionGate } from '@/features/recorder/permission-gate';
import { CONTROLS_FADE, RecordButton } from '@/features/recorder/record-button';
import { SegmentBar } from '@/features/recorder/segment-bar';
import { RECORD_BAR_GAP, RECORD_BUTTON_SIZE } from '@/features/recorder/track-metrics';
import { checkDiskForRecording, NOT_ENOUGH_SPACE } from '@/features/recorder/low-disk';
import { MIC_COPY, MIC_FORCED_MUTE_KEY, micMuteStep } from '@/features/recorder/mic-denied';
import { useAudioFocus } from '@/features/recorder/use-audio-focus';
import { type MountedRecorder, registerRecorder } from '@/features/recorder/recorder-presence';
import { useScreenTake } from '@/features/recorder/screen-take';
import { useRecorder } from '@/features/recorder/use-recorder';
import { useRecorderClose } from '@/features/recorder/use-recorder-close';
import { useRecorderHistory } from '@/features/recorder/use-recorder-history';
import { RETICLE_SIZE, useFocusReticle } from '@/features/recorder/use-focus-reticle';
import { useRecorderGestures } from '@/features/recorder/use-recorder-gestures';
import { useRecorderPermissions } from '@/features/recorder/use-recorder-permissions';
import {
  RECORD_HOLD_MS,
  RecordingHold,
  type ShutterSource,
} from '@/features/recorder/recording-hold';
import { RecordingTimer } from '@/features/recorder/recording-timer';
import { queuedLessonAction, RecordingWarning } from './recording-warning';
import type { RecorderScreenProps } from '@/features/recorder/contract';
import { setClipQueuePaused } from '@/features/transcription/clip-queue';
import {
  askText,
  captionsModelPolicy,
  useCaptionsModelState,
} from '@/features/transcription/model-policy';
import { useClipTranscription } from '@/features/transcription/use-clip-transcription';
import { useToast, useToastClearance } from '@/features/toast/toast-provider';
import { TipAnchor } from '@/features/tips/tip-anchor';
import { TipLayer } from '@/features/tips/tip-callout';
import { TIPS } from '@/features/tips/tips';
import { useTip } from '@/features/tips/use-tip';
import { haptics, muteHaptics } from '@/utils/haptics';
import { userMessage } from '@/utils/user-message';

/**
 * Lens chips from each lens's focal length, for Android, where CameraX names every lens
 * "unknown": a lens's stop is its 35 mm-equivalent focal length over the main lens's (the
 * camera's own), e.g. a Galaxy S24 Ultra's 13.6 / 22.3 / 61 / 112.7 mm → 0.6x · 1x · 3x · 5x.
 * Android reports raw millimetres, which don't compare across sensors, so this relies on
 * patches/react-native-vision-camera (35 mm-equivalent). A chip zooms to its rounded stop, where
 * phones switch to that lens; the widest to `minZoom`. Null when the phone reports fewer than two
 * lenses with focal lengths or no main lens: the zoom-range fallback below takes over.
 */
function focalLengthPresets(device: CameraDevice): LensPreset[] | null {
  const main = device.focalLength;
  const focals = device.physicalDevices
    .map((d) => d.focalLength)
    .filter((f): f is number => f != null && f > 0)
    .sort((a, b) => a - b);
  if (main == null || main <= 0 || focals.length < 2) return null;
  const presets: LensPreset[] = [];
  for (const focal of focals) {
    const ratio = focal / main;
    if (ratio < 0.95) {
      // Reachable only if the zoom range goes that wide.
      if (device.minZoom > ratio + 0.1) continue;
      presets.push({ label: `${device.minZoom.toFixed(1)}x`, zoom: device.minZoom });
    } else if (ratio <= 1.05) {
      presets.push({ label: DEFAULT_LENS_LABEL, zoom: 1 });
    } else {
      const stop = Math.round(ratio);
      if (stop > device.maxZoom) continue;
      presets.push({ label: `${stop}x`, zoom: stop });
    }
  }
  const unique = presets.filter((p, i) => presets.findIndex((q) => q.label === p.label) === i);
  return unique.length >= 2 && unique.some((p) => p.label === DEFAULT_LENS_LABEL) ? unique : null;
}

/**
 * The camera for a side: the one with the most lenses (so 0.5x / 1x / Tele are all reachable by
 * zoom), then the widest zoom range. Not VisionCamera's own pick: it scores each lens against the
 * types asked for and takes a point off for any other type, and CameraX reports every lens as
 * "unknown". A Galaxy S24 Ultra lists its 4-lens back camera (0.6–10×) and its ultra-wide alone
 * (1–8×), and the ultra-wide won (-4 vs 0): every recording on the ultra-wide, with no lens chips.
 */
function pickCamera(devices: CameraDevice[], position: 'front' | 'back'): CameraDevice | undefined {
  return devices
    .filter((d) => d.position === position)
    .reduce<CameraDevice | undefined>((best, d) => {
      if (!best) return d;
      if (d.physicalDevices.length !== best.physicalDevices.length) {
        return d.physicalDevices.length > best.physicalDevices.length ? d : best;
      }
      if (d.minZoom !== best.minZoom) return d.minZoom < best.minZoom ? d : best;
      return d.maxZoom > best.maxZoom ? d : best;
    }, undefined);
}

// Lens chips are zoom presets on the (possibly multi-camera) device. Each physical lens
// engages at a zoom boundary: the widest lens at `minZoom`, every subsequent lens at the
// device's ascending `zoomLensSwitchFactors`. Assigning those boundaries to the present
// lenses widest→narrowest is the device-agnostic mapping (e.g. a phone whose widest lens is
// the ultra-wide has 0.5x at minZoom and 1x at the first switch factor — NOT at a literal 1).
// Only surfaced when the lens exists, so a single-lens front camera shows no chips.
function lensSettings(device: CameraDevice | undefined) {
  if (!device) return { lensPresets: [] as LensPreset[], neutralZoom: 1 };
  const types = new Set(device.physicalDevices.map((d) => d.type));
  const order = [
    { type: 'ultra-wide-angle', label: '0.5x' },
    { type: 'wide-angle', label: DEFAULT_LENS_LABEL },
    { type: 'telephoto', label: 'Tele' },
  ] as const;
  const present = order.filter((o) => types.has(o.type));
  if (present.length === 0) {
    const byFocal = focalLengthPresets(device);
    if (byFocal) return { lensPresets: byFocal, neutralZoom: 1 };
    // Android: CameraX regularly reports no per-lens metadata even on multi-camera phones
    // (physicalDevices comes back empty), so derive presets from the logical zoom bounds
    // instead: a sub-1 minZoom means an ultra-wide is fused into the logical camera, and any
    // switch factor above 1 marks where a telephoto engages. Single-lens devices
    // (minZoom=1, no factors) produce <2 presets and correctly show no chips.
    const derived: LensPreset[] = [];
    if (device.minZoom < 0.95) derived.push({ label: '0.5x', zoom: device.minZoom });
    derived.push({ label: DEFAULT_LENS_LABEL, zoom: 1 });
    const tele = device.zoomLensSwitchFactors.find((f) => f > 1);
    if (tele != null) derived.push({ label: 'Tele', zoom: tele });
    if (derived.length < 2) return { lensPresets: [], neutralZoom: Math.max(1, device.minZoom) };
    return { lensPresets: derived, neutralZoom: 1 };
  }
  const boundaries = [device.minZoom, ...device.zoomLensSwitchFactors];
  const presets: LensPreset[] = present.map((o, i) => ({
    label: o.label,
    zoom: boundaries[i] ?? device.minZoom,
  }));
  // The camera opens at (and flips back to) the 1x wide lens when present, else the widest.
  const neutral = presets.find((p) => p.label === DEFAULT_LENS_LABEL)?.zoom ?? device.minZoom;
  // With the wide lens there, the other chips say their stop relative to it, as the Camera app
  // does: 0.5x, and the telephoto's 2x / 2.5x / 3x / 4x / 5x by model instead of "Tele" (to a
  // tenth, so an iPhone 12 Pro Max's 2.5x telephoto doesn't read 3x).
  const wide = presets.some((p) => p.label === DEFAULT_LENS_LABEL) ? neutral : null;
  const labelled = presets.map((p) => {
    if (wide == null || p.label === DEFAULT_LENS_LABEL) return p;
    const stop = Math.round((p.zoom / wide) * 10) / 10;
    return { ...p, label: `${Number.isInteger(stop) ? stop : stop.toFixed(1)}x` };
  });
  return { lensPresets: labelled, neutralZoom: neutral };
}

// Upper zoom cap (factor). Devices expose 100x+ of mostly-unusable digital zoom; cap so the
// drag/pinch range stays useful. Tunable on-device.
const MAX_ZOOM_FACTOR = recorderStyle.maxZoomFactor;
// A second -11800 landing this soon after a recovery bounce means the rebuilt session hit the
// same wall (an undetected call still owns the mic) — stop bouncing and drop the mic instead.
const SESSION_ERROR_ESCALATION_MS = 3000;
// One beat for a video player's post-unload audio-session writes (async, on its own queue) to
// flush before the recording config is restored — restoring first would let a late `.playback`
// write clobber it right back.
const AUDIO_HANDOFF_SETTLE_MS = 50;

/**
 * The camera, the clip bar and the way on to the editor and Export. It never navigates: the shell
 * opens the next screen from `onEdit` / `onExport` and leaves from `onClose`, and tells the screen
 * through the focus port whether it is the one on top.
 */
export function RecorderScreen({
  draftId: initialDraftId,
  newDraft: newDraftProp,
  recordingHook,
  onEdit,
  onRecordMac,
  hasPendingTransfer,
  onExport,
  onClose,
  handleAndroidBack,
  screenCapture,
  HardwareShutter,
  onProjectFocus,
  reserveForCapture,
  insertAnchor: initialInsertAnchor,
  placeLabels,
}: RecorderScreenProps) {
  const insets = useSafeAreaInsets();
  // Re-measures the timer text when the system text size changes (see `useTextSizeKey`).
  const textSizeKey = useTextSizeKey();
  // What a draft made here starts with (a place's name and context), read once like the draft id.
  const [newDraft] = useState(() => newDraftProp);
  // The host place this recording is for (embedded only): the banner, the low-disk preflight and
  // a refused microphone recording without sound. Without one (the Pulse app) none of them apply.
  const hostContext = newDraft.hostContext ?? null;
  const embedded = hostContext !== null;
  const tutorEnabled = useTutorEnabled() && !embedded;
  const [lesson, setLesson] = useState<LessonId | null>(null);
  const { data: projects } = useLiveQuery(editorDraftQuery(initialDraftId ?? ''), [initialDraftId]);
  const format = tutorFormat(projects[0]?.tutorFormat ?? newDraft.tutorFormat);
  const permissions = useRecorderPermissions({ micOptional: embedded });
  const { showToast } = useToast();
  // Toasts land below the timer and the notices (the top band) while the recorder is on show.
  const [topBand, setTopBand] = useState(0);
  useToastClearance(useScreenFocused() ? topBand : 0);
  const modelState = useCaptionsModelState();
  const {
    cameraRef,
    videoOutput,
    photoOutput,
    savePhoto,
    reviewStill,
    stillPreview,
    hasPendingStill,
    discardStill,
    savingStills,
    getDraftId,
    draftId,
    segments,
    isRecording,
    recordStartedAt,
    recordStoppedAt,
    savedTake,
    startQueued,
    recordingShownNow,
    cameraReady,
    prefsReady,
    facing,
    torch,
    stabilization,
    muted,
    callActive,
    appActive,
    reportMicPriorityError,
    onCameraReady,
    onCameraRemount,
    onSessionConfigured,
    toggleRecording,
    finalizeRecording,
    ensureDraft,
    insertAnchor,
    setInsertAnchor,
    getInsertAnchor,
    importMedia,
    isImporting,
    importProgress,
    importProgressText,
    importProgressCount,
    startHoldRecording,
    endHoldRecording,
    flipCamera,
    toggleTorch,
    toggleMute,
    cycleStabilization,
    deleteSegment,
  } = useRecorder(initialDraftId, newDraft, screenCapture, {
    insertAnchor: initialInsertAnchor,
    reserveForCapture,
    hasPendingTransfer,
  });
  // Clips copied from another draft go in at the insert cursor, into this draft (made if needed).
  const anotherPulse = useFromAnotherPulse({
    draftId,
    target: ensureDraft,
    anchor: getInsertAnchor,
    placeLabels,
    screenCapture,
  });

  // A refused microphone (embedded, PLAN-final §5.3): the recorder records without sound instead
  // of blocking. Denied asks first ("Record without sound?", or Settings); restricted can't be
  // allowed here, so it offers Settings only. The recorder mutes itself while the microphone is
  // refused (no audio track without access), and unmutes once it's allowed again. That it muted
  // itself is stored apart from the person's mute (`micMuteStep`): iOS ends the app when the
  // permission changes in Settings, so the unmute comes on a later launch, which reads the stored
  // mute as on. Read before acting (null until then); the Pulse app never reads it.
  const micOffer = permissions.micOffer;
  const [withoutSound, setWithoutSound] = useState(false);
  const micQuestion = micOffer?.kind === 'without-sound' && !withoutSound;
  const mutedForMic = useRef<boolean | null>(null);
  const [micFlagRead, setMicFlagRead] = useState(false);
  useEffect(() => {
    if (!embedded) return;
    let live = true;
    getSetting(MIC_FORCED_MUTE_KEY)
      .catch(() => null)
      .then((value) => {
        if (!live) return;
        mutedForMic.current = value === 'true';
        setMicFlagRead(true);
      });
    return () => {
      live = false;
    };
  }, [embedded]);
  useEffect(() => {
    if (!prefsReady || !micFlagRead || mutedForMic.current === null) return;
    const step = micMuteStep({
      offer: micOffer,
      micGranted: permissions.micGranted,
      muted,
      mutedForMic: mutedForMic.current,
    });
    if (step === 'none') return;
    const forced = step === 'mute';
    mutedForMic.current = forced;
    void setSetting(MIC_FORCED_MUTE_KEY, String(forced)).catch((e: unknown) =>
      console.warn(`[recorder] could not store the microphone mute: ${String(e)}`),
    );
    if (forced || muted) toggleMute();
  }, [prefsReady, micFlagRead, micOffer, permissions.micGranted, muted, toggleMute]);
  // Unmuting needs the microphone: ask again (or say why it can't be).
  const onToggleMute = () => {
    if (micOffer === null) toggleMute();
    else if (micOffer.kind === 'without-sound') setWithoutSound(false);
    else showToast({ kind: 'info', title: MIC_COPY.noSound, message: MIC_COPY.restricted });
  };

  // Low-disk preflight (C5, embedded): a take that starts with too little space fails partway,
  // so it doesn't start; "Not enough space" says why. True when the take may start.
  const diskAllowsTake = useCallback(() => {
    if (!embedded) return true;
    const check = checkDiskForRecording(() => Paths.availableDiskSpace);
    if (!check.ok) {
      console.warn(
        `[recorder] not starting: ${check.freeBytes} bytes free, ${check.neededBytes} needed`,
      );
      showToast({ kind: 'warning', ...NOT_ENOUGH_SPACE });
    }
    return check.ok;
  }, [embedded, showToast]);

  // True while a clip is being dragged (reorder / drag-to-trash) — hides the record button so
  // the floating trash above the bar has clear space.
  const [dragging, setDragging] = useState(false);
  const [panel, setPanel] = useState<'more' | 'tools' | null>(null);

  // A screen take (module state, so in any recorder) owns the mic: the camera records silent and
  // audio focus isn't taken while it runs. The camera, and the rest of Pulse, stay usable; its Stop
  // shows in the recorder of the draft it goes to.
  const screen = useScreenTake(screenCapture);
  const screenLive = screen.phase !== 'idle';
  const screenHere = screenLive && screen.draftId != null && screen.draftId === draftId;
  const screenStartingHere = screen.starting && !screenLive && screen.draftId === draftId;
  const micOff = muted || screenLive;
  const takeBusy = isRecording || screenLive;
  const ScreenStopPill = screenCapture?.StopPill;
  const recordScreen = () => {
    if (isRecording || isImporting || savingStills || screenLive || screen.importing) return;
    void screenCapture?.start(ensureDraft, !muted, getInsertAnchor());
  };

  // While the editor or Export is presented over this one, the recorder is unfocused — drop the
  // camera session so it isn't capturing (and burning power) behind the modal. Restored on return.
  const [focused, setFocused] = useState(true);
  useScreenFocusEffect(
    useCallback(() => {
      if (draftId) onProjectFocus?.(draftId);
    }, [draftId, onProjectFocus]),
  );
  const history = useRecorderHistory(draftId, focused);
  // One screen opened per tap: the shell adds a screen each time, and two taps before it's shown
  // would stack two editors over the same draft. Open again once back on this screen. Edits an
  // editor just closed is still storing land first (export reads the stored clips).
  const opening = useRef(false);
  useScreenFocusEffect(
    useCallback(() => {
      opening.current = false;
      setFocused(true);
      return () => {
        opening.current = true;
        setFocused(false);
      };
    }, []),
  );
  // Light over the live camera whatever the theme: only once the camera shows (not over the
  // permission gate or the loading screens below) and only while this screen is focused, since the
  // recorder stays mounted under the editor and Export, which get the root's style back.
  const cameraShown = permissions.ready && permissions.granted && prefsReady;
  useStatusBarStyle(focused && cameraShown ? 'light' : null);
  const open = (go: () => void) => {
    if (opening.current || history.replaying) return;
    opening.current = true;
    setPanel(null);
    void flushDraftWrites().then(go);
  };

  // Navigation from outside (a link opening its place's recorder) finalizes an in-flight take
  // first, as Close does, waits for this screen to unmount before mounting another camera, and
  // leaves this recorder alone when it is already the one the link asks for. Read through a ref:
  // registered once, it answers with the current render's values.
  const mounted = useRef<MountedRecorder>(null);
  useEffect(() => {
    mounted.current = {
      finalize: finalizeRecording,
      hasPendingStill,
      place: () => newDraft.context,
      draftId: getDraftId,
      ensureDraft,
      insertAnchor: getInsertAnchor,
      focused: () => focused,
    };
  });
  useEffect(
    () =>
      registerRecorder({
        finalize: () => mounted.current?.finalize() ?? Promise.resolve(true),
        hasPendingStill: () => mounted.current?.hasPendingStill() ?? false,
        place: () => mounted.current?.place() ?? null,
        draftId: () => mounted.current?.draftId() ?? null,
        ensureDraft: () => mounted.current?.ensureDraft() ?? Promise.reject(new Error('unmounted')),
        insertAnchor: () => mounted.current?.insertAnchor() ?? END,
        focused: () => mounted.current?.focused() ?? false,
      }),
    [],
  );

  // The clip bar's clips, held while another screen (the editor) covers the recorder: sortables
  // lays its grid out from measurements, and a reorder applied while the recorder's views were off
  // screen left a thumbnail hidden or clips stuck lifted with the trash up. Back on screen, clips
  // changed meanwhile rebuild the bar (a new key) rather than animate into place.
  const [bar, setBar] = useState({ segments, key: 0, stale: false });
  if (bar.segments !== segments) {
    if (focused) {
      setBar({ segments, key: bar.stale ? bar.key + 1 : bar.key, stale: false });
      // A drag the old bar never ended can't keep the record button hidden.
      if (bar.stale) setDragging(false);
    } else if (!bar.stale) setBar({ ...bar, stale: true });
  }

  const [dropped, setDropped] = useState<{ base: Segment[]; ids: string[] } | null>(null);
  const segmentIds = useMemo(() => bar.segments.map((s) => s.id), [bar.segments]);
  const shownIds = orderShown(bar.segments, segmentIds, dropped);
  const clipInfo = useMemo(
    () => recorderClipInfo(bar.segments, shownIds),
    [bar.segments, shownIds],
  );
  const chip =
    dragging || stillPreview ? null : insertChipForAnchor(insertAnchor, shownIds, clipInfo);
  const [wheelMove, setWheelMove] = useState<{
    anchor: ClipAnchor;
    event: InsertionSelection;
  } | null>(null);
  const picker = useMemo(
    () =>
      HardwareShutter
        ? insertionPicker(shownIds, bar.segments, insertAnchor, initialInsertAnchor)
        : null,
    [HardwareShutter, shownIds, bar.segments, insertAnchor, initialInsertAnchor],
  );

  const wheelEvent =
    wheelMove?.anchor === insertAnchor && wheelMove.event.revision === picker?.config.revision
      ? wheelMove.event
      : undefined;

  // Captions: each clip is transcribed in the background between takes (never while recording:
  // the model would compete with the capture, so the queue pauses and resumes after the take).
  // In the embed the host can turn that off (`configure({captions: {autoGenerate: false}})`), and
  // the person can for one video (Export's Captions switch, stored on the draft).
  const { data: captionsOffRows } = useLiveQuery(captionsOffQuery(draftId ?? ''), [draftId]);
  const takesGetCaptions = captionsModelPolicy.takeGetsCaptions(
    captionsOffRows[0]?.captionsOff === true,
  );
  useClipTranscription(segments, focused && !takeBusy && takesGetCaptions);
  useEffect(() => {
    setClipQueuePaused(takeBusy);
  }, [takeBusy]);
  useEffect(() => () => setClipQueuePaused(false), []);

  // Audio focus: while the recorder is on screen capturing with a live mic, pause other apps'
  // audio (Spotify / podcasts) rather than mixing it in; restore on leave or mute. Gated on the
  // mic being live — a muted clip has no audio track, so there's nothing to seize focus for.
  // Also released while a call is active: we must yield the audio session to telephony, not fight
  // it for focus. Tied to screen focus (not per segment) to avoid toggling the session mid-draft.
  // Destructured because useAudioFocus() returns a fresh object each render — depending on
  // the stable acquire/release callbacks (not the object) keeps the effect from re-running
  // (and re-applying the session config) on every render.
  const { acquire: acquireFocus, release: releaseFocus } = useAudioFocus();
  useEffect(() => {
    const shouldHold = focused && appActive && !micOff && !callActive && prefsReady;
    if (shouldHold) void acquireFocus();
    else void releaseFocus();
  }, [focused, appActive, micOff, callActive, prefsReady, acquireFocus, releaseFocus]);
  useEffect(() => () => void releaseFocus(), [releaseFocus]);

  // Audio handoff: back from a screen that played video (the editor sets a playback session), or
  // from a screen take (focus was released for it), the shared audio session returns to the
  // recorder, and the camera restart re-attaches the mic input (enableAudio keeps it on the main
  // capture session). If the restart wins the race against the session-config restore — the
  // player's post-unload writes and the acquire above are both async — the mic I/O unit starts
  // under a playback-only category and AVFoundation kills the session with -11800 (underlying
  // -10868, kAudioUnitErr_FormatNotSupported).
  // Sequence instead of race: hold the camera off (cameraActive below) for one settle beat + an
  // acquire, then restart. Detected as a render-phase transition so the same commit that
  // regains focus already holds the camera off. Muted / in-call returns skip the hold — they
  // restart video-only, and a category can't break a session with no mic input.
  const [audioHandoff, setAudioHandoff] = useState(false);
  // Back on screen, or the mic back from a screen take.
  const cameraWanted = focused && !screenLive;
  const [wasWanted, setWasWanted] = useState(cameraWanted);
  if (wasWanted !== cameraWanted) {
    setWasWanted(cameraWanted);
    // Not mid-take: holding the camera off would cut a camera take a screen take ended under.
    if (cameraWanted && !micOff && !callActive && !isRecording) setAudioHandoff(true);
  }
  // Android: another recorder opened over this one (Add clips) unbound this one's camera, so back
  // on top it mounts a new <Camera> (`cameraKey`) that binds again; restarting the old session
  // would open nothing (see camera-holder.ts). Same commit as the focus, like the handoff.
  const [cameraHolder] = useState(() => ({}));
  const [cameraKey, setCameraKey] = useState(0);
  const [cameraViewTag, setCameraViewTag] = useState<number>();
  useEffect(() => takeCamera(cameraHolder), [cameraHolder, cameraKey]);
  useEffect(() => () => releaseCamera(cameraHolder), [cameraHolder]);
  const [wasFocused, setWasFocused] = useState(focused);
  if (wasFocused !== focused) {
    setWasFocused(focused);
    if (focused && Platform.OS === 'android' && !holdsCamera(cameraHolder)) {
      setCameraKey((key) => key + 1);
      onCameraRemount();
    }
  }
  useEffect(() => {
    if (!audioHandoff) return;
    let stale = false;
    const timer = setTimeout(() => {
      // acquire never throws (documented in use-audio-focus) — .then always runs.
      void acquireFocus().then(() => {
        if (!stale) setAudioHandoff(false);
      });
    }, AUDIO_HANDOFF_SETTLE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [audioHandoff, acquireFocus]);

  // An AVFoundation -11800 leaves the capture session FROZEN (it doesn't self-recover), so we
  // react to the error directly and bounce the session off→on for a tick to force a clean restart
  // out of the failed state (`recovering` drives the bounce). The -11800 family has two flavors
  // needing different handling:
  //  - '!pri' (561017449): telephony owns the mic — a call the interruption latch couldn't see
  //    (already in progress at cold open / resume, so none of our audio was active to be
  //    interrupted; the snapshot read "no call" and the mic attached anyway).
  //    Drop the mic until the next authoritative call event (reportMicPriorityError rebuilds the
  //    output video-only); recording with it would just re-throw.
  //  - plain -11800 (e.g. underlying -10868, kAudioUnitErr_FormatNotSupported): the session
  //    (re)started while the shared AVAudioSession sat in a playback-only category — the
  //    audio handoff race (see the handoff above). Transient: re-assert the
  //    recording config and bounce; latching the mic here is issue #124's false "On call" state,
  //    which silently records every later clip without audio. If the bounce lands on the same
  //    wall (a second -11800 inside the escalation window — an undetected call), stop bouncing
  //    and drop the mic after all, so an error can never flicker-loop the camera.
  const [recovering, setRecovering] = useState(false);
  const recoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSessionErrorRef = useRef(0);
  useEffect(() => () => clearTimeout(recoverTimerRef.current ?? undefined), []);
  const onCameraError = useCallback(
    (e: unknown) => {
      const hay = `${String((e as { message?: unknown })?.message ?? '')} ${String(e)}`;
      // CameraX cancels control calls (zoom/torch) that land during session transitions with
      // OperationCanceledException — benign on Android (the next applied value wins), so don't
      // treat it as a real camera error.
      if (
        hay.includes('OperationCanceledException') ||
        hay.includes('Camera is not active') ||
        hay.includes('new enableTorch being set')
      )
        return;
      // VisionCamera wraps the native error; the AVFoundation domain/code and '!pri' four-char code
      // survive in the stringified message, so match on those rather than a brittle wrapper code.
      const micPriority = hay.includes('!pri') || hay.includes('561017449');
      if (!micPriority && !hay.includes('-11800')) {
        console.error('[Camera]', e);
        return;
      }
      // Recovered below — log without the dev red-box a console.error would raise.
      console.warn('[Camera] capture session error, recovering:', e);
      const now = Date.now();
      const repeated = now - lastSessionErrorRef.current < SESSION_ERROR_ESCALATION_MS;
      lastSessionErrorRef.current = now;
      if (micPriority || repeated) {
        reportMicPriorityError();
      } else if (!micOff && !callActive) {
        // Restore `.playAndRecord` before the bounce restarts the session, so the retry can't
        // trip over the same stale playback-only category that killed it.
        void acquireFocus();
      }
      // Clustered errors must not let an earlier timer flip `recovering` off mid-bounce — restart it.
      clearTimeout(recoverTimerRef.current ?? undefined);
      setRecovering(true);
      recoverTimerRef.current = setTimeout(() => {
        recoverTimerRef.current = null;
        setRecovering(false);
      }, 150);
    },
    [reportMicPriorityError, micOff, callActive, acquireFocus],
  );

  const devices = useCameraDevices();
  const cameras = useMemo(() => {
    const back = pickCamera(devices, 'back');
    const front = pickCamera(devices, 'front');
    return {
      back: { device: back, ...lensSettings(back) },
      front: { device: front, ...lensSettings(front) },
    };
  }, [devices]);
  const { device, lensPresets, neutralZoom } = cameras[facing];
  const reservedPresetCount = Math.max(
    cameras.back.lensPresets.length,
    cameras.front.lensPresets.length,
  );
  const hasFlash = facing === 'back' && !!device?.hasTorch;
  const canFlip = !!cameras[facing === 'back' ? 'front' : 'back'].device;

  // Pinned 1080p output + 30fps so every recorded clip is format-uniform (fast-path merge).
  // Stabilization is the back camera's: the front records without it, as its control is hidden
  // there (the setting is kept for the back).
  const constraints = useMemo<Constraint[]>(
    () => [{ videoStabilizationMode: facing === 'front' ? 'off' : stabilization }, { fps: 30 }],
    [facing, stabilization],
  );
  const outputs = useMemo(
    () => (photoOutput ? [videoOutput, photoOutput] : [videoOutput]),
    [videoOutput, photoOutput],
  );

  // Tap-to-focus: meters 3A (AF/AE/AWB) to the tapped point and shows a reticle there. Honors
  // VisionCamera's focus guidance (supportsFocusMetering guard; steady while filming, snappy
  // while framing). Focus auto-returns to continuous AF after a few seconds.
  const { onFocus, reticleStyle } = useFocusReticle({
    cameraRef,
    supportsFocus: device?.supportsFocusMetering ?? false,
    isRecording,
  });

  // Re-assert the recording session config right before a take starts — cheap insurance
  // against anything else (another expo-video player, a system event) having flipped the
  // session category since the last acquire. No-op when the config is already correct.
  // Awaited so the session is `.playAndRecord` BEFORE the recorder attaches the mic input. Only
  // a start waits for it: on Android it takes 20–90 ms, which a stop tap would feel.
  // What the record button shows, on the UI thread: the gestures flip it as the finger decides,
  // so the button answers in that frame however busy JS is; after each request the recorder
  // writes back what it actually did (a start it refused, a hold dropped below), and the button
  // follows the take's own state too (see RecordButton).
  const recordingShown = useSharedValue(false);
  const shutterStarting = useRef(0);
  const acquireForShutter = useCallback(async () => {
    shutterStarting.current++;
    try {
      await acquireFocus();
    } finally {
      shutterStarting.current--;
    }
  }, [acquireFocus]);

  const onToggle = useCallback(async () => {
    const starting = !recordingShownNow();
    if (starting && (opening.current || savingStills || stillPreview || !diskAllowsTake())) {
      recordingShown.set(recordingShownNow());
      return;
    }
    if (starting && (panel === 'more' || !hasFlash)) setPanel(null);
    const prepareStart = async () => {
      await acquireForShutter();
      return !opening.current;
    };
    await toggleRecording(micOff || callActive ? undefined : prepareStart);
    recordingShown.set(recordingShownNow());
  }, [
    toggleRecording,
    recordingShownNow,
    recordingShown,
    micOff,
    callActive,
    acquireForShutter,
    diskAllowsTake,
    hasFlash,
    panel,
    setPanel,
    stillPreview,
    savingStills,
  ]);

  // The first shutter held owns the take, including while waiting for audio focus.
  const [hold] = useState(() => new RecordingHold());
  const onHoldStart = useCallback(
    async (source: ShutterSource = 'touch') => {
      if (
        !recordingShownNow() &&
        (opening.current || savingStills || stillPreview || !diskAllowsTake())
      ) {
        recordingShown.set(recordingShownNow());
        return;
      }
      if (panel === 'more' || !hasFlash) setPanel(null);
      await hold.begin(source, !micOff && !callActive ? acquireForShutter : null, () => {
        if (!opening.current) startHoldRecording();
      });
      recordingShown.set(recordingShownNow());
    },
    [
      hold,
      micOff,
      callActive,
      acquireForShutter,
      startHoldRecording,
      recordingShownNow,
      recordingShown,
      diskAllowsTake,
      hasFlash,
      panel,
      setPanel,
      stillPreview,
      savingStills,
    ],
  );
  const onHoldEnd = useCallback(
    (source: ShutterSource = 'touch') => {
      hold.end(source, endHoldRecording);
      recordingShown.set(recordingShownNow());
    },
    [hold, endHoldRecording, recordingShownNow, recordingShown],
  );

  // The record button's gestures, and a screen reader's activation of it: not while "Record
  // without sound?" waits for an answer.
  const recordEnabled =
    cameraReady && !lesson && !dragging && !micQuestion && !history.replaying && !stillPreview;
  const onPhoto = () => takeStill('review');
  const onStop = () => {
    if (recordingShownNow()) void onToggle();
  };
  const startVideo = () => {
    if (!recordEnabled || savingStills || recordingShownNow() || shutterStarting.current) return;
    haptics.tap();
    void onToggle();
  };
  const {
    zoomSv,
    chipTarget,
    holdActive,
    pressed,
    buttonGesture,
    screenGesture,
    resetZoom,
    setZoomTo,
  } = useRecorderGestures({
    onPhoto,
    onStop,
    recordingShown,
    onHoldStart,
    onHoldEnd,
    onFocus,
    enabled: recordEnabled,
    shutterEnabled: recordEnabled && !savingStills,
    neutralZoom,
    minZoom: device?.minZoom ?? 1,
    maxZoom: device ? Math.min(device.maxZoom, MAX_ZOOM_FACTOR) : 1,
  });

  // The camera allows haptics (see <Camera>), so mute them while a clip records: the mic would
  // pick one up. Start's haptic fires before capture begins, so it still lands.
  useEffect(() => {
    muteHaptics(takeBusy);
    return () => muteHaptics(false);
  }, [takeBusy]);

  // Zoom factors aren't portable across a flip, so reset to neutral 1x. (A lens chip sets its
  // own factor; flipping mid-recording already stops the recording natively.)
  useEffect(() => {
    resetZoom();
  }, [facing, resetZoom]);

  // The highlighted lens chip tracks the LIVE zoom (pinch / drag / chip-tap all move zoomSv),
  // so it reflects whichever physical lens the current factor sits on — the highest preset whose
  // boundary the zoom has reached. While a chip's ramp runs it shows that chip's target instead,
  // so the highlight lands with the tap and its haptic, not 220 ms later, and never passes
  // through 1x on the way from 0.5x to Tele. JS is called only when the active lens changes.
  const [activeLens, setActiveLens] = useState(DEFAULT_LENS_LABEL);
  useAnimatedReaction(
    () => {
      const target = chipTarget.get();
      const zoom = target >= 0 ? target : zoomSv.get();
      let label = lensPresets[0]?.label;
      for (const p of lensPresets) {
        if (zoom >= p.zoom) label = p.label;
      }
      return label;
    },
    (label, prev) => {
      if (label != null && label !== prev) scheduleOnRN(setActiveLens, label);
    },
    [lensPresets],
  );

  // The new shutter hint also teaches returning users. It only shows while idle,
  // then yields to the clips and More tips. The first touch still reaches its control.
  const [shutterTouch, setShutterTouch] = useState<'pressed' | 'held' | null>(null);
  useAnimatedReaction(
    () => (holdActive.get() ? ('held' as const) : pressed.get() ? ('pressed' as const) : null),
    (touched, prev) => {
      if (touched !== prev) scheduleOnRN(setShutterTouch, touched);
    },
  );
  const [liveWarning, setLiveWarning] = useState<BeatWarning>(null);
  const [lessonQueued, setLessonQueued] = useState(false);
  const [reviewedTake, setReviewedTake] = useState<string | null>(null);
  const canPlayLesson =
    focused &&
    appActive &&
    !takeBusy &&
    !startQueued &&
    !screen.starting &&
    !shutterTouch &&
    !dragging &&
    !stillPreview &&
    !savingStills &&
    !lesson;
  const captureIdle = canPlayLesson && !panel;
  // A lesson pauses the camera. Wait through the entire native save and any queued
  // start. Close or a failed save wins, and the lesson never covers a save error.
  useEffect(() => {
    if (!lessonQueued) return;
    const action = queuedLessonAction({
      leaving: opening.current || !focused || !tutorEnabled,
      recording: isRecording || startQueued,
      saved: !!savedTake,
      ready: canPlayLesson && !shutterStarting.current && !recordingShownNow(),
    });
    if (action === 'wait') return;
    setLessonQueued(false);
    if (action === 'play' && savedTake) {
      setReviewedTake(savedTake.id);
      setLesson('brevity');
    }
  }, [
    lessonQueued,
    isRecording,
    startQueued,
    focused,
    savedTake,
    tutorEnabled,
    canPlayLesson,
    recordingShownNow,
  ]);

  // A thumb holding the shutter can't tap a warning until after release.
  const savedWarning =
    tutorEnabled && savedTake && reviewedTake !== savedTake.id
      ? beatWarning(savedTake.durationMs, format)
      : null;
  useEffect(() => {
    if (!savedWarning || !savedTake) return;
    const timer = setTimeout(() => setReviewedTake(savedTake.id), 10_000);
    return () => clearTimeout(timer);
  }, [savedWarning, savedTake]);
  const warning =
    isRecording && recordStoppedAt == null && tutorEnabled
      ? liveWarning
      : captureIdle && savedWarning;
  const shutterIdle = cameraReady && captureIdle;
  // Touching a control dismisses transient tips on touch-down. Keep this lesson
  // link independent of those tips so the press can finish on touch-up.
  const showLesson =
    captureIdle &&
    !warning &&
    (recordingHook ||
      (tutorEnabled && (format !== 'general' || (!initialDraftId && segments.length <= 1))));
  const recordTip = useTip('shutter', shutterIdle, {
    learned: isRecording || !!stillPreview,
  });
  const clipsTip = useTip('clips', shutterIdle && segments.length > 0 && !recordTip.mounted, {
    delayMs: 2000,
    learned: dragging,
  });
  const editTip = useTip(
    'edit',
    shutterIdle && segments.length > 0 && !recordTip.mounted && !clipsTip.mounted,
    { delayMs: 2000, learned: panel === 'more' },
  );
  const closeTips = () => {
    recordTip.dismiss();
    clipsTip.dismiss();
    editTip.dismiss();
    return false; // never takes the touch: it goes on to the shutter, the camera or the control
  };

  const handleClose = useRecorderClose({
    openingRef: opening,
    finalizeRecording,
    getDraftId,
    onClose,
    handleAndroidBack,
  });

  if (!permissions.ready) return <ThemedView style={styles.fill} />;
  if (!permissions.granted) {
    return (
      <CloseAction.Provider value={handleClose}>
        <PermissionGate blocked={permissions.blocked} onRequest={permissions.request} />
      </CloseAction.Provider>
    );
  }
  // Hold the camera until persisted prefs load, so the first frame uses the saved facing.
  if (!prefsReady) return <ThemedView style={styles.fill} />;

  // The camera is live only when recording is possible: not while the editor or Export covers
  // this screen, and not while backgrounded — VisionCamera's `isActive` pauses the session in
  // place on both platforms. Background is included (not just blur) because iOS would
  // otherwise auto-resume the session on foreground with the mic still attached, straight into a
  // call that started in the background (the -11800 freeze below); waiting for `appActive` lets
  // call detection re-poll first. `|| isRecording` keeps the session up while a clip finalizes in
  // background, so the segment saves before we tear it down. `!recovering` drops it for one bounce
  // after a mic-priority error so it rebuilds cleanly, and `!audioHandoff` holds the restart after
  // the editor closes until the recording session config is back (see the handoff above). The
  // "From another Pulse" sheet covers it too (full screen on Android): no camera behind it.
  const cameraActive =
    !audioHandoff &&
    !lesson &&
    focused &&
    (appActive || isRecording) &&
    !recovering &&
    !anotherPulse.open &&
    !stillPreview;

  const historyDisabled =
    history.busy ||
    takeBusy ||
    startQueued ||
    savingStills ||
    screen.starting ||
    screen.importing ||
    isImporting ||
    dragging;
  const canOpenEdit = draftId !== null && (segments.length > 0 || history.keepEmptyOpen);
  const shutterFree = () =>
    !opening.current &&
    shutterStarting.current === 0 &&
    !recordingShownNow() &&
    !recordingShown.get();
  const canChangePositionNow = () => !historyDisabled && shutterFree();

  const recordMac = () => {
    if (!onRecordMac || !canChangePositionNow()) return;
    const anchor = getInsertAnchor();
    // A blank recorder and its first Mac take must share one draft, including link context.
    open(() => {
      void ensureDraft().then(
        (id) => {
          if (mounted.current?.focused()) onRecordMac(id, anchor);
        },
        (error: unknown) => {
          opening.current = false;
          showToast({
            kind: 'error',
            title: 'Couldn’t prepare this project',
            message: userMessage(error, 'Try again.', 'prepare Mac capture'),
          });
        },
      );
    });
  };

  const canCaptureStill =
    Boolean(device) &&
    recordEnabled &&
    cameraActive &&
    appActive &&
    !takeBusy &&
    !savingStills &&
    !isImporting &&
    !screen.importing &&
    !screen.starting &&
    !startQueued;
  // Both the quick shortcut and photo review must narrate the exact beat just saved.
  const narratePhoto = () => {
    void savePhoto(({ draftId, clipId }, stillRequested) => {
      if (!mounted.current?.focused()) return;
      open(() => {
        // A shell exit can also arrive while open() flushes earlier draft writes.
        if (stillRequested()) onEdit(draftId, { clipId, voiceover: true });
        else opening.current = false;
      });
    });
  };
  const takeStill = (action: 'review' | 'save' | 'narrate') => {
    // A hold remains available during a screen take or import, even when a photo must wait.
    if (action === 'review' && !canCaptureStill && !opening.current && !recordingShownNow()) {
      if (screenLive || screen.starting) {
        showToast({ kind: 'info', title: 'Finish screen recording to take a photo.' });
      } else if (isImporting || screen.importing || isRecording) {
        showToast({ kind: 'info', title: 'Wait for the clip to finish saving, then tap again.' });
      }
      return;
    }
    if (
      !canCaptureStill ||
      opening.current ||
      recordingShownNow() ||
      shutterStarting.current > 0 ||
      !diskAllowsTake()
    )
      return;
    haptics.tap();
    if (action === 'review') {
      setPanel(null);
      void reviewStill();
    } else if (action === 'narrate') narratePhoto();
    else void savePhoto();
  };
  const videoLive = (isRecording && recordStoppedAt == null) || startQueued;
  const showMore = panel === 'more' && !videoLive && !dragging;
  const stripLocked = videoLive || !!stillPreview;
  const canOpenProject =
    !stripLocked && !isRecording && !savingStills && !dragging && !history.replaying;
  const hideSideButtons = dragging || videoLive;
  // Neither the device nor the audio output can change under a running or finishing take.
  const settingsLocked = isRecording || startQueued || savingStills || dragging || !!stillPreview;
  const canChangeSettings = () =>
    !settingsLocked && shutterFree() && !pressed.get() && !hasPendingStill();

  return (
    <View style={styles.fill} onStartShouldSetResponderCapture={closeTips}>
      {device && (
        <Camera
          key={cameraKey}
          ref={cameraRef}
          onLayout={
            HardwareShutter
              ? ({ nativeEvent }) => {
                  // Fabric adds the emitting view's tag to every event, including layout.
                  if ('target' in nativeEvent && typeof nativeEvent.target === 'number')
                    setCameraViewTag(nativeEvent.target);
                }
              : undefined
          }
          style={StyleSheet.absoluteFill}
          device={device}
          isActive={cameraActive}
          outputs={outputs}
          // Reels contract: recordings are ALWAYS portrait. VisionCamera's default source is
          // 'device' — physically holding the phone sideways rotates the output orientation even
          // though the UI is portrait-locked, writing a landscape-tagged clip. 'interface'
          // follows the (locked) UI orientation, so sideways recordings stay portrait: the
          // sensor frame is unchanged, only the rotation tag stops following the gyro.
          orientationSource="interface"
          // iOS mutes every haptic while a capture session runs unless this is on, which left the
          // recorder's haptics (record start, hold, lens, clips and the trash) silent. None fire
          // while a clip records, though (the mic would pick them up): see `muteHaptics` below.
          allowHapticsAndSystemSoundsPlayback
          // Zoom/torch are gated until the session has started — but only on Android: CameraX
          // rejects control calls on an inactive camera (OperationCanceledException), so applying
          // these props on mount — before `onStarted` — throws unhandled rejections there.
          // `undefined` makes VisionCamera's updater hooks skip the native call; the shared-value
          // binding still applies the current zoom the moment it attaches. iOS quietly tolerates
          // early calls and NEEDS the immediate binding: without it the session opens on the
          // native default lens (ultra-wide on fused multi-cam iPhones — dark preview) and then
          // visibly snaps to 1x when the gate opens at `onStarted`.
          zoom={Platform.OS === 'ios' || cameraReady ? zoomSv : undefined}
          // ...and torch is additionally gated on hardware: writing any torchMode (even 'off') to
          // a torch-less camera (typically the front one) throws IllegalStateException("No flash
          // unit") on Android, while iOS silently ignores it.
          torchMode={
            (Platform.OS === 'ios' || cameraReady) && device.hasTorch
              ? torch
                ? 'on'
                : 'off'
              : undefined
          }
          constraints={constraints}
          // Smooth (rather than snapping) continuous-AF transitions — VisionCamera's recommended
          // setting for video, so refocus pulls look cinematic instead of "hunting". Gated on
          // device support so it never throws; tap-to-focus stays snappy via `responsiveness`.
          enableSmoothAutoFocus={device?.supportsSmoothAutoFocus ?? false}
          onConfigured={onSessionConfigured}
          onStarted={() => {
            onCameraReady();
            // The capture session reconfigures the app's audio session as it starts, after the
            // focus effect's acquire, which drops the "allow haptics" setting (iOS honours it only
            // on activation): the recorder was silent until the first recording re-acquired.
            // Re-acquiring here applies it from the start.
            if (!micOff && !callActive) void acquireFocus();
          }}
          onError={onCameraError}
        />
      )}

      {HardwareShutter && device && cameraActive && appActive && recordEnabled && (
        <HardwareShutter
          holdDurationMs={RECORD_HOLD_MS}
          cameraViewTag={cameraViewTag}
          // Stays attached through takes: adding or removing the control reconfigures the
          // capture session, and doing that as a take starts can stall the recording for good.
          insertionPicker={
            cameraViewTag && picker
              ? { ...picker.config, selectionId: wheelEvent?.selectionId }
              : undefined
          }
          onInsertionSelected={({ nativeEvent }) => {
            if (!cameraViewTag) return;
            if (!canChangePositionNow()) {
              // Busy: keep the position, and step the Camera Control back to it.
              setWheelMove({ anchor: getInsertAnchor(), event: nativeEvent });
              return;
            }
            const next = picker?.selection(nativeEvent, getInsertAnchor());
            if (next) {
              setInsertAnchor(next);
              setWheelMove({ anchor: next, event: nativeEvent });
            }
          }}
          onShutter={onToggle}
          onHoldStart={() => void onHoldStart('hardware')}
          onHoldEnd={() => onHoldEnd('hardware')}
        />
      )}

      {/* Tap-to-focus + pinch-to-zoom surface. Camera can't take children, so this sits between
          it and the overlay; the overlay is box-none, so touches that miss a control land here.
          Single-finger tap focuses to that point; two-finger pinch zooms. */}
      <GestureDetector gesture={screenGesture}>
        <View style={StyleSheet.absoluteFill} />
      </GestureDetector>

      {stillPreview && (
        <Image
          source={{ uri: stillPreview }}
          cachePolicy="none"
          style={[StyleSheet.absoluteFill, styles.fill]}
          contentFit="contain"
        />
      )}

      {/* Focus reticle — driven imperatively by onFocus; pointer-transparent. */}
      <Animated.View pointerEvents="none" style={[styles.reticle, reticleStyle]} />

      <View style={[StyleSheet.absoluteFill, styles.overlay]} pointerEvents="box-none">
        {/* The top band, from the window's top: measured so toasts keep clear of it. */}
        <View
          pointerEvents="box-none"
          onLayout={({ nativeEvent: { layout } }) => setTopBand(layout.y + layout.height)}>
          <View
            style={[
              styles.topBar,
              { paddingTop: insets.top + Spacing.two, paddingHorizontal: Spacing.three },
            ]}>
            {/* The strip already shows the saved total when idle. */}
            {videoLive && (
              <GlassPill style={[styles.timerPill, styles.liveTimer]}>
                <View style={styles.recordLight} />
                <RecordingTimer
                  key={textSizeKey}
                  style={styles.timerText}
                  segments={segments}
                  coaching={tutorEnabled ? format : undefined}
                  onWarning={setLiveWarning}
                  startedAt={recordStartedAt}
                  stoppedAt={recordStoppedAt}
                />
                {shutterTouch === 'held' && (
                  <Text style={styles.hintText} maxFontSizeMultiplier={1.3}>
                    Release to stop
                  </Text>
                )}
              </GlassPill>
            )}
          </View>
          {callActive && !stillPreview && (
            <View style={styles.notices} pointerEvents="none">
              <GlassPill style={styles.timerPill}>
                <Text style={styles.hintText} maxFontSizeMultiplier={1.3}>
                  On call · Microphone off
                </Text>
              </GlassPill>
            </View>
          )}
          {chip && (
            <View style={styles.notices} pointerEvents="none">
              <GlassPill style={styles.timerPill}>
                <Text
                  style={styles.hintText}
                  testID="recorder.insertChip"
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}>
                  {chip}
                </Text>
              </GlassPill>
            </View>
          )}
          {/* Embedded: what the recording is for, then anything the person should know first. */}
          {embedded && (
            <View style={styles.notices} pointerEvents="box-none">
              <ContextBanner context={hostContext} />
              {micQuestion ? (
                <RecorderNotice
                  title={MIC_COPY.title}
                  message={MIC_COPY.body}
                  testID="recorder.micOffer"
                  actions={[
                    { label: MIC_COPY.withoutSound, onPress: () => setWithoutSound(true) },
                    { label: MIC_COPY.settings, onPress: permissions.openSettings },
                  ]}
                />
              ) : micOffer?.kind === 'settings-only' && !isRecording ? (
                <RecorderNotice
                  message={MIC_COPY.restricted}
                  testID="recorder.micOffer"
                  actions={[{ label: MIC_COPY.settings, onPress: permissions.openSettings }]}
                />
              ) : null}
              {!isRecording && modelState.kind === 'asking' && (
                <RecorderNotice
                  message={askText(modelState.model)}
                  testID="recorder.captionsModel"
                  actions={[
                    { label: 'Download', onPress: () => void captionsModelPolicy.accept() },
                    { label: 'Not now', onPress: captionsModelPolicy.decline },
                  ]}
                />
              )}
              {!isRecording && modelState.kind === 'blocked' && (
                <RecorderNotice
                  message={modelState.message}
                  testID="recorder.captionsModel"
                  actions={[
                    { label: 'Try again', onPress: () => void captionsModelPolicy.retry() },
                  ]}
                />
              )}
            </View>
          )}
        </View>

        <View
          style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, Spacing.two) }]}
          pointerEvents="box-none">
          {ScreenStopPill && (screenHere || screenStartingHere) && (
            <ScreenStopPill
              began={screen.began}
              starting={screenStartingHere}
              stopping={screen.phase === 'stopping'}
              onStop={() => void screenCapture?.stop()}
            />
          )}
          {lesson && <TutorLesson lesson={lesson} onClose={() => setLesson(null)} />}
          {warning && (
            <RecordingWarning
              warning={warning}
              recording={isRecording}
              queued={lessonQueued}
              onPress={() => setLessonQueued((queued) => !queued)}
            />
          )}
          {showLesson && (
            <Pressable
              accessibilityRole="button"
              accessibilityHint="Play a short lesson"
              onPress={() =>
                setLesson(recordingHook ? 'hook' : segments.length ? 'beat' : 'capture')
              }
              style={styles.lesson}>
              <GlassPill style={styles.timerPill} tintColor="rgba(15,15,15,0.8)">
                <Text style={styles.hintText} maxFontSizeMultiplier={1.3}>
                  {recordingHook
                    ? 'Record 3–5 seconds. Close to choose your hook.'
                    : format !== 'general'
                      ? TUTOR_FORMATS[format].prompt
                      : segments.length
                        ? 'One idea per beat. Capture now, order later.'
                        : 'Does this need to move? Tap for photo · Hold for video'}
                  {'  ▶'}
                </Text>
              </GlassPill>
            </Pressable>
          )}
          {/* Tools open above the shutter so Stop stays reachable and the strip stays put. */}
          {panel === 'tools' && (
            <View
              pointerEvents={dragging ? 'none' : 'auto'}
              accessibilityElementsHidden={dragging}
              importantForAccessibility={dragging ? 'no-hide-descendants' : 'auto'}
              style={{ transform: [{ scale: dragging ? 0 : 1 }] }}>
              {facing === 'back' && (
                <CameraTools
                  hasTorch={hasFlash}
                  torch={torch}
                  stabilization={stabilization}
                  recording={isRecording}
                  onToggleTorch={toggleTorch}
                  onCycleStabilization={cycleStabilization}
                />
              )}
              {!videoLive && (
                <StillShortcuts
                  onCapture={canCaptureStill ? () => takeStill('save') : undefined}
                  onNarrate={canCaptureStill ? () => takeStill('narrate') : undefined}
                />
              )}
            </View>
          )}
          {stillPreview ? (
            <View style={styles.review}>
              <StillReview
                saving={savingStills}
                onClose={handleClose}
                onRetake={discardStill}
                onNarrate={narratePhoto}
                onDone={() => void savePhoto()}
              />
            </View>
          ) : showMore ? (
            <RecorderMenu
              onRecord={recordEnabled && !savingStills ? startVideo : undefined}
              onEdit={
                canOpenEdit && canOpenProject
                  ? () => open(() => onEdit(draftId, { anchor: getInsertAnchor() }))
                  : undefined
              }
              onTools={() => setPanel('tools')}
              onExport={
                draftId && segments.length && canOpenProject
                  ? () => open(() => onExport(draftId))
                  : undefined
              }
            />
          ) : (
            <View style={styles.buttonRow}>
              <View style={styles.historySlot} pointerEvents="box-none">
                <Animated.View
                  pointerEvents={hideSideButtons ? 'none' : 'box-none'}
                  accessibilityElementsHidden={hideSideButtons}
                  importantForAccessibility={hideSideButtons ? 'no-hide-descendants' : 'auto'}
                  style={[CONTROLS_FADE, { opacity: hideSideButtons ? 0 : 1 }]}>
                  <HistoryButtons
                    canUndo={history.canUndo}
                    canRedo={history.canRedo}
                    disabled={historyDisabled}
                    onUndo={() => canChangePositionNow() && history.undo()}
                    onRedo={() => canChangePositionNow() && history.redo()}
                  />
                </Animated.View>
              </View>
              <RecordButton
                gesture={buttonGesture}
                holdActive={holdActive}
                pressed={pressed}
                recordingShown={recordingShown}
                // The take as the user sees it: over once its stop is asked for (the clip may still be
                // saving), and on as soon as a start is queued behind that save.
                isRecording={videoLive}
                cameraReady={cameraReady}
                dragging={dragging}
                enabled={recordEnabled && !savingStills}
                onPhoto={onPhoto}
                onStop={onStop}
                onStart={startVideo}
                testID="recorder.record"
              />
              {recordTip.shown && shutterIdle && !showLesson && !warning && (
                <View style={styles.recordTip} pointerEvents="none">
                  <GlassPill style={styles.timerPill}>
                    <Text style={styles.hintText} maxFontSizeMultiplier={1.3}>
                      {TIPS.shutter.message}
                    </Text>
                  </GlassPill>
                </View>
              )}
              {savingStills && (
                <View style={styles.recordTip} pointerEvents="none">
                  <ActivityIndicator color="#fff" accessible accessibilityLabel="Capturing photo" />
                </View>
              )}
              <Animated.View
                pointerEvents={hideSideButtons ? 'none' : 'box-none'}
                accessibilityElementsHidden={hideSideButtons}
                importantForAccessibility={hideSideButtons ? 'no-hide-descendants' : 'auto'}
                style={[styles.importWrap, CONTROLS_FADE, { opacity: hideSideButtons ? 0 : 1 }]}>
                <AddMenu
                  onCaptureAndNarrate={canCaptureStill ? () => takeStill('narrate') : undefined}
                  onImport={importMedia}
                  onRecordScreen={recordScreen}
                  onRecordMac={onRecordMac && !historyDisabled ? recordMac : undefined}
                  onFromAnotherPulse={anotherPulse.action?.onPress}
                  // Importing works during a screen take; only a second screen take can't start.
                  screenAvailable={screenCapture != null && !screenLive}
                  disabled={isRecording || savingStills || dragging || history.replaying}
                  // A screen recording converting into a draft shows here too, as a Photos import.
                  busy={isImporting || screen.importing}
                  progress={isImporting ? importProgress : screen.progress}
                  progressText={isImporting ? importProgressText : undefined}
                  progressCount={isImporting ? importProgressCount : undefined}
                />
              </Animated.View>
            </View>
          )}
          {/* Keep both rows as native parents. Otherwise Android can try to reparent
              their children as the scale resets during navigation to Edit. */}
          <View
            collapsable={false}
            style={[styles.strip, videoLive && styles.hidden]}
            pointerEvents={stripLocked ? 'none' : 'box-none'}
            accessibilityElementsHidden={stripLocked}
            importantForAccessibility={stripLocked ? 'no-hide-descendants' : 'auto'}>
            <SegmentBar
              key={bar.key}
              segments={bar.segments}
              ids={segmentIds}
              shownIds={shownIds}
              clipInfo={clipInfo}
              onPreview={
                draftId && shownIds.length && !historyDisabled
                  ? () => open(() => onEdit(draftId, { play: true, clipIds: shownIds }))
                  : undefined
              }
              onDropOrderChange={setDropped}
              revealCursorRequest={wheelEvent?.selectionId}
              // Redo may be committed a render before the restored clip reaches the live query.
              keepEmptySpace={history.keepEmptyOpen || history.canUndo}
              firstClipOverlay={
                clipsTip.mounted && (
                  <TipAnchor id="clips" shown={clipsTip.shown} onDismiss={clipsTip.dismiss} />
                )
              }
              // The bar keeps the insert cursor in its place across a reorder itself.
              onReorder={history.reorder}
              insertAnchor={insertAnchor}
              onInsertAnchorChange={(anchor, expected) => {
                if (!expected || getInsertAnchor() === expected) {
                  setWheelMove(null);
                  setInsertAnchor(anchor);
                }
              }}
              // Held still while a take records: it's where the take goes.
              cursorEnabled={!stripLocked && !isRecording && !savingStills && !history.replaying}
              sortEnabled={!stripLocked && !isRecording && !history.busy && !savingStills}
              // Drag-to-trash deletes at once.
              onDelete={deleteSegment}
              onDragActiveChange={setDragging}
              // A tapped clip opens the editor on it (in the view last used there).
              onSelect={(id) => {
                if (canOpenProject && draftId) {
                  open(() => onEdit(draftId, { clipId: id }));
                }
              }}
            />
          </View>
          <View
            collapsable={false}
            style={[styles.commands, !!stillPreview && styles.hidden]}
            pointerEvents={stillPreview ? 'none' : 'box-none'}
            accessibilityElementsHidden={!!stillPreview}
            importantForAccessibility={stillPreview ? 'no-hide-descendants' : 'auto'}>
            {/* Bound Close's hit slop to its own target on narrow screens. */}
            <View collapsable={false}>
              <CloseButton
                onClose={handleClose}
                overVideo
                label="Close recorder"
                testID="recorder.close"
              />
            </View>
            <MicrophoneButton
              muted={muted}
              callActive={callActive}
              screenTake={screenLive}
              disabled={settingsLocked}
              onToggleMute={() => canChangeSettings() && onToggleMute()}
            />
            <LensSelector
              presets={lensPresets}
              reservedPresetCount={reservedPresetCount}
              selected={activeLens}
              onSelect={(preset) => setZoomTo(preset.zoom)}
              disabled={dragging}
            />
            <FlipCameraButton
              disabled={!canFlip || settingsLocked}
              onFlip={() => canChangeSettings() && flipCamera()}
            />
            <View style={styles.moreSlot}>
              {(!videoLive || hasFlash) && (
                <RecorderRoundButton
                  icon="ellipsis"
                  label={panel ? 'Hide controls' : videoLive ? 'Camera tools' : 'More'}
                  disabled={dragging || savingStills}
                  expanded={!!panel}
                  onPress={() => setPanel(panel ? null : videoLive ? 'tools' : 'more')}
                  testID="recorder.more"
                />
              )}
              {editTip.mounted && (
                <View style={StyleSheet.absoluteFill} pointerEvents="none">
                  <TipAnchor id="edit" shown={editTip.shown} onDismiss={editTip.dismiss} />
                </View>
              )}
            </View>
          </View>
        </View>
      </View>

      {anotherPulse.sheet}
      {/* Over everything: the recorder's tips are callouts, which leave the shutter tappable. */}
      <TipLayer />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#000' },
  // Absolutely positioned at the origin; onFocus translates it to the tapped point.
  reticle: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: RETICLE_SIZE,
    height: RETICLE_SIZE,
    borderRadius: 8,
    borderCurve: 'continuous',
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.9)',
  },
  overlay: { justifyContent: 'space-between' },
  // Under the top bar, inset like it; the banner and notices stack there.
  notices: {
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two,
    gap: Spacing.two,
    alignItems: 'center',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Shape only — GlassPill owns the surface; ties the top bar to the glass close button.
  timerPill: {
    paddingHorizontal: Spacing.two,
    paddingVertical: 4,
    borderRadius: 14,
  },
  timerText: {
    textAlign: 'center',
    flexShrink: 1,
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.5,
  },
  bottom: { alignItems: 'center', gap: RECORD_BAR_GAP },
  review: {
    minHeight: RECORD_BUTTON_SIZE,
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
  },
  strip: { alignSelf: 'stretch' },
  // Keep the shutter under the thumb and preserve scroll position as controls step away.
  hidden: { transform: [{ scale: 0 }] },
  liveTimer: { flexDirection: 'row', gap: Spacing.two, alignItems: 'center' },
  recordLight: { width: 9, height: 9, borderRadius: 5, backgroundColor: Accent },
  hintText: { flexShrink: 1, color: '#fff', fontSize: 12, fontWeight: '600' },
  commands: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    paddingHorizontal: 2,
    gap: 1,
  },
  moreSlot: { width: 44, height: 44 },
  // Full-width row; the record button is centered by the row itself, so its position can't
  // be disturbed by the + control.
  buttonRow: { alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  lesson: { minHeight: 44, justifyContent: 'center', paddingHorizontal: Spacing.three },
  recordTip: { position: 'absolute', bottom: '100%', marginBottom: Spacing.two },
  importWrap: {
    position: 'absolute',
    left: '50%',
    right: 0,
    marginLeft: RECORD_BUTTON_SIZE / 2,
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
  },
  // Centre the history pair in the gap opposite Add, independent of the shutter.
  historySlot: {
    position: 'absolute',
    left: 0,
    right: '50%',
    marginRight: RECORD_BUTTON_SIZE / 2 + Spacing.two,
    top: 0,
    bottom: 0,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
});
