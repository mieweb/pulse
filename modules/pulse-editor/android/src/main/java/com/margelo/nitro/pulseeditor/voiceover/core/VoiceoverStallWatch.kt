package com.margelo.nitro.pulseeditor.voiceover.core

/**
 * The recorder's stall decisions (VoiceoverRecorder's watchdog, settle and release), kept pure
 * for the JVM checks. Times are on the monotonic clock in ns; [UNSET] is "not yet".
 *
 * Frames reach the recorder through main-thread posts, so a UI-thread hitch can make one watchdog
 * tick judge a stale frame, and two dropped frames leave the picture 67 ms behind at 30 fps for a
 * moment. A drift counts only on two ticks in a row ([tick], [atRelease]): a real stall keeps
 * growing and is cancelled one tick ([WATCH_MS]) later.
 */
class VoiceoverStallWatch(private val fps: Double) {
  private var drifts = 0

  /**
   * Before the anchor settles: no moving frame [ANCHOR_TIMEOUT_NS] after the press, or the frames
   * stopped, [SETTLE_NS] + [SETTLE_GRACE_NS] after the first one was shown.
   */
  fun anchorLate(nowNs: Long, pressNs: Long, firstShownNs: Long): Boolean =
    if (firstShownNs == UNSET) nowNs - pressNs > ANCHOR_TIMEOUT_NS
    else nowNs - firstShownNs > SETTLE_NS + SETTLE_GRACE_NS

  /**
   * An exact paused seek may have already drawn the next sample. The first new release then
   * cannot come until the sample after that. Only allow time for a measured successor while
   * the player is advancing with the capture clock. Leave 1.25 s of settling plus headroom
   * within VoiceoverInput's 3 s of pending microphone samples. Never synthesize an anchor.
   */
  fun waitingForSample(elapsedMs: Long, advancedMs: Long, dueMs: Long?): Boolean =
    dueMs != null && dueMs > 0 && advancedMs in 1..dueMs &&
      kotlin.math.abs(advancedMs - elapsedMs) <= 250 && elapsedMs <= minOf(1_600, dueMs + 250)

  data class HoldProgress(val endUs: Long? = null, val stalled: Boolean = false)

  /** READY and isPlaying can outlive clock progress. Compare advancement since the last
   * real picture with its age. Two ticks behind is a stall even before the anchor settles. */
  fun holdProgress(
    isPlaying: Boolean, positionMs: Long, nowNs: Long, shownNs: Long, ptsUs: Long, endUs: Long,
  ): HoldProgress {
    if (!isPlaying || nowNs < shownNs) return HoldProgress()
    val ageUs = (nowNs - shownNs) / 1000
    val advancedUs = positionMs * 1000 - ptsUs
    val lagUs = ageUs - advancedUs
    val tickUs = WATCH_MS * 1000
    if (ageUs >= 2 * tickUs && lagUs >= 2 * tickUs) return HoldProgress(stalled = true)
    if (advancedUs <= 0) return HoldProgress()
    if (kotlin.math.abs(lagUs) <= tickUs) return HoldProgress(endUs)
    // A single skewed reading cannot justify more wall-clock time. Keep progress already
    // observed on both clocks so releasing now doesn't trim the take back to one frame.
    return HoldProgress(minOf(endUs, positionMs * 1000, ptsUs + ageUs))
  }

  /**
   * The anchor settles once [SETTLE_NS] of moving picture has been shown, or when the picture
   * ended first (a fit take started in the final beat holds the last frame while the microphone
   * runs on).
   */
  fun settleDue(latestShownNs: Long, firstShownNs: Long, ended: Boolean): Boolean =
    firstShownNs != UNSET && (ended || latestShownNs - firstShownNs >= SETTLE_NS)

  /** A confirmed sample can cover the end of settling without another frame callback.
   * Only settle while that sample is still due, using the actual releases collected so far. */
  fun settleDuringHold(nowNs: Long, firstShownNs: Long, shownNs: Long, ptsUs: Long, sourceHoldEndUs: Long?): Boolean =
    sourceHoldEndUs != null && sourceHoldEndUs > ptsUs && settleDue(nowNs, firstShownNs, ended = false) &&
      nowNs - shownNs in 0 until (sourceHoldEndUs - ptsUs) * 1000

  /**
   * At a decoder transition a few late frames can arrive together before the output catches
   * up. Judge a shift by how long it lasts on screen, on the same time scale as the watchdog.
   */
  fun shiftedWhileSettling(estimates: List<Pair<Long, Long>>, firstShownNs: Long, anchorNs: Long): Boolean {
    val tolerance = VoiceoverTiming.driftToleranceMs(fps)
    var firstDriftNs = UNSET
    for ((shownNs, estimate) in VoiceoverTiming.settleWindow(estimates, firstShownNs, SETTLE_NS)) {
      if (kotlin.math.abs(estimate - anchorNs) / 1e6 <= tolerance) {
        firstDriftNs = UNSET
      } else if (firstDriftNs == UNSET) {
        firstDriftNs = shownNs
      } else if (shownNs - firstDriftNs >= 2 * WATCH_MS * 1_000_000) {
        return true
      }
    }
    return false
  }

  /** A playing tick: true when the picture has drifted on this tick and the one before. */
  fun tick(pictureMs: Double, startMs: Double, elapsedMs: Double): Boolean {
    drifts = if (VoiceoverTiming.drifted(pictureMs, startMs, elapsedMs, fps)) drifts + 1 else 0
    return drifts >= 2
  }

  /** At release: drifted now and on the last tick. */
  fun atRelease(pictureMs: Double, startMs: Double, elapsedMs: Double): Boolean =
    drifts >= 1 && VoiceoverTiming.drifted(pictureMs, startMs, elapsedMs, fps)

  companion object {
    const val UNSET = Long.MIN_VALUE
    const val WATCH_MS = 83L
    /** No moving frame this long after the press: playback stalled. */
    const val ANCHOR_TIMEOUT_NS = 1_000_000_000L
    /** Moving picture the anchor is settled over (VoiceoverTiming.settledAnchorNs). */
    const val SETTLE_NS = 1_000_000_000L
    /** Past [SETTLE_NS] after the first moving frame, frames that stopped before settling stall. */
    const val SETTLE_GRACE_NS = 250_000_000L
  }
}
