package expo.modules.pulsecallout

import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class TrackingRegion : Record {
  @Field var startMs = 0.0
  @Field var endMs = 0.0
  @Field var includeMotion = false
  @Field var includeReferences = false
  @Field var referenceMs = 0.0
  @Field var x = 0.0
  @Field var y = 0.0
}

class PulseCalloutDetectorModule : Module() {
  private val generation = AtomicInteger()
  private val queue = Executors.newSingleThreadExecutor()

  override fun definition() = ModuleDefinition {
    Name("PulseCalloutDetector")
    Constant("supportsSceneMotion") { true }
    Constant("supportsReferenceFrames") { true }
    Function("replaceTrackingRequest") { generation.incrementAndGet() }
    AsyncFunction("trackTarget") { id: Int, uri: String, region: TrackingRegion, promise: Promise ->
      queue.execute {
        try {
          val current = { id == generation.get() }
          check(current()) { "Tracking was cancelled." }
          val samples = SpotlightVideo.track(Uri.parse(uri), region.startMs, region.endMs,
              region.referenceMs, region.x, region.y, current, region.includeReferences, region.includeMotion)
          check(current()) { "Tracking was cancelled." }
          promise.resolve(samples)
        } catch (e: Exception) {
          promise.reject("ERR_SPOTLIGHT", e.message, e)
        }
      }
    }
    OnDestroy {
      generation.incrementAndGet()
      queue.shutdown()
    }
  }
}
