package expo.modules.pulsenearby

import java.io.DataInputStream
import java.io.IOException
import java.net.Socket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit.SECONDS
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class NearbyTransportTest {
  private val lan = LoopbackLan()
  private val channel = "12".repeat(16)
  private val secret = "cd".repeat(32)
  private val host = Device()
  private val guest = Device()

  private inner class Device {
    private val events = LinkedBlockingQueue<Map<String, String>>()
    val transport = NearbyTransport(lan::network) { events.add(it) }

    fun expect(type: String, data: String? = null, id: String = channel) {
      val event = checkNotNull(events.poll(5, SECONDS)) { "Missing $type event" }
      assertEquals(id, event["channel"])
      assertEquals(type, event["type"])
      assertEquals(data, event["data"])
    }
  }

  @After fun cleanup() {
    host.transport.destroy()
    guest.transport.destroy()
  }

  @Test fun wrongKeyNeverOpensAndAReplacedClientCanConnect() {
    host.transport.start(channel, secret, true)
    guest.transport.start(channel, "ab".repeat(32), false)
    guest.expect("error")
    guest.expect("error")
    guest.transport.start(channel, secret, false)
    host.expect("open")
    guest.expect("open")
    host.transport.send(channel, "字幕\n🎥")
    guest.expect("message", "字幕\n🎥")
    guest.transport.send(channel, "")
    host.expect("message", "")
  }

  @Test fun refusesADifferentPskIdentityEvenWithTheRightSecret() {
    host.transport.start(channel, secret, true)
    val ad = checkNotNull(lan.advertised.poll(5, SECONDS))
    Socket(ad.address.address, ad.address.port).use { socket ->
      socket.soTimeout = 5_000
      assertThrows(IOException::class.java) {
        NearbyWire.authenticate(socket, "a".repeat(32), NearbyWire.key(secret)!!, false)
      }
    }
    guest.transport.start(channel, secret, false)
    host.expect("open")
    guest.expect("open")
  }

  @Test fun drainsQueuedFramesBeforeClosingAndRediscoversARestartedHost() {
    guest.transport.start(channel, secret, false)
    host.transport.start(channel, secret, true)
    host.expect("open")
    guest.expect("open")
    val maximum = "🎥".repeat(NearbyWire.MAX_FRAME / 4)
    host.transport.send(channel, maximum + "x")
    host.expect("error")
    host.transport.send(channel, maximum)
    host.transport.send(channel, "receipt")
    host.transport.stop(channel)
    guest.expect("message", maximum)
    guest.expect("message", "receipt")
    guest.expect("close")
    host.transport.start(channel, secret, true)
    guest.expect("open")
    host.expect("open")
  }

  @Test fun rejectsInvalidCredentialsBeforeDiscovery() {
    host.transport.start("invalid", secret, true)
    host.expect("error", id = "")
    host.transport.start(channel, secret.uppercase(), true)
    host.expect("error")
    assertNull(lan.advertised.poll())
  }

  @Test fun enforcesUnsignedBigEndianLengthsCompleteFramesAndStrictUtf8() {
    assertArrayEquals(byteArrayOf(0, 0, 0, 2, -61, -87), NearbyWire.frame("é"))
    for (frame in listOf(
      byteArrayOf(-1, -1, -1, -1), // UInt32 overflow
      byteArrayOf(0, 32, 0, 1),    // above the 2 MiB limit
      byteArrayOf(0, 0, 0, 2, 1),  // truncated body
      byteArrayOf(0, 0, 0, 1, -1), // invalid UTF-8
    )) {
      assertThrows(IOException::class.java) { NearbyWire.receive(DataInputStream(frame.inputStream())) }
    }
  }
}
