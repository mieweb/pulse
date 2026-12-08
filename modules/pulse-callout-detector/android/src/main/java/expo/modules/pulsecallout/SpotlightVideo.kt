package expo.modules.pulsecallout

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.nio.ByteBuffer
import java.util.concurrent.CancellationException

internal object SpotlightMatcher {
  init { System.loadLibrary("pulse_spotlight") }
  external fun create(buffer: ByteBuffer, offset: Int, w: Int, h: Int, row: Int, pixel: Int, x: Double, y: Double): Long
  external fun locate(handle: Long, buffer: ByteBuffer, offset: Int, w: Int, h: Int, row: Int, pixel: Int, reference: Boolean): DoubleArray?
  external fun destroy(handle: Long)
}

/** The normalized axes seen by the user are upright. Match in the native decoded Y plane. */
private fun rotated(x: Double, y: Double, degrees: Int) = when ((degrees % 360 + 360) % 360) {
  90 -> 1.0 - y to x
  180 -> 1.0 - x to 1.0 - y
  270 -> y to 1.0 - x
  else -> x to y
}

private data class Frame(val pts: Long, val pixels: ByteBuffer, val offset: Int, val w: Int,
                         val h: Int, val row: Int, val pixel: Int, val rotation: Int) {
  /** Only seek preroll requires retaining a frame after its decoder buffer is released.
   * Reuse a single backing buffer until we reach the sample displayed at the requested time. */
  fun retain(old: ByteBuffer?): Frame {
    val count = (h - 1) * row + (w - 1) * pixel + 1
    val copy = old?.takeIf { it.capacity() >= count } ?: ByteBuffer.allocateDirect(count)
    val view = pixels.duplicate()
    view.position(offset)
    view.limit(offset + count)
    copy.clear()
    copy.put(view)
    copy.flip()
    return copy(pixels = copy, offset = 0)
  }
}

internal object SpotlightVideo {
  fun track(uri: Uri, startMs: Double, endMs: Double, referenceMs: Double, x: Double, y: Double,
            current: () -> Boolean, firstResult: () -> Unit = {}): List<Double> {
    require(uri.scheme == "file" && uri.path != null) { "A local recording is required." }
    require(startMs >= 0 && endMs.isFinite() && referenceMs >= startMs && referenceMs < endMs &&
            x in 0.0..1.0 && y in 0.0..1.0) { "Select a point and a frame inside the spotlight." }
    val file = uri.path!!
    // Use the complete µs interval with inclusive start and exclusive end.
    val start = kotlin.math.floor(startMs * 1000).toLong()
    val reference = kotlin.math.floor(referenceMs * 1000).toLong()
    val end = kotlin.math.ceil(endMs * 1000).toLong()
    var matcher = 0L
    var referencePts = Long.MIN_VALUE
    try {
      frames(file, reference, end, current) { frame ->
        val (sx, sy) = rotated(x, y, -frame.rotation)
        matcher = SpotlightMatcher.create(frame.pixels, frame.offset, frame.w, frame.h, frame.row, frame.pixel, sx, sy)
        referencePts = frame.pts
        false
      }
      check(matcher != 0L) { "The selected video frame could not be read." }
      val result = ArrayList<Double>()
      frames(file, start, end, current) { frame ->
        check(result.size < 36_000 * 5) { "Shorten the spotlight to track fewer than 36,001 video frames." }
        val p = checkNotNull(SpotlightMatcher.locate(matcher, frame.pixels, frame.offset,
            frame.w, frame.h, frame.row, frame.pixel, referencePts == frame.pts))
        val (px, py) = rotated(p[0], p[1], frame.rotation)
        if (result.isEmpty()) firstResult()
        result.add(frame.pts / 1000.0)
        result.add(px)
        result.add(py)
        result.add(p[2])
        result.add(p[3])
        true
      }
      check(result.isNotEmpty()) { "The video frames could not be read." }
      return result
    } finally {
      if (matcher != 0L) SpotlightMatcher.destroy(matcher)
    }
  }

  private fun frames(file: String, fromUs: Long, toUs: Long, current: () -> Boolean,
                     consume: (Frame) -> Boolean) {
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    try {
      extractor.setDataSource(file)
      val index = (0 until extractor.trackCount).first {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
      }
      extractor.selectTrack(index)
      val origin = extractor.sampleTime
      val format = extractor.getTrackFormat(index)
      if (format.containsKey(MediaFormat.KEY_DURATION)) {
        require(fromUs < format.getLong(MediaFormat.KEY_DURATION)) { "Select a frame inside the video." }
      }
      val mime = checkNotNull(format.getString(MediaFormat.KEY_MIME))
      val rotation = if (format.containsKey(MediaFormat.KEY_ROTATION)) format.getInteger(MediaFormat.KEY_ROTATION) else 0
      format.setInteger(MediaFormat.KEY_ROTATION, 0)
      format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
      extractor.seekTo(origin + fromUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      val decoder = MediaCodec.createDecoderByType(mime)
      codec = decoder
      decoder.configure(format, null, null, 0)
      decoder.start()
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var held: Frame? = null
      while (current()) {
        if (!inputDone) {
          val input = decoder.dequeueInputBuffer(5000)
          if (input >= 0) {
            val buffer = checkNotNull(decoder.getInputBuffer(input))
            val n = extractor.readSampleData(buffer, 0)
            if (n < 0) {
              decoder.queueInputBuffer(input, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              decoder.queueInputBuffer(input, 0, n, extractor.sampleTime, 0)
              extractor.advance()
            }
          }
        }
        val out = decoder.dequeueOutputBuffer(info, 5000)
        if (out < 0) continue
        try {
          if (info.size > 0) {
            val pts = info.presentationTimeUs - origin
            if (pts >= toUs) {
              held?.let(consume)
              return
            }
            val image = checkNotNull(decoder.getOutputImage(out)) { "Decoder did not supply a luminance plane." }
            image.use {
              val plane = it.planes.first()
              val crop = it.cropRect
              val frame = Frame(pts, plane.buffer, plane.buffer.position() + crop.top * plane.rowStride + crop.left * plane.pixelStride,
                  crop.width(), crop.height(), plane.rowStride, plane.pixelStride, rotation)
              if (pts < fromUs) {
                held = frame.retain(held?.pixels)
              } else {
                val previous = held
                held = null
                if (pts > fromUs && previous != null && !consume(previous)) return
                if (!consume(frame)) return
              }
            }
          }
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
            held?.let(consume)
            return
          }
        } finally {
          decoder.releaseOutputBuffer(out, false)
        }
      }
      throw CancellationException("Tracking was cancelled.")
    } finally {
      try { codec?.release() } finally { extractor.release() }
    }
  }
}
