package expo.modules.pulsedesktopremote

import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketAddress
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLException
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.Buffer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DesktopRequestTest {
  @get:Rule val cache = TemporaryFolder()
  private val server = MockWebServer()
  private val cert = HeldCertificate.Builder().commonName("Pulse Desktop").build()
  private val pin = MessageDigest.getInstance("SHA-256").digest(cert.certificate.encoded)
    .joinToString("") { "%02x".format(it) }
  private val secret = "a-b_".repeat(12)
  private val id = "9a3a38db-7a18-4378-b920-f0c7a5f44536"
  private val loopback = InetAddress.getLoopbackAddress()

  // Keep the real private-IP validation and TLS handshake. Route test sockets to this fixture only.
  private val testLan = object : SocketFactory() {
    override fun createSocket() = object : Socket() {
      override fun connect(endpoint: SocketAddress, timeout: Int) {
        super.connect(InetSocketAddress(loopback, server.port), timeout)
      }
    }
    override fun createSocket(h: String, p: Int): Socket = error("Unexpected connection")
    override fun createSocket(h: InetAddress, p: Int): Socket = error("Unexpected connection")
    override fun createSocket(h: String, p: Int, l: InetAddress, n: Int): Socket = error("Unexpected connection")
    override fun createSocket(h: InetAddress, p: Int, l: InetAddress, n: Int): Socket = error("Unexpected connection")
  }

  @Before fun listen() {
    val tls = HandshakeCertificates.Builder().heldCertificate(cert).build()
    server.useHttps(tls.sslSocketFactory(), false)
    server.start(loopback, 0)
  }

  @After fun close() = server.shutdown()

  private fun request(
    action: String,
    host: String = "10.0.0.18",
    port: Int = server.port,
    fingerprint: String = pin,
    credential: String = secret,
    take: String? = id,
  ) = DesktopRequest(host, port, fingerprint, action, credential, take, true)

  private fun send(action: String, response: MockResponse): String {
    server.enqueue(response)
    return request(action).execute(testLan, cache.root)
  }

  @Test fun validatesInputsBeforeOpeningASocket() {
    for (host in listOf("evil.example", "127.0.0.1", "172.32.0.1", "8.8.8.8", "10.0.0.01", "10.0.0.256", "::1")) {
      assertThrows(IllegalArgumentException::class.java) { request("pair", host = host) }
    }
    for (host in listOf("10.0.0.8", "192.168.9.7", "172.16.1.255", "172.31.1.2")) request("pair", host = host)
    assertThrows(IllegalArgumentException::class.java) { request("pair", port = 65536) }
    assertThrows(IllegalArgumentException::class.java) { request("pair", fingerprint = "x".repeat(64)) }
    assertThrows(IllegalArgumentException::class.java) { request("pair", credential = "$secret\r\n") }
    assertThrows(IllegalArgumentException::class.java) { request("pair", credential = "short") }
    assertThrows(IllegalArgumentException::class.java) { request("start", take = null) }
    assertThrows(IllegalArgumentException::class.java) { request("clip", take = "../$id") }
    assertThrows(IllegalArgumentException::class.java) { request("payload") }
  }

  @Test fun rejectsWrongLeafBeforeSendingCredentials() {
    server.enqueue(MockResponse().setBody("ok"))
    assertThrows(SSLException::class.java) {
      request("heartbeat", fingerprint = "0".repeat(64)).execute(testLan, cache.root)
    }
    assertNull(server.takeRequest(100, TimeUnit.MILLISECONDS)?.getHeader("Authorization"))
  }

  @Test fun refusesRedirectWithoutReplayingCredentials() {
    val redirect = MockResponse().setResponseCode(307).setHeader("Location", "https://10.0.0.18:${server.port}/other")
    assertThrows(IOException::class.java) { send("heartbeat", redirect) }
    assertEquals(1, server.requestCount)
  }

  @Test fun onlyPairUsesInviteAndOnlyStartRequestsThePhoneMic() {
    val ok = """{"ok":true}"""
    assertEquals(ok, send("pair", MockResponse().setBody(ok)))
    val pair = server.takeRequest()
    assertEquals("/pair", pair.path)
    assertNull(pair.getHeader("Authorization"))
    assertEquals(secret, JSONObject(pair.body.readUtf8()).getString("invite"))
    for (action in listOf("start", "stop", "ack", "heartbeat", "probe", "disconnect")) {
      assertEquals(ok, send(action, MockResponse().setBody(ok)))
      val command = server.takeRequest()
      assertEquals("POST", command.method)
      assertEquals("/$action", command.path)
      assertEquals("Bearer $secret", command.getHeader("Authorization"))
      val payload = JSONObject(command.body.readUtf8())
      assertEquals(action == "start", payload.optBoolean("phoneMic"))
      assertEquals(action in listOf("start", "stop", "ack"), payload.has("takeId"))
      if (payload.has("takeId")) assertEquals(id, payload.getString("takeId"))
    }
  }

  @Test fun distinguishesRevocationAndRefusalFromAnUncertainDelivery() {
    assertEquals("""{"revoked":true}""", send("probe", MockResponse().setResponseCode(401)))
    assertEquals("""{"revoked":true}""", send("heartbeat", MockResponse().setResponseCode(403)))
    assertThrows(IOException::class.java) { send("stop", MockResponse().setResponseCode(403)) }
    val refusal = MockResponse().setResponseCode(409).setBody("""{"error":"Select a region"}""")
    assertEquals("Select a region", JSONObject(send("start", refusal)).getString("refused"))
    assertThrows(IOException::class.java) { send("heartbeat", MockResponse().setBody("x".repeat(8193))) }
  }

  @Test fun keepsPreviewOutOfStorageAndRejectsOversizedFramesWithoutContentLength() {
    assertEquals("unsupported", send("preview", MockResponse().setResponseCode(404)))
    assertEquals("unavailable", send("preview", MockResponse().setResponseCode(409)))
    val oversized = MockResponse().setHeader("Content-Type", "image/jpeg")
      .setChunkedBody(Buffer().write(ByteArray(256 * 1024 + 1)), 4096)
    assertThrows(IOException::class.java) { send("preview", oversized) }
    assertTrue(cache.root.listFiles()!!.isEmpty())
  }

  @Test fun onlyClipDownloadsCanOutlastTheirReadTimeout() {
    val clip = request("clip").client(testLan)
    assertEquals(0, clip.callTimeoutMillis)
    assertEquals(60_000, clip.readTimeoutMillis)
    assertEquals(8_000, clip.connectTimeoutMillis)
    for (action in listOf("pair", "start", "stop", "ack", "heartbeat", "probe", "disconnect", "preview")) {
      val command = request(action).client(testLan)
      assertTrue(action, command.callTimeoutMillis > 0)
      assertEquals(action, command.readTimeoutMillis, command.callTimeoutMillis)
    }
  }

  @Test fun streamsEachDownloadAndCleansUpIncompleteFiles() {
    fun video() = MockResponse().setHeader("Content-Type", "video/mp4").setBody("example")
    val uri = send("clip", video())
    assertTrue(uri.startsWith("file:///"))
    val file = File(URI(uri))
    assertEquals("example", file.readText())
    val get = server.takeRequest()
    assertEquals("GET", get.method)
    assertEquals("/clips/$id", get.path)
    assertEquals("Bearer $secret", get.getHeader("Authorization"))
    assertThrows(IOException::class.java) {
      send("clip", video().setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
    }
    assertThrows(IllegalArgumentException::class.java) { send("clip", MockResponse().setBody("not video")) }
    assertEquals(listOf(file), file.parentFile!!.listFiles()!!.toList())
  }
}
