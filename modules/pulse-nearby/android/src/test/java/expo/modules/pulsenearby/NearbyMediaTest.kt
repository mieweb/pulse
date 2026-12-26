package expo.modules.pulsenearby

import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.StandardOpenOption
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit.SECONDS
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyMediaTest {
  private val channel = "12".repeat(16)
  private val secret = "cd".repeat(32)
  private val token = "fe".repeat(16)
  private val lan = LoopbackLan()
  private val root = Files.createTempDirectory("nearby-media").toFile().canonicalFile
  private val host = Device("host")
  private val guest = Device("guest")

  private inner class Device(name: String) {
    private val documents = File(root, name)
    private val media = File(documents, "drafts/$channel/media").apply { mkdirs() }
    val source = File(media, "a".repeat(64) + ".mp4")
    val part = File(media, source.name + ".part")
    val events = LinkedBlockingQueue<Map<String, String>>()
    var beforeOpen: () -> Unit = {}
    val files = MediaFiles(documents) { file, receiving ->
      beforeOpen()
      val mode = if (receiving) StandardOpenOption.APPEND else StandardOpenOption.READ
      FileChannel.open(file.toPath(), mode, LinkOption.NOFOLLOW_LINKS)
    }
    val transport = NearbyTransport(lan::network, files) { events.add(it) }

    fun expect(type: String) = checkNotNull(events.poll(10, SECONDS)) { "Missing $type" }.also {
      assertEquals(channel, it["channel"])
      assertEquals(type, it["type"])
    }

    fun expectOpen(binary: Boolean, presence: Boolean = false) {
      val event = expect("open")
      assertEquals(if (binary) "1" else null, event["binary"])
      assertEquals(if (presence) "1" else null, event["presence"])
    }

    fun prepare(total: Int, offset: Int = 0) {
      transport.receiveMedia(channel, token, part.toURI().toString(), offset.toString(), total.toString())
      transport.send(channel, "ready")
    }

    fun send(total: Int, offset: Int = 0, expires: String = "0") =
      transport.sendMedia(channel, token, source.toURI().toString(), offset.toString(), total.toString(), expires)

    fun finish(sent: Int, received: Int) {
      val pending = mutableSetOf("sent", "received", "message")
      var last = 0L
      while (pending.isNotEmpty()) {
        val event = checkNotNull(events.poll(10, SECONDS)) { "Missing $pending" }
        val type = event.getValue("type")
        assertEquals(channel, event["channel"])
        if (type != "progress") assertTrue(event.toString(), pending.remove(type))
        if (type == "message") {
          assertEquals("control", event["data"])
        } else {
          assertEquals(token, event["transfer"])
          val end = event.getValue("offset").toLong()
          when (type) {
            "progress" -> {
              assertTrue(end > last && end < received)
              last = end
            }
            "received" -> {
              assertTrue("Expected progress before completion", last > 0L)
              assertEquals(received.toLong(), end)
            }
            "sent" -> assertEquals(sent.toLong(), end)
          }
        }
      }
    }
  }

  @After fun cleanup() {
    host.transport.destroy()
    guest.transport.destroy()
    root.deleteRecursively()
  }

  private fun connect() {
    host.transport.startMedia(channel, secret, true)
    guest.transport.startMedia(channel, secret, false)
    host.expectOpen(true)
    guest.expectOpen(true)
  }

  @Test fun presenceRequiresBothClientsAndIsRenegotiatedAfterReconnect() {
    host.transport.startWithPresence(channel, secret, true)
    guest.transport.startWithPresence(channel, secret, false)
    host.expectOpen(binary = true, presence = true)
    guest.expectOpen(binary = true, presence = true)
    host.transport.send(channel, "position")
    assertEquals("position", guest.expect("message")["data"])
    guest.transport.stop(channel)
    host.expect("close")
    guest.transport.startMedia(channel, secret, false)
    host.expectOpen(binary = true)
    guest.expectOpen(binary = true)
    guest.transport.stop(channel)
    host.expect("close")
    guest.transport.start(channel, secret, false)
    host.expectOpen(binary = false)
    guest.expectOpen(binary = false)
  }

  @Test fun presenceClientFallsBackToMediaOnlyServer() {
    host.transport.startMedia(channel, secret, true)
    guest.transport.startWithPresence(channel, secret, false)
    host.expectOpen(binary = true)
    guest.expectOpen(binary = true)
  }

  @Test fun presenceClientFallsBackToTextOnlyServer() {
    host.transport.start(channel, secret, true)
    guest.transport.startWithPresence(channel, secret, false)
    host.expectOpen(binary = false)
    guest.expectOpen(binary = false)
    guest.transport.send(channel, "old server")
    assertEquals("old server", host.expect("message")["data"])
  }

  @Test fun sendsBothDirectionsWithUnalignedResumeAndInterleavedControl() {
    connect()
    val first = Random(1).nextBytes(4 * 1024 * 1024 + 13)
    val second = Random(2).nextBytes(3 * 1024 * 1024)
    val offset = 89_123
    host.source.writeBytes(first)
    guest.source.writeBytes(second)
    guest.part.writeBytes(first.copyOf(offset))
    host.part.createNewFile()
    host.prepare(second.size)
    guest.prepare(first.size, offset)
    host.expect("message")
    guest.expect("message")
    host.send(first.size, offset)
    guest.send(second.size)
    host.transport.send(channel, "control")
    guest.transport.send(channel, "control")
    host.finish(first.size, second.size)
    guest.finish(second.size, first.size)
    assertArrayEquals(first, guest.part.readBytes())
    assertArrayEquals(second, host.part.readBytes())
  }

  @Test fun legacyServerKeepsTextFraming() {
    host.transport.start(channel, secret, true)
    guest.transport.startMedia(channel, secret, false)
    host.expectOpen(false)
    guest.expectOpen(false)
    guest.transport.send(channel, "old server")
    assertEquals("old server", host.expect("message")["data"])
  }

  @Test fun legacyClientKeepsTextFramingAndRejectsMedia() {
    host.transport.startMedia(channel, secret, true)
    guest.transport.start(channel, secret, false)
    host.expectOpen(false)
    guest.expectOpen(false)
    host.transport.send(channel, "old client")
    assertEquals("old client", guest.expect("message")["data"])
    host.send(1)
    host.expect("close")
    guest.expect("close")
  }

  @Test fun rejectsExpiredSendAndDoesNotWriteAfterStopDuringOpen() {
    connect()
    host.source.writeBytes(ByteArray(10))
    guest.part.createNewFile()
    host.send(10, expires = "1")
    host.expect("close")
    guest.expect("close")
    host.expectOpen(true)
    guest.expectOpen(true)
    val opening = CountDownLatch(1)
    val release = CountDownLatch(1)
    guest.beforeOpen = { opening.countDown(); check(release.await(5, SECONDS)) }
    guest.prepare(10)
    host.expect("message")
    host.send(10)
    host.expect("sent")
    assertTrue(opening.await(5, SECONDS))
    guest.transport.stop(channel)
    host.expect("close")
    release.countDown()
    guest.transport.startMedia(channel, secret, false)
    host.expectOpen(true)
    guest.expectOpen(true)
    guest.prepare(10)
    host.expect("message")
    host.send(10)
    host.expect("sent")
    guest.expect("received")
    assertArrayEquals(host.source.readBytes(), guest.part.readBytes())
  }

  @Test fun rejectsUnsolicitedOrMismatchedMediaOverTls() {
    host.transport.startMedia(channel, secret, true)
    val ad = checkNotNull(lan.advertised.poll(5, SECONDS))
    host.part.createNewFile()
    for (bad in listOf("unsolicited", "token", "offset", "size")) {
      Socket(ad.address.address, ad.address.port).use { socket ->
        socket.soTimeout = 5_000
        val session = NearbyWire.authenticate(socket, channel, NearbyWire.key(secret)!!, false, true)
        host.expectOpen(true)
        if (bad != "unsolicited") {
          host.prepare(1)
          val ready = NearbyWire.receive(DataInputStream(session.tls.inputStream)) as NearbyWire.Frame.Text
          assertEquals("ready", ready.text)
        }
        val size = if (bad == "size") 26 else 25
        val frame = ByteBuffer.allocate(4 + size).putInt(Int.MIN_VALUE or size)
        frame.put(ByteArray(16) { if (bad == "token") 0 else -2 })
        frame.putLong(if (bad == "offset") 1L else 0L)
        session.tls.outputStream.write(frame.array())
        host.expect("close")
        assertEquals(0L, host.part.length())
      }
    }
  }

  @Test fun mediaHeaderUsesRawIdBigEndianAbsoluteOffsetAndFlaggedBodyLength() {
    host.source.writeBytes(byteArrayOf(1, 2, 3))
    val block = MediaTransfer(token, host.source.toURI().toString(), "1", "3", "0").read(host.files)
    val expected = byteArrayOf(-128, 0, 0, 26) + ByteArray(16) { -2 } +
      byteArrayOf(0, 0, 0, 0, 0, 0, 0, 1, 2, 3)
    assertArrayEquals(expected, block.frame)
    for (invalid in listOf(24, 25, 25 + NearbyWire.MEDIA_CHUNK, Int.MAX_VALUE)) {
      val header = ByteBuffer.allocate(4).putInt(Int.MIN_VALUE or invalid).array()
      assertThrows(IOException::class.java) { NearbyWire.receive(DataInputStream(header.inputStream()), true) }
    }
    assertThrows(IOException::class.java) { NearbyWire.receive(DataInputStream(expected.inputStream())) }
  }

  @Test fun opensOnlyAnExistingLocalOriginalOrItsExactPartialFile() {
    val outside = File(root, "outside").apply { writeText("untouched") }
    Files.createSymbolicLink(host.source.toPath(), outside.toPath())
    assertThrows(IllegalArgumentException::class.java) { host.files.open(host.source.toURI().toString(), false) }
    assertThrows(IllegalArgumentException::class.java) { host.files.open(outside.toURI().toString(), false) }
    assertThrows(IllegalArgumentException::class.java) { host.files.open(host.source.toURI().toString(), true) }
    assertThrows(IOException::class.java) { host.files.open(host.part.toURI().toString(), true) }
    host.part.writeText("saved")
    val wrongOffset = MediaTransfer(token, host.part.toURI().toString(), "0", "1", "0")
    wrongOffset.use {
      val body = ByteBuffer.wrap(ByteArray(16) { -2 } + ByteArray(9))
      assertThrows(IllegalStateException::class.java) { it.append(host.files, body) }
    }
    assertEquals("saved", host.part.readText())
    assertEquals("untouched", outside.readText())
  }
}
