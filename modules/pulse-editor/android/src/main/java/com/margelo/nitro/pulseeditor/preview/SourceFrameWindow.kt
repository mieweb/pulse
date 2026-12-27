package com.margelo.nitro.pulseeditor.preview

/**
 * Presentation times either side of a position. The frame at [beforeUs] can stay up until
 * [afterUs]. A mapped [leadingGapStartUs] marks a trim between measured samples.
 * Neither that boundary nor [endUs] is a picture.
 */
internal data class SourceFrameWindow(
  val beforeUs: Long?, val afterUs: Long?, val endUs: Long?, val leadingGapStartUs: Long? = null,
) {
  val gapUs: Long? get() {
    val start = beforeUs ?: return null
    return (afterUs ?: endUs)?.minus(start)
  }

  companion object {
    private const val MAX_SAMPLES = 240
    private const val REORDER_LOOKAHEAD = 16

    /**
     * Start at the preceding sync sample. Extractors return decode order, so a future timestamp
     * can precede B frames on either side of the target. Keep the two neighbours in presentation
     * order and read ahead past the target. A read limit is inconclusive, never evidence of EOF.
     * [nextUs] returns null only when the extractor reaches the end of the selected track.
     */
    inline fun read(targetUs: Long, durationUs: Long?, nextUs: () -> Long?): SourceFrameWindow? {
      var before: Long? = null
      var after: Long? = null
      var ahead = 0
      for (i in 0 until MAX_SAMPLES) {
        val pts = nextUs()
        if (pts == null) {
          if (before == null && after == null) return null
          return SourceFrameWindow(before, after, durationUs?.takeIf { after == null && it > targetUs })
        }
        if (pts < 0) continue // Edit-list preroll, as in Conform.
        if (pts <= targetUs) {
          before = maxOf(before ?: pts, pts)
          ahead = 0
        } else {
          after = minOf(after ?: pts, pts)
          if (++ahead > REORDER_LOOKAHEAD) return SourceFrameWindow(before, after, null)
        }
      }
      return null
    }
  }
}
