package expo.modules.pulsedesktopremote

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaCodec.BufferInfo
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.SystemClock
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt

// Match DesktopClipAudio and DesktopNarrationMix on Apple platforms. The
// downloaded MP4 and the original phone recording remain intact for Retry.
internal object DesktopAudio {
  const val RATE = 48000
  private const val EOS = MediaCodec.BUFFER_FLAG_END_OF_STREAM

  fun mix(video: File, pcm: File, leadUs: Long): File {
    val duration = pcm.length() / 2 * 1_000_000 / RATE
    require(duration > 0) { "The phone could not recover narration for this take." }
    return replaceAudio(video, pcm, duration, leadUs.coerceIn(0, duration), 0, 1.0)
  }

  fun prepare(video: File, microphone: Boolean): Pair<File, String> = extract(video) { source ->
    val tracks = source.tracks("audio/")
    val index = tracks.firstOrNull() ?: return@extract video to "missing"
    source.selectTrack(index)
    val format = source.getTrackFormat(index)
    val startUs = source.sampleTime
    if (startUs < 0) return@extract video to "missing"
    val boostable = microphone && tracks.size == 1 && format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) == 1 &&
      format.getInteger(MediaFormat.KEY_SAMPLE_RATE) == RATE
    val pcm = if (boostable) File.createTempFile("level-", ".pcm", video.parentFile) else null
    try {
      val peak = measure(source, format, pcm)
      if (peak < 0) return@extract video to "missing"
      val db = 20 * log10(peak / 32768.0)
      when {
        db < -72 -> video to "silent"
        db < -42 -> video to "quiet"
        db >= -12 || pcm == null -> video to "ok"
        else -> {
          val gain = 10.0.pow(minOf(15.0, -6 - db) / 20)
          replaceAudio(video, pcm, null, 0, startUs, gain) to "boosted"
        }
      }
    } finally {
      pcm?.delete()
    }
  }

  private fun measure(source: MediaExtractor, format: MediaFormat, pcm: File?): Int {
    var peak = -1
    val mime = requireNotNull(format.getString(MediaFormat.KEY_MIME))
    pcm?.outputStream()?.channel.use { output ->
      transcode(MediaCodec.createDecoderByType(mime), format, false, input = { buffer, info ->
        info.presentationTimeUs = source.sampleTime
        info.size = source.readSampleData(buffer, 0)
        source.advance()
      }, changed = {
        check(it.getInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_16BIT) == AudioFormat.ENCODING_PCM_16BIT)
        if (output != null) check(it.getInteger(MediaFormat.KEY_CHANNEL_COUNT) == 1 && it.getInteger(MediaFormat.KEY_SAMPLE_RATE) == RATE)
      }, output = { buffer, _ ->
        val samples = buffer.order(ByteOrder.nativeOrder()).asShortBuffer()
        while (samples.hasRemaining()) peak = maxOf(peak, abs(samples.get().toInt()))
        if (peak >= 8500) return peak
        if (output != null) while (buffer.hasRemaining()) output.write(buffer)
      })
    }
    return peak
  }

  private fun replaceAudio(
    video: File, pcm: File, durationUs: Long?, leadUs: Long, audioStartUs: Long, gain: Double,
  ): File = extract(video) { source ->
    val image = source.tracks("video/").firstOrNull() ?: error("Missing desktop video track.")
    source.selectTrack(image)
    val format = source.getTrackFormat(image)
    val file = File.createTempFile("narrated-", ".mp4", video.parentFile)
    try {
      val muxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      try {
        muxer.setOrientationHint(format.getInteger(MediaFormat.KEY_ROTATION, 0))
        fun start(videoFormat: MediaFormat): Int {
          val track = muxer.addTrack(videoFormat)
          writeAudio(muxer, pcm, audioStartUs, gain)
          return track
        }
        if (durationUs != null && crossesCut(source, durationUs - leadUs)) {
          trimReorderedPictures(source, format, muxer, leadUs, durationUs, ::start)
        } else {
          copyPictures(source, muxer, start(format), leadUs, durationUs)
        }
        muxer.stop()
      } finally {
        muxer.release()
      }
      file
    } catch (error: Throwable) {
      file.delete()
      throw error
    }
  }

  private fun writeAudio(muxer: MediaMuxer, pcm: File, audioStartUs: Long, gain: Double) {
    val aac = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, RATE, 1).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, 128000)
    }
    pcm.inputStream().channel.use { input ->
      var audioTrack = -1
      var frames = 0L
      var written = false
      transcode(MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC), aac, true, input = { buffer, info ->
        info.presentationTimeUs = frames * 1_000_000 / RATE
        info.size = input.read(buffer)
        if (info.size > 0) {
          frames += info.size / 2
          if (gain != 1.0) {
            buffer.flip()
            val samples = buffer.order(ByteOrder.nativeOrder()).asShortBuffer()
            for (i in 0 until samples.limit()) {
              samples.put(i, (samples.get(i) * gain).roundToInt().coerceIn(-32768, 32767).toShort())
            }
          }
        }
      }, changed = { audio ->
        audioTrack = muxer.addTrack(audio)
        muxer.start()
      }, output = { buffer, info ->
        // Ignore a negative priming packet. Counting it as speech would
        // shift the voice and discard the final real AAC packet.
        if (info.presentationTimeUs in 0 until frames * 1_000_000 / RATE) {
          info.presentationTimeUs += audioStartUs
          muxer.writeSampleData(audioTrack, buffer, info)
          written = true
        }
      })
      check(written) { "Could not encode desktop audio." }
    }
  }

  // Keep the original compressed pictures, including rotation and sync flags.
  // For narration, frame zero covers startup and an empty EOS extends the last
  // frame to the microphone stop. Boosting alone never shifts picture timestamps.
  private fun copyPictures(source: MediaExtractor, muxer: MediaMuxer, track: Int, leadUs: Long, endUs: Long?) {
    val first = source.sampleTime
    check(first >= 0) { "The desktop recording has no frames." }
    // A second pass for gain must preserve the hold produced by the first
    // pass. Without EOS the muxer guesses the final frame's duration.
    val holdUntil = endUs ?: source.getTrackFormat(source.sampleTrackIndex)
      .takeIf { it.containsKey(MediaFormat.KEY_DURATION) }?.getLong(MediaFormat.KEY_DURATION)
    val info = BufferInfo()
    var buffer = ByteBuffer.allocateDirect(256 * 1024)
    var initial = true
    while (source.sampleTime >= 0) {
      val time = when {
        endUs == null -> source.sampleTime
        initial -> 0L
        else -> source.sampleTime - first + leadUs
      }
      if (endUs != null && time >= endUs) break
      require(source.sampleSize in 1..(32L * 1024 * 1024)) { "Invalid desktop frame." }
      if (source.sampleSize > buffer.capacity()) buffer = ByteBuffer.allocateDirect(source.sampleSize.toInt())
      buffer.clear()
      val flags = if (source.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0
      info.set(0, source.readSampleData(buffer, 0), time, flags)
      muxer.writeSampleData(track, buffer, info)
      initial = false
      source.advance()
    }
    if (holdUntil != null && holdUntil > info.presentationTimeUs) {
      info.set(0, 0, holdUntil, EOS)
      muxer.writeSampleData(track, buffer, info)
    }
  }

  private fun MediaExtractor.tracks(prefix: String) = (0 until trackCount).filter {
    getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith(prefix) == true
  }

  private inline fun <T> extract(file: File, read: (MediaExtractor) -> T): T {
    val source = MediaExtractor()
    try {
      source.setDataSource(file.absolutePath)
      return read(source)
    } finally {
      source.release()
    }
  }

  private inline fun transcode(
    codec: MediaCodec, format: MediaFormat, encode: Boolean,
    input: (ByteBuffer, BufferInfo) -> Unit,
    changed: (MediaFormat) -> Unit,
    output: (ByteBuffer, BufferInfo) -> Unit,
  ) {
    try {
      codec.configure(format, null, null, if (encode) MediaCodec.CONFIGURE_FLAG_ENCODE else 0)
      codec.start()
      val info = BufferInfo()
      var done = false
      var idleSince = SystemClock.elapsedRealtime()
      while (true) {
        if (!done) {
          val index = codec.dequeueInputBuffer(5000)
          if (index >= 0) {
            input(requireNotNull(codec.getInputBuffer(index)), info)
            done = info.size < 0
            codec.queueInputBuffer(index, 0, maxOf(0, info.size), maxOf(0L, info.presentationTimeUs), if (done) EOS else 0)
            idleSince = SystemClock.elapsedRealtime()
          }
        }
        val index = codec.dequeueOutputBuffer(info, if (done) 10000 else 1000)
        when {
          index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> changed(codec.outputFormat)
          index >= 0 -> {
            if (info.size > 0 && info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
              output(requireNotNull(codec.getOutputBuffer(index)), info)
            }
            codec.releaseOutputBuffer(index, false)
            if (info.flags and EOS != 0) return
            idleSince = SystemClock.elapsedRealtime()
          }
        }
        check(SystemClock.elapsedRealtime() - idleSince < 15000) { "Desktop audio processing stalled." }
      }
    } finally {
      codec.release()
    }
  }
}
