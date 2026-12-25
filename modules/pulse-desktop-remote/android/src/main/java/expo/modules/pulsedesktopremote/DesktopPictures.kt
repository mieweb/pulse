package expo.modules.pulsedesktopremote

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.SystemClock
import java.nio.ByteBuffer

// An MP4 can store 0, 300, 100, 200 ms in that order. If a cut at 250 ms
// crosses that dependency, the 300 ms picture must be decoded but never shown.
// Inspect timestamps from the preceding keyframe without copying sample data.
internal fun crossesCut(source: MediaExtractor, motionUs: Long): Boolean {
  val first = source.sampleTime
  if (motionUs <= 0 || first < 0) return false
  val cut = first + motionUs
  val format = source.getTrackFormat(source.sampleTrackIndex)
  if (format.containsKey(MediaFormat.KEY_DURATION) && motionUs >= format.getLong(MediaFormat.KEY_DURATION)) return false
  try {
    source.seekTo(cut - 1, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
    var passed = false
    while (source.sampleTime >= 0) {
      if (source.sampleTime >= cut) passed = true
      else if (passed) return true
      if (!source.advance()) break
    }
    return false
  } finally {
    source.seekTo(first, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
  }
}

// Route decoded pictures directly into an AVC encoder. Only this exceptional
// cut needs another encode. The muxer keeps the source's rotation tag.
internal fun trimReorderedPictures(
  source: MediaExtractor, input: MediaFormat, muxer: MediaMuxer,
  leadUs: Long, endUs: Long, startMuxer: (MediaFormat) -> Int,
) {
  val output = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC,
    input.getInteger(MediaFormat.KEY_WIDTH), input.getInteger(MediaFormat.KEY_HEIGHT)).apply {
    setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
    val bitrate = input.getNumber(MediaFormat.KEY_BIT_RATE)?.toInt() ?: 5_000_000
    val fps = input.getNumber(MediaFormat.KEY_FRAME_RATE)?.toInt() ?: 30
    setInteger(MediaFormat.KEY_BIT_RATE, bitrate.coerceIn(5_000_000, 25_000_000))
    setInteger(MediaFormat.KEY_FRAME_RATE, fps.coerceIn(1, 60))
    setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
    setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
  }
  val encoder = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
  try {
    encoder.configure(output, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    val surface = encoder.createInputSurface()
    try {
      encoder.start()
      val decoder = MediaCodec.createDecoderByType(requireNotNull(input.getString(MediaFormat.KEY_MIME)))
      try {
        input.setInteger(MediaFormat.KEY_ALLOW_FRAME_DROP, 0)
        input.setInteger(MediaFormat.KEY_ROTATION, 0)
        decoder.configure(input, surface, null, 0)
        decoder.start()
        writePictures(source, decoder, encoder, muxer, leadUs, endUs, startMuxer)
      } finally {
        decoder.release()
      }
    } finally {
      surface.release()
    }
  } finally {
    encoder.release()
  }
}

private fun writePictures(
  source: MediaExtractor, decoder: MediaCodec, encoder: MediaCodec, muxer: MediaMuxer,
  leadUs: Long, endUs: Long, startMuxer: (MediaFormat) -> Int,
) {
  val info = MediaCodec.BufferInfo()
  val eos = MediaCodec.BUFFER_FLAG_END_OF_STREAM
  var firstUs: Long? = null
  var exhausted = false
  var draining = false
  var track = -1
  var rendered = 0
  var written = 0
  var progress = SystemClock.elapsedRealtime()
  while (true) {
    if (!draining && !exhausted) {
      val index = decoder.dequeueInputBuffer(1000)
      if (index >= 0) {
        val time = source.sampleTime
        val size = source.readSampleData(requireNotNull(decoder.getInputBuffer(index)), 0)
        exhausted = size < 0
        decoder.queueInputBuffer(index, 0, maxOf(0, size), maxOf(0, time), if (exhausted) eos else 0)
        if (!exhausted) source.advance()
        progress = SystemClock.elapsedRealtime()
      }
    }
    if (!draining) {
      val index = decoder.dequeueOutputBuffer(info, 1000)
      if (index >= 0) {
        // Compare the cut against decoded presentation times, never input packet order.
        val time = firstUs?.let { info.presentationTimeUs - it + leadUs } ?: 0L
        val picture = info.size > 0
        if (picture && time < endUs) {
          if (firstUs == null) firstUs = info.presentationTimeUs
          decoder.releaseOutputBuffer(index, time * 1000)
          rendered++
        } else {
          decoder.releaseOutputBuffer(index, false)
        }
        if ((picture && time >= endUs) || info.flags and eos != 0) {
          encoder.signalEndOfInputStream()
          draining = true
        }
        progress = SystemClock.elapsedRealtime()
      }
    }
    val index = encoder.dequeueOutputBuffer(info, if (draining) 10000 else 0)
    if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
      track = startMuxer(encoder.outputFormat)
      progress = SystemClock.elapsedRealtime()
    } else if (index >= 0) {
      if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
        muxer.writeSampleData(track, requireNotNull(encoder.getOutputBuffer(index)), info)
        written++
      }
      encoder.releaseOutputBuffer(index, false)
      if (info.flags and eos != 0) break
      progress = SystemClock.elapsedRealtime()
    }
    check(SystemClock.elapsedRealtime() - progress < 15000) { "Desktop video processing stalled." }
  }
  check(written > 0 && written == rendered) { "Could not save all desktop pictures." }
  info.set(0, 0, endUs, eos)
  muxer.writeSampleData(track, ByteBuffer.allocateDirect(0), info)
}
