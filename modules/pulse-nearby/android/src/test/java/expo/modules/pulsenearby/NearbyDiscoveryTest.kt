package expo.modules.pulsenearby

import java.io.Closeable
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardOpenOption
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit.SECONDS
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyDiscoveryTest {
  private val channel = "12".repeat(16)
  private val secret = "cd".repeat(32)
  private val lan = LoopbackLan()
  private val queue = Executors.newSingleThreadScheduledExecutor()
  private val direct = LoopbackLan().network(queue)
  private val releases = LinkedBlockingQueue<Socket>()
  private val attempts = LinkedBlockingQueue<String>()

  // Simulate radio discovery only. The rest uses real TCP, offer code
  // comparison, invitation encryption and authenticated streaming.
  private val wifi = object : DirectWifi {
    override fun publish(id: String, port: Int, label: String?): Closeable {
      val attrs = label?.let { mapOf("v" to "1", "name" to it) } ?: emptyMap()
      return direct.advertise(if (label == null) "edit" else "offer", id, port, attrs) {}
    }
    override fun browse(channel: String?, found: (NearbyTarget) -> Unit, lost: (String) -> Unit) =
      direct.browse(if (channel == null) "offer" else "edit", {
        found(NearbyTarget(it.name, it.attributes, true) { socket ->
          attempts.add("direct")
          direct.connect(socket, it.address)
        })
      }, lost, {}, channel)
    override fun accept(socket: Socket) = socket.inetAddress.isLoopbackAddress
    override fun release(socket: Socket) { releases.add(socket) }
  }

  private fun offline(state: ScheduledExecutorService) = object : NearbyNetwork by lan.network(state) {
    override fun isLocal(address: InetAddress) = false
    override fun advertise(type: String, name: String, port: Int, attributes: Map<String, String>,
                           failed: () -> Unit): Closeable = throw IOException("No LAN")
    override fun browse(type: String, found: (NearbyService) -> Unit, lost: (String) -> Unit,
                        failed: () -> Unit, channel: String?): Closeable = throw IOException("No LAN")
  }

  private fun <T> LinkedBlockingQueue<T>.next() = checkNotNull(poll(6, SECONDS)) { "Missing event" }

  @After fun cleanup() { queue.shutdownNow() }

  @Test fun sealsTheDataPathWithEphemeralKeysAndRejectsInvalidListings() {
    val client = AwareWire.Exchange()
    val server = AwareWire.Exchange()
    val clientMessage = checkNotNull(AwareWire.parse(client.packet(channel, false)))
    val serverMessage = checkNotNull(AwareWire.parse(server.packet(channel, true)))
    val passphrase = client.passphrase(serverMessage.key!!)
    assertEquals(passphrase, server.passphrase(clientMessage.key!!))
    assertNotEquals(passphrase, AwareWire.Exchange().passphrase(serverMessage.key))
    assertTrue(passphrase.length in 8..63)
    assertThrows(IllegalStateException::class.java) { client.passphrase(ByteArray(32)) }
    assertEquals("?", AwareWire.query(null).decodeToString())
    assertEquals("?$channel", AwareWire.query(channel).decodeToString())
    assertEquals("!$channel", AwareWire.listing(channel, null).decodeToString())
    assertEquals("凯", AwareWire.parse(AwareWire.listing(channel, "凯"))?.label)
    assertEquals(null, AwareWire.parse(AwareWire.listing(channel, null))?.label)
    for (bad in listOf(
      "!bad".toByteArray(), AwareWire.listing(channel, " B"), AwareWire.listing(channel, "\n"),
      AwareWire.listing(channel, null) + byteArrayOf(-1), AwareWire.query(channel) + byteArrayOf(0),
      client.packet(channel, false).dropLast(1).toByteArray(), ByteArray(256),
    )) assertNull(AwareWire.parse(bad))
  }

  @Test fun prefersLanForDuplicateResultsAndWithdrawsBothOnStop() {
    val network = lan.network(queue)
    val search = NearbyDiscovery(queue, network, wifi, { error("Discovery failed") }, graceMs = 0)
    val results = LinkedBlockingQueue<NearbyTarget>()
    val ad = network.advertise("edit", channel, 1000, emptyMap()) {}
    val other = wifi.publish(channel, 1001, null)
    queue.submit { search.browse("edit", channel, results::add, {}) }.get()
    assertFalse(results.next().direct)
    // A lost LAN service should reveal the direct candidate, including
    // when a delayed direct result arrives after NSD reports the loss.
    ad.close()
    assertTrue(results.next().direct)
    queue.submit { search.close() }.get()
    other.close()
    network.advertise("edit", channel, 1002, emptyMap()) {}.close()
    queue.submit {}.get()
    assertNull(results.poll())
  }

  @Test fun losingLanResetsLanSocketsButLeavesAuthenticatedDirectPathsAlone() {
    lateinit var disconnect: () -> Unit
    val network = object : NearbyNetwork by lan.network(queue) {
      override fun advertise(type: String, name: String, port: Int, attributes: Map<String, String>,
                             failed: () -> Unit): Closeable {
        disconnect = failed
        return Closeable {}
      }
    }
    for (viaDirect in listOf(false, true)) {
      var reset = false
      val search = NearbyDiscovery(queue, network, wifi, { reset = true })
      queue.submit {
        search.advertise("edit", channel, 1000, emptyMap())
        search.connected(true, viaDirect)
        disconnect()
        search.close()
      }.get()
      assertEquals(!viaDirect, reset)
    }
  }

  @Test fun deviceOffersNeverFallBackToUnversionedAwareListings() {
    val events = LinkedBlockingQueue<Map<String, Any>>()
    val offers = NearbyOffers(::offline, wifi) { events.add(it) }
    try {
      offers.offerNearby(channel, "Owner", OfferPurpose.DEVICE)
      assertEquals("error", events.next()["type"])
      offers.browseNearby(channel, OfferPurpose.DEVICE)
      assertEquals("error", events.next()["type"])
    } finally {
      offers.destroy()
    }
  }

  @Test fun noLanOfferStillRequiresComparisonAndApproval() {
    val hostEvents = LinkedBlockingQueue<Map<String, Any>>()
    val guestEvents = LinkedBlockingQueue<Map<String, Any>>()
    val host = NearbyOffers(::offline, wifi) { hostEvents.add(it) }
    val guest = NearbyOffers(::offline, wifi) { guestEvents.add(it) }
    try {
      host.offerNearby(channel, "Owner")
      guest.browseNearby(channel)
      val offer = (guestEvents.next()["offers"] as List<*>).single() as Map<*, *>
      guest.requestNearby(channel, offer["id"] as String, "Guest")
      val request = hostEvents.next()
      assertEquals("request", request["type"])
      assertEquals("Guest", request["name"])
      assertEquals(request["code"], guestEvents.next()["code"])
      assertNull(guestEvents.poll())
      val invitation = "pulsecam://nearby#1.$channel.$secret.1800000000000"
      host.approveNearby(channel, request["request"] as String, invitation)
      assertEquals(invitation, guestEvents.next()["invitation"])
      assertEquals("sent", hostEvents.next()["type"])
      repeat(2) { assertTrue(releases.next().isClosed) }
    } finally {
      host.destroy()
      guest.destroy()
    }
  }

  @Test fun unreachableLanRetriesDirectAndTransfersBinaryMediaOverTls() {
    val attempts = this.attempts
    fun isolated(state: ScheduledExecutorService) = object : NearbyNetwork by lan.network(state) {
      override fun connect(socket: Socket, address: InetSocketAddress) {
        attempts.add("lan")
        throw IOException("Isolated Wi-Fi")
      }
    }
    val root = Files.createTempDirectory("direct-media").toFile().canonicalFile
    val files = MediaFiles(root) { file, receiving ->
      FileChannel.open(file.toPath(), if (receiving) StandardOpenOption.APPEND else StandardOpenOption.READ)
    }
    val hostEvents = LinkedBlockingQueue<Map<String, String>>()
    val guestEvents = LinkedBlockingQueue<Map<String, String>>()
    val host = NearbyTransport(::isolated, files, wifi) { hostEvents.add(it) }
    val guest = NearbyTransport(::isolated, files, wifi) { guestEvents.add(it) }
    try {
      host.startMedia(channel, secret, true)
      guest.startMedia(channel, secret, false)
      assertEquals("lan", attempts.next())
      assertEquals("direct", attempts.next())
      assertEquals("1", guestEvents.next()["binary"])
      assertEquals("1", hostEvents.next()["binary"])
      val dir = File(root, "drafts/$channel/media").apply { mkdirs() }
      val source = File(dir, "a".repeat(64) + ".mp4").apply { writeText("bytes") }
      val part = File(dir, source.name + ".part").apply { createNewFile() }
      guest.receiveMedia(channel, channel, part.toURI().toString(), "0", "5")
      guest.send(channel, "ready")
      assertEquals("ready", hostEvents.next()["data"])
      host.sendMedia(channel, channel, source.toURI().toString(), "0", "5", "0")
      assertEquals("received", guestEvents.next()["type"])
      assertEquals("sent", hostEvents.next()["type"])
      assertArrayEquals(source.readBytes(), part.readBytes())
    } finally {
      host.destroy()
      guest.destroy()
      root.deleteRecursively()
    }
  }
}
