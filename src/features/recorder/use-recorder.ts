import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { randomUUID } from 'expo-crypto';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { probe } from '@mieweb/pulse-editor';
import {
  type CameraPhotoOutput,
  type CameraRef,
  CommonResolutions,
  type Recorder,
  VisionCamera,
} from 'react-native-vision-camera';

import { type ClipAnchor, END, sameAnchor } from '@/core/clip-anchor';
import {
  type CameraFacing,
  defaultStabilizationMode,
  type StabilizationMode,
} from '@/core/types/recorder-prefs';
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { clearUndoAdditionBatch, markUndoAdditionBatch } from '@/core/undo-additions';
import {
  addSegment,
  addSegmentCover,
  createDraft,
  deleteDraft,
  expectSegmentCover,
  segmentsForDraft,
} from '@/db/drafts';
import { findLinkedProject } from '@/db/editor-link';
import {
  CAMERA_FACING_KEY,
  CAMERA_MUTED_KEY,
  CAMERA_STABILIZATION_KEY,
  getRecorderPrefs,
  setSetting,
} from '@/db/settings';
import {
  deleteTimelineClip,
  editorUndoSession,
  hasRetainedUndo,
} from '@/features/editor/persistent-editor-history';
import { useToast } from '@/features/toast/toast-provider';
import { dropClipJobs } from '@/features/transcription/clip-queue';
import { absolutize, deleteQuietly, persistRecording } from '@/utils/file-store';
import { userMessage } from '@/utils/user-message';
import { coverFailed, getDurationMs } from '@/utils/video';

import CallDetector from '../../../modules/expo-call-detector/src/CallDetectorModule';
import type { RecorderNewDraft, ScreenCapturePort } from './contract';
import { draftOnDemand } from './draft-on-demand';
import { cursorAfterRemoval, cursorBeforeDelete } from './insert-point';
import { learnRecorderFormat } from './recorder-format';
import { useScreenTake } from './screen-take';
import { addMediaClips } from './add-media-clips';
import { useImportMedia } from './use-import-media';
import { useCallState } from './use-call-state';

// 'cinematic' is an iOS-only AVCaptureVideoStabilizationMode — CameraX has no equivalent, so
// Android only cycles through the modes it can actually honor. The union type keeps 'cinematic'
// on both platforms so persisted iOS prefs and shared UI maps still typecheck.
export const STABILIZATION_MODES: readonly StabilizationMode[] =
  Platform.OS === 'ios' ? ['off', 'standard', 'cinematic', 'auto'] : ['off', 'standard', 'auto'];
// Defined in core (the settings table stores them); re-exported for the recorder's own modules.
export type { CameraFacing, StabilizationMode } from '@/core/types/recorder-prefs';

/** Stopping the native recorder before it has actually started hangs the capture —
 * earlier stop requests are deferred to this boundary. */
const MIN_RECORD_MS = 350;

/** How long a stopped take may wait for the native recorder to report back. Past this the
 * capture is treated as stalled: whatever reached the file is kept, and the recorder resets
 * instead of waiting forever with every later take queued behind it. */
const STOP_STALL_MS = 5000;

type Exposure = { uri: string | null; anchor: ClipAnchor };
export type SavedPhoto = { draftId: string; clipId: string };
export type NarratedPhoto = {
  image: string;
  saving: Promise<SavedPhoto | null>;
  retry: () => Promise<SavedPhoto | null>;
};
type StartPhotoVoice = (photo: NarratedPhoto) => void;

async function captureStillUri(camera: CameraRef, photoOutput: CameraPhotoOutput | null) {
  if (photoOutput) {
    const photo = await photoOutput.capturePhotoToFile({}, {});
    return `file://${photo.filePath}`;
  }
  const image = await camera.takeSnapshot();
  try {
    return `file://${await image.saveToTemporaryFileAsync('jpg', 90)}`;
  } finally {
    image.dispose();
  }
}

/**
 * `newDraft`: what a draft this recorder creates starts with — a link's `name` as its name (if
 * it has one) and the link's place as its context; embedded, the host place and `createdVia`.
 * Read once, like `initialDraftId`. `screenCapture`: the Pulse app's screen recording, if any (a
 * take owns the mic; its draft isn't dropped as empty). `insertAnchor`: where the recorder's
 * clips go in the draft at first (default the end; see `insertAnchor` below).
 */
export function useRecorder(
  initialDraftId?: string,
  newDraft?: RecorderNewDraft,
  screenCapture?: ScreenCapturePort,
  {
    insertAnchor: initialAnchor = END,
    reserveForCapture = false,
    hasPendingTransfer,
  }: {
    insertAnchor?: ClipAnchor;
    reserveForCapture?: boolean;
    hasPendingTransfer?: (draftId: string) => boolean;
  } = {},
) {
  const cameraRef = useRef<CameraRef>(null);
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const [isRecording, setIsRecording] = useState(false);
  // Wall-clock start of the active recording, for the live running timer in the UI. Mirrors
  // recordCallAtRef (which stays a ref for the MIN_RECORD_MS stop-guard); null when idle.
  const [recordStartedAt, setRecordStartedAt] = useState<number | null>(null);
  // When the stop was asked for, while the clip finalizes and saves (`isRecording` stays true
  // until it's in the draft): the button and the timer show the take as over from here, so a stop
  // answers at once even where saving takes a while (CameraX finalizing the file, the row).
  const [recordStoppedAt, setRecordStoppedAt] = useState<number | null>(null);
  // A start asked for while the last clip was still saving; it runs as soon as that one is in.
  const [startQueued, setStartQueued] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [facing, setFacing] = useState<CameraFacing>('back');
  const [torch, setTorch] = useState(false);
  const [stabilization, setStabilization] = useState<StabilizationMode>(() =>
    defaultStabilizationMode(Platform.OS),
  );
  const lastStabilization = useRef(stabilization);
  const [muted, setMuted] = useState(false);
  // False until persisted prefs (facing/stabilization/mute) are loaded — the screen holds the
  // camera render until then so the first frame uses the saved facing (no back→front flash).
  const [prefsReady, setPrefsReady] = useState(false);

  // callActive: a phone / VoIP call holds the mic — telephony outranks us for the microphone, so
  // capturing with it live throws the AVFoundation -11800 / '!pri' error that froze the session, so
  // we drop the mic for the call's duration (see enableAudio). appActive: false while backgrounded —
  // the camera session is stopped then (see cameraActive in recorder.tsx) so iOS can't auto-resume
  // the mic into a call that began in the background.
  const { callActive, appActive, reportMicPriorityError } = useCallState();

  // The mic config the session SHOULD have: dropped while a call holds the mic (`callActive`)
  // or the user muted, so that clip has no audio track. Deliberately NOT gated on cameraReady:
  // call state is read synchronously at first render (useCallState's initializer), so the mic
  // can attach from the session's FIRST configure. Gating on cameraReady made every cold open
  // come up video-only and then rebuild the output audio-ful at `onStarted` — a second full
  // session reconfigure ~25ms after the first preview frame, i.e. a visible flash on every
  // open (and two extra rebuilds on every camera flip). The '!pri' -11800 recovery path
  // (reportMicPriorityError) remains the backstop for a cold open into an in-progress call,
  // which the interruption latch cannot see (nothing of ours was active to be interrupted).
  // A screen take owns the mic (module state, so in every recorder): the camera's is off while it
  // runs, without touching the saved mute.
  const screenLive = useScreenTake(screenCapture).phase !== 'idle';
  const micWanted = !muted && !callActive && !screenLive;
  // Freeze the mic config for the duration of a recording: an enableAudio change rebuilds the video
  // output, which tears down the in-flight recorder before it can finalize — dropping the clip. We
  // hold the value captured while idle and only let it change once recording stops, so a call
  // mid-recording finalizes the current clip first, then drops the mic for the next one.
  const frozenMicRef = useRef(false);
  if (!isRecording) frozenMicRef.current = micWanted;
  const micEnabled = isRecording ? frozenMicRef.current : micWanted;

  // VisionCamera records to a file via a per-recording `Recorder` created from this output. The
  // output is also handed to `<Camera outputs={[videoOutput]}>` in recorder.tsx. Pinned to 1080p;
  // the codec is forced to H.264 below (see the setOutputSettings effect) so every clip is
  // format-uniform, exports on the merge engine's zero-re-encode fast path, AND plays in every
  // browser — VisionCamera's device default is HEVC on modern iPhones, which Firefox never
  // decodes and Chrome usually can't without hardware support.
  // fileType 'mov' on iOS: a `.mp4`-named output arms Apple's movieFragmentInterval bug — clips
  // >10s consolidate with an audio sample entry AVFoundation refuses to read back, playing back
  // SILENT in preview/merge/transcription. Full RCA in #157. Android ignores fileType (CameraX
  // always writes a real MP4). Segments are persisted as `{segmentId}.mp4` either way.
  // targetBitRate ~5 Mbps: the mobile-feed sweet spot for 1080p. CAVEAT (measured on-device,
  // see PR #142): VisionCamera applies this inside the session-configuration batch, where it
  // can silently fail to land — real 1080p clips have probed at ~8 Mbps (the encoder default
  // scaled to the pixel count). The pin stays as intent, but nothing downstream may ASSUME it:
  // the contract gate (#142), the merge pin and the pulsevault web-ready backstop own the guarantee.
  // `outputGeneration` replaces the output after a take the native recorder failed (Android, see
  // startRecording): a failed take can leave CameraX's Recorder in an audio error state from which
  // its next start throws an AssertionError on CameraX's own thread and crashes the app (#314).
  // Only a new Recorder starts clean, so the next take gets a new output.
  const [outputGeneration, setOutputGeneration] = useState(0);
  // The generation the last failed take asked for, ahead of the render that builds its output.
  const wantedGenerationRef = useRef(0);
  const videoOutput = useMemo(
    () =>
      VisionCamera.createVideoOutput({
        targetResolution: CommonResolutions.FHD_16_9,
        targetBitRate: 5_000_000,
        enableAudio: micEnabled,
        fileType: Platform.OS === 'ios' ? 'mov' : 'mp4',
      }),
    // outputGeneration is the reason to build a new output; the options don't read it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [micEnabled, outputGeneration],
  );

  // CameraX does not guarantee that Preview + Video + Photo can be bound together.
  // Its preview supports snapshots. iOS uses a photo output as the preview cannot snapshot.
  const photoOutput = useMemo(
    () =>
      Platform.OS === 'ios'
        ? VisionCamera.createPhotoOutput({
            targetResolution: CommonResolutions.FHD_16_9,
            containerFormat: 'jpeg',
            quality: 0.9,
            qualityPrioritization: 'speed',
          })
        : null,
    [],
  );

  // Force H.264 (iOS only — Android's CameraX camcorder profiles are already AVC, and its
  // setOutputSettings is a native no-op). Natively the codec is applied PER-CONNECTION
  // (output.setOutputSettings(settings, for: connection)), and a connection is torn down and
  // re-formed whenever the session reconfigures — an enableAudio output rebuild, or a camera
  // flip swapping the device input. So the pin is re-applied once per *connection epoch*:
  // `onConfigured` (VisionCamera's "connections are formed" hook, wired in recorder.tsx) bumps
  // the epoch AFTER the new connection exists, which is the only ordering that can't lose the
  // pin to a reconfigure that lands later. Gated on cameraReady && !isRecording because
  // mutating the settings of a session that is actively capturing is what crashed the recorder
  // historically. setOutputSettings preserves whatever compression settings are present
  // (it only swaps the codec key). Failure is non-fatal — worst case that clip records HEVC,
  // exactly today's behavior, and the merge engine still handles it.
  // The ref is committed only when the native call RESOLVES: setOutputSettings runs on the
  // output's own queue and throws while a rebuilt output is not yet connected — the session
  // reconfigure that attaches it runs on a different queue, so the first attempt can race it
  // and reject. Committing eagerly would let that rejection permanently pin the epoch to HEVC;
  // instead a short bounded retry rides out the reconfigure window, and the effect cleanup
  // cancels retries if a recording starts or another reconfigure supersedes this epoch.
  // A pin that is still in flight when recording starts cannot corrupt the capture:
  // setOutputSettings and createRecorder both run on the output's own serial queue
  // (Promise.parallel(queue) in HybridCameraVideoOutput), so the mutation and the recorder
  // creation are serialized natively — the codec lands either before or after the recorder
  // exists, never mid-setup. Worst case remains a fail-open HEVC clip, never a crash.
  // NOTE: raw per-clip files are still written moov-at-end — AVCaptureMovieFileOutput (what
  // createRecorder actually wraps) has no faststart API, so faststart for uploads is owned by
  // the merge/export layer (fork's +faststart), the upload gate (#142), and the server backstop.
  const [connectionEpoch, setConnectionEpoch] = useState(0);
  const h264PinnedRef = useRef<{ output: typeof videoOutput; epoch: number } | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'ios' || !cameraReady || isRecording) return;
    const output = videoOutput;
    const pinned = h264PinnedRef.current;
    if (pinned && pinned.output === output && pinned.epoch === connectionEpoch) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const attempt = (retriesLeft: number) => {
      output.setOutputSettings({ codec: 'h264' }).then(
        () => {
          if (!cancelled) h264PinnedRef.current = { output, epoch: connectionEpoch };
        },
        (e: unknown) => {
          if (cancelled) return;
          if (retriesLeft > 0) {
            timer = setTimeout(() => {
              if (!cancelled) attempt(retriesLeft - 1);
            }, 250);
          } else {
            console.warn('Failed to force H.264 on the video output; clip may record as HEVC', e);
          }
        },
      );
    };
    attempt(4);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [videoOutput, cameraReady, isRecording, connectionEpoch]);

  const { data: segments } = useLiveQuery(segmentsForDraft(draftId ?? ''), [draftId]);
  const { showToast } = useToast();

  // Start/stop decisions run from memoized gesture callbacks where `isRecording` state can
  // lag a render behind — they go through refs that flip synchronously instead.
  const isRecordingRef = useRef(false);
  const recordCallAtRef = useRef(0);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The live VisionCamera recorder (one per recording), and whether a stop was requested
  // before it finished being created — together they make a stop land even if it races the
  // async createRecorder/startRecording handshake.
  const recorderRef = useRef<Recorder | null>(null);
  const stopRequestedRef = useRef(false);
  // Ends the in-flight take from outside its callbacks when a stop gets no answer.
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleStalledRef = useRef<(() => void) | null>(null);
  // Set only when a hold STARTED the recording — releasing a hold begun on top of a
  // tap-started recording must not stop it (that hold is just drag-zooming).
  const holdInitiatedRef = useRef(false);
  // The queued start (see `startQueued`), and whether a hold asked for it (its release takes it back).
  const queuedStartRef = useRef<'tap' | 'hold' | null>(null);
  // The promise for the in-flight startRecording() run (it resolves once the clip is persisted).
  // Awaited by finalizeRecording so leaving the screen can save the segment before the camera
  // tears down.
  const recordingPromiseRef = useRef<Promise<void> | null>(null);
  // Guards the background-finalize listener against re-entry: iOS fires 'inactive' THEN 'background'
  // on a single backgrounding, and the persist tail keeps isRecordingRef true across both — without
  // this we'd finalize and open a background task twice for one clip.
  const backgroundFinalizingRef = useRef(false);
  const unmountedRef = useRef(false);
  const media = useImportMedia('recorder');
  // Own the picker and conversion through completion so unmount cleanup waits for any clip write.
  const importRunningRef = useRef(false);
  const stillWrites = useRef<Promise<void> | null>(null);
  const [savingStills, setSavingStills] = useState(false);
  // A shutter tap owns just a temporary photo until the person accepts it. Keep the
  // insertion point from exposure, even if an external beat arrives during review.
  const pendingStill = useRef<Exposure | null>(null);
  // Stop gives the shutter back before the previous picture has necessarily converted.
  // Keep one new exposure behind it, including when the first needs a retry.
  const nextStill = useRef<Exposure | null>(null);
  const [nextPreview, setNextPreview] = useState<string | null>(null);
  const [stillPreview, setStillPreview] = useState<string | null>(null);
  // A host can request an exit while the quick shortcut is still exposing the image.
  // In that case keep the photo without starting the microphone.
  const exitGeneration = useRef(0);

  // Drop an empty draft on leave so it doesn't litter Home: either one we created this
  // session and never kept a clip in, or a resumed draft whose every clip was deleted.
  // A resumed draft we never saw load (segments still []) is left alone — deleting it
  // would nuke a draft that simply hadn't loaded yet.
  const sessionDraftId = useRef<string | null>(null);
  const draftIdRef = useRef<string | null>(initialDraftId ?? null);
  const segmentCount = useRef(0);
  const everHadSegments = useRef(false);
  // Shell ports are stable for the recorder's lifetime. Query live transfers at unmount.
  const screenCaptureRef = useRef(screenCapture);
  const hasPendingTransferRef = useRef(hasPendingTransfer);
  useEffect(() => {
    draftIdRef.current = draftId;
  }, [draftId]);
  useEffect(() => {
    segmentCount.current = segments.length;
    if (segments.length > 0) everHadSegments.current = true;
  }, [segments]);
  /** The draft, if it's empty and ours to drop (see above). After unmount `draftIdRef` can lag a
   * draft an import created, so that one is read from `sessionDraftId`. */
  const dropEmptyDraft = () => {
    if (importRunningRef.current || stillWrites.current) return;
    const id = draftIdRef.current ?? sessionDraftId.current;
    const safeToDelete = sessionDraftId.current != null || everHadSegments.current;
    // An incoming screen take or Mac transfer can still supply the first clip.
    if (
      id &&
      segmentCount.current === 0 &&
      safeToDelete &&
      !screenCaptureRef.current?.holds(id) &&
      !hasPendingTransferRef.current?.(id)
    ) {
      // The count can lag a clip that just landed (a screen recording's import): the db decides.
      void (async () => {
        // An editor can have taken its last clip out for Redo. Let that checkpoint finish before
        // deciding whether the draft is disposable; the saved rows needed by Redo count too.
        await waitForUndoHistory();
        if ((await segmentsForDraft(id)).length > 0) return;
        // A shared timeline can receive its next beat even when this device sees none.
        if (hasRetainedUndo(id) || findLinkedProject(id)) return;
        dropClipJobs({ draftId: id });
        await deleteDraft(id);
      })();
    }
  };
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      // Backstop for a recording still live at unmount — the gesture's onFinalize is the
      // primary stop path. Stopping the recorder finalizes the file (the clip is then dropped
      // by startRecording's cleanup since we've unmounted), avoiding a dangling capture.
      if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
      if (isRecordingRef.current) void recorderRef.current?.stopRecording().catch(() => {});
      clearUnfinishedPhotos();
      // An active import checks for an empty draft after its last clip write settles.
      if (!importRunningRef.current) dropEmptyDraft();
    };
  }, []);

  // The insert cursor (#308): where takes, imports and screen recordings go in the draft. Read
  // through the ref as late as possible (`insertSegments` calls the getter just before it writes);
  // the state is for rendering. A `ClipAnchor` stays put as clips land at it, so a run of takes
  // stays in order, and survives a retake (the take before it deleted). When its own clip goes
  // (deleted here or in the editor), it stays in the same place, before the next clip.
  const [insertAnchor, setAnchorState] = useState<ClipAnchor>(initialAnchor);
  const anchorRef = useRef(insertAnchor);
  const setInsertAnchor = (next: ClipAnchor) => {
    if (sameAnchor(next, anchorRef.current)) return;
    anchorRef.current = next;
    setAnchorState(next);
  };
  // The clips as last seen, to tell which went.
  const shownIds = useRef<string[]>([]);
  useEffect(() => {
    const ids = segments.map((s) => s.id);
    setInsertAnchor(cursorAfterRemoval(anchorRef.current, shownIds.current, ids));
    shownIds.current = ids;
  }, [segments]);

  // Hydrate persisted camera prefs once on mount, then mark ready so the camera can render.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const prefs = await getRecorderPrefs();
      if (cancelled) return;
      setFacing(prefs.facing);
      lastStabilization.current = prefs.stabilization;
      setStabilization(prefs.stabilization);
      setMuted(prefs.muted);
      setPrefsReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Wait for hydration before saving camera preferences.
  useEffect(() => {
    if (prefsReady) void setSetting(CAMERA_FACING_KEY, facing);
  }, [facing, prefsReady]);
  useEffect(() => {
    // Reserve the new key for choices made with the globe.
    if (!prefsReady || stabilization === lastStabilization.current) return;
    lastStabilization.current = stabilization;
    void setSetting(CAMERA_STABILIZATION_KEY, stabilization);
  }, [stabilization, prefsReady]);
  useEffect(() => {
    if (prefsReady) void setSetting(CAMERA_MUTED_KEY, String(muted));
  }, [muted, prefsReady]);

  // Stop the in-flight recording whenever the call state CHANGES — starting (the mic must drop) or
  // ending (the clip was recording silent and the mic is back). No clip then spans an audio-state
  // change: it's finalized and saved at the boundary, and the user starts the next one manually
  // (with the mic in its new state). We deliberately do NOT auto-resume.
  useEffect(() => {
    queueStart(null);
    if (isRecordingRef.current) stopRecording();
  }, [callActive]);

  // Leaving the app mid-recording must save the clip. We finalize on the FIRST sign of leaving —
  // AppState 'inactive', which precedes 'background' — while the capture session is still alive and
  // JS is still running. Finalizing only at 'background' loses the clip: iOS has by then interrupted
  // the session, so the recorder can't flush cleanly. A background task covers the persist tail in
  // case we cross into the background. Trade-off: anything that deactivates the app (backgrounding,
  // Control Center, app switcher) stops and saves the current clip; we never auto-resume.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (
        state === 'active' ||
        (!isRecordingRef.current && !stillWrites.current) ||
        backgroundFinalizingRef.current
      )
        return;
      backgroundFinalizingRef.current = true;
      let taskId = -1;
      void (async () => {
        taskId = CallDetector.beginBackgroundTask();
        try {
          await finalizeRecording();
        } finally {
          CallDetector.endBackgroundTask(taskId);
          backgroundFinalizingRef.current = false;
        }
      })();
    });
    return () => sub.remove();
    // finalizeRecording reads only refs; the listener is set up once and reads current state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reuses the current draft, or lazily creates one on the first clip/import of the session. Read
  // from refs, not the `draftId` state: a batch import holds the function from the
  // render it started in, and a take (or another import) may make the draft meanwhile; a call while
  // one is creating it waits for that one. Either way the session gets one draft.
  const [ensureDraft] = useState(() =>
    draftOnDemand(
      () => draftIdRef.current,
      async () => {
        const id = await createDraft(newDraft);
        sessionDraftId.current = id;
        draftIdRef.current = id;
        setDraftId(id);
        return id;
      },
    ),
  );

  // A new blank project can receive its first beat from outside the app. Use this session's
  // existing draft creator so its recorder and a concurrently starting take share one project.
  useEffect(() => {
    if (!reserveForCapture || draftIdRef.current) return;
    void ensureDraft().then(
      () => {
        // A close may have run before the newly reserved ID was known.
        if (unmountedRef.current && !importRunningRef.current) {
          dropEmptyDraft();
        }
      },
      (error: unknown) => {
        if (!unmountedRef.current) {
          showToast({
            kind: 'error',
            title: 'Couldn’t prepare this project',
            message: userMessage(
              error,
              'Try recording a beat in Pulse.',
              'prepare capture project',
            ),
          });
        }
      },
    );
  }, [ensureDraft, reserveForCapture, showToast]);

  // A clip an import just wrote, reflected synchronously in the unmount-cleanup refs (see the
  // effect above) so a racing close/unmount can't see an "empty" draft and delete it.
  function noteSegmentAdded() {
    everHadSegments.current = true;
    segmentCount.current = Math.max(segmentCount.current, 1);
  }

  async function startRecording() {
    if (
      !cameraRef.current ||
      isRecordingRef.current ||
      stillWrites.current ||
      pendingStill.current ||
      !cameraReady
    )
      return;
    // A control from a render before a failed take's new output (#314), such as a tap that waited
    // for audio focus while that take saved: queue the start, so it runs in a render that has it.
    if (outputGeneration !== wantedGenerationRef.current) {
      const kind = holdInitiatedRef.current ? 'hold' : 'tap';
      holdInitiatedRef.current = false;
      queueStart(kind);
      return;
    }
    // A deferred stop aimed at the previous recording must not hit this one.
    if (stopTimerRef.current) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    isRecordingRef.current = true;
    stopRequestedRef.current = false;
    recordCallAtRef.current = Date.now();
    setRecordStartedAt(Date.now());
    setRecordStoppedAt(null);
    setIsRecording(true);
    // Only the new file successfully moved out of the camera cache belongs to this save.
    // Once its row commits, the draft owns it and this cleanup must leave it alone.
    let uncommittedFile: string | null = null;
    // The native recorder reported an error, failed to start or stopped answering (#314).
    let recorderFailed = false;
    try {
      // Codec: VisionCamera defaults to the most efficient codec available (HEVC/h265 on modern
      // iPhones), which is what keeps every clip format-uniform for the merge engine's fast
      // path. We deliberately do NOT call setOutputSettings to force the codec here — mutating
      // the running session's encoder settings right before createRecorder crashed the native
      // recorder. (Even if a device fell back to H.264, the merge's selective path handles it.)

      // VisionCamera records via a single-use Recorder. startRecording resolves when capture
      // has *started*; the file path arrives later through onRecordingFinished (fired by our
      // stopRecording call), so we await that callback. A stop that raced createRecorder is
      // honored as soon as the recorder exists.
      const recorder = await videoOutput.createRecorder({});
      recorderRef.current = recorder;
      // The temp file the recorder writes to, captured up front for the salvage path below.
      const recordingPath = recorder.filePath;
      const filePath = await new Promise<string>((resolve, reject) => {
        // An audio-session interruption mid-write (alarm / timer / a call seizing the mic)
        // ends the recording with an error — but AVFoundation finalizes the movie on disk
        // first, so the file is usually complete up to the cut. VisionCamera surfaces every
        // such stop as an error; probe the file and treat a playable clip as a successful
        // stop instead of dropping it. A dead file, or one whose video track is missing or
        // empty (the container can have a duration from its audio alone), still rejects.
        const salvage = (err: unknown) => {
          recorderFailed = true;
          const recordingUri = recordingPath.startsWith('file://')
            ? recordingPath
            : `file://${recordingPath}`;
          void probe(recordingUri).then(
            (info) => ((info.video?.durationMs ?? 0) > 0 ? resolve(recordingPath) : reject(err)),
            () => reject(err),
          );
        };
        // A stop the native recorder never answers (it never started, or never finished).
        // Not cancelled: a cancelled recorder deletes its file if the finish arrives late.
        // Given up on: a native start that lands later must stop at once, whatever this
        // recorder's shared stop state says by then (`finally` resets it for the next take).
        let abandoned = false;
        settleStalledRef.current = () => {
          abandoned = true;
          void recorder.stopRecording().catch(() => {});
          salvage(new Error('The camera stopped responding. Try recording again.'));
        };
        recorder
          .startRecording(
            (path) => resolve(path),
            (err) => salvage(err),
          )
          .then(() => {
            // Capture has actually started — honor a stop requested while we were preparing
            // (the gesture's direct stopRecording would have no-op'd against a not-yet-started
            // recorder). onRecordingFinished then resolves the path above.
            if (stopRequestedRef.current || abandoned) {
              void recorder.stopRecording().catch(() => {});
            }
          })
          .catch((e: unknown) => {
            recorderFailed = true;
            reject(e);
          });
      });
      // The recorder answered (or was given up on): the stall check is done.
      if (stallTimerRef.current) clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
      settleStalledRef.current = null;
      // VisionCamera returns a bare filesystem path; file-store's File API wants a file:// URL.
      const uri = filePath.startsWith('file://') ? filePath : `file://${filePath}`;

      const id = await ensureDraft();
      const segmentId = `${id}-${Date.now()}`;
      const originalFilename = await persistRecording(uri, id, segmentId);
      uncommittedFile = originalFilename;
      const durationMs = await getDurationMs(absolutize(originalFilename));
      // The row first, the cover after: the clip shows as soon as it's saved. On Android the
      // cover is the longest step after a stop (150–400 ms: Media3 prepares a player for each new
      // file). Imports stay cover-first (addExternalClip): they can be cancelled while it renders.
      expectSegmentCover(originalFilename);
      await addSegment(
        id,
        { id: segmentId, originalFilename, durationMs, thumbnail: null },
        () => anchorRef.current,
      );
      uncommittedFile = null;
      everHadSegments.current = true;
      segmentCount.current = Math.max(segmentCount.current, 1);
      void addSegmentCover(id, segmentId, originalFilename);
      // Imports are conformed to exactly what the recorder writes on this device (so mixed
      // drafts merge without re-encoding) — keep that signature current.
      void learnRecorderFormat(absolutize(originalFilename));
    } catch (e) {
      if (uncommittedFile) {
        const uri = absolutize(uncommittedFile);
        coverFailed(uri);
        deleteQuietly(uri);
      }
      showToast({
        kind: 'error',
        title: 'Couldn’t save the recording',
        message: userMessage(e, 'Try recording again.', 'save recording'),
      });
    } finally {
      if (stallTimerRef.current) clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
      settleStalledRef.current = null;
      recorderRef.current = null;
      // CameraX can't be trusted to start again after a failed take (#314): build a new output.
      if (recorderFailed && Platform.OS === 'android') {
        setOutputGeneration(++wantedGenerationRef.current);
      }
      stopRequestedRef.current = false;
      isRecordingRef.current = false;
      holdInitiatedRef.current = false;
      setIsRecording(false);
      setRecordStartedAt(null);
      setRecordStoppedAt(null);
    }
  }

  function queueStart(kind: 'tap' | 'hold' | null) {
    queuedStartRef.current = kind;
    setStartQueued(kind != null);
  }

  // The queued start, once the clip before it is saved. From an effect rather than that clip's
  // `finally`, so it runs with this render's camera output (the mic setting may have changed
  // while the last clip held it).
  useEffect(() => {
    const kind = queuedStartRef.current;
    if (isRecording || !kind) return;
    queueStart(null);
    if (kind === 'hold') holdInitiatedRef.current = true;
    recordingPromiseRef.current = startRecording();
    // startRecording is recreated each render; this effect only needs to run when a save ends or
    // a start is queued.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRecording, startQueued]);

  function trackStill<T>(saving: Promise<T>) {
    const tail = saving.then(() => {
      if (stillWrites.current !== tail) return;
      stillWrites.current = null;
      if (unmountedRef.current) {
        clearUnfinishedPhotos();
        dropEmptyDraft();
      } else setSavingStills(false);
    });
    stillWrites.current = tail;
    setSavingStills(true);
    return saving;
  }

  function stillFailed(error: unknown) {
    showToast({
      kind: 'error',
      title: 'Couldn’t save the still',
      message: userMessage(error, 'Try capturing the image again.', 'capture still'),
    });
    return null;
  }

  async function reviewStill(narrate?: StartPhotoVoice, afterPhoto?: string) {
    const camera = cameraRef.current;
    if (
      !camera ||
      !cameraReady ||
      recordingShownNow() ||
      isRecordingRef.current ||
      importRunningRef.current ||
      nextStill.current ||
      (pendingStill.current ? pendingStill.current.uri !== afterPhoto : stillWrites.current)
    )
      return;
    // Reserve the shutter synchronously so a second callback cannot expose another frame.
    const shot = { uri: null as string | null, anchor: anchorRef.current };
    if (pendingStill.current) nextStill.current = shot;
    else pendingStill.current = shot;
    const generation = exitGeneration.current;
    const previous = stillWrites.current;
    const exposure = captureStillUri(camera, photoOutput)
      .then(async (uri) => {
        shot.uri = uri;
        if (!unmountedRef.current) {
          if (nextStill.current === shot) setNextPreview(uri);
          else setStillPreview(uri);
        }
        if (!narrate) return;
        return commitStill(
          uri,
          shot.anchor,
          generation === exitGeneration.current ? narrate : undefined,
        );
      })
      .catch((error: unknown) => {
        if (nextStill.current === shot) nextStill.current = null;
        else pendingStill.current = null;
        return stillFailed(error);
      });
    return trackStill(Promise.all([previous, exposure]).then(([, result]) => result));
  }

  function clearUnfinishedPhotos() {
    // The last writer calls this again after all pending exposures have returned.
    if (stillWrites.current) return;
    if (pendingStill.current?.uri) deleteQuietly(pendingStill.current.uri);
    if (nextStill.current?.uri) deleteQuietly(nextStill.current.uri);
    pendingStill.current = nextStill.current = null;
  }

  function releaseStill(uri: string) {
    deleteQuietly(uri);
    pendingStill.current = nextStill.current;
    nextStill.current = null;
    if (!unmountedRef.current) {
      setStillPreview(pendingStill.current?.uri ?? null);
      setNextPreview(null);
    }
  }

  function discardStill() {
    if (stillWrites.current || !pendingStill.current?.uri) return;
    releaseStill(pendingStill.current.uri);
  }

  function discardNextStill(uri: string) {
    if (nextStill.current?.uri === uri) {
      deleteQuietly(uri);
      nextStill.current = null;
      setNextPreview(null);
    } else if (pendingStill.current?.uri === uri) discardStill();
  }

  async function saveStill(uri: string, anchor: ClipAnchor) {
    const result = await addMediaClips([{ type: 'image', uri }], ensureDraft, {
      anchor: () => anchor,
      signal: new AbortController().signal,
      onAdded: noteSegmentAdded,
    });
    if (!result.draftId || !result.added.length) {
      throw new Error(result.skipped[0]?.why ?? 'The still could not be added.');
    }
    return { draftId: result.draftId, clipId: result.added[0] };
  }

  function commitStill(uri: string, anchor: ClipAnchor, narrate?: StartPhotoVoice) {
    // Convert while the person speaks. A failed conversion keeps this exact exposure for retry.
    const saving = saveStill(uri, anchor)
      .catch(stillFailed)
      .then((beat) => {
        if (beat) releaseStill(uri);
        return beat;
      });
    if (!unmountedRef.current)
      narrate?.({
        image: uri,
        saving,
        retry: () => (pendingStill.current?.uri === uri ? acceptStill() : Promise.resolve(null)),
      });
    return saving;
  }

  async function acceptStill(narrate?: StartPhotoVoice) {
    const shot = pendingStill.current;
    if (!shot?.uri || stillWrites.current) return null;
    return trackStill(commitStill(shot.uri, shot.anchor, narrate));
  }

  async function captureStill() {
    const camera = cameraRef.current;
    if (
      !camera ||
      !cameraReady ||
      isRecordingRef.current ||
      importRunningRef.current ||
      pendingStill.current
    )
      return null;
    const anchor = anchorRef.current;
    // Expose at the tap. Only the slow image-to-movie conversion and insert wait for earlier
    // taps. Observe native rejection immediately, even when the preceding encode is still busy.
    const saving = Promise.allSettled([stillWrites.current, captureStillUri(camera, photoOutput)])
      .then(async ([, frame]) => {
        if (frame.status === 'rejected') throw frame.reason;
        const uri = frame.value;
        try {
          return await saveStill(uri, anchor);
        } finally {
          deleteQuietly(uri);
        }
      })
      .catch(stillFailed);
    return trackStill(saving);
  }

  async function savePhoto(narrate?: StartPhotoVoice) {
    if (stillPreview) return acceptStill(narrate);
    if (narrate) return (await reviewStill(narrate)) ?? null;
    return captureStill();
  }

  async function importMedia() {
    if (
      isRecordingRef.current ||
      importRunningRef.current ||
      stillWrites.current ||
      pendingStill.current
    )
      return;
    importRunningRef.current = true;
    const key = randomUUID();
    let finishBatch: (() => void) | undefined;
    // The importer asks for the draft only when its first clip is ready. Keep the
    // batch alive across screen changes, including a close during a partial import.
    const target = async () => {
      const id = await ensureDraft();
      const session = editorUndoSession(id);
      const release = session.open();
      finishBatch = () => {
        clearUndoAdditionBatch(id, key);
        session.store.endBatch(key);
        release();
      };
      await session.store.beginBatch(key);
      return id;
    };
    try {
      await media.importMedia(target, () => anchorRef.current, {
        onWriting: (id) => {
          if (draftIdRef.current) markUndoAdditionBatch(draftIdRef.current, id, key);
        },
        onAdded: noteSegmentAdded,
      });
    } finally {
      finishBatch?.();
      importRunningRef.current = false;
      // The recorder closed while this ran: the empty-draft cleanup it left to the batch.
      if (unmountedRef.current) dropEmptyDraft();
    }
  }

  function stopRecording() {
    if (!isRecordingRef.current || stopTimerRef.current) return;
    // Remembered so a stop that lands before the recorder is even created still fires once it
    // exists (see startRecording). recorderRef may be null here if createRecorder is in flight.
    stopRequestedRef.current = true;
    setRecordStoppedAt((at) => at ?? Date.now());
    const elapsed = Date.now() - recordCallAtRef.current;
    stallTimerRef.current ??= setTimeout(
      () => {
        stallTimerRef.current = null;
        settleStalledRef.current?.();
      },
      Math.max(0, MIN_RECORD_MS - elapsed) + STOP_STALL_MS,
    );
    if (elapsed < MIN_RECORD_MS) {
      stopTimerRef.current = setTimeout(() => {
        stopTimerRef.current = null;
        if (isRecordingRef.current) void recorderRef.current?.stopRecording().catch(() => {});
      }, MIN_RECORD_MS - elapsed);
      return;
    }
    // May reject if the recorder hasn't started capturing yet; stopRequestedRef makes the
    // start path honor the stop, so swallow the throw here.
    void recorderRef.current?.stopRecording().catch(() => {});
  }

  /** A take is running and no stop has been asked for. */
  function recordingLive() {
    return isRecordingRef.current && !stopRequestedRef.current;
  }

  /** What the record button should show: a live take, or a start queued behind a saving clip. */
  function recordingShownNow() {
    return recordingLive() || queuedStartRef.current != null;
  }

  // A tap acts on what the button shows. A queued start shows as recording, so a tap takes it
  // back, even once the clip ahead of it is in: until the queued start runs, `isRecordingRef`
  // can already read idle, and starting there would leave the queued take to follow.
  async function toggleRecording(prepareStart?: () => Promise<boolean>) {
    // Only a start waits for audio focus. Two hardware clicks can both arrive while idle.
    // After focus, apply each toggle to the current take so the second click still stops it.
    if (prepareStart && !recordingShownNow() && !(await prepareStart())) return;
    if (queuedStartRef.current) queueStart(null);
    else if (!isRecordingRef.current) recordingPromiseRef.current = startRecording();
    else if (!stopRequestedRef.current) stopRecording();
    // The last clip is still saving: the next one starts once it's in.
    else queueStart('tap');
  }

  function startHoldRecording() {
    // A queued start already shows as recording: this hold only drag-zooms, as over a live take.
    if (queuedStartRef.current) return;
    if (!isRecordingRef.current) {
      holdInitiatedRef.current = true;
      recordingPromiseRef.current = startRecording();
    } else if (stopRequestedRef.current) {
      queueStart('hold');
    }
  }

  // All exits must leave the review mounted if a photo still needs a decision or a failed
  // save left its only copy here. Read the ref after the writes, even on an external exit.
  async function finalizeRecording() {
    queueStart(null);
    if (isRecordingRef.current) stopRecording();
    await Promise.all([recordingPromiseRef.current, stillWrites.current]);
    return pendingStill.current == null;
  }

  function endHoldRecording() {
    // A hold queued behind a saving clip and released before it began is taken back. Checked
    // first: the clip still saving may be a hold's own, and `holdInitiatedRef` stays set until
    // it's in, so that check alone would leave the queued take to start after the release.
    if (queuedStartRef.current === 'hold') queueStart(null);
    else if (holdInitiatedRef.current) stopRecording();
  }

  function flipCamera() {
    // Re-gate zoom/torch until the flipped session has started — ANDROID ONLY. The reset exists
    // for CameraX: torchMode landing on the outgoing camera mid-rebind throws
    // IllegalStateException("No flash unit") when the torch-less front camera is still bound,
    // and CameraX re-fires `onStarted` per device bind so the gate re-arms (verified in #133).
    // On iOS the flip is an input swap inside beginConfiguration/commitConfiguration on a
    // RUNNING session — didStartRunningNotification never fires, so `onStarted` never re-fires
    // and a reset here would stick cameraReady=false forever, permanently disabling the record
    // gestures. (Before the mic un-gating in #150 this was masked: the flip rebuilt the video
    // output via micWanted, which restarted the session and re-armed the gate by accident.)
    // iOS also doesn't need the gate: its zoom/torch props bind ungated (see recorder.tsx).
    // Matched to 'android' explicitly (not "everything but iOS") — the guard exists for
    // CameraX, and any other platform would inherit iOS's stuck-gate failure mode instead.
    if (Platform.OS === 'android') setCameraReady(false);
    setFacing((prev) => {
      const next = prev === 'back' ? 'front' : 'back';
      if (next === 'front') setTorch(false);
      return next;
    });
  }

  // A new take must see the post-drop insertion point even while the deletion is saving.
  async function removeSegment(id: string) {
    const owner = draftIdRef.current;
    if (!owner) return false;
    const previous = anchorRef.current;
    // Keep a distinct identity even for END so a later move back to the end wins.
    const next = { ...cursorBeforeDelete(previous, shownIds.current, id) };
    setInsertAnchor(next);
    try {
      await deleteTimelineClip(owner, id);
      return true;
    } catch (e) {
      if (anchorRef.current === next) setInsertAnchor(previous);
      showToast({
        kind: 'error',
        title: 'Couldn’t delete the clip',
        message: userMessage(e, 'Try again.', 'delete clip'),
      });
      return false;
    }
  }

  function cycleStabilization() {
    setStabilization((prev) => {
      const next = (STABILIZATION_MODES.indexOf(prev) + 1) % STABILIZATION_MODES.length;
      return STABILIZATION_MODES[next];
    });
  }

  return {
    cameraRef,
    videoOutput,
    photoOutput,
    savePhoto,
    reviewStill: () => reviewStill(),
    reviewNextStill: (afterPhoto: string) => reviewStill(undefined, afterPhoto),
    nextPreview,
    discardNextStill,
    stillPreview,
    hasPendingStill: () => pendingStill.current != null,
    discardStill,
    savingStills,
    getDraftId: () => draftIdRef.current,
    draftId,
    segments,
    isRecording,
    recordStartedAt,
    recordStoppedAt,
    startQueued,
    recordingShownNow,
    cameraReady,
    isImporting: media.importing,
    importProgress: media.progress,
    importProgressText: media.stepText,
    importProgressCount: media.stepCount,
    prefsReady,
    facing,
    torch,
    stabilization,
    muted,
    callActive,
    appActive,
    reportMicPriorityError,
    onCameraReady: () => setCameraReady(true),
    // A new <Camera> (Android, see camera-holder.ts) starts gated, as a flip does there: zoom,
    // torch and the record gestures wait for the new session's `onStarted`.
    onCameraRemount: () => setCameraReady(false),
    // Wire to <Camera onConfigured>: fires whenever the session's connections are (re)formed —
    // cold open, enableAudio output rebuild, camera flip. Bumping the epoch re-arms the H.264
    // pin for the NEW video connection (the codec is applied per-connection natively, so it
    // dies with the old one on every reconfigure).
    onSessionConfigured: () => setConnectionEpoch((prev) => prev + 1),
    toggleRecording,
    // Backgrounding also flushes writes, but only navigation supersedes Record voice.
    finalizeRecording: () => {
      exitGeneration.current++;
      return finalizeRecording();
    },
    ensureDraft,
    insertAnchor,
    setInsertAnchor,
    getInsertAnchor: () => anchorRef.current,
    importMedia: () => void importMedia(),
    startHoldRecording,
    endHoldRecording,
    flipCamera,
    toggleTorch: () => setTorch((prev) => !prev),
    toggleMute: () => setMuted((prev) => !prev),
    cycleStabilization,
    deleteSegment: removeSegment,
  };
}
