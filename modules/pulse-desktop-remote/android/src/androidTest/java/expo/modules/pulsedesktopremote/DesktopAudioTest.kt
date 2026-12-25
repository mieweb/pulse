package expo.modules.pulsedesktopremote

import android.graphics.Color
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.test.platform.app.InstrumentationRegistry
import com.margelo.nitro.pulseeditor.ConformOptions
import com.margelo.nitro.pulseeditor.MergeAudio
import com.margelo.nitro.pulseeditor.conform.Conform
import com.margelo.nitro.pulseeditor.merge.MergeProgress
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class DesktopAudioTest {
  private lateinit var dir: File
  private lateinit var screen: File

  @Before fun setup() {
    val test = InstrumentationRegistry.getInstrumentation()
    dir = Files.createTempDirectory(test.targetContext.cacheDir.toPath(), "desktop-audio-").toFile()
    // Four H.264 frames at 0, 499999, 999999 and 1500000 us. Duration 2 s, no audio.
    screen = File(dir, "screen.mp4")
    test.context.assets.open("boundaries.mp4").use { input ->
      screen.outputStream().use { input.copyTo(it) }
    }
  }

  @After fun cleanup() {
    if (::dir.isInitialized) dir.deleteRecursively()
  }

  // Signed mono PCM16 with an integral number of cycles, no microphone access or playback.
  private fun narrate(peak: Int, durationMs: Int = 1000, leadUs: Long = 0L): File {
    val count = DesktopAudio.RATE * durationMs / 1000
    val samples = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
    repeat(count) { i ->
      samples.putShort((peak * sin(2 * PI * 480 * i / DesktopAudio.RATE)).toInt().toShort())
    }
    val pcm = File(dir, "narration.pcm").apply { writeBytes(samples.array()) }
    return DesktopAudio.mix(screen, pcm, leadUs)
  }

  private data class Track(val durationUs: Long, val timesUs: List<Long>)

  private fun track(file: File, mime: String): Track {
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(file.absolutePath)
      assertEquals(2, extractor.trackCount)
      val index = (0 until extractor.trackCount).single {
        extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME) == mime
      }
      val format = extractor.getTrackFormat(index)
      if (mime == MediaFormat.MIMETYPE_AUDIO_AAC) {
        assertEquals(48_000, format.getInteger(MediaFormat.KEY_SAMPLE_RATE))
        assertEquals(1, format.getInteger(MediaFormat.KEY_CHANNEL_COUNT))
      }
      extractor.selectTrack(index)
      val times = mutableListOf<Long>()
      while (extractor.sampleTrackIndex >= 0) {
        times.add(extractor.sampleTime)
        if (!extractor.advance()) break
      }
      assertTrue("No samples in $mime", times.isNotEmpty())
      return Track(format.getLong(MediaFormat.KEY_DURATION), times)
    } finally {
      extractor.release()
    }
  }

  @Test fun holdsFirstAndLastFramesAcrossLongNarrationAndTrimsForShortNarration() {
    val original = screen.readBytes()
    for (durationMs in listOf(2800, 1100)) {
      val clip = narrate(16_000, durationMs, leadUs = 200_000L)
      val video = track(clip, MediaFormat.MIMETYPE_VIDEO_AVC)
      val audio = track(clip, MediaFormat.MIMETYPE_AUDIO_AAC)
      val endUs = durationMs * 1000L
      // Allow one picture or two AAC packets for clock rounding and encoder padding.
      assertTrue("Video duration ${video.durationUs}", abs(video.durationUs - endUs) < 40_000)
      assertTrue("Audio duration ${audio.durationUs}", abs(audio.durationUs - endUs) < 55_000)
      assertTrue(abs(audio.timesUs.first()) < 25_000)
      assertTrue(abs(audio.timesUs.last() - endUs) < 55_000)
      assertEquals(0L, video.timesUs.first())
      assertTrue(video.timesUs.all { it < endUs })
      val expected = if (durationMs == 2800) listOf(700_000L, 1_200_000L, 1_700_000L) else listOf(700_000L)
      for (time in expected) {
        assertTrue("Missing frame near $time in ${video.timesUs}", video.timesUs.any { abs(it - time) < 2_000 })
      }
      assertArrayEquals(original, screen.readBytes())
    }
  }

  @Test fun trimmingBetweenReorderedPicturesRetainsEveryVisibleFrame() {
    // Decode order starts 0, 300, 100, 200 ms. Both B-frames need the 300 ms
    // reference, which is outside the visible interval. Each frame gets brighter.
    InstrumentationRegistry.getInstrumentation().context.assets.open("reordered.mp4").use { input ->
      screen.outputStream().use { input.copyTo(it) }
    }
    for (leadUs in listOf(0L, 80_000L)) {
      val stopUs = 250_000L + leadUs
      val clip = narrate(16_000, durationMs = (stopUs / 1000).toInt(), leadUs = leadUs)
      val picture = track(clip, MediaFormat.MIMETYPE_VIDEO_AVC)
      val times = listOf(0L, 100_000L + leadUs, 200_000L + leadUs)
      assertEquals(times, picture.timesUs.sorted())
      assertTrue(abs(picture.durationUs - stopUs) < 2_000)
      val reader = MediaMetadataRetriever()
      try {
        reader.setDataSource(clip.path)
        val levels = times.map { time ->
          val frame = requireNotNull(reader.getFrameAtTime(time, MediaMetadataRetriever.OPTION_CLOSEST))
          Color.red(frame.getPixel(100, 100)).also { frame.recycle() }
        }
        assertTrue("Frames froze or were reordered: $levels", levels.zipWithNext().all { (a, b) -> b > a + 10 })
      } finally {
        reader.release()
      }
    }
  }

  @Test fun reportsMissingSilentAndQuietInputsAndPreservesHealthyAndSystemAudio() {
    fun unchanged(file: File, status: String, microphone: Boolean = true) {
      val before = file.readBytes()
      assertEquals(file to status, DesktopAudio.prepare(file, microphone))
      assertArrayEquals(before, file.readBytes())
    }
    unchanged(screen, "missing")
    unchanged(narrate(0), "silent")
    unchanged(narrate(64), "quiet")
    unchanged(narrate(16_000), "ok")
    unchanged(narrate(4096), "ok", microphone = false)
  }

  @Test fun boostsQuietSpeechOnACopyWithoutMovingThePictures() {
    val clip = narrate(4096, durationMs = 2400, leadUs = 120_000L)
    val before = clip.readBytes()
    val (louder, status) = DesktopAudio.prepare(clip, microphone = true)
    assertEquals("boosted", status)
    assertNotEquals(clip, louder)
    assertArrayEquals(before, clip.readBytes())
    assertEquals(track(clip, MediaFormat.MIMETYPE_VIDEO_AVC), track(louder, MediaFormat.MIMETYPE_VIDEO_AVC))
    val input = track(clip, MediaFormat.MIMETYPE_AUDIO_AAC)
    val output = track(louder, MediaFormat.MIMETYPE_AUDIO_AAC)
    assertTrue(abs(input.timesUs.first() - output.timesUs.first()) < 25_000)
    assertTrue(abs(input.durationUs - output.durationUs) < 55_000)
    assertEquals(louder to "ok", DesktopAudio.prepare(louder, microphone = true))
  }

  @Test fun importingNarrationLongerThanTheScreenKeepsTheFinalHold() = runBlocking {
    val input = narrate(16_000, durationMs = 3800, leadUs = 200_000L)
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val options = ConformOptions(360.0, 640.0, 0.0, 30.0, 2_000_000.0, MergeAudio(48000.0, 1.0), false)
    val result = Conform.run(context, Uri.fromFile(input).toString(), options, MergeProgress {})
    val output = File(requireNotNull(Uri.parse(result.uri).path))
    try {
      assertTrue(abs(track(output, MediaFormat.MIMETYPE_VIDEO_AVC).durationUs - 3_800_000L) < 40_000)
      assertTrue(abs(track(output, MediaFormat.MIMETYPE_AUDIO_AAC).durationUs - 3_800_000L) < 55_000)
    } finally {
      output.delete()
    }
  }
}
