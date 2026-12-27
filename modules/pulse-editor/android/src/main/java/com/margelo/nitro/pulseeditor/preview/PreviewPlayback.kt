package com.margelo.nitro.pulseeditor.preview

import kotlin.math.abs
import kotlin.math.roundToLong

/**
 * One uninterrupted period of playback on the main looper. A Media3 release is upstream of
 * effects. The TextureView callback is downstream. Neither is a hardware decoder drop count.
 * Keep constant space and emit one summary at pause, buffering, seek, rebuild or end.
 */
internal class PreviewPlayback(private val startMs: Long, private val startNs: Long) {
  private var released = 0
  private var drawn = 0
  private var byOrder = 0
  private var unmatched = 0
  private var skipped = 0
  private var lastPtsUs = -1L
  private var lastReleaseNs = startNs
  private var lastDrawNs = startNs
  private var maxPtsGapUs = 0L
  private var maxReleaseGapNs = 0L
  private var maxDrawGapNs = 0L
  private var maxGapAtMs = startMs
  private var lastDrawMs = startMs
  private var maxSkewUs = 0L
  private var probed = false
  private var probeCount = 0

  fun release(ptsUs: Long, releaseNs: Long) {
    if (releaseNs < startNs) return
    if (released > 0) maxPtsGapUs = maxOf(maxPtsGapUs, ptsUs - lastPtsUs)
    maxReleaseGapNs = maxOf(maxReleaseGapNs, releaseNs - lastReleaseNs)
    lastReleaseNs = releaseNs
    lastPtsUs = ptsUs
    released++
    probed = false
  }

  private fun measureGap(nowNs: Long) {
    if (nowNs - lastDrawNs > maxDrawGapNs) {
      maxDrawGapNs = nowNs - lastDrawNs
      maxGapAtMs = lastDrawMs
    }
  }

  fun draw(nowNs: Long, match: Int, ptsUs: Long?) {
    measureGap(nowNs)
    lastDrawNs = nowNs
    drawn++
    if (ptsUs == null) unmatched++ else {
      if (match < 0) byOrder++ else skipped += match
      lastDrawMs = ptsUs / 1000
    }
  }

  // Sample once per long gap, at most three per ordinary play. A take also needs evidence
  // for later long holds before its stall watchdog's second tick.
  fun probeDue(nowNs: Long, positionMs: Long, recording: Boolean): Boolean {
    if (lastPtsUs >= 0) maxSkewUs = maxOf(maxSkewUs, abs(positionMs * 1000 - lastPtsUs))
    if (probed || (!recording && probeCount >= 3)) return false
    if (nowNs - lastReleaseNs < (if (recording) 75 else 180) * 1_000_000L) return false
    probed = true
    probeCount++
    return true
  }

  fun summary(endMs: Long, nowNs: Long, rate: PreviewRate, state: Int): String {
    measureGap(nowNs) // Include a held final frame, even if no later frame ever arrives.
    val releaseGap = maxOf(maxReleaseGapNs, nowNs - lastReleaseNs) / 1_000_000
    return "playback startMs=$startMs endMs=$endMs elapsedMs=${(nowNs - startNs) / 1_000_000} " +
      "ratePercent=${rate.toTimeline(100)} state=$state released=$released drawn=$drawn " +
      "skipped=$skipped byOrder=$byOrder unmatched=$unmatched maxPtsGapUs=$maxPtsGapUs " +
      "maxReleaseGapMs=$releaseGap maxDrawGapMs=${maxDrawGapNs / 1_000_000} gapAtMs=$maxGapAtMs maxSkewUs=$maxSkewUs"
  }
}

/** Map sample neighbours to the same edited timeline as the preview's frame listener.
 * Never carry evidence into an adjacent clip, a generated still or a synthetic end hold. */
internal class PreviewSource(
  private val startMs: Double, motionMs: Double, private val trimStartMs: Double, private val speed: Double,
) {
  private val startUs = (startMs * 1000).roundToLong()
  private val endUs = ((startMs + motionMs) * 1000).roundToLong()

  fun sourceUs(timelineUs: Long): Long? = if (timelineUs in startUs until endUs)
    (trimStartMs * 1000 + (timelineUs - startUs) * speed).roundToLong() else null

  private fun timelineUs(sourceUs: Long) = startUs + ((sourceUs - trimStartMs * 1000) / speed).roundToLong()

  fun timeline(window: SourceFrameWindow): SourceFrameWindow {
    // A measured predecessor before the trim proves a gap up to the first retained sample.
    // It cannot itself be shown or held. Compare before retiming can round it into the clip.
    val trimmed = window.beforeUs != null && window.beforeUs < (trimStartMs * 1000).roundToLong()
    val before = if (trimmed) null else window.beforeUs?.let(::timelineUs)?.takeIf { it in startUs until endUs }
    val next = window.afterUs?.let(::timelineUs)
    val after = next?.takeIf { it in startUs until endUs }
    val end = if (after == null) (next ?: window.endUs?.let(::timelineUs))?.coerceAtMost(endUs) else null
    return SourceFrameWindow(before, after, end, leadingGapStartUs = startUs.takeIf { trimmed && after != null })
  }
}

/** The paused player seeks to the first sample at/after its target. The target, not the
 * potentially much later sample, remains the narration start. Never reuse a stale picture. */
internal fun SourceFrameWindow.confirmsSeek(targetUs: Long, positionMs: Long, shownUs: Long, fresh: Boolean): Boolean {
  if (!fresh || abs(positionMs * 1000 - targetUs) > 1_000) return false
  if (beforeUs == null) {
    return leadingGapStartUs != null && afterUs != null && targetUs in leadingGapStartUs until afterUs &&
      abs(shownUs - afterUs) <= 1_000
  }
  if (beforeUs > targetUs) return false
  val expected = when {
    beforeUs == targetUs -> beforeUs
    afterUs != null -> afterUs
    // The track or trim ended without a successor. The last real sample is the only valid
    // picture for the remainder. A declared duration without a fresh matching frame cannot pass.
    endUs != null && targetUs < endUs -> beforeUs
    else -> return false
  }
  return abs(shownUs - expected) <= 1_000
}

internal fun SourceFrameWindow.holdEndUs(framePtsUs: Long): Long? {
  val before = beforeUs ?: return null
  val end = afterUs ?: endUs ?: return null
  return end.takeIf { abs(framePtsUs - before) <= 1_000 && end - before > 100_000 }
}

/** A header duration or a different picture cannot predict the next moving frame. */
internal fun SourceFrameWindow.nextMotionUs(shownUs: Long): Long? =
  afterUs?.takeIf { beforeUs != null && abs(shownUs - beforeUs) <= 1_000 && it > shownUs }
