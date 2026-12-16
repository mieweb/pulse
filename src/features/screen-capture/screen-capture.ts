import { probe } from '@mieweb/pulse-editor';
import { Directory, File, Paths } from 'expo-file-system';
import { useEffect } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import {
  addScreenRecordingListener,
  clearCache,
  getScreenRecordingSessionState,
  type RecordingError,
  retrieveLastGlobalRecording,
  type ScreenRecordingEvent,
  type ScreenRecordingFile,
  startGlobalRecording,
  stopGlobalRecording,
} from 'react-native-nitro-screen-recorder';

import { anchorFromRouteParam, anchorToRouteParam, type ClipAnchor, END } from '@/core/clip-anchor';
import { expoDb } from '@/db/client';
import { createDraft, draftTakesClips, segmentExists } from '@/db/drafts';
import {
  deleteScreenBeatReceipt,
  getScreenBeatReceipt,
  IOS_SCREEN_BEAT_RECEIPT_KEY,
  saveScreenBeatReceipt,
} from '@/db/screen-beat-receipt';
import { deleteSetting, getSetting, setSetting } from '@/db/settings';
import { getIOSSetupCapabilities } from '@/features/ios-setup/capabilities';
import { addExternalClip } from '@/features/recorder/add-external-clip';
import type {
  ScreenCaptureState,
  ScreenCapturePort,
  ScreenPhase,
} from '@/features/recorder/contract';
import { recorderOnScreen } from '@/features/recorder/recorder-presence';
import { type ToastOptions, useToast } from '@/features/toast/toast-provider';
import { uploadNotify } from '@/features/upload/core/notify';
import { describeError, formatBytes, formatSeconds } from '@/features/upload/core/upload-log';
import { deleteQuietly } from '@/utils/file-store';
import { haptics } from '@/utils/haptics';
import { importFailureCopy } from '@/utils/import-copy';

import { getActiveCaptureProject, screenBeatInbox } from './active-project';
import { ScreenStopBar } from './screen-stop-bar';
import { ScreenStopPill } from './screen-stop-pill';

/**
 * Screen recording (plan: .devrun/plans/screen-recorder-spike.md §5). A take is the library's
 * global recording; the file it leaves becomes an ordinary clip through `addExternalClip`.
 *
 * ReplayKit snapshots the destination at broadcast start and publishes a per-movie inbox entry.
 * The app stores one pending import for that inbox and separately recovers the earlier library's
 * single-file handoff. Each receipt reserves a segment ID before import. Cleanup runs after the
 * segment commits, so an interruption can retry the same take without inserting it twice.
 */

/** Per platform, so one can be switched off: then the recorder's "+" is the plain import again
 * and nothing here runs. */
export const canRecordScreen =
  Platform.OS === 'android' || (Platform.OS === 'ios' && getIOSSetupCapabilities().screenRecording);

const log = {
  info: (message: string) => console.info(`[screen] ${message}`),
  warn: (message: string) => console.warn(`[screen] ${message}`),
};

// --- Saved record --------------------------------------------------------------------------------

const ROW_KEY = 'screenCapture';

type Row = {
  /** Chosen when the take starts, so an import retried after a kill can't add the clip twice. */
  segmentId: string;
  /** The selected draft, or null if this capture needs a new project. */
  draftId: string | null;
  createdAt: number;
  /** The recorder's mic toggle at the start (off: the sheet offered no Microphone). */
  mic: boolean;
  /**
   * Where the clip goes in the draft (`anchorToRouteParam`'s text): the recorder's insert cursor
   * at the tap, kept if its clip is deleted while the take converts (`ClipAnchor.next`). Missing
   * (an older row), unreadable or stale (its clips gone, or a new draft): the end.
   */
  anchor?: string;
  /** A published iOS broadcast. Its movie stays in the app group until this segment commits. */
  screenBeatId?: string;
  /** The file to import, once known. */
  sourcePath?: string;
  /** iOS: the broadcast's Microphone was off. */
  micOff?: boolean;
  /** The take is finished with (added, discarded or too short) and only its clean-up is left. */
  cleanup?: boolean;
};

function parseRow(raw: string | null): Row | null {
  try {
    return raw ? (JSON.parse(raw) as Row) : null;
  } catch {
    return null;
  }
}

async function readRow(): Promise<Row | null> {
  const currentBeat = screenBeatInbox && getScreenBeatReceipt(expoDb);
  return parseRow(currentBeat ?? (await getSetting(ROW_KEY)));
}

async function writeRow(row: Row): Promise<void> {
  const value = JSON.stringify(row);
  if (row.screenBeatId) saveScreenBeatReceipt(expoDb, value);
  else await setSetting(ROW_KEY, value);
}

/** Change the row; with `segmentId`, only while it is still that take's. */
async function patchRow(patch: Partial<Row>, segmentId?: string): Promise<void> {
  const row = await readRow();
  if (row && (segmentId == null || row.segmentId === segmentId)) {
    await writeRow({ ...row, ...patch });
  }
}

async function dropRow(segmentId: string): Promise<void> {
  const row = await readRow();
  if (row?.segmentId !== segmentId) return;
  if (row.screenBeatId) deleteScreenBeatReceipt(expoDb);
  else await deleteSetting(ROW_KEY);
}

// --- Files ---------------------------------------------------------------------------------------

function fileExists(uri: string): boolean {
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

function retrieve(): ScreenRecordingFile | null {
  try {
    return retrieveLastGlobalRecording() ?? null;
  } catch (e) {
    log.warn(`couldn't look for a recording: ${describeError(e)}`);
    return null;
  }
}

/**
 * The take is done with: its file, the library's copies and leftovers, then its row. The row is
 * marked first and dropped only once the library's files are gone, so a failed clean-up is
 * finished by the next `reconcile()` instead of offering or importing the take again.
 */
async function cleanUp(src: string | undefined, segmentId: string): Promise<void> {
  const row = await readRow();
  if (row?.segmentId !== segmentId) return;
  await patchRow({ cleanup: true }, segmentId);
  if (row.screenBeatId) {
    if (!screenBeatInbox) return;
    try {
      screenBeatInbox.acknowledgeScreenBeat(row.screenBeatId);
    } catch (cause) {
      log.warn(`couldn't acknowledge the screen beat; will retry: ${describeError(cause)}`);
      return;
    }
    await dropRow(segmentId);
    pickUpAgain = true;
    return;
  }
  if (screenBeatInbox) {
    // A pre-upgrade file or the producer's fallback. Releasing that one source leaves any
    // concurrently delivered recording alone, including another legacy movie in the same folder.
    if (src) {
      screenBeatInbox.acknowledgeLegacyScreenBeat(src);
      deleteQuietly(src);
    }
    await dropRow(segmentId);
    pickUpAgain = true;
    return;
  }
  if (src) deleteQuietly(src);
  // iOS: every `retrieveLastGlobalRecording()` copies the App Group file here, never deleted.
  if (Platform.OS === 'ios') {
    try {
      new Directory(Paths.cache, 'ScreenRecordings').delete();
    } catch {}
  }
  try {
    clearCache();
  } catch (e) {
    log.warn(
      `couldn't clear the recorder's files; retried on the next pick-up: ${describeError(e)}`,
    );
    return;
  }
  await dropRow(segmentId);
}

// --- Live state (memory only) --------------------------------------------------------------------

// The state's shape is the recorder's (its contract), which reads it through `screenCapturePort`.
export type { ScreenCaptureState, ScreenPhase };

let state: ScreenCaptureState = {
  phase: 'idle',
  began: null,
  draftId: null,
  importing: false,
  progress: null,
  starting: false,
};
const subscribers = new Set<() => void>();
function subscribe(notify: () => void): () => void {
  subscribers.add(notify);
  return () => subscribers.delete(notify);
}

/** Read fresh after an await: another event may have moved it on. */
function phase(): ScreenPhase {
  return state.phase;
}

/**
 * Record screen was tapped: the next capture to begin within `REQUEST_TTL_MS` is this take. The
 * system sheet / consent dialog says nothing when dismissed (iOS), so a dismissed one just lets
 * this expire, and the next tap replaces it.
 */
let requested: {
  at: number;
  draftId: string;
  mic: boolean;
  anchor: ClipAnchor;
} | null = null;
const REQUEST_TTL_MS = 60_000;

/**
 * "Starting…" shows from the tap until the capture begins. iOS doesn't say when its sheet is
 * dismissed, so once Pulse is back in front it goes after this long without a start; the
 * request itself stays valid for `REQUEST_TTL_MS` in case the extension is slow.
 */
const STARTING_AFTER_RETURN_MS = 3000;
const STARTING_MAX_MS = 30_000;
let startingTimer: ReturnType<typeof setTimeout> | null = null;

function showStarting(draftId: string, forMs: number) {
  if (startingTimer) clearTimeout(startingTimer);
  setState({ starting: true, draftId });
  startingTimer = setTimeout(hideStarting, forMs);
}

function hideStarting() {
  if (startingTimer) clearTimeout(startingTimer);
  startingTimer = null;
  if (state.starting) setState({ starting: false });
}

/** Pulse is back in front (the sheet or consent dialog closed): no start soon means none. */
function onReturn() {
  if (state.starting && state.phase === 'idle' && requested) {
    showStarting(requested.draftId, STARTING_AFTER_RETURN_MS);
  }
}

function setState(patch: Partial<ScreenCaptureState>) {
  state = { ...state, ...patch };
  for (const notify of subscribers) notify();
}

/** Whether a screen take or its import is using this draft: the recorder mustn't drop it as empty. */
export function screenCaptureHolds(draftId: string): boolean {
  return state.draftId === draftId && (state.phase !== 'idle' || state.importing);
}

/**
 * Screen recording as the recorder takes it (`RecorderScreenProps.screenCapture`): the Pulse app's
 * recorder route passes it, so the recorder, which the embed shares, never imports this feature.
 * Undefined where screen recording is off: the "+" is then the plain import.
 */
export const screenCapturePort: ScreenCapturePort | undefined = canRecordScreen
  ? {
      subscribe,
      getState: () => state,
      holds: screenCaptureHolds,
      start: startScreenCapture,
      stop: stopScreenCapture,
      StopPill: ScreenStopPill,
      StopBar: ScreenStopBar,
    }
  : undefined;

// --- Messages ------------------------------------------------------------------------------------

let showToast: ((toast: ToastOptions) => void) | null = null;

const error = (title: string, message: string) => showToast?.({ kind: 'error', title, message });
const toast = {
  startFailed: (message = 'Try again.') => error('Couldn’t start screen recording', message),
  noFile: () =>
    error(
      'Couldn’t find the screen recording',
      'Your phone didn’t hand it to Pulse. Record it again.',
    ),
  tooShort: () =>
    error('Couldn’t add the screen recording', 'It was too short. Record for at least a second.'),
  lost: () =>
    error('Couldn’t save the screen recording', 'It stopped when Pulse closed. Record it again.'),
  stillAdding: () =>
    showToast?.({
      kind: 'info',
      title: 'Still adding your last screen recording',
      message: 'Try again in a moment.',
    }),
  noVoice: () =>
    showToast?.({
      kind: 'warning',
      title: 'Recorded without your voice',
      message: 'To talk over it next time, tap Microphone before Start Broadcast.',
    }),
};

// --- Reconcile -----------------------------------------------------------------------------------

/** Rows from before this launch: an Android take can't outlive the process that started it. */
const PROCESS_STARTED = Date.now();
/** iOS: a row whose file never came (the sheet was killed, the extension died) is forgotten. */
const IOS_ROW_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A take shorter than this isn't worth a clip. */
const MIN_TAKE_MS = 1000;
/** iOS: a broadcast Pulse didn't start (Control Center) ended; until then its file is waited for. */
let outsideEndedUntil = 0;

let flight: Promise<boolean> | null = null;
/** A failed import's alert is up: nothing runs until Discard or Try again. */
let awaitingChoice = false;

/**
 * Turn a waiting screen recording into a clip, or clean up after one. Single-flight: a call while
 * one runs gets that run. Resolves true while a take's file is owed but not there (iOS).
 */
export function reconcile(): Promise<boolean> {
  if (!canRecordScreen) return Promise.resolve(false);
  flight ??= run()
    .catch((e: unknown) => {
      log.warn(`reconcile failed: ${describeError(e)}`);
      return false;
    })
    .finally(() => {
      flight = null;
    });
  return flight;
}

async function run(): Promise<boolean> {
  if (state.phase !== 'idle' || awaitingChoice || AppState.currentState === 'background') {
    return false;
  }
  let row = await readRow();

  // The extension publishes one movie and its destination together. Pin the segment identity
  // before conversion so a relaunch between insertion and acknowledgement retries only cleanup.
  if (screenBeatInbox) {
    const waiting = screenBeatInbox.waitingScreenBeats();
    const next = row?.screenBeatId
      ? waiting.find((item) => item.id === row?.screenBeatId)
      : waiting[0];
    if (next) {
      if (!row?.screenBeatId) {
        row = {
          screenBeatId: next.id,
          segmentId: `screen-${next.id}`,
          draftId: next.project ?? null,
          anchor: next.anchor,
          createdAt: next.createdAt,
          mic: next.mic ?? false,
          micOff: !next.micEnabled,
          sourcePath: next.path,
        };
        // Earlier builds backed up this receipt without its movie. Only a matching local inbox
        // entry can resume it (including a discarded take awaiting acknowledgement).
        const portable = await getSetting(IOS_SCREEN_BEAT_RECEIPT_KEY);
        const previous = parseRow(portable);
        if (
          portable &&
          previous?.screenBeatId === next.id &&
          previous.segmentId === row.segmentId
        ) {
          row = { ...previous, sourcePath: next.path };
          saveScreenBeatReceipt(expoDb, JSON.stringify(row), portable);
        } else {
          await writeRow(row);
        }
      } else if (row.sourcePath !== next.path) {
        // App container locations can change across updates.
        row = { ...row, sourcePath: next.path };
        await writeRow(row);
      }
    }
  }

  // An earlier run finished with the take (or added the clip) and stopped before cleaning up.
  if (row && (row.cleanup || (await segmentExists(row.segmentId)))) {
    log.info('take already handled; cleaning up');
    await cleanUp(row.sourcePath, row.segmentId);
    return false;
  }

  let src = row?.sourcePath && fileExists(row.sourcePath) ? row.sourcePath : null;
  let micOff = row?.micOff ?? false;
  if (!src && !row?.screenBeatId) {
    const file = retrieve();
    if (file) {
      src = file.path;
      micOff = row?.micOff ?? (Platform.OS === 'ios' && !file.enabledMicrophone);
      log.info(
        `found ${file.name} (${formatBytes(file.size)}, ${formatSeconds(file.duration * 1000)})`,
      );
    }
  }

  if (!src) {
    // A broadcast started outside Pulse just ended: its file may still be being written.
    if (!row) return Platform.OS === 'ios' && Date.now() < outsideEndedUntil;
    // Android: an idle take with no file is gone (a kill, or a stop that failed).
    if (Platform.OS === 'android') {
      log.warn('the take left no file');
      await cleanUp(undefined, row.segmentId);
      if (row.createdAt < PROCESS_STARTED) toast.lost();
      else toast.noFile();
      return false;
    }
    if (Date.now() - row.createdAt > IOS_ROW_MAX_AGE_MS) {
      log.info('no recording came in a day; forgetting the take');
      await dropRow(row.segmentId);
      return false;
    }
    return true;
  }

  // A broadcast from an earlier app version or the library's fallback file location.
  // Keep its source until the normal import/acknowledgement completes.
  if (!row && !screenBeatInbox) {
    offer(src, micOff);
    return false;
  }
  if (!row) {
    row = {
      segmentId: `screen-${Date.now()}`,
      draftId: await getActiveCaptureProject(),
      createdAt: Date.now(),
      sourcePath: src,
      mic: false,
      micOff,
    };
    await writeRow(row);
  }
  if (row.sourcePath !== src) await patchRow({ sourcePath: src, micOff }, row.segmentId);

  outsideEndedUntil = 0;
  if (await tooShort(src)) {
    log.warn('too short to keep');
    await cleanUp(src, row.segmentId);
    toast.tooShort();
    return false;
  }

  // E4 only when the sheet offered Microphone (the recorder's mic was on) and it was left off.
  await importTake(row, src, micOff && row.mic);
  return false;
}

async function tooShort(src: string): Promise<boolean> {
  try {
    if (new File(src).size === 0) return true;
    const info = await probe(src);
    const ms = info.video?.durationMs ?? 0;
    return ms > 0 && ms < MIN_TAKE_MS;
  } catch {
    // Unreadable: the conversion rejects it with the reason.
    return false;
  }
}

/** Invariant 4: only while Pulse is active; leaving cancels it and keeps the row and the file. */
async function importTake(row: Row, src: string, noVoice: boolean): Promise<void> {
  // The app can leave while the earlier database/file probes are awaiting.
  if (AppState.currentState === 'background') return;
  const started = Date.now();
  log.info(`adding to ${row.draftId ? 'its draft' : 'a new draft'}`);
  setState({ importing: true, progress: null, draftId: row.draftId });
  const abort = new AbortController();
  const sub = AppState.addEventListener('change', (next) => {
    if (next === 'background') abort.abort();
  });
  try {
    const result = await addExternalClip(src, () => draftFor(row), row.segmentId, {
      signal: abort.signal,
      onProgress: (progress) => setState({ progress }),
      anchor: anchorFromRouteParam(row.anchor),
    });
    if (result.status === 'cancelled') {
      log.warn(`cancelled after ${formatSeconds(Date.now() - started)}: Pulse left`);
    } else if (result.status === 'rejected') {
      importFailed(result.why, src, row.segmentId);
    } else {
      log.info(`added in ${formatSeconds(Date.now() - started)}`);
      await cleanUp(src, row.segmentId);
      if (noVoice) toast.noVoice();
      else if (row.screenBeatId && !row.anchor)
        showToast?.({ kind: 'success', title: 'Screen beat saved to your project' });
    }
  } catch (e) {
    const why = describeError(e);
    log.warn(`failed: ${why}`);
    importFailed(why, src, row.segmentId);
  } finally {
    sub.remove();
    setState({ importing: false, progress: null, draftId: null });
  }
}

/** The row's draft, or a new one when it has gone (an empty draft is dropped when its recorder
 * closes) or is uploading. A new one is written to the row, so a retry lands in it too. */
async function draftFor(row: Row): Promise<string> {
  if (row.draftId && (await draftTakesClips(row.draftId))) return row.draftId;
  const id = await createDraft();
  await patchRow({ draftId: id }, row.segmentId);
  setState({ draftId: id });
  log.info('added to a new draft');
  return id;
}

/** The file is kept until the person chooses: a conversion can fail for a reason that passes. */
function importFailed(why: string, src: string, segmentId: string) {
  awaitingChoice = true;
  Alert.alert(
    'Couldn’t add the screen recording',
    importFailureCopy(why, 'screen'),
    [
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => {
          awaitingChoice = false;
          log.info('discarded');
          void cleanUp(src, segmentId).then(() => pickUp(false));
        },
      },
      {
        text: 'Try again',
        onPress: () => {
          awaitingChoice = false;
          pickUp(false);
        },
      },
    ],
    { cancelable: false },
  );
}

/**
 * A recording started outside Pulse (Control Center), offered once: the App Group original goes
 * now, and the copy in `src` waits for Add (the next take's clean-up deletes it otherwise).
 */
function offer(src: string, micOff: boolean) {
  if (!showToast) return;
  if (Platform.OS === 'ios') {
    try {
      clearCache();
    } catch {}
  }
  log.info('a recording started outside Pulse is waiting; offered');
  showToast({
    kind: 'info',
    title: 'Screen recording ready',
    message: recorderOnScreen() ? 'Add it to this draft?' : 'Add it to a new draft?',
    action: { label: 'Add', onPress: () => void addOffered(src, micOff) },
  });
}

async function addOffered(src: string, micOff: boolean) {
  // A take of Pulse's own came first.
  if (state.phase !== 'idle' || (await readRow())) return;
  try {
    if (!fileExists(src)) throw new Error('the offered file is gone');
    const recorder = recorderOnScreen();
    const draftId = recorder ? await recorder.ensureDraft() : null;
    const anchor = recorder?.insertAnchor() ?? END;
    log.info(`Add: to ${draftId ? 'the open draft' : 'a new draft'}`);
    await writeRow({
      segmentId: `${draftId ?? 'screen'}-${Date.now()}`,
      draftId,
      createdAt: Date.now(),
      mic: true,
      anchor: anchorToRouteParam(anchor),
      sourcePath: src,
      micOff,
    });
  } catch (e) {
    log.warn(`Add failed: ${describeError(e)}`);
    toast.noFile();
    return;
  }
  await reconcile();
}

// --- A take --------------------------------------------------------------------------------------

/** How long Stop waits for the file to settle before looking for it. */
const STOP_SETTLE_MS = 1500;
/** iOS: the extension finishes writing after the capture ends (a 23 s take took over 3 s on an
 * iPhone 17 Pro Max), so look again every second for this long before saying there's no file. */
const IOS_RETRY_MS = 1000;
const IOS_WAIT_MS = 20_000;

/**
 * Record screen: asks for a take for the recorder's draft (`draft` makes it if needed). Nothing is
 * saved until the capture begins. `enableMic`: the recorder's mic toggle; `anchor`: where the clip
 * goes in the draft.
 */
export async function startScreenCapture(
  draft: () => Promise<string>,
  enableMic: boolean,
  anchor: ClipAnchor = END,
): Promise<void> {
  if (!canRecordScreen || state.phase !== 'idle' || state.importing) return;
  // The last take still owns the saved row (its file is settling, or Pulse left mid-import): a new
  // take's row would replace it and lose that take. Its pick-up runs instead.
  const last = await readRow();
  const lastFile = last?.sourcePath && !last.cleanup && fileExists(last.sourcePath);
  if (settlingTake() || lastFile) {
    log.info('start: the last take is still being added');
    if (lastFile) void reconcile();
    toast.stillAdding();
    return;
  }
  try {
    const draftId = await draft();
    requested = { at: Date.now(), draftId, mic: enableMic, anchor };
    screenBeatInbox?.prepareScreenBeat(
      draftId,
      anchorToRouteParam(anchor),
      enableMic,
      requested.at + REQUEST_TTL_MS,
    );
    showStarting(draftId, STARTING_MAX_MS);
    // Android: the recording's notification (and its Stop) needs it; a denial still records.
    if (Platform.OS === 'android') await uploadNotify.ensurePermission();
    log.info(`start (mic ${enableMic ? 'on' : 'off'})`);
    startGlobalRecording({ options: { enableMic }, onRecordingError });
  } catch (e) {
    requested = null;
    hideStarting();
    log.warn(`start failed: ${describeError(e)}`);
    toast.startFailed();
  }
}

export async function stopScreenCapture(): Promise<void> {
  if (state.phase !== 'live') return;
  setState({ phase: 'stopping' });
  log.info('stop');
  let file: ScreenRecordingFile | undefined;
  try {
    file = await stopGlobalRecording({ settledTimeMs: STOP_SETTLE_MS });
  } catch (e) {
    log.warn(`stop failed: ${describeError(e)}`);
  }
  if (file && !screenBeatInbox) {
    await patchRow({
      sourcePath: file.path,
      micOff: Platform.OS === 'ios' && !file.enabledMicrophone,
    });
  }
  // The ended event may have finished the take meanwhile; on Android a long take still being
  // finalized ends with it.
  if (phase() !== 'stopping') return;
  if (Platform.OS === 'android' && !file && getScreenRecordingSessionState() === 'recording')
    return;
  finishTake();
}

function onRecordingError(error: RecordingError) {
  log.warn(`${error.name}: ${error.message}`);
  // The take ended in an error: whatever file it left is picked up.
  if (state.phase !== 'idle') {
    finishTake();
    return;
  }
  requested = null;
  hideStarting();
  // Android's consent dialog cancelled: nothing to say.
  if (/permission denied/i.test(error.message)) return;
  toast.startFailed(
    error.name === 'BROADCAST_ALREADY_ACTIVE'
      ? 'Your screen is already being recorded or mirrored.'
      : undefined,
  );
}

/**
 * Every capture's events (the library's "initiated elsewhere" filter drops our own iOS `ended`).
 * A capture that begins outside Pulse has no in-app live controls. A completed Pulse broadcast
 * gets picked up on return, including when the app missed its start and end events.
 */
function onRecordingEvent(event: ScreenRecordingEvent) {
  if (event.type !== 'global') return;
  if (event.reason === 'began') {
    const req = requested;
    if (state.phase !== 'idle' || !req || Date.now() - req.at > REQUEST_TTL_MS) return;
    requested = null;
    const now = Date.now();
    log.info('capture began');
    // Felt, not just seen: the take is live (haptics mute once it is).
    haptics.tap();
    hideStarting();
    setState({ phase: 'live', began: now, draftId: req.draftId });
    // On new iOS builds the extension pins the destination as the broadcast starts, even if
    // this process is suspended. Its receipt is written only for that finished movie.
    if (screenBeatInbox) return;
    void writeRow({
      // Its own form, so it can't meet a camera clip's `{draftId}-{ms}` saved in the same ms.
      segmentId: `${req.draftId}-screen-${now}`,
      draftId: req.draftId,
      createdAt: now,
      mic: req.mic,
      anchor: anchorToRouteParam(req.anchor),
    }).catch((e: unknown) => log.warn(`couldn't save the take: ${describeError(e)}`));
  } else if (state.phase === 'live' || state.phase === 'stopping') {
    log.info('capture ended');
    void onEnded();
  } else if (Platform.OS === 'ios') {
    // Ended while Pulse thought nothing was live: a Control Center broadcast, or Pulse's own take
    // after Pulse was reopened during it. Its file is still being written: wait for it.
    log.info('a capture Pulse wasn’t tracking ended');
    outsideEndedUntil = Date.now() + IOS_WAIT_MS;
    pickUp(false);
  }
}

async function onEnded() {
  // Android forgets the file with the process: noted now (JS still runs in the background), so a
  // kill before Pulse is back still finds it.
  if (Platform.OS === 'android') {
    const file = retrieve();
    if (file) await patchRow({ sourcePath: file.path });
  }
  finishTake();
}

function finishTake() {
  if (state.phase === 'idle') return;
  setState({ phase: 'idle', began: null });
  if (screenBeatInbox) outsideEndedUntil = Date.now() + IOS_WAIT_MS;
  pickUp(true);
}

/** The one pick-up loop running, how long it keeps looking, and whether a take just stopped. */
let pickingUp: Promise<void> | null = null;
let pickUpUntil = 0;
let warnIfMissing = false;
/** Asked again while a pass ran: that pass's answer may predate the ask, so look once more. */
let pickUpAgain = false;

/** A take that just stopped is waiting for its file: a new take mustn't take its row. */
function settlingTake(): boolean {
  return pickingUp != null && warnIfMissing;
}

/**
 * Look for an owed file every second for `IOS_WAIT_MS` (iOS writes it after the capture ends);
 * Android settles inside `run()`. A call while one runs extends it. `warn`: a take of Pulse's own
 * just stopped, so a file that never comes is E6 (its row stays: the extension may still deliver
 * it). On a return or launch it stays quiet: iOS can't say whether that broadcast is still live.
 */
function pickUp(warn: boolean) {
  pickUpUntil = Math.max(pickUpUntil, Date.now() + IOS_WAIT_MS);
  warnIfMissing ||= warn;
  if (pickingUp) {
    pickUpAgain = true;
    return;
  }
  pickingUp = (async () => {
    try {
      do {
        pickUpAgain = false;
        while (await reconcile()) {
          if (Date.now() >= pickUpUntil) {
            if (warnIfMissing) {
              log.warn('no file after the take');
              toast.noFile();
            }
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, IOS_RETRY_MS));
        }
      } while (pickUpAgain);
    } finally {
      pickingUp = null;
      warnIfMissing = false;
    }
  })();
}

/**
 * Mounted once at the root, inside the toast provider: the listener for the live state, the
 * pick-up on launch and on every return to Pulse, and the toasts.
 */
export function ScreenCaptureLifecycle(): null {
  const { showToast: show } = useToast();
  useEffect(() => {
    if (!canRecordScreen) return;
    showToast = show;
    return () => {
      showToast = null;
    };
  }, [show]);

  useEffect(() => {
    if (!canRecordScreen) return;
    const removeListener = addScreenRecordingListener({
      listener: onRecordingEvent,
      ignoreRecordingsInitiatedElsewhere: false,
    });
    // Android can say a take is live (JS reloaded under it); iOS can't.
    if (Platform.OS === 'android' && getScreenRecordingSessionState() === 'recording') {
      setState({ phase: 'live', began: Date.now() });
      // Its saved row says which draft and since when, so its Stop names the project and the clock
      // counts from the start.
      void readRow()
        .then((row) => {
          if (row && !row.sourcePath && phase() === 'live') {
            setState({ draftId: row.draftId, began: row.createdAt });
          }
        })
        .catch((e: unknown) => log.warn(`couldn't read the take: ${describeError(e)}`));
    }
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      onReturn();
      if (screenBeatInbox?.isScreenBeatFinishing()) outsideEndedUntil = Date.now() + IOS_WAIT_MS;
      pickUp(false);
    });
    if (screenBeatInbox?.isScreenBeatFinishing()) outsideEndedUntil = Date.now() + IOS_WAIT_MS;
    pickUp(false);
    return () => {
      removeListener();
      sub.remove();
    };
  }, []);
  return null;
}
