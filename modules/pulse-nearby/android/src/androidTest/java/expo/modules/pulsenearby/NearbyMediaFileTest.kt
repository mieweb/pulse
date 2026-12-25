package expo.modules.pulsenearby

import androidx.test.platform.app.InstrumentationRegistry
import java.io.DataInputStream
import java.io.File
import java.nio.file.Files
import java.util.UUID
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyMediaFileTest {
  @Test fun appendsToAPrivatePartialResumesAndRefusesSymlinks() {
    val context = InstrumentationRegistry.getInstrumentation().targetContext
    val files = MediaFiles(context.filesDir, ::openPrivateFile)
    val token = UUID.randomUUID().toString().replace("-", "")
    val project = File(context.filesDir, "drafts/$token")
    val folder = File(project, "media")
    check(folder.mkdirs())
    try {
      val source = File(folder, "a".repeat(64) + ".mp4")
      val part = File(folder, source.name + ".part")
      val bytes = ByteArray(NearbyWire.MEDIA_CHUNK + 73) { it.toByte() }
      source.writeBytes(bytes)
      part.writeBytes(bytes.copyOf(17))
      fun appendBlock() {
        val start = part.length().toString()
        val total = bytes.size.toString()
        val frame = MediaTransfer(token, source.toURI().toString(), start, total, "0").use {
          it.read(files).frame
        }
        val block = NearbyWire.receive(DataInputStream(frame.inputStream()), true) as NearbyWire.Frame.Media
        MediaTransfer(token, part.toURI().toString(), start, total, "0").use {
          it.append(files, block.body)
        }
      }
      appendBlock()
      assertEquals(17L + NearbyWire.MEDIA_CHUNK, part.length())
      appendBlock()
      assertArrayEquals(bytes, part.readBytes())

      val alias = File(folder, "b".repeat(64) + ".mp4.part")
      Files.createSymbolicLink(alias.toPath(), part.toPath())
      assertTrue(runCatching { files.open(alias.toURI().toString(), true).close() }.isFailure)
      assertTrue(runCatching { openPrivateFile(alias, true).close() }.isFailure)
      assertArrayEquals(bytes, part.readBytes())
    } finally {
      project.deleteRecursively()
    }
  }
}
