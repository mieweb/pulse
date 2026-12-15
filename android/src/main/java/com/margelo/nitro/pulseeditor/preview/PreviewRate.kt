package com.margelo.nitro.pulseeditor.preview

/** Media3 plays a retimed composition; JS, seeks, frames, and clip slots use draft time. */
internal enum class PreviewRate(private val multiplier: Int) {
  NORMAL(1), DOUBLE(2);

  fun toTimeline(playerTime: Long): Long = playerTime * multiplier
  fun toPlayer(timelineTime: Long): Long = timelineTime / multiplier
  fun applyTo(clipSpeed: Float): Float = clipSpeed * multiplier

  companion object {
    fun from(rate: Double): PreviewRate = if (rate == 2.0) DOUBLE else NORMAL
  }
}
