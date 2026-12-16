package expo.modules.pulseoverlay

import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaExtractor
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.OverlayEffect
import androidx.media3.transformer.Composition
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@androidx.annotation.OptIn(UnstableApi::class)
@SdkSuppress(minSdkVersion = 28) // MediaMetadataRetriever.getFramesAtIndex
class OverlayEncodingTest {
  @Test
  fun translucentPictureChangesOnBothBoundariesEvenOneMicrosecondAfterASample() {
    checkOverlay(500.0, 1000.0,
      listOf(0L, 499999L, 500000L, 999999L, 1000000L, 1500000L),
      listOf(0, 0, 128, 128, 0, 0))
  }

  @Test
  fun heldPictureChangesOnFractionalFrameBoundaries() {
    checkOverlay(1000.0 / 30, 1000.0 / 3,
      listOf(0L, 33334L, 333334L, 499999L, 999999L, 1500000L),
      listOf(0, 128, 0, 0, 0, 0))
  }

  @Test
  fun stabilizationMeasuresCropsFromTheFirstVideoFrame() {
    val crops = listOf(
      StabilizationFrame().apply { ms = 50.0; x = 0.0; y = 0.25; w = 0.5 },
      StabilizationFrame().apply { ms = 200.0; x = 0.5; y = 0.25; w = 0.5 },
    )
    val transform = stabilizationTransform(crops)
    val first = transform.getMatrix(100_000L)
    assertEquals(first, transform.getMatrix(299_999L))
    assertTrue(first != transform.getMatrix(300_000L))
  }

  @Test
  fun stabilizedCropChangesOnTheSourceFrame() {
    val crops = listOf(
      StabilizationFrame().apply { x = 0.4; y = 0.25; w = 0.5 },
      StabilizationFrame().apply { ms = 999.999; x = 0.15; y = 0.25; w = 0.5 },
    )
    checkOverlay(0.0, 2000.0, listOf(0L, 499999L, 999999L, 1500000L),
      listOf(0, 0, 128, 128), crops)
  }

  private fun checkOverlay(start: Double, end: Double, timesUs: List<Long>, expected: List<Int>, crops: List<StabilizationFrame> = emptyList()) {
    val test = InstrumentationRegistry.getInstrumentation()
    val context = test.targetContext
    val dir = File.createTempFile("overlay", ".test", context.cacheDir)
    check(dir.delete() && dir.mkdir())
    try {
      // Four black H.264 pictures with PTS 0, 499999, 999999, and 1500000 us.
      val source = File(dir, "source.mp4")
      test.context.assets.open("boundaries.mp4").use { input ->
        source.outputStream().use { input.copyTo(it) }
      }
      val png = File(dir, "half-white.png")
      val bitmap = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
      bitmap.eraseColor(Color.argb(128, 255, 255, 255))
      png.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
      bitmap.recycle()

      val picture = RasterInterval().apply {
        startMs = start
        endMs = end
        uri = png.absolutePath
        x = 32
        y = 32
        width = 32
        height = 32
      }
      val times = OverlayFrameTimes.read(source, listOf(picture)) { false }
      val pictures = OverlayEffect(listOf(TimedPictures(listOf(picture), 160, 96)))
      val effects = if (crops.isEmpty()) listOf(times, pictures) else listOf(times, pictures, stabilizationTransform(crops))
      val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(source)))
        .setEffects(Effects(emptyList(), effects)).build()
      val output = File(dir, "movie.mp4")
      val done = CountDownLatch(1)
      var failure: ExportException? = null
      test.runOnMainSync {
        Transformer.Builder(context).setVideoMimeType(MimeTypes.VIDEO_H264)
          .addListener(object : Transformer.Listener {
            override fun onCompleted(composition: Composition, exportResult: ExportResult) {
              done.countDown()
            }
            override fun onError(composition: Composition, exportResult: ExportResult, error: ExportException) {
              failure = error
              done.countDown()
            }
          }).build().start(item, output.absolutePath)
      }
      assertTrue("Media3 timed out", done.await(30, TimeUnit.SECONDS))
      failure?.let { throw it }

      val extractor = MediaExtractor()
      try {
        extractor.setDataSource(output.path)
        extractor.selectTrack(0) // the fixture contains only video
        val sampleTimes = mutableListOf<Long>()
        while (extractor.sampleTrackIndex >= 0) {
          sampleTimes.add(extractor.sampleTime)
          extractor.advance()
        }
        assertEquals(timesUs.size, sampleTimes.size)
        // Encoders can emit B-frames in decode order. The MP4 clock is 90 kHz.
        sampleTimes.sorted().forEachIndexed { i, actualUs ->
          assertTrue("expected frame at ${timesUs[i]} us, got $actualUs",
            kotlin.math.abs(actualUs - timesUs[i]) <= 11)
        }
      } finally {
        extractor.release()
      }
      val reader = MediaMetadataRetriever()
      try {
        reader.setDataSource(output.path)
        // Verify the decoded RGB of *each* picture. Two pairs of adjacent PTS can round to
        // the same 90 kHz MP4 tick, so read by frame index rather than seeking by time.
        val frames = reader.getFramesAtIndex(0, expected.size)
        assertEquals(expected.size, frames.size)
        frames.forEachIndexed { i, frame ->
          val pixel = frame.getPixel(48, 48)
          for (channel in listOf(Color.red(pixel), Color.green(pixel), Color.blue(pixel))) {
            assertTrue("frame $i expected ${expected[i]}, got $channel",
              kotlin.math.abs(channel - expected[i]) <= 6)
          }
          frame.recycle()
        }
      } finally {
        reader.release()
      }
    } finally {
      dir.deleteRecursively()
    }
  }
}
