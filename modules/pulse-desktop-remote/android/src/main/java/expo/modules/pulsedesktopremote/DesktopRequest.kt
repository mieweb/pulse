package expo.modules.pulsedesktopremote

import android.graphics.BitmapFactory
import java.io.File
import java.io.IOException
import java.net.Proxy
import java.net.URI
import java.security.MessageDigest
import java.security.cert.Certificate
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import okhttp3.ConnectionPool
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody
import org.json.JSONObject

internal val desktopPin = Regex("[a-f0-9]{64}")
private val secret = Regex("[A-Za-z0-9_-]{24,256}")
private val take = Regex("[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")

internal fun isLanAddress(host: String): Boolean {
  val ip = host.split('.').map { it.toIntOrNull() ?: return false }
  if (ip.size != 4 || ip.any { it !in 0..255 } || ip.joinToString(".") != host) return false
  return ip[0] == 10 || (ip[0] == 172 && ip[1] in 16..31) || (ip[0] == 192 && ip[1] == 168)
}

// The QR authenticates the exact self-signed leaf, not a public CA or a DNS name.
// Scope both the TLS context and this verifier to one private endpoint and request.
private class DesktopTrust(private val pin: String) : X509TrustManager {
  fun matches(leaf: Certificate?): Boolean {
    if (leaf == null) return false
    val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
    return digest.joinToString("") { "%02x".format(it) } == pin
  }

  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    if (!matches(chain.firstOrNull())) throw CertificateException("The Mac certificate changed.")
  }

  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
    throw CertificateException("Client certificates are unsupported.")
  }

  override fun getAcceptedIssuers() = emptyArray<X509Certificate>()
}

internal class DesktopRequest(
  private val host: String,
  port: Int,
  private val pin: String,
  private val action: String,
  credential: String,
  takeId: String?,
  phoneMic: Boolean,
) {
  private val request: Request

  init {
    require(isLanAddress(host) && port in 1..65535 && desktopPin.matches(pin) && secret.matches(credential)) {
      "Invalid desktop pairing information."
    }
    val payload = JSONObject()
    when (action) {
      "pair" -> payload.put("invite", credential)
      "start", "stop", "ack", "clip" -> {
        require(takeId != null && take.matches(takeId)) { "Invalid take." }
        payload.put("takeId", takeId)
        if (action == "start" && phoneMic) payload.put("phoneMic", true)
      }
      "heartbeat", "probe", "disconnect", "preview" -> Unit
      else -> throw IllegalArgumentException("Unknown desktop command.")
    }
    val path = if (action == "clip") "clips/$takeId" else action
    request = Request.Builder().url("https://$host:$port/$path").apply {
      if (action != "pair") header("Authorization", "Bearer $credential")
      if (action != "clip" && action != "preview") {
        post(payload.toString().toRequestBody("application/json".toMediaType()))
      }
    }.build()
  }

  fun execute(lan: SocketFactory, cacheDir: File): String =
    client(lan).newCall(request).execute().use { response -> read(response, cacheDir) }

  internal fun client(lan: SocketFactory): OkHttpClient {
    val trust = DesktopTrust(pin)
    val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    val timeout = when (action) {
      "heartbeat", "probe", "preview" -> 3L
      "clip" -> 60L
      "pair" -> 45L
      "stop" -> 30L
      else -> 8L
    }
    // No shared cookies, credentials, cache, proxy, redirects or automatic command retries.
    return OkHttpClient.Builder()
      .socketFactory(lan)
      .sslSocketFactory(tls.socketFactory, trust)
      .hostnameVerifier { name, session -> name == host && trust.matches(session.peerCertificates.firstOrNull()) }
      .protocols(listOf(Protocol.HTTP_1_1))
      .proxy(Proxy.NO_PROXY)
      .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
      .followRedirects(false)
      .followSslRedirects(false)
      .retryOnConnectionFailure(false)
      .connectTimeout(minOf(timeout, 8L), TimeUnit.SECONDS)
      .readTimeout(timeout, TimeUnit.SECONDS)
      // A large take can keep making progress for minutes. Bound idle reads
      // without imposing a deadline on the whole download.
      .callTimeout(if (action == "clip") 0L else timeout, TimeUnit.SECONDS)
      .build()
  }

  private fun read(response: Response, cacheDir: File): String {
    val code = response.code
    val body = checkNotNull(response.body)
    if (action == "preview" && code == 404) return "unsupported"
    if (action == "preview" && code == 409) return "unavailable"
    if ((action == "heartbeat" || action == "probe") && (code == 401 || code == 403)) {
      return """{"revoked":true}"""
    }
    // A definite refusal is distinct from a lost Start reply, which requires Stop and recovery.
    if (action == "start" && code == 409) {
      val reason = runCatching { JSONObject(body.text()).get("error") as? String }.getOrNull()
      return JSONObject().put("refused", reason?.take(240) ?: "Check the capture region on your Mac.").toString()
    }
    when (code) {
      200 -> Unit
      401, 403 -> throw IOException("This Mac no longer recognizes this phone. Forget the pairing and scan a new code.")
      404 -> throw IOException("The Mac could not find this take.")
      409 -> throw IOException("The Mac is busy or the capture region is not ready.")
      else -> throw IOException("Desktop request failed ($code).")
    }
    return when (action) {
      "preview" -> body.preview()
      "clip" -> body.saveClip(cacheDir)
      else -> body.text()
    }
  }
}

private fun ResponseBody.bytesUpTo(limit: Int): ByteArray {
  val source = source()
  if (contentLength() > limit || source.request(limit + 1L)) throw IOException("Desktop response too large.")
  return source.readByteArray()
}

private fun ResponseBody.text() = bytesUpTo(8192).decodeToString(throwOnInvalidSequence = true)

private fun ResponseBody.hasType(type: String) = contentType()?.let { "${it.type}/${it.subtype}" } == type

private fun ResponseBody.preview(): String {
  require(hasType("image/jpeg")) { "Invalid Mac preview." }
  val frame = bytesUpTo(256 * 1024)
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(frame, 0, frame.size, bounds)
  require(bounds.outMimeType == "image/jpeg" && bounds.outWidth in 1..540 && bounds.outHeight in 1..960) {
    "Invalid Mac preview."
  }
  return "data:image/jpeg;base64," + Base64.getEncoder().encodeToString(frame)
}

private fun ResponseBody.saveClip(cacheDir: File): String {
  require(hasType("video/mp4")) { "The desktop returned an invalid clip." }
  val folder = File(cacheDir, "pulse-desktop-takes").apply { mkdirs() }
  val file = File.createTempFile("take-", ".mp4", folder)
  try {
    val size = file.outputStream().use { byteStream().copyTo(it) }
    if (size == 0L || (contentLength() >= 0L && size != contentLength())) throw IOException("Incomplete Mac clip.")
    return URI("file", "", file.absolutePath, null).toASCIIString()
  } catch (error: Exception) {
    file.delete()
    throw error
  }
}
