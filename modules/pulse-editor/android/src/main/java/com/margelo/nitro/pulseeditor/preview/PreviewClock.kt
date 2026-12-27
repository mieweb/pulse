package com.margelo.nitro.pulseeditor.preview

import kotlin.math.abs
import kotlin.math.roundToLong

/** Only the moving UI follows the player clock. A sparse frame PTS is not a playback clock.
 * Keep the exact paused picture unless a long hold would move the playhead away from the pause.
 */
internal fun previewClockMs(positionMs: Long, shownUs: Long, durationMs: Double, playing: Boolean, ended: Boolean): Double {
  val shownMs = shownUs / 1000.0
  return when {
    ended -> durationMs
    playing || shownUs < 0 || abs(shownMs - positionMs) > PreviewFrames.PAUSED_SLACK_MS -> positionMs.toDouble()
    else -> shownMs
  }.coerceIn(0.0, durationMs)
}

/** One playback period on Android's uptime clock. Never synthesize a media position. */
internal class PreviewProgress {
  private var deadlineMs = 0.0
  private var lastMs = 0.0

  fun start(nowMs: Long, positionMs: Double) {
    deadlineMs = nowMs.toDouble()
    lastMs = positionMs
  }

  // Keep fractional deadlines at 38 Hz and skip missed reads. A take still uses the
  // original 80 ms correction interval for its independently advancing recording clock.
  fun nextAt(nowMs: Long, recording: Boolean): Long {
    if (recording) deadlineMs = nowMs + 80.0
    else do { deadlineMs += 1000.0 / 38 } while (deadlineMs.roundToLong() <= nowMs)
    return deadlineMs.roundToLong()
  }

  fun shouldReport(positionMs: Double, recording: Boolean): Boolean {
    val changed = positionMs != lastMs
    lastMs = positionMs
    return recording || changed
  }
}
