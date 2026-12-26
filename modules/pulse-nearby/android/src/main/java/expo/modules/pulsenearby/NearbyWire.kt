package expo.modules.pulsenearby

import java.io.DataInputStream
import java.io.IOException
import java.net.Socket
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.util.Vector
import org.bouncycastle.tls.CipherSuite
import org.bouncycastle.tls.PSKTlsClient
import org.bouncycastle.tls.PSKTlsServer
import org.bouncycastle.tls.ProtocolName
import org.bouncycastle.tls.ProtocolVersion
import org.bouncycastle.tls.TlsClientProtocol
import org.bouncycastle.tls.TlsPSKIdentityManager
import org.bouncycastle.tls.TlsProtocol
import org.bouncycastle.tls.TlsServerProtocol
import org.bouncycastle.tls.crypto.impl.bc.BcTlsCrypto

// This is the same TLS 1.2 PSK profile as NearbyTransport.swift on iOS and macOS.
// Offer exactly RFC 5487 suite 0x00a8. No certificates, tickets or cached sessions.
internal object NearbyWire {
  const val MAX_FRAME = 2 * 1024 * 1024
  const val MEDIA_HEADER = 24
  const val MEDIA_CHUNK = 128 * 1024
  private val mediaProtocol = ProtocolName.asUtf8Encoding("pulse-media/1")
  private val presenceProtocol = ProtocolName.asUtf8Encoding("pulse-media-presence/1")
  val channelPattern = Regex("[0-9a-f]{32}")
  private val secretPattern = Regex("[0-9a-f]{64}")

  fun key(hex: String): ByteArray? {
    if (!secretPattern.matches(hex)) return null
    return ByteArray(32) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
  }

  class Session(val tls: TlsProtocol, negotiated: ProtocolName?) {
    val presence = negotiated == presenceProtocol
    val binary = presence || negotiated == mediaProtocol
  }

  fun authenticate(socket: Socket, channel: String, key: ByteArray, listen: Boolean,
                   media: Boolean = false, presence: Boolean = false): Session {
    val crypto = BcTlsCrypto(SecureRandom())
    val identity = channel.toByteArray()
    val input = socket.getInputStream()
    val output = socket.getOutputStream()
    // Older bundles reject presence messages. Both clients must opt in, with
    // media-only and original UTF-8 framing as the two compatible fallbacks.
    val protocols = when {
      !media -> null
      presence -> Vector(listOf(presenceProtocol, mediaProtocol))
      else -> Vector(listOf(mediaProtocol))
    }
    if (!listen) {
      val client = object : PSKTlsClient(crypto, identity, key) {
        override fun getProtocolNames() = protocols
        fun negotiated() = context.securityParametersConnection.applicationProtocol
        override fun getSupportedVersions() = arrayOf(ProtocolVersion.TLSv12)
        override fun getSupportedCipherSuites() = intArrayOf(CipherSuite.TLS_PSK_WITH_AES_128_GCM_SHA256)
      }
      val tls = TlsClientProtocol(input, output).apply { connect(client) }
      return Session(tls, client.negotiated())
    }
    val credentials = object : TlsPSKIdentityManager {
      override fun getHint(): ByteArray? = null
      // The TLS stack erases the key returned from this callback after use.
      override fun getPSK(offered: ByteArray): ByteArray? =
        if (identity.contentEquals(offered)) key.copyOf() else null
    }
    val server = object : PSKTlsServer(crypto, credentials) {
      override fun getProtocolNames() = protocols
      fun negotiated() = context.securityParametersConnection.applicationProtocol
      // A PSK handshake has no certificate. Apple's TLS client rejects the
      // server's OCSP-status extension when there is no certificate to staple.
      override fun allowCertificateStatus() = false
      override fun allowMultiCertStatus() = false
      override fun getSupportedVersions() = arrayOf(ProtocolVersion.TLSv12)
      override fun getSupportedCipherSuites() = intArrayOf(CipherSuite.TLS_PSK_WITH_AES_128_GCM_SHA256)
    }
    val tls = TlsServerProtocol(input, output).apply { accept(server) }
    return Session(tls, server.negotiated())
  }

  fun frame(text: String): ByteArray? {
    if (text.length > MAX_FRAME) return null
    val bytes = text.toByteArray()
    if (bytes.size > MAX_FRAME) return null
    return ByteBuffer.allocate(bytes.size + 4).putInt(bytes.size).put(bytes).array()
  }

  sealed interface Frame {
    class Text(val text: String) : Frame
    class Media(val body: ByteBuffer) : Frame
  }

  fun receive(input: DataInputStream, binary: Boolean = false): Frame {
    val length = input.readInt()
    if (length < 0) {
      val size = length and Int.MAX_VALUE
      if (!binary || size !in (MEDIA_HEADER + 1)..(MEDIA_HEADER + MEDIA_CHUNK)) {
        throw IOException("Invalid nearby media frame")
      }
      val body = ByteArray(size)
      input.readFully(body)
      return Frame.Media(ByteBuffer.wrap(body))
    }
    if (length > MAX_FRAME) throw IOException("Invalid nearby frame length")
    val body = ByteArray(length)
    input.readFully(body)
    return Frame.Text(body.decodeToString(throwOnInvalidSequence = true))
  }
}
