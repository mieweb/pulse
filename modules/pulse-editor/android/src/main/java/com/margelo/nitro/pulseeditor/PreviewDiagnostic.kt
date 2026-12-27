package com.margelo.nitro.pulseeditor

import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.analytics.AnalyticsListener.EventTime
import com.facebook.react.uimanager.ThemedReactContext

// Fixed event labels and numeric or boolean fields only. Keep paths, exception messages and
// user content out of both Logcat and the Share logs report, even if a caller gets it wrong.
private val diagnostic = Regex(
  """[A-Za-z][\w-]*(?: [A-Za-z][\w-]*=(?:true|false|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?))+""",
)

/** For infrequent preview summaries and anomalies. No JS crossing on the per-frame path. */
internal fun ThemedReactContext.logPreviewDiagnostic(line: String) {
  if (line.length > 2048 || !diagnostic.matches(line)) {
    Log.w("PulseEditor", "Malformed preview diagnostic omitted")
    return
  }
  Log.i("PulseEditor", "[preview] $line")
  try {
    val app = reactApplicationContext
    if (app.hasActiveReactInstance()) app.emitDeviceEvent("com.mieweb.pulse.previewDiagnostic", line)
  } catch (_: RuntimeException) {
    // A final summary can race React teardown. Logging must never break playback or cleanup.
  }
}

/** These reports can arrive after the play period ends. The reported position is when Media3
 * sent the aggregate, not the exact moment each frame dropped. Keep it separate from view skips. */
@OptIn(UnstableApi::class)
internal class PreviewAnalytics(private val context: ThemedReactContext) : AnalyticsListener {
  override fun onDroppedVideoFrames(eventTime: EventTime, droppedFrames: Int, elapsedMs: Long) {
    context.logPreviewDiagnostic("droppedFrames playerMs=${eventTime.currentPlaybackPositionMs} count=$droppedFrames elapsedMs=$elapsedMs")
  }

  override fun onAudioUnderrun(eventTime: EventTime, bufferSize: Int, bufferSizeMs: Long, elapsedSinceLastFeedMs: Long) {
    context.logPreviewDiagnostic("audioUnderrun playerMs=${eventTime.currentPlaybackPositionMs} bufferMs=$bufferSizeMs sinceFeedMs=$elapsedSinceLastFeedMs")
  }

  override fun onVideoCodecError(eventTime: EventTime, videoCodecError: Exception) {
    context.logPreviewDiagnostic("videoCodecError playerMs=${eventTime.currentPlaybackPositionMs}")
  }

  override fun onAudioCodecError(eventTime: EventTime, audioCodecError: Exception) {
    context.logPreviewDiagnostic("audioCodecError playerMs=${eventTime.currentPlaybackPositionMs}")
  }
}
