package expo.modules.pulseoverlay

import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.media3.common.GlObjectsProvider
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import androidx.media3.effect.PassthroughShaderProgram
import java.io.File
import java.util.concurrent.CancellationException

/** A screen recorder can hold a single picture across multiple caption or callout changes.
 * Index sample timestamps without decoding video. For each change falling between samples,
 * replay the preceding picture to the overlay compositor with the new presentation timestamp. */
@androidx.annotation.OptIn(UnstableApi::class)
internal class OverlayFrameTimes private constructor(
  val durationUs: Long,
  private val repeats: Map<Long, List<Long>>,
) : GlEffect {
  override fun isNoOp(inputWidth: Int, inputHeight: Int) = repeats.isEmpty()

  override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram =
    object : PassthroughShaderProgram() {
      private lateinit var listener: GlShaderProgram.OutputListener
      private var pending: Iterator<Long>? = null
      private var endPending = false

      override fun setOutputListener(outputListener: GlShaderProgram.OutputListener) {
        listener = outputListener
        super.setOutputListener(outputListener)
      }

      override fun queueInputFrame(provider: GlObjectsProvider, texture: GlTextureInfo, timeUs: Long) {
        pending = repeats[timeUs]?.iterator()
        super.queueInputFrame(provider, texture, timeUs)
      }

      override fun releaseOutputFrame(texture: GlTextureInfo) {
        val times = pending
        if (times != null && times.hasNext()) {
          listener.onOutputFrameAvailable(texture, times.next())
        } else {
          pending = null
          super.releaseOutputFrame(texture)
          if (endPending) {
            endPending = false
            super.signalEndOfCurrentInputStream()
          }
        }
      }

      override fun signalEndOfCurrentInputStream() {
        if (pending != null) endPending = true else super.signalEndOfCurrentInputStream()
      }

      override fun flush() {
        pending = null
        endPending = false
        super.flush()
      }
    }

  companion object {
    private const val SECOND_US = 1_000_000L
    private const val FPS = 30L

    // Count the output frames strictly before the eligible µs. Keep the nominal 30 fps
    // timestamp when possible, but never replay before the interval itself takes effect.
    private fun firstOutputFrameUs(boundaryUs: Long): Long {
      val framesBefore = (boundaryUs - 1) * FPS / SECOND_US
      val nearestUs = ((framesBefore + 1) * SECOND_US + FPS / 2) / FPS
      return maxOf(nearestUs, boundaryUs)
    }

    /** Memory grows with overlay boundaries, independently of the length or frame rate of the
     * recording. Samples may arrive in decode order (B-frames), so take a maximum per bucket. */
    fun read(input: File, frames: List<RasterInterval>, cancelled: () -> Boolean): OverlayFrameTimes {
      val extractor = MediaExtractor()
      try {
        extractor.setDataSource(input.path)
        val track = (0 until extractor.trackCount).first {
          extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
        }
        val format = extractor.getTrackFormat(track)
        val durationUs = format.getLong(MediaFormat.KEY_DURATION)
        val endpoints = frames.flatMap { listOf(it.startUs, it.endUs) }
          .filter { it > 0 && it < durationUs }.map(::firstOutputFrameUs)
          .filter { it < durationUs }.distinct().sorted()
        if (endpoints.isEmpty()) return OverlayFrameTimes(durationUs, emptyMap())

        val predecessors = LongArray(endpoints.size) { Long.MIN_VALUE }
        extractor.selectTrack(track)
        while (extractor.sampleTrackIndex >= 0) {
          if (cancelled()) throw CancellationException("Video export was cancelled.")
          val time = extractor.sampleTime
          val match = endpoints.binarySearch(time)
          val index = if (match >= 0) match else -match - 1
          if (index < endpoints.size) predecessors[index] = maxOf(predecessors[index], time)
          extractor.advance()
        }
        val repeats = mutableMapOf<Long, MutableList<Long>>()
        var previous = Long.MIN_VALUE
        endpoints.forEachIndexed { index, time ->
          previous = maxOf(previous, predecessors[index])
          if (previous != Long.MIN_VALUE && previous < time) {
            repeats.getOrPut(previous) { mutableListOf() }.add(time)
          }
        }
        return OverlayFrameTimes(durationUs, repeats)
      } finally {
        extractor.release()
      }
    }
  }
}
