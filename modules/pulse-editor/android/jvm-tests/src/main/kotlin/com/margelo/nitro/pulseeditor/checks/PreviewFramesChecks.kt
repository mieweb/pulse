package com.margelo.nitro.pulseeditor.checks

import com.margelo.nitro.pulseeditor.preview.PreviewFrames
import com.margelo.nitro.pulseeditor.preview.PreviewRate
import com.margelo.nitro.pulseeditor.preview.PreviewProgress
import com.margelo.nitro.pulseeditor.preview.previewClockMs
import kotlin.math.abs
import kotlin.math.floor
import kotlin.system.exitProcess

/** PreviewFrames: where the preview's seeks go (#32: the last canvas frame of a sped-up clip). */
private var failures = 0
private var count = 0

private fun check(name: String, ok: Boolean, detail: String = "") {
  count++
  if (ok) println("ok $name") else { failures++; println("FAIL $name $detail") }
}

private fun near(a: Double, b: Double) = abs(a - b) < 1e-6

fun main() {
  run {
    val progress = PreviewProgress()
    progress.start(1000, 22_000.0)
    var now = 1000L
    repeat(38) { now = progress.nextAt(now, recording = false) }
    check("38 reads occupy one second without rounding drift", now == 2000L)
    check("a missed deadline skips ahead without a burst", progress.nextAt(2120, false) == 2132L)
    check("play starts with an immediate report, no duplicate tick", !progress.shouldReport(22_000.0, false))
    check("a changed clock reports once", progress.shouldReport(22_001.0, false) && !progress.shouldReport(22_001.0, false))
    check("a new play resets the last position", run {
      progress.start(5000, 30.0)
      !progress.shouldReport(30.0, false) && progress.nextAt(5000, false) == 5026L
    })
    check("recording keeps periodic anchors", progress.nextAt(5100, true) == 5180L && progress.shouldReport(30.0, true))
  }
  run {
    fun at(position: Long, shown: Long, playing: Boolean = true, ended: Boolean = false) =
      previewClockMs(position, shown, 26_450.0, playing, ended)
    check("playing clock moves across held frames", at(22_099, 21_935_110) == 22_099.0 && at(22_179, 21_935_110) == 22_179.0)
    check("playing clock ignores a future seek sample", at(22_099, 22_960_277) == 22_099.0)
    check("a nearby paused picture stays exact", at(22_919, 22_960_277, false) == 22_960.277)
    check("paused seek in a hold keeps the selected time", at(22_099, 22_960_277, false) == 22_099.0)
    check("end and a late picture stay at the draft end", at(26_520, 25_600_000, false, true) == 26_450.0)
    check("clock before first picture is clamped", at(-1, Long.MIN_VALUE, false) == 0.0)
  }
  val f = 1000 / 30.0
  // The frame a seek to `at` shows in a clip at 0 (first source frame starting at or after it).
  fun shown(at: Double, speed: Double) = kotlin.math.ceil(floor(at) * speed / f - 1e-6).toInt()
  // The frame merge keeps for the clip's last canvas frame: the first source frame at or after the
  // last canvas frame that has one, in a window of `durationMs` (no start trim).
  fun mergeLast(durationMs: Double, speed: Double): Int {
    val lastFrame = kotlin.math.ceil(durationMs * speed / f - 1e-6).toInt() - 1
    var n = floor((durationMs - 1e-9) / f).toInt()
    while (n * f > lastFrame * f / speed + 1e-6) n--
    return kotlin.math.ceil(n * f * speed / f - 1e-6).toInt()
  }
  // Pixel 1.1x e: window 50180 ms; its last canvas frame (50166.67) starts after frame 1655
  // (50151.52), the last: the seek goes a canvas frame earlier, where merge keeps 1655.
  run {
    val at = PreviewFrames.frameStartMs(50166.67, 0.0, 50180.0, 0.0, 1.1, 30.0, 30.0)
    check("1.1x e: a canvas frame earlier", near(at, 1504 * f), "got $at")
    check("1.1x e: shows 1655", shown(at, 1.1) == 1655, "got ${shown(at, 1.1)}")
    val mid = PreviewFrames.frameStartMs(30010.0, 0.0, 50180.0, 0.0, 1.1, 30.0, 30.0)
    check("1.1x mid: canvas grid unchanged", near(mid, 900 * f), "got $mid")
  }
  // Pixel 1.1x d: endMs 56000 -> timeline 50909, lastFrameAt 50900 -> 1679, as play and export.
  run {
    val at = PreviewFrames.frameStartMs(50900.0, 0.0, 50909.0, 0.0, 1.1, 30.0, 30.0)
    check("1.1x d: shows 1679", shown(at, 1.1) == 1679, "got $at -> ${shown(at, 1.1)}")
  }
  // Emulator: two source frames (1980 at 60000, 1981 at 60030.3) before the last canvas frame
  // (60033.3), which has none: merge ends on 1980.
  run {
    val at = PreviewFrames.frameStartMs(60033.4, 0.0, 60050.0, 0.0, 1.1, 30.0, 30.0)
    check("1.1x two frames in the last canvas frame: 1980", shown(at, 1.1) == 1980, "got $at -> ${shown(at, 1.1)}")
  }
  // 1.25x with a trimmed start and a slot later on the timeline: source 1000..11062.5 (frames
  // 30..331); the last canvas frame (8033.33 in) starts after 331 (8026.67): one earlier, 8000.
  run {
    val trim = 1000.0
    val at = PreviewFrames.frameStartMs(5000.0 + 8049.0, 5000.0, 8050.0, trim, 1.25, 30.0, 30.0)
    check("1.25x end with start trim: a canvas frame earlier", near(at, 13000.0), "got $at")
    check("1.25x clip start: its first frame", near(PreviewFrames.frameStartMs(5000.0, 5000.0, 8050.0, trim, 1.25, 30.0, 30.0), 5000.0))
  }
  // Every end at 1.1x to 2x: the last canvas frame's seek shows the frame merge ends on, and
  // every seek stays on the grid at or before the time.
  run {
    var ok = true
    var detail = ""
    for (speed in listOf(1.1, 1.2, 1.25, 1.5, 2.0)) for (endFrame in 100..400) {
      val dur = floor(endFrame * f / speed + 1e-6)
      val at = PreviewFrames.frameStartMs(dur - 0.5, 0.0, dur, 0.0, speed, 30.0, 30.0)
      if (shown(at, speed) != mergeLast(dur, speed)) { ok = false; detail = "speed $speed end $endFrame: ${shown(at, speed)} vs ${mergeLast(dur, speed)}" }
      var t = 0.0
      while (t < dur) {
        val g = PreviewFrames.frameStartMs(t, 0.0, dur, 0.0, speed, 30.0, 30.0)
        if (g > t + 1e-6 || g < t - 2 * f - 1e-6) ok = false
        t += 7.0
      }
    }
    check("sped clips: the last canvas frame shows merge's last frame", ok, detail)
  }
  // 1x is unchanged: the frame containing the time.
  run {
    val at = PreviewFrames.frameStartMs(50180.0, 0.0, 50190.0, 0.0, 1.0, 30.0, 30.0)
    check("1x: frame containing the time", near(at, 1505 * f), "got $at")
    check("1x: not sped past canvas", !PreviewFrames.spedPastCanvas(30.0, 1.0, 30.0))
    check("1.1x: sped past canvas", PreviewFrames.spedPastCanvas(30.0, 1.1, 30.0))
  }
  // A rate switch uses the original draft clock even through edited clips, holds, and narration.
  run {
    val fast = PreviewRate.from(2.0)
    val normal = PreviewRate.from(1.0)
    check("2x composes with the speed of each source interval", listOf(0.5f, 1f, 2f).map(fast::applyTo) == listOf(1f, 2f, 4f))
    check("holds and audio gaps span the same draft time", fast.toTimeline(fast.toPlayer(1_234_000)) == 1_234_000L)
    // Media3 accepts whole milliseconds. An odd playhead loses at most a millisecond on entering.
    val entered = fast.toPlayer(2_301)
    val released = fast.toTimeline(entered + 750)
    check("750 ms held advances 1500 draft ms and releases in place", released == 3_800L && normal.toPlayer(released) == released)
    for (hundredths in 50..300) {
      val selected = PreviewRate.from(hundredths / 100.0)
      // Start ten minutes into a draft, including edited video, held pictures, and narration.
      val draftUs = 600_123_456L
      val inPlayer = selected.toPlayer(draftUs)
      val landed = selected.toTimeline(inPlayer)
      val advanced = selected.toTimeline(inPlayer + 750_000) - landed
      check("rate ${hundredths / 100.0} preserves draft timing and edit speed",
        draftUs - landed in 0..3 && abs(advanced - 7_500L * hundredths) <= 1 &&
          abs(selected.applyTo(1.25f) - 1.25 * hundredths / 100) < 0.000001)
    }
    check("custom rates round to hundredths", PreviewRate.from(1.236) == PreviewRate.from(1.24) &&
      PreviewRate.from(0.504) == PreviewRate.from(0.50))
    check("invalid preview rates return normal playback",
      listOf(-1.0, 0.49, 3.01, Double.NaN, Double.NEGATIVE_INFINITY, Double.POSITIVE_INFINITY).all { PreviewRate.from(it) == normal })
  }
  println("$count checks, $failures failed")
  if (failures > 0) exitProcess(1)
}
