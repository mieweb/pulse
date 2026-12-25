package expo.modules.pulseoverlay

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Matrix
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.OverlaySettings
import androidx.media3.common.VideoFrameProcessingException
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import androidx.media3.effect.MatrixTransformation
import androidx.media3.effect.OverlayEffect
import androidx.media3.effect.StaticOverlaySettings
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultMuxer
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.ceil

class StabilizationFrame : Record {
  @Field var ms = 0.0
  @Field var x = 0.0
  @Field var y = 0.0
  @Field var angle = 0.0
  @Field var w = 1.0
}

@androidx.annotation.OptIn(UnstableApi::class)
internal fun stabilizationTransform(crops: List<StabilizationFrame>, aspect: Double = 1.0): MatrixTransformation {
  // This export renders the entire source in order. Like the tracker, measure from the
  // first video frame, which can arrive after audio starts and before the first crop.
  var firstVideoUs: Long? = null
  return MatrixTransformation { us ->
    val origin = firstVideoUs ?: us.also { firstVideoUs = it }
    val index = crops.binarySearchBy((us - origin) / 1000.0) { it.ms }
    val crop = crops[if (index >= 0) index else maxOf(0, -index - 2)]
    // Media3 centers the frame at (0, 0), with positive Y up.
    val scale = (1 / crop.w).toFloat()
    val dx = ((1 - 2 * crop.x - crop.w) / crop.w).toFloat()
    val dy = ((2 * crop.y + crop.w - 1) / crop.w).toFloat()
    Matrix().apply {
      setScale(scale, scale)
      postTranslate(dx, dy)
      if (crop.angle != 0.0) {
        postScale(aspect.toFloat(), 1f)
        postRotate(Math.toDegrees(crop.angle).toFloat())
        postScale((1 / aspect).toFloat(), 1f)
      }
    }
  }
}

class RasterInterval : Record {
  @Field var startMs = 0.0
  @Field var endMs = 0.0
  @Field var uri = ""
  @Field var x = 0
  @Field var y = 0
  @Field var width = 0
  @Field var height = 0

  // A source PTS is integral. A fractional boundary takes effect at the first eligible µs.
  internal val startUs: Long get() = ceil(startMs * 1000).toLong()
  internal val endUs: Long get() = ceil(endMs * 1000).toLong()
}

private fun localFile(value: String): File {
  if (value.startsWith('/')) return File(value)
  val uri = Uri.parse(value)
  require(uri.scheme == "file") { "Video export needs a local file." }
  return File(requireNotNull(uri.path))
}

@androidx.annotation.OptIn(UnstableApi::class)
internal class TimedPictures(
  private val frames: List<RasterInterval>,
  private val canvasWidth: Int,
  private val canvasHeight: Int,
) : BitmapOverlay() {
  // Media3's overlay shader multiplies straight RGB by alpha during composition.
  private val decodeOptions = BitmapFactory.Options().apply { inPremultiplied = false }
  private val transparent = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
  private val hidden = StaticOverlaySettings.Builder().setAlphaScale(0f).build()
  private var active: RasterInterval? = null
  private var bitmap: Bitmap = transparent
  private var placement: OverlaySettings = hidden
  private var size = Size(canvasWidth, canvasHeight)

  override fun configure(videoSize: Size) {
    size = videoSize
    active = null
    bitmap = transparent
    placement = hidden
  }

  private fun update(us: Long) {
    val previous = active
    if (previous != null && us >= previous.startUs && us < previous.endUs) return
    var lo = 0
    var hi = frames.size
    while (lo < hi) {
      val mid = lo + (hi - lo) / 2
      if (frames[mid].endUs <= us) lo = mid + 1 else hi = mid
    }
    val next = frames.getOrNull(lo)?.takeIf { it.startUs <= us }
    if (next == null) {
      active = null
      bitmap = transparent
      placement = hidden
      return
    }
    val path = localFile(next.uri)
    val image = BitmapFactory.decodeFile(path.path, decodeOptions)
      ?: throw VideoFrameProcessingException("Could not read the video overlay.", us)
    if (image.width != next.width || image.height != next.height) {
      throw VideoFrameProcessingException("Incorrect video overlay dimensions.", us)
    }
    bitmap = image
    // Media3's normalized origin is at the center and +Y is up. Anchor the overlay's
    // top-left corner to the normalized location of the Skia crop in the upright frame.
    placement = StaticOverlaySettings.Builder()
      .setOverlayFrameAnchor(-1f, 1f)
      .setBackgroundFrameAnchor(2f * next.x / canvasWidth - 1f, 1f - 2f * next.y / canvasHeight)
      .setScale(size.width.toFloat() / canvasWidth, size.height.toFloat() / canvasHeight)
      .build()
    active = next
  }

  override fun getBitmap(presentationTimeUs: Long): Bitmap {
    update(presentationTimeUs)
    return bitmap
  }

  override fun getOverlaySettings(presentationTimeUs: Long): OverlaySettings {
    update(presentationTimeUs)
    return placement
  }
}

@androidx.annotation.OptIn(UnstableApi::class)
class PulseOverlayExportModule : Module() {
  private class Job {
    @Volatile var cancelled = false
    @Volatile var progress = 0.0
    // Transformer and this callback live on its application looper.
    var stop: (() -> Unit)? = null
  }

  private val jobs = ConcurrentHashMap<String, Job>()
  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("PulseOverlayExport")
    Function("createJob") {
      val id = UUID.randomUUID().toString()
      jobs[id] = Job()
      id
    }
    Function("cancel") { id: String -> cancel(id) }
    Function("progress") { id: String -> jobs[id]?.progress ?: 0.0 }
    AsyncFunction("encode") { id: String, input: String, width: Int, height: Int, frames: List<RasterInterval>, promise: Promise ->
      val job = jobs[id]
      val context = appContext.reactContext?.applicationContext
      if (job == null || context == null) {
        jobs.remove(id)
        promise.reject("ERR_OVERLAY_EXPORT", "The video exporter is unavailable.", null)
      } else {
        try {
          val file = localFile(input)
          val frameTimes = OverlayFrameTimes.read(file, frames) { job.cancelled }
          main.post { export(context, id, job, file, width, height, frames, frameTimes, promise) }
        } catch (error: Exception) {
          jobs.remove(id, job)
          promise.reject("ERR_OVERLAY_EXPORT", error.localizedMessage, error)
        }
      }
    }
    AsyncFunction("stabilize") { id: String, input: String, width: Int, height: Int, crops: List<StabilizationFrame>, promise: Promise ->
      val job = jobs[id]
      try {
        requireNotNull(job)
        val context = requireNotNull(appContext.reactContext?.applicationContext)
        val file = localFile(input)
        val timing = OverlayFrameTimes.read(file, emptyList()) { job.cancelled }
        main.post { export(context, id, job, file, width, height, emptyList(), timing, promise, crops) }
      } catch (error: Exception) {
        jobs.remove(id)
        promise.reject("ERR_STABILIZATION", error.localizedMessage, error)
      }
    }
    OnDestroy { jobs.keys.forEach(::cancel) }
  }

  private fun cancel(id: String) {
    val job = jobs[id] ?: return
    job.cancelled = true
    main.post { job.stop?.invoke() }
  }

  private fun export(context: Context, id: String, job: Job, input: File, width: Int, height: Int,
                     frames: List<RasterInterval>, frameTimes: OverlayFrameTimes, promise: Promise, crops: List<StabilizationFrame> = emptyList()) {
    val output = File(context.cacheDir, "pulse-overlay-$id.mp4")
    var transformer: Transformer? = null
    val holder = ProgressHolder()
    val poll = object : Runnable {
      override fun run() {
        val current = transformer ?: return
        if (current.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) {
          job.progress = holder.progress / 100.0
        }
        main.postDelayed(this, 200)
      }
    }
    fun finish(error: Throwable?) {
      if (!jobs.remove(id, job)) return
      main.removeCallbacks(poll)
      job.stop = null
      if (error != null || job.cancelled) {
        output.delete()
        promise.reject("ERR_OVERLAY_EXPORT", error?.localizedMessage ?: "Video export was cancelled.", error)
      } else {
        promise.resolve(Uri.fromFile(output).toString())
      }
    }
    if (job.cancelled) {
      finish(null)
      return
    }
    try {
      val effects = if (crops.isEmpty()) {
        listOf(frameTimes, OverlayEffect(listOf(TimedPictures(frames, width, height))))
      } else {
        listOf(stabilizationTransform(crops, width.toDouble()/height))
      }
      val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(input)))
        .setEffects(Effects(emptyList(), effects)).build()
      val writer = Transformer.Builder(context)
        .setLooper(Looper.getMainLooper())
        .setVideoMimeType(MimeTypes.VIDEO_H264)
        .setMuxerFactory(DefaultMuxer.Factory().setVideoDurationUs(frameTimes.durationUs))
        .addListener(object : Transformer.Listener {
          override fun onCompleted(composition: Composition, exportResult: ExportResult) = finish(null)
          override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) = finish(exportException)
        })
        .build()
      transformer = writer
      job.stop = {
        try { writer.cancel() } finally { finish(null) }
      }
      writer.start(item, output.absolutePath)
      main.post(poll)
    } catch (error: Exception) {
      finish(error)
    }
  }
}
