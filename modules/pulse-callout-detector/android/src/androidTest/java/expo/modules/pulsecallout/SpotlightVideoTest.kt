package expo.modules.pulsecallout

import android.net.Uri
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CancellationException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test


class SpotlightVideoTest {
  private fun checkLabels(path: List<Double>, rows: JSONArray, width: Int, height: Int) {
    assertEquals(rows.length() * 5, path.size)
    for (i in 0 until rows.length()) {
      val label = rows.getJSONArray(i)
      val pts = label.getDouble(0)
      val optionalHold = label.optBoolean(4) && path[i*5+4] == 0.0
      val x = if (optionalHold) path[(i-1)*5+1] else label.getDouble(1)
      val y = if (optionalHold) path[(i-1)*5+2] else label.getDouble(2)
      val locked = label.getBoolean(3) && !optionalHold
      assertEquals(pts, path[i*5], .002)
      assertEquals("x at $pts", x, path[i*5+1], 2.0 / width)
      assertEquals("y at $pts", y, path[i*5+2], 2.0 / height)
      assertEquals("locked at $pts", locked, path[i*5+4] == 1.0)
      assertEquals("confidence at $pts", locked, path[i*5+3] >= .5)
    }
  }

  private fun checkRecording(name: String, extra: (Uri, JSONArray) -> Unit = { _, _ -> }) {
    val test = InstrumentationRegistry.getInstrumentation()
    val file = File.createTempFile(name, ".mp4", test.targetContext.cacheDir)
    try {
      test.context.assets.open("$name.mp4").use { input ->
        file.outputStream().use { input.copyTo(it) }
      }
      val labels = JSONObject(test.context.assets.open("$name-labels.json")
          .bufferedReader().use { it.readText() })
      val rows = labels.getJSONArray("frames")
      val ref = rows.getJSONArray(0)
      val uri = Uri.fromFile(file)
      val path = SpotlightVideo.track(uri, 0.0, labels.getDouble("durationMs"),
          0.0, ref.getDouble(1), ref.getDouble(2), { true })
      checkLabels(path, rows, labels.getInt("width"), labels.getInt("height"))
      extra(uri, rows)
    } finally {
      file.delete()
    }
  }

  private fun checkUnconfirmed(uri: Uri, rows: JSONArray, index: Int, end: Double) {
    val ref = rows.getJSONArray(0)
    val partial = SpotlightVideo.track(uri, 0.0, end, 0.0, ref.getDouble(1), ref.getDouble(2), { true })
    val prefix = JSONArray()
    for (i in 0 until index) prefix.put(rows.getJSONArray(i))
    val prior = rows.getJSONArray(index - 1)
    prefix.put(JSONArray().put(rows.getJSONArray(index).getDouble(0))
        .put(prior.getDouble(1)).put(prior.getDouble(2)).put(false))
    checkLabels(partial, prefix, 240, 320)
  }

  @Test fun rejoinsAcrossFrameAndRejectsStationaryAndSinglePictureImpostors() {
    checkRecording("spotlight-jump") { uri, rows ->
      checkUnconfirmed(uri, rows, 4, 1000.0)
      checkUnconfirmed(uri, rows, 12, 2500.0)
    }
  }

  @Test fun duplicatePresentationTimeCannotConfirmItsOwnReturn() {
    checkRecording("spotlight-duplicate-pts") { uri, rows ->
      checkUnconfirmed(uri, rows, 4, 1100.0)
    }
  }

  @Test fun followsZoomAndHoldsWhenOnlyTheBackgroundAndLookalikeRemain() {
    checkRecording("spotlight-zoom")
  }

  @Test fun reacquiresResizedTargetWhileItsPictureStaysUnchanged() {
    checkRecording("spotlight-held-zoom")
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
