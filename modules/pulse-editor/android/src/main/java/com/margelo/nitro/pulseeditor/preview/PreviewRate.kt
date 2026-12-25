package com.margelo.nitro.pulseeditor.preview

import kotlin.math.roundToInt

/** Media3 plays a retimed composition; JS, seeks, frames, and clip slots use draft time.
 * Store hundredths so repeated conversions use the same ratio in milliseconds and microseconds. */
@JvmInline
internal value class PreviewRate private constructor(private val hundredths: Int) {
  fun toTimeline(playerTime: Long): Long = playerTime * hundredths / 100
  fun toPlayer(timelineTime: Long): Long = timelineTime * 100 / hundredths
  fun applyTo(clipSpeed: Float): Float = clipSpeed * (hundredths / 100f)

  companion object {
    val NORMAL = PreviewRate(100)

    fun from(rate: Double): PreviewRate =
      if (rate in 0.5..3.0) PreviewRate((rate * 100).roundToInt()) else NORMAL
  }
}
