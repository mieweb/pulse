package expo.modules.pulsecallout

import android.net.Uri
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test


class SpotlightVideoTest {
  @Test fun followsLargeTransitionAndRejectsAnExistingLookalikeInRotatedVideo() {
    val test = InstrumentationRegistry.getInstrumentation()
    val file = File.createTempFile("spotlight-jump", ".mp4", test.targetContext.cacheDir)
    try {
      test.context.assets.open("spotlight-jump.mp4").use { input ->
        file.outputStream().use { input.copyTo(it) }
      }
      // Encoded at 320×240, displayed 90° clockwise. A distant lookalike
      // persists as the original disappears and later reappears elsewhere.
      val locations = listOf(45 to 65, 204 to 148, 204 to 148, 204 to 148, 72 to 160)
      val samples = SpotlightVideo.track(Uri.fromFile(file), 0.0, 1000.0, 0.0,
          1 - 65 / 240.0, 45 / 320.0, { true })
      assertEquals(locations.size * 5, samples.size)
      for ((i, point) in locations.withIndex()) {
        val visible = i != 2 && i != 3
        assertEquals(i * 200.0, samples[5*i], 0.001)
        assertEquals(1 - point.second / 240.0, samples[5*i+1], 2.0 / 240)
        assertEquals(point.first / 320.0, samples[5*i+2], 2.0 / 320)
        assertEquals(visible, samples[5*i+4] == 1.0)
        assertTrue(if (visible) samples[5*i+3] >= .5 else samples[5*i+3] < .5)
      }
    } finally {
      file.delete()
    }
  }

  @Test fun followsZoomAndHoldsWhenOnlyTheBackgroundAndLookalikeRemain() {
    val test = InstrumentationRegistry.getInstrumentation()
    val file = File.createTempFile("spotlight-zoom", ".mp4", test.targetContext.cacheDir)
    try {
      test.context.assets.open("spotlight-zoom.mp4").use { input ->
        file.outputStream().use { input.copyTo(it) }
      }
      val labels = JSONObject(test.context.assets.open("spotlight-zoom-labels.json")
          .bufferedReader().use { it.readText() })
      val rows = labels.getJSONArray("frames")
      val ref = rows.getJSONArray(0)
      val path = SpotlightVideo.track(Uri.fromFile(file), 0.0, labels.getDouble("durationMs"),
          0.0, ref.getDouble(1), ref.getDouble(2), { true })
      assertEquals(rows.length() * 5, path.size)
      for (i in 0 until rows.length()) {
        val frame = rows.getJSONArray(i)
        assertEquals(frame.getDouble(0), path[i*5], .002)
        assertEquals(frame.getDouble(1), path[i*5+1], 2.0 / labels.getInt("width"))
        assertEquals(frame.getDouble(2), path[i*5+2], 2.0 / labels.getInt("height"))
        assertEquals(frame.getBoolean(3), path[i*5+4] == 1.0)
        assertEquals(frame.getBoolean(3), path[i*5+3] >= .5)
      }
    } finally {
      file.delete()
    }
  }

  @Test fun tracksLabelledSamplesOnBothSidesOfAHeldReference() {
    val test = InstrumentationRegistry.getInstrumentation()
    val labels = JSONObject(test.context.assets.open("spotlight-labels.json").bufferedReader().use { it.readText() })
    val rows = labels.getJSONArray("frames")
    val file = File.createTempFile("spotlight", ".mp4", test.targetContext.cacheDir)
    try {
      test.context.assets.open("spotlight.mp4").use { input ->
        file.outputStream().use { input.copyTo(it) }
      }
      val reference = labels.getDouble("referenceMs")
      val ref = rows.getJSONArray((0 until rows.length()).last { rows.getJSONArray(it).getDouble(0) <= reference })
      val began = System.nanoTime()
      var firstMs = 0L
      val points = SpotlightVideo.track(Uri.fromFile(file), 0.0, labels.getDouble("durationMs"), reference,
        ref.getDouble(1), ref.getDouble(2), { true }) { firstMs = (System.nanoTime() - began) / 1_000_000 }
      Log.i("PulseSpotlight", "first=${firstMs}ms total=${(System.nanoTime()-began)/1_000_000}ms frames=${rows.length()}")
      assertEquals(rows.length() * 5, points.size)
      for (i in 0 until rows.length()) {
        val label = rows.getJSONArray(i)
        assertEquals(label.getDouble(0), points[i*5], .002)
        assertEquals(label.getDouble(1), points[i*5+1], 2.0 / labels.getInt("width"))
        assertEquals(label.getDouble(2), points[i*5+2], 2.0 / labels.getInt("height"))
        val visible = label.getBoolean(3)
        assertEquals(visible, points[i*5+4] == 1.0)
        assertTrue("confidence on frame $i", if (visible) points[i*5+3] >= .5 else points[i*5+3] < .5)
      }

      val blank = SpotlightVideo.track(Uri.fromFile(file), 0.0, 3000.0, 0.0,
          0.75, 0.06, { true })
      assertTrue(blank.isNotEmpty() && blank.chunked(5).all { it[3] == 0.0 && it[4] == 0.0 })

      val held = SpotlightVideo.track(Uri.fromFile(file), 1510.0, 2090.0, reference,
          ref.getDouble(1), ref.getDouble(2), { true })
      assertEquals(listOf(1280.0,1920.0,2000.0,2080.0), held.chunked(5).map { it.first() })
      try {
        var active = true
        SpotlightVideo.track(Uri.fromFile(file), 0.0, 3000.0, reference,
            ref.getDouble(1), ref.getDouble(2), { active }) { active = false }
        fail("A superseded request returned a partial trajectory")
      } catch (_: CancellationException) { }
    } finally {
      file.delete()
    }
  }
}
