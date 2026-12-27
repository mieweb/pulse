package com.margelo.nitro.pulseeditor.checks

import com.margelo.nitro.pulseeditor.preview.PreviewFrames
import com.margelo.nitro.pulseeditor.preview.PreviewRate
import com.margelo.nitro.pulseeditor.preview.PreviewProgress
import com.margelo.nitro.pulseeditor.preview.PreviewSource
import com.margelo.nitro.pulseeditor.preview.PreviewPlayback
import com.margelo.nitro.pulseeditor.preview.SourceFrameWindow
import com.margelo.nitro.pulseeditor.preview.previewClockMs
import com.margelo.nitro.pulseeditor.preview.confirmsSeek
import com.margelo.nitro.pulseeditor.preview.holdEndUs
import com.margelo.nitro.pulseeditor.preview.nextMotionUs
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
  val f = 1000 / 30.0
  // A final seek to 22.632 s supersedes the drag layer's 24.355 s picture. Reporting
  // that old position after release sends the JS transport back through the same seek.
  run {
    fun timeout(scrubbing: Boolean, dragging: Boolean) =
      PreviewFrames.timeoutPositionMs(scrubbing, dragging, 24_355.0, 22_632)
    check("drag under the finger stays on its own picture", timeout(true, true) == 24_355.0)
    check("released drag hands back the composition position", timeout(false, true) == 22_632.0)
    check("scrub without a layer uses the composition", timeout(true, false) == 22_632.0)
    check("ordinary paused seek uses the composition", timeout(false, false) == 22_632.0)
  }
  // A seek near 22.63 s on a 24.382 fps source in a 30 fps draft. The sample times
  // below are synthetic; a valid sample can arrive beyond the old 33 ms window.
  run {
    val target = 22_632_000L
    fun matches(offsetUs: Long, fps: Double = 24.382, speed: Double = 1.0, reuse: Boolean = false, end: Long = 26_450_000) =
      PreviewFrames.matchesSeek(target, target + offsetUs, end, fps, speed, 30.0, reuse)
    check("slow source: resolve and reuse the frame 39 ms after the target", matches(39_000) && matches(39_000, reuse = true))
    check("slow source: reject the next frame and the previous seek", !matches(42_000) && !matches(-2_000))
    check("slow source: never resolve on the next clip", !matches(39_000, end = target + 39_000))
    check("retimed source: allow 50 ms but require sample evidence beyond it",
      matches(50_000, 30.0, 0.5) && !matches(50_001, 30.0, 0.5))
    check("30 fps: keep the whole-ms tolerance and canvas window", matches(-1_000, 30.0) && !matches(34_000, 30.0))
    check("fast source: keep the narrower reuse guard", matches(25_000, 60.0) && !matches(25_000, 60.0, reuse = true))
  }
  // At an average 1 fps, the next actual picture can be much later than the requested time.
  run {
    val target = 1_000_000L
    val shown = 1_800_000L
    fun matches(pts: Long, reuse: Boolean = false, paused: Boolean = true) =
      PreviewFrames.matchesSeek(target, pts, 6_000_000, 1.0, 1.0, 30.0, reuse, paused)
    check("1 fps: ordinary frame still lands immediately", matches(target) && matches(target, reuse = true))
    check("1 fps: neither a fresh nor cached later picture can move the paused playhead", !matches(shown) && !matches(shown, reuse = true))
    check("1 fps: active scrub can advance within its source interval", matches(shown, paused = false) && !matches(2_000_000, paused = false))
    val samples = SourceFrameWindow(0, shown, null)
    check("1 fps: confirm the fresh successor at the requested clock position",
      samples.confirmsSeek(target, 1000, shown, true) && !samples.confirmsSeek(target, 1800, shown, true) &&
        !samples.confirmsSeek(target, 1000, shown, false))
    fun paused(atMs: Double, fps: Double) = PreviewFrames.pausedTargetMs(atMs,
      floor(PreviewFrames.frameStartMs(atMs, 0.0, 6000.0, 0.0, 1.0, fps, 30.0)).toLong())
    val offGrid = paused(1500.0, 1.0)
    check("1 fps: seek the player to 1.5 s instead of the 1 s grid", offGrid == 1500L)
    check("1 fps: the same 1.8 s picture cannot confirm the wrong clock",
      samples.confirmsSeek(offGrid * 1000, 1500, shown, true) && !samples.confirmsSeek(offGrid * 1000, 1000, shown, true))
    check("paused seek: keep ordinary alignment within the transport tolerance",
      paused(1499.0, 30.0) == 1466L && paused(1050.0, 1.0) == 1000L)
    check("paused seek: preserve whole milliseconds outside the tolerance",
      paused(1051.9, 1.0) == 1051L && paused(5500.0, 1.0) == 5500L)
  }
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
  run {
    // Synthetic sample neighbours around the Galaxy's 22.099 s seek. Never infer timestamps
    // from the reported average rate or let a seek across a cut supply the answer.
    val clip = PreviewSource(20_828.0, 5_622.0, 0.0, 1.0)
    val target = 22_099_000L
    val shown = 22_960_277L
    val samples = clip.timeline(SourceFrameWindow(1_108_000, 2_132_277, null))
    check("source conversion excludes the next clip", clip.sourceUs(target) == 1_271_000L && clip.sourceUs(26_450_000) == null)
    check("exact seek confirms a later actual sample", samples.confirmsSeek(target, 22_099, shown, true))
    check("stale cached picture cannot satisfy a seek", !samples.confirmsSeek(target, 22_099, shown, false))
    check("different sample or resumed player cannot satisfy it",
      !samples.confirmsSeek(target, 22_099, shown + 2_000, true) && !samples.confirmsSeek(target, 22_430, shown, true))
    check("exactly on the earlier sample must keep that frame",
      !samples.confirmsSeek(21_936_000, 21_936, shown, true) && samples.confirmsSeek(21_936_000, 21_936, 21_936_000, true))
    check("only the measured frame can be held", samples.holdEndUs(21_936_000) == shown && samples.holdEndUs(21_910_000) == null)
    val paused = SourceFrameWindow(22_960_277, 23_307_455, null)
    check("press inside an already displayed hold waits for the next actual sample",
      paused.nextMotionUs(22_960_277) == 23_307_455L && paused.nextMotionUs(21_930_666) == null)
    check("track duration alone never predicts movement",
      SourceFrameWindow(25_607_200, null, 26_447_000).nextMotionUs(25_607_200) == null)
    val tail = SourceFrameWindow(25_607_200, null, 26_447_000)
    check("Galaxy final seek accepts the fresh last sample", tail.confirmsSeek(26_405_000, 26_405, 25_607_200, true))
    check("a stale frame or a target at the end is not a final sample match",
      !tail.confirmsSeek(26_405_000, 26_405, 25_607_200, false) &&
        !tail.confirmsSeek(26_447_000, 26_447, 25_607_200, true))
    check("incomplete sample data cannot authorize a final hold",
      !SourceFrameWindow(25_607_200, null, null).confirmsSeek(26_405_000, 26_405, 25_607_200, true))
    val trimmed = PreviewSource(1_500.0, 500.0, 300.0, 2.0)
    val clipped = trimmed.timeline(SourceFrameWindow(600_000, 1_800_000, null))
    check("edited clip maps a trim and speed", trimmed.sourceUs(1_650_000) == 600_000L && clipped.beforeUs == 1_650_000L)
    check("a frame past the cut is no match", clipped.afterUs == null && !clipped.confirmsSeek(1_700_000, 1_700, 2_250_000, true))
    check("a measured hold ends at the cut", clipped.holdEndUs(1_650_000) == 2_000_000L)
    check("unavailable neighbours cannot confirm a seek", !SourceFrameWindow(null, shown, null).confirmsSeek(target, 22_099, shown, true))
  }
  run {
    // Trimming 1 s off [0, 1.8 s] leaves the first retained picture at 0.8 s.
    val source = PreviewSource(0.0, 5000.0, 1000.0, 1.0)
    val gap = source.timeline(SourceFrameWindow(0, 1_800_000, null))
    check("trimmed gap: confirm at the cut and inside the gap",
      gap.confirmsSeek(0, 0, 800_000, true) && gap.confirmsSeek(501_000, 501, 800_000, true))
    check("trimmed gap: require fresh matching picture and clock",
      !gap.confirmsSeek(501_000, 501, 800_000, false) && !gap.confirmsSeek(501_000, 501, 0, true) &&
        !gap.confirmsSeek(501_000, 800, 800_000, true))
    check("trimmed gap: neither the removed picture nor the cut is a hold",
      gap.beforeUs == null && gap.holdEndUs(0) == null && gap.nextMotionUs(0) == null && gap.gapUs == null)
    check("trimmed gap: require both measured neighbours",
      !source.timeline(SourceFrameWindow(null, 1_800_000, null)).confirmsSeek(501_000, 501, 800_000, true) &&
        !source.timeline(SourceFrameWindow(0, null, 6_000_000)).confirmsSeek(501_000, 501, 800_000, true))
    val retimed = PreviewSource(2000.0, 500.0, 1000.0, 2.0)
    val first = retimed.timeline(SourceFrameWindow(999_999, 1_800_000, null))
    check("trimmed gap: retiming cannot round a removed sample into the clip",
      first.beforeUs == null && first.confirmsSeek(2_000_000, 2000, 2_400_000, true) &&
        !first.confirmsSeek(1_999_000, 1999, 2_400_000, true))
    val pastCut = retimed.timeline(SourceFrameWindow(0, 2_000_000, null))
    check("trimmed gap: a successor at the next cut cannot confirm the seek",
      !pastCut.confirmsSeek(2_100_000, 2100, 2_500_000, true))
  }
  run {
    val segment = PreviewPlayback(22_000, 1_000_000_000)
    segment.release(22_010_000, 1_010_000_000)
    segment.draw(1_028_000_000, 0, 22_010_000)
    check("avoid normal cadence probes", !segment.probeDue(1_085_000_000, 22_085, false))
    check("probe a long hold only once", segment.probeDue(1_200_000_000, 22_200, false) &&
      !segment.probeDue(1_380_000_000, 22_380, false))
    segment.release(22_960_000, 1_960_000_000)
    segment.draw(1_978_000_000, 2, 22_960_000)
    segment.draw(1_986_000_000, -1, null)
    segment.draw(1_994_000_000, -1, 22_976_000)
    val line = segment.summary(23_000, 2_000_000_000, PreviewRate.NORMAL, 3)
    check("separate release, PTS, draw, skips and order matches",
      listOf("maxPtsGapUs=950000", "maxReleaseGapMs=950", "maxDrawGapMs=950", "gapAtMs=22010",
        "skipped=2", "byOrder=1", "unmatched=1").all { line.contains(it) }, line)
    val next = PreviewPlayback(0, 0)
    check("takes check potential holds before ordinary playback", next.probeDue(80_000_000, 80, true))
    check("empty playback counts the held tail and resets old stats",
      next.summary(800, 800_000_000, PreviewRate.NORMAL, 4).let { "maxDrawGapMs=800" in it && "skipped=0" in it })
  }
  println("$count checks, $failures failed")
  if (failures > 0) exitProcess(1)
}
