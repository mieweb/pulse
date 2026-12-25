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
  external fun sceneMotion(handle: Long): DoubleArray
  external fun recentFrame(handle: Long): Int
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
                         val h: Int, val row: Int, val pixel: Int, val rotation: Int)

internal object SpotlightVideo {
  fun track(uri: Uri, startMs: Double, endMs: Double, referenceMs: Double, x: Double, y: Double,
            current: () -> Boolean, includeReferences: Boolean = false, includeMotion: Boolean = false, firstResult: () -> Unit = {}): List<Double> {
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
      val stride = (if (includeReferences) 6 else 5) + (if (includeMotion) 5 else 0)
      val result = ArrayList<Double>()
      frames(file, start, end, current) { frame ->
        check(result.size < 36_000 * stride) { "Shorten the spotlight to track fewer than 36,001 video frames." }
        val recent = if (includeReferences && frame.pts != referencePts) SpotlightMatcher.recentFrame(matcher) else -1
        val p = checkNotNull(SpotlightMatcher.locate(matcher, frame.pixels, frame.offset,
            frame.w, frame.h, frame.row, frame.pixel, referencePts == frame.pts))
        if (p.size == 8 && result.size >= stride) {
          // The next decoded picture confirmed the previous PTS at its own position.
          val (prevX, prevY) = rotated(p[4], p[5], frame.rotation)
          val i = result.size - stride + 1
          result[i] = prevX
          result[i + 1] = prevY
          result[i + 2] = p[6]
          result[i + 3] = p[7]
        }
        val (px, py) = rotated(p[0], p[1], frame.rotation)
        if (result.isEmpty()) firstResult()
        result.add(frame.pts / 1000.0)
        result.add(px)
        result.add(py)
        result.add(p[2])
        result.add(p[3])
        if (includeReferences) result.add(recent.toDouble())
        if (includeMotion) {
          val m = SpotlightMatcher.sceneMotion(matcher)
          val (dx, dy) = rotated(0.5 + m[0], 0.5 + m[1], frame.rotation)
          result.addAll(listOf(dx - 0.5, dy - 0.5, m[2], m[3], m[4]))
        }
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
      // Keep one decoder-owned output until the next PTS. At a shared timestamp
      // only its last picture is displayed; it must not confirm its own return.
      var heldIndex = -1
      var heldPts = Long.MIN_VALUE
      fun consumeHeld(): Boolean {
        if (heldIndex < 0) return true
        val image = checkNotNull(decoder.getOutputImage(heldIndex)) { "Decoder did not supply a luminance plane." }
        return image.use {
          val plane = it.planes.first()
          val crop = it.cropRect
          consume(Frame(heldPts, plane.buffer, plane.buffer.position() + crop.top * plane.rowStride + crop.left * plane.pixelStride,
              crop.width(), crop.height(), plane.rowStride, plane.pixelStride, rotation))
        }
      }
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
            if (pts > heldPts && pts > fromUs && !consumeHeld()) return
            if (pts >= toUs) return
            if (heldIndex >= 0) decoder.releaseOutputBuffer(heldIndex, false)
            heldIndex = out
            heldPts = pts
          }
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
            consumeHeld()
            return
          }
        } finally {
          if (out != heldIndex) decoder.releaseOutputBuffer(out, false)
        }
      }
      throw CancellationException("Tracking was cancelled.")
    } finally {
      try { codec?.release() } finally { extractor.release() }
    }
  }
}
