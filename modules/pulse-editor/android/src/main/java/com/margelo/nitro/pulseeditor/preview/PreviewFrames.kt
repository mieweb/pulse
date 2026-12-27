package com.margelo.nitro.pulseeditor.preview

import kotlin.math.ceil
import kotlin.math.floor

/**
 * Frame math for the preview's seeks (plain Kotlin, checked on the JVM in android/jvm-tests).
 * A clip's place on the timeline: it starts at `startMs` and lasts `durationMs`, its window starts
 * `trimStartMs` into its file, it plays at `speed`, and its source frames are on `fps` (the
 * clip's average rate). `canvasFps` is the composition's frame rate.
 */
internal object PreviewFrames {
  // use-preview-transport.ts retries paused landings beyond FRAME_SLACK_MS.
  const val PAUSED_SLACK_MS = 50L

  /** A slow source's average frame grid can put a paused seek far before the request.
   * Move the player itself to the requested millisecond in that case. Narration starts
   * from its position, even when the next available picture is much later. */
  fun pausedTargetMs(requestMs: Double, frameMs: Long): Long =
    if (requestMs - frameMs > PAUSED_SLACK_MS) floor(requestMs).toLong() else frameMs

  /** The clip's frames come faster than the canvas's (sped up, or a higher frame rate): it plays on the canvas's grid. */
  fun spedPastCanvas(fps: Double, speed: Double, canvasFps: Double): Boolean =
    1000 / fps / speed < 1000 / canvasFps.coerceAtLeast(1.0) - 0.01

  /**
   * An exact seek lands on the first sample at or after its whole-ms target. A slower source
   * can leave more than one canvas interval before that sample (e.g. 24 fps on a 30 fps canvas).
   * For a fast source, only reuse an existing picture within one source interval: a second
   * source frame on the same canvas frame can show a different picture (#32).
   */
  fun matchesSeek(
    targetUs: Long, shownUs: Long, clipEndUs: Long, fps: Double, speed: Double, canvasFps: Double, reuse: Boolean,
    paused: Boolean = true,
  ): Boolean {
    // A wider gap needs a sample check, which preserves the requested time. During a drag
    // or playback there is no paused sample check and the picture can keep moving.
    if (paused && shownUs - targetUs > PAUSED_SLACK_MS * 1000) return false
    val sourceUs = (1_000_000 / fps / speed).toLong()
    val canvasUs = (1_000_000 / canvasFps.coerceAtLeast(1.0)).toLong()
    val windowUs = if (reuse) sourceUs else maxOf(sourceUs, canvasUs)
    // A wider window at a cut must never accept the next clip's picture.
    return shownUs >= targetUs - 1_000 && shownUs < minOf(clipEndUs, targetUs + windowUs)
  }

  /** After release the composition may already be seeking past the last drag picture. */
  fun timeoutPositionMs(scrubbing: Boolean, dragging: Boolean, dragMs: Double, compositionMs: Long): Double =
    if (scrubbing && dragging) dragMs else compositionMs.toDouble()

  /**
   * Where the frame showing at `timeMs` (inside the clip) starts on the timeline: the time a seek
   * goes to, since Media3's exact seek shows the first frame starting at or after it.
   *
   * Sped up past the canvas rate, the clip plays on the canvas's frame grid, counted from the
   * clip's start: merge keeps, for each canvas frame, the first source frame starting at or after
   * it, and a seek there shows that frame (the preview plays uncapped, PreviewComposition). The
   * clip's last canvas frame can start after its last source frame does: merge keeps no frame for
   * it and holds the one before, and a paused seek there draws nothing on Android (the composition
   * kept the frame it had before, #32). That seek goes one canvas frame earlier.
   */
  fun frameStartMs(
    timeMs: Double, startMs: Double, durationMs: Double, trimStartMs: Double, speed: Double, fps: Double, canvasFps: Double,
  ): Double {
    // The window's first frame (it starts on one).
    val first = ceil(trimStartMs * fps / 1000 - 1e-6)
    if (spedPastCanvas(fps, speed, canvasFps)) {
      val outputMs = 1000 / canvasFps.coerceAtLeast(1.0)
      val gridMs = startMs + floor((timeMs - startMs) / outputMs + 1e-6) * outputMs
      // The last source frame starting inside the window (which ends durationMs × speed into the file).
      val last = maxOf(first, ceil((trimStartMs + durationMs * speed) * fps / 1000 - 1e-6) - 1)
      val lastStartMs = startMs + (last * 1000 / fps - trimStartMs) / speed
      // No frame starts at or after this canvas frame: the previous one's frame is the picture.
      return if (lastStartMs >= gridMs - 1e-6) gridMs else maxOf(startMs, gridMs - outputMs)
    }
    val sourceMs = trimStartMs + (timeMs - startMs) * speed
    val frame = maxOf(first, floor(sourceMs * fps / 1000 + 1e-6))
    return startMs + (frame * 1000 / fps - trimStartMs) / speed
  }
}
