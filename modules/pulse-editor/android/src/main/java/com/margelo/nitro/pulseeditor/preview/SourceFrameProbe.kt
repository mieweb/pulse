package com.margelo.nitro.pulseeditor.preview

import android.content.Context
import android.media.MediaFormat
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.inspector.MediaExtractorCompat
import com.margelo.nitro.pulseeditor.mediaUri
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Read local video sample times on an IO worker, without decoding. No file names leave the probe.
 * A missing track, unreadable file or unusually long GOP gives no evidence about frame timing. */
@OptIn(UnstableApi::class)
internal object SourceFrameProbe {
  // Media3 reads compressed samples as it advances, even when we only ask for their timestamps.
  private const val MAX_SAMPLE_BYTES = 16L * 1024 * 1024

  suspend fun read(context: Context, uri: String, targetUs: Long): SourceFrameWindow? {
    val file = mediaUri(uri)
    if (targetUs < 0 || file.scheme != "file") return null
    currentCoroutineContext().ensureActive()
    val extractor = MediaExtractorCompat(context)
    try {
      extractor.setDataSource(file, 0)
      val track = (0 until extractor.trackCount).firstOrNull {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
      } ?: return null
      val format = extractor.getTrackFormat(track)
      val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else null
      extractor.selectTrack(track)
      // The closest sync sample might be the one *after* a long hold.
      extractor.seekTo(targetUs, MediaExtractorCompat.SEEK_TO_PREVIOUS_SYNC)
      var first = true
      var remaining = MAX_SAMPLE_BYTES
      return SourceFrameWindow.read(targetUs, durationUs) {
        currentCoroutineContext().ensureActive()
        val available = if (first) extractor.sampleTrackIndex >= 0 else extractor.advance()
        first = false
        if (available) {
          remaining -= extractor.sampleSize
          if (remaining < 0) return null
          extractor.sampleTime
        } else null
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      return null
    } finally {
      extractor.release()
    }
  }
}
