import type { PreviewStatus, PulsePreviewRef } from '@mieweb/pulse-editor';
import { setAudioModeAsync } from 'expo-audio';
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { claimAudioSession } from '@/utils/audio-session';

/** What drives the preview's seeks: nothing, the strip's scrub, or a trim handle. */
export const Mode = { idle: 0, scrub: 1, trim: 2 } as const;

type HoldStart = 'playing' | 'paused' | null;
type PreviewJump = { ms: number; resume: boolean; landedAt: number | null };

/** The playhead and the preview's state on the UI thread (read them in worklets, not in render). */
export type PlayheadValues = {
  /** Timeline time under the playhead, ms. */
  timeMs: SharedValue<number>;
  totalMs: SharedValue<number>;
  mode: SharedValue<number>;
  /** The preview's target while a trim handle drags (timeline ms, the untrimmed clip's). */
  trimTarget: SharedValue<number>;
  /** 1 while the preview is still on its first frame and about to seek to where the editor opened
   * (it's covered then, so frame 0 never shows). */
  covered: SharedValue<number>;
  /** True while the draft plays. */
  playing: SharedValue<boolean>;
  /** Beat cut in ms while the narration clock drives the playhead, otherwise null. */
  recordingEnd: SharedValue<number | null>;
};

/** How far the preview's reported paused time may be from where the playhead was sent and still
 * be that seek's frame (a frame at 24 fps is 42 ms). */
const FRAME_SLACK_MS = 50;

/** A native timeline swap can finish its own old-position seek after announcing readiness. */
const MAX_SEEK_RETRIES = 2;

/** iOS answers a seek at once, from the old position, until a swapped-in timeline is ready to
 * seek, which can be after its frame shows: tries after the immediate ones, this far apart. */
const LATE_SEEK_RETRIES = 5;
const LATE_SEEK_RETRY_MS = 100;

/**
 * Whether a paused seek to `ms` landed somewhere else: an older seek won, such as a timeline
 * swap's own seek to the old position (the iOS preview answers a seek that waited for the swap at
 * once, with that position, while the new timeline isn't ready to seek yet). The iOS preview
 * otherwise lands on the exact time asked for (to the µs), at most 1 ms short of the timeline's
 * end, so any other time is a miss, however close: after an end trim the old position is the
 * frame the grip showed, a frame or two from the new last frame. Android's lands on the start of
 * the frame the time is in, up to a frame earlier.
 */
function missedSeek(landed: number, ms: number, totalMs: number): boolean {
  if (Platform.OS !== 'ios') return Math.abs(landed - ms) > FRAME_SLACK_MS;
  const reachable = totalMs > 0 ? Math.max(0, Math.min(ms, totalMs - 1)) : ms;
  return Math.abs(landed - reachable) > 0.001;
}

/** A seek unanswered this long is given up on (one lands in tens of ms, a rebuild's in a few
 * hundred): Play and the next seeks stop waiting for it, so the transport can't get stuck. */
const SEEK_GIVE_UP_MS = 1500;

/** Tries at the playback session, 250 ms apart (5 s). */
const AUDIO_MODE_ATTEMPTS = 20;

/** The preview couldn't build its timeline, so it has nothing to play (#365): the engine reports
 * that error with `ready: false`. A voiceover interruption reports its error on a ready preview,
 * which still plays. */
export function previewBuildFailed(status: PreviewStatus | null): boolean {
  return !!status?.error && !status.ready;
}

/**
 * Owns the preview's handle and keeps the playhead on the UI thread:
 * - playing: Android follows changed positions from the native player clock. iOS and narration
 *   advance between reports at wall-clock playback speed;
 * - scrubbing or trimming: the frame callback hands JS at most one new target per frame, and JS
 *   keeps one seek in flight, the newest waiting (the engine chases the latest one natively too).
 * Nothing on JS runs per frame. Also sets the audio session for playback (sound with the silent
 * switch on). Only an opted-in, focused preview can hand playback to iOS on Home.
 */
export function usePreviewTransport(
  recordingSession = false,
  active = true,
  selectedRate = 1,
  automaticPictureInPicture = false,
) {
  const pictureInPicture = automaticPictureInPicture && active && !recordingSession;
  const followPlayer = Platform.OS === 'android' && !recordingSession;
  // The recording session uses the microphone's real-time clock, regardless of the viewing preference.
  const defaultRate = recordingSession ? 1 : selectedRate;
  const timeMs = useSharedValue(0);
  const totalMs = useSharedValue(0);
  const mode = useSharedValue<number>(Mode.idle);
  const trimTarget = useSharedValue(0);
  const playingNow = useSharedValue(false);
  const playbackRate = useSharedValue(defaultRate);
  const recordingEnd = useSharedValue<number | null>(null);
  const anchorMs = useSharedValue(0);
  const anchorAt = useSharedValue(0);
  const lastSent = useSharedValue(-1);
  const covered = useSharedValue(0);
  const [playing, setPlaying] = useState(false);
  const [holding, setHolding] = useState(false);
  const [status, setStatus] = useState<PreviewStatus | null>(null);

  // JS-side controller, created once: the worklets capture its functions (never the object,
  // which a worklet would copy and freeze).
  const [ctl] = useState(() => {
    let intentSequence = 0;
    let pausedFrameMs: number | undefined;
    const c = {
      ref: null as PulsePreviewRef | null,
      inflight: false,
      /** When the seek in flight was sent, and its number (an answer to a given-up seek is dropped). */
      sentAt: 0,
      seq: 0,
      pending: null as number | null,
      /** Scrubbing or trimming: reported times don't move the playhead then. */
      dragging: false,
      playing: false,
      playRequestedAt: null as number | null,
      jump: null as PreviewJump | null,
      buildFailed: false,
      defaultRate,
      holdStart: null as HoldStart,
      resumeAfterScrub: false,
      lastMs: 0,
      totalMs: 0,
      /** Snapshot the visible playhead, including UI-thread interpolation during playback. */
      getPlayheadMs: () => timeMs.get(),
      /** Seek here once the next timeline is built (a trim's new edge). */
      afterBuild: null as number | null,
      /** Where the editor opened (a clip's start): the preview's first seek goes there. */
      placeMs: null as number | null,
      placing: false,
      placeSeq: 0,
      /** Play once the seeks in flight have landed (play from the start, at the end). */
      playAfterSeek: null as 'resume' | 'target' | null,
      /** A recorder preview can still be waiting for live rows before it even sends a seek. */
      getTransportIntent: () => intentSequence,
      cancelPendingPreview: () => {
        intentSequence++;
        if (c.playAfterSeek === 'target') c.playAfterSeek = null;
      },
      /** Where the playhead was last sent while paused: the preview settles on a whole frame, up
       * to one earlier, and the playhead stays here rather than following it there (on a word's
       * or a clip's exact start, the frame before is the end of the one before it). */
      target: null as number | null,
      /** An iOS seek to retry shortly (`missedSeek`): outstanding like one in flight. */
      retry: null as ReturnType<typeof setTimeout> | null,

      /** A seek is still on its way: in flight, queued, or a retry scheduled. */
      seeking: () => c.inflight || c.pending != null || c.retry != null,
      /** A newer intent owns the preview: drop a scheduled retry. */
      cancelRetry: () => {
        if (c.retry != null) clearTimeout(c.retry);
        c.retry = null;
      },
      setPlayingState: (p: boolean) => {
        if (p === c.playing) return;
        if (!p) c.clearHold();
        if (p) pausedFrameMs = undefined;
        c.playing = p;
        playingNow.set(p);
        setPlaying(p);
      },
      seek: (ms: number, retries = 0) => {
        pausedFrameMs = undefined;
        c.cancelRetry();
        c.lastMs = ms;
        const ref = c.ref;
        if (!ref) return;
        if (c.inflight && !c.stale()) {
          c.pending = ms;
          return;
        }
        // Past an unanswered seek: drop it and the target queued behind it (sent after this one
        // lands, it would take the preview back to it).
        if (c.inflight) c.giveUp();
        c.inflight = true;
        c.sentAt = Date.now();
        const seq = ++c.seq;
        const placeSeq = c.placeSeq;
        ref
          .seek(ms)
          .then(
            (landed) => landed,
            () => null,
          )
          .then((landed) => {
            if (seq !== c.seq) return;
            c.inflight = false;
            const next = c.pending;
            c.pending = null;
            if (next != null) {
              c.seek(next);
              return;
            }
            // The last seek's frame (paused reports during seeks are earlier ones', see onTime).
            if (
              landed != null &&
              !c.dragging &&
              !c.playing &&
              c.afterBuild == null &&
              c.placeMs == null
            ) {
              // A rebuild's automatic seek can win after native reports ready. Its promise
              // then answers with the old frame: retry only this still-current paused intent,
              // through the same queue, with a finite budget if the target can't be reached.
              if (c.target === ms && missedSeek(landed, ms, c.totalMs)) {
                if (retries < MAX_SEEK_RETRIES) {
                  c.seek(ms, retries + 1);
                  return;
                }
                // iOS: still answered at once from the old position (its new timeline can't seek
                // yet, even once its frame shows): again a little later, while still the target.
                if (Platform.OS === 'ios' && retries < MAX_SEEK_RETRIES + LATE_SEEK_RETRIES) {
                  c.retry = setTimeout(() => {
                    c.retry = null;
                    c.seek(ms, retries + 1);
                  }, LATE_SEEK_RETRY_MS);
                  return;
                }
              }
              c.settle(landed);
            }
            if (c.placing && c.placeMs == null && placeSeq === c.placeSeq) c.cancelPlace();
            if (c.jump) {
              if (landed == null) c.jump = null;
              else {
                c.jump.ms = c.lastMs;
                c.jump.landedAt = Date.now();
              }
            }
            c.finishLanding(landed);
          });
      },
      /** The seek in flight has gone unanswered too long. */
      stale: () => c.inflight && Date.now() - c.sentAt >= SEEK_GIVE_UP_MS,
      /** Stop waiting for the seek in flight (and the one queued behind it). */
      giveUp: () => {
        c.inflight = false;
        c.pending = null;
        c.seq++;
      },
      /** A newer position owns the preview; old ready callbacks/timeouts can't place it again. */
      cancelPlace: () => {
        if (!c.placing && c.placeMs == null) return;
        c.placeMs = null;
        c.placing = false;
        c.placeSeq++;
        covered.set(0);
      },
      /** The preview paused on the frame at `ms`: the playhead goes there, unless it's the frame
       * for where the playhead was sent (it stays where it was sent). */
      settle: (ms: number) => {
        pausedFrameMs = ms;
        if (c.target != null && Math.abs(ms - c.target) <= FRAME_SLACK_MS) {
          c.lastMs = c.target;
          timeMs.set(c.target);
        } else {
          c.target = null;
          c.lastMs = ms;
          timeMs.set(ms);
        }
      },
      // An extended take owns the playhead up to this cut. Moving frames correct its
      // clock as usual. A stationary picture has no frame updates, so the same UI clock
      // advances it from the microphone start without seeking or playing the next beat.
      beginBeatRecording: (startMs: number, endMs: number) => {
        c.jump = null;
        c.target = null;
        c.lastMs = startMs;
        timeMs.set(startMs);
        anchorMs.set(startMs);
        anchorAt.set(Date.now());
        recordingEnd.set(endMs);
      },
      endBeatRecording: () => {
        if (recordingEnd.get() == null) return;
        c.lastMs = timeMs.get();
        c.setPlayingState(false);
        recordingEnd.set(null);
      },
      onTime: (ms: number, isPlaying: boolean) => {
        // A held frame, including the last frame of moving picture, can keep reporting
        // its paused position while input continues. Keep the cursor on the capture clock.
        if (!isPlaying && recordingEnd.get() != null) return;
        // The first frame (0) of a preview about to seek to where the editor opened isn't news.
        if (c.placeMs != null) return;
        // A native pause or time tick can arrive after a newer jump, even after its seek
        // promise resolves. Only the new position can anchor the clock during this handoff.
        if (c.jump) {
          const jump = c.jump;
          if (jump.landedAt == null && c.seeking() && !c.stale()) return;
          const elapsed = jump.landedAt == null ? SEEK_GIVE_UP_MS : Date.now() - jump.landedAt;
          if (elapsed < SEEK_GIVE_UP_MS) {
            const latest = jump.ms + (jump.resume ? elapsed * playbackRate.get() : 0);
            if (ms < jump.ms - FRAME_SLACK_MS || ms > latest + FRAME_SLACK_MS) return;
            const ended = !isPlaying && ms >= c.totalMs - FRAME_SLACK_MS;
            if (isPlaying !== jump.resume && !(jump.resume && ended)) return;
            if (isPlaying) ms = Math.max(ms, jump.ms);
          }
          c.jump = null;
        }
        if (isPlaying || ms >= c.totalMs - FRAME_SLACK_MS) c.playRequestedAt = null;
        // Paused with a seek still on its way (or one waiting for a rebuild): an earlier seek's
        // frame, not where the playhead is going (the last seek's landing settles it).
        const superseded = !isPlaying && (c.seeking() || c.afterBuild != null);
        if (isPlaying && !c.dragging) {
          c.lastMs = ms;
          anchorMs.set(ms);
          anchorAt.set(Date.now());
        }
        // Stop the frame callback's extrapolation before snapping to the paused frame.
        c.setPlayingState(isPlaying);
        if (isPlaying) c.target = null;
        if (!isPlaying && !c.dragging && !superseded) c.settle(ms);
      },
      onStatus: (st: PreviewStatus) => {
        c.buildFailed = previewBuildFailed(st);
        if (c.buildFailed) {
          c.jump = null;
          c.playAfterSeek = null;
          c.playRequestedAt = null;
        }
        setStatus(st);
        if (c.placing && (st.error || !c.ref)) c.cancelPlace();
        if (st.ready && !st.error && c.placeMs != null && c.ref) {
          const ms = c.placeMs;
          const placeSeq = c.placeSeq;
          // Native sends another ready status when a rebuilt timeline arrives. Consume this
          // once, and use the same sequence/pending queue as newer insertion or scrub seeks.
          c.placeMs = null;
          c.seek(ms);
          // Unanswered, the preview still uncovers (on whatever frame it has).
          setTimeout(() => {
            if (placeSeq === c.placeSeq) c.cancelPlace();
          }, SEEK_GIVE_UP_MS);
        }
        if (st.ready && !st.error && c.afterBuild != null) {
          const ms = c.afterBuild;
          c.afterBuild = null;
          c.seek(ms);
        }
      },
      onReady: (ref: PulsePreviewRef) => {
        c.ref = ref;
        c.buildFailed = false;
        if (c.defaultRate !== 1) ref.setPlaybackRate(c.defaultRate);
      },
      /** The preview view went away: Nitro never hands back a null ref, so drop it here (calls
       * until the next one is ready are no-ops instead of reaching a released view). */
      detach: () => {
        c.jump = null;
        c.playAfterSeek = null;
        c.playRequestedAt = null;
        c.clearHold();
        c.cancelRetry();
        c.giveUp();
        c.cancelPlace();
        c.ref = null;
      },
      /** The timeline's length as the editor lays it out (known before the preview is up). */
      setTotal: (ms: number) => {
        c.totalMs = ms;
        totalMs.set(ms);
      },
      /** A saved narration option swap must land before another hold can anchor to the player. */
      waitUntilSettled: async () => {
        const deadline = Date.now() + SEEK_GIVE_UP_MS;
        while (c.afterBuild != null || c.seeking()) {
          if (Date.now() >= deadline) return false;
          await new Promise<void>((resolve) => setTimeout(resolve, 16));
        }
        return true;
      },
      wantsPlayback: (): boolean =>
        c.playing ||
        c.playAfterSeek != null ||
        (c.playRequestedAt != null && Date.now() - c.playRequestedAt < SEEK_GIVE_UP_MS),
      requestPlay: () => {
        c.playRequestedAt = Date.now();
        c.ref?.play();
      },
      play: () => {
        c.cancelPendingPreview();
        c.cancelRetry();
        const ref = c.ref;
        if (!ref) return;
        if (c.jump) c.jump.resume = true;
        c.cancelPlace();
        c.target = null;
        // At the end, play from the start, once the preview is there (a play sent with the seek
        // would start at the end and stop).
        if (c.lastMs >= c.totalMs - 50) {
          c.jump = null;
          timeMs.set(0);
          c.seek(0);
          c.playAfterLanding();
          return;
        }
        // A seek still landing (just after a scrub or a tap): play from where it lands, not from
        // the frame before it. One unanswered too long is given up on: play from where it is.
        if (c.stale()) c.giveUp();
        if (c.inflight || c.pending != null) {
          c.playAfterLanding();
          return;
        }
        c.requestPlay();
      },
      finishLanding: (landed: number | null) => {
        const intent = c.playAfterSeek;
        c.playAfterSeek = null;
        // A requested start position must actually land. Ordinary resume can still play
        // from the current frame if a seek fails or goes unanswered too long.
        if (
          intent === 'target' &&
          (landed == null || c.target == null || missedSeek(landed, c.target, c.totalMs))
        )
          return;
        if (intent) c.requestPlay();
      },
      /** Keep the seek's target through immediate and delayed native swap corrections. */
      playAfterLanding: (intent: 'resume' | 'target' = 'resume') => {
        if (!c.ref) return;
        const watching = c.playAfterSeek != null;
        c.playAfterSeek = intent;
        if (watching) return;
        const watch = () =>
          setTimeout(() => {
            if (!c.playAfterSeek) return;
            if (c.retry != null || (c.inflight && !c.stale())) return watch();
            if (c.inflight) {
              const next = c.pending;
              c.giveUp();
              if (next != null) {
                c.seek(next);
                return watch();
              }
            }
            c.finishLanding(null);
          }, SEEK_GIVE_UP_MS);
        watch();
      },
      /** Pauses, and stops the playhead at once (the preview's own report follows). */
      pause: () => {
        c.cancelPendingPreview();
        c.resumeAfterScrub = false;
        c.playAfterSeek = null;
        c.playRequestedAt = null;
        if (c.jump) c.jump.resume = false;
        c.ref?.pause();
        c.clearHold();
        c.setPlayingState(false);
      },
      /** Stop at the visible cursor, even while a fling is moving the strip. */
      pauseAtPlayhead: (): number => {
        const ms = timeMs.get();
        c.pause();
        if (c.dragging && mode.get() !== Mode.trim) {
          mode.set(Mode.idle);
          c.endScrub(ms);
        }
        return ms;
      },
      /** Keep the picture native actually showed, waiting for a final scrub or playback seek. */
      pauseAtFrame: async (): Promise<number | null> => {
        const ref = c.ref;
        if (
          !ref ||
          c.buildFailed ||
          c.afterBuild != null ||
          c.placeMs != null ||
          mode.get() === Mode.trim
        )
          return null;
        const moving = c.playing;
        const ms = c.pauseAtPlayhead();
        if (!moving && !c.seeking()) return pausedFrameMs ?? ms;
        // An iOS scrub requests an exact time. The card stores that position for export,
        // so a slow earlier decode needn't hold up the tap. Android can land a frame earlier.
        if (!moving && Platform.OS === 'ios' && !c.placing && c.target === ms) return ms;
        if (moving) c.seekTo(ms);
        const intent = intentSequence;
        if (
          !(await c.waitUntilSettled()) ||
          intent !== intentSequence ||
          c.ref !== ref ||
          c.buildFailed ||
          c.wantsPlayback() ||
          pausedFrameMs == null ||
          missedSeek(pausedFrameMs, ms, c.totalMs)
        )
          return null;
        return pausedFrameMs;
      },
      toggle: () => {
        if (c.dragging) return;
        if (c.wantsPlayback()) c.pause();
        else c.play();
      },
      // The rate belongs to the preview clock, never to the clips or narration.
      applyRate: (rate: number) => {
        if (playbackRate.get() === rate) return;
        if (c.playing) {
          anchorMs.set(timeMs.get());
          anchorAt.set(Date.now());
        }
        playbackRate.set(rate);
        c.ref?.setPlaybackRate(rate);
      },
      selectRate: (rate: number) => {
        c.defaultRate = rate;
        if (!c.holdStart) c.applyRate(rate);
      },
      startHold: () => {
        if (!c.ref || c.holdStart || c.dragging) return;
        const paused = !c.wantsPlayback();
        c.holdStart = paused ? 'paused' : 'playing';
        setHolding(true);
        c.applyRate(2);
        if (paused) c.play();
      },
      clearHold: () => {
        if (!c.holdStart) return;
        c.holdStart = null;
        setHolding(false);
        c.applyRate(c.defaultRate);
      },
      endHold: () => {
        if (c.holdStart === 'paused') c.pause();
        else c.clearHold();
      },
      // Unlike a timeline edit, a full-screen seek resumes an already playing video.
      beginPreviewScrub: () => {
        c.endHold();
        c.resumeAfterScrub = c.wantsPlayback();
        c.beginDrag();
        mode.set(Mode.scrub);
      },
      endPreviewScrub: (ms: number) => {
        mode.set(Mode.idle);
        c.endScrub(ms);
        if (c.resumeAfterScrub && ms < c.totalMs - 1) c.playAfterLanding();
        c.resumeAfterScrub = false;
      },
      /** A side tap moves immediately. Resume only after the last exact seek lands. */
      jumpPreviewTo: (ms: number): boolean => {
        if (
          !c.ref ||
          !Number.isFinite(ms) ||
          !(c.totalMs > 0) ||
          c.buildFailed ||
          c.dragging ||
          mode.get() !== Mode.idle ||
          c.placing ||
          c.afterBuild != null ||
          c.holdStart != null ||
          recordingEnd.get() != null
        )
          return false;
        const target = Math.max(0, Math.min(ms, c.totalMs));
        const playing = c.wantsPlayback();
        if (playing) c.pause();
        c.seekTo(target, { allowEnd: true });
        const resume = playing && target < c.totalMs - 1;
        c.jump = { ms: target, resume, landedAt: null };
        if (resume) c.playAfterLanding();
        return true;
      },
      /** Open at `ms` (before the preview is up): the playhead starts there, and so does the
       * preview, without showing its first frame. */
      place: (ms: number) => {
        c.jump = null;
        c.cancelRetry();
        c.cancelPlace();
        c.lastMs = ms;
        c.target = ms;
        timeMs.set(ms);
        if (ms <= 0) return;
        c.placeMs = ms;
        c.placing = true;
        c.placeSeq++;
        covered.set(1);
      },
      /** Move the playhead and the preview to `ms` (a tap, a selection). */
      seekTo: (ms: number, { allowEnd = false, playOnLanding = false } = {}) => {
        // A later selection supersedes a one-shot preview, even at the same time.
        c.cancelPendingPreview();
        c.jump = null;
        c.cancelPlace();
        const t = Math.max(0, Math.min(ms, allowEnd ? c.totalMs : c.totalMs - 1));
        c.target = t;
        c.afterBuild = null;
        timeMs.set(t);
        c.seek(t);
        if (playOnLanding && AppState.currentState === 'active') c.playAfterLanding('target');
      },
      beginDrag: () => {
        const playing = c.wantsPlayback();
        c.cancelPendingPreview();
        c.jump = null;
        c.playRequestedAt = null;
        c.cancelRetry();
        c.cancelPlace();
        c.dragging = true;
        c.target = null;
        c.afterBuild = null;
        c.playAfterSeek = null;
        if (playing) {
          c.ref?.pause();
          c.setPlayingState(false);
        }
        c.ref?.setScrubbing(true);
      },
      onTarget: (ms: number) => {
        // A UI frame queued before release can arrive after the exact final seek.
        if (!c.dragging) return;
        c.cancelPlace();
        c.seek(ms);
      },
      /** A scrub (or a caption grip's drag) ended at `ms`: the playhead there, one exact seek. */
      endScrub: (ms: number) => {
        // A momentum-end callback can already be queued when pauseAtPlayhead ends the scrub.
        if (!c.dragging) return;
        c.cancelPlace();
        c.ref?.setScrubbing(false);
        c.dragging = false;
        c.target = ms;
        c.afterBuild = null;
        timeMs.set(ms);
        c.seek(ms);
      },
      /** A trim ended: the playhead goes to the new edge once the trimmed timeline is up. */
      endTrim: (ms: number) => {
        c.cancelRetry();
        c.cancelPlace();
        c.ref?.setScrubbing(false);
        c.dragging = false;
        c.lastMs = ms;
        c.afterBuild = ms;
        c.target = ms;
        // A drag's last seek still waiting is the untrimmed clip's: dropped, the rebuild's goes.
        c.pending = null;
        timeMs.set(ms);
      },
    };
    return c;
  });

  const { onTarget } = ctl;
  useFrameCallback(() => {
    const m = mode.get();
    if (m !== Mode.idle) {
      const t = m === Mode.scrub ? timeMs.get() : trimTarget.get();
      if (t !== lastSent.get()) {
        lastSent.set(t);
        scheduleOnRN(onTarget, t);
      }
    } else {
      const end = recordingEnd.get();
      if (end == null && followPlayer && playingNow.get()) {
        // Media3 can be playing while its clock is still stationary after a seek. Predicting
        // ahead here makes the ruler jump back when the next player report arrives.
        const position = Math.min(totalMs.get(), anchorMs.get());
        if (position !== timeMs.get()) timeMs.set(position);
      } else if (end != null || playingNow.get()) {
        const rate = end == null ? playbackRate.get() : 1;
        timeMs.set(
          Math.min(end ?? totalMs.get(), anchorMs.get() + (Date.now() - anchorAt.get()) * rate),
        );
      }
    }
  });

  useEffect(() => {
    ctl.selectRate(defaultRate);
  }, [ctl, defaultRate]);

  // Playback session: sound even with the silent switch on, other apps' audio paused. The
  // recorder re-applies its own (record) session when it's back on screen.
  useEffect(() => {
    if (recordingSession || !active) return;
    claimAudioSession();
    // Refused while the recorder's camera still holds the mic (as the editor opens over it,
    // '!pri'): retried until the camera lets go. Plays before that sound in the camera's session.
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const apply = (attempt: number) => {
      setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: false,
        interruptionMode: 'doNotMix',
      }).catch(() => {
        if (live && attempt < AUDIO_MODE_ATTEMPTS)
          retry = setTimeout(() => apply(attempt + 1), 250);
      });
    };
    apply(1);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') return;
      // iOS becomes inactive before AVKit can take the playing layer. A pending seek
      // or a hold that began paused must never start playback behind another app.
      if (pictureInPicture && ctl.playing && !ctl.dragging) ctl.endHold();
      else ctl.pause();
    });
    return () => {
      live = false;
      clearTimeout(retry);
      sub.remove();
      ctl.pause();
    };
  }, [ctl, recordingSession, active, pictureInPicture]);

  const values: PlayheadValues = {
    timeMs,
    totalMs,
    mode,
    trimTarget,
    covered,
    playing: playingNow,
    recordingEnd,
  };
  return { ctl, values, playing, holding, status, pictureInPicture };
}

export type PreviewTransport = ReturnType<typeof usePreviewTransport>;
