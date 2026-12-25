package expo.modules.pulsenearby

import java.io.DataInputStream
import java.io.IOException
import java.net.Socket
import java.nio.ByteBuffer
import java.security.SecureRandom
import org.bouncycastle.tls.CipherSuite
import org.bouncycastle.tls.PSKTlsClient
import org.bouncycastle.tls.PSKTlsServer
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
  val channelPattern = Regex("[0-9a-f]{32}")
  private val secretPattern = Regex("[0-9a-f]{64}")

  fun key(hex: String): ByteArray? {
    if (!secretPattern.matches(hex)) return null
    return ByteArray(32) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
  }

  fun authenticate(socket: Socket, channel: String, key: ByteArray, listen: Boolean): TlsProtocol {
    val crypto = BcTlsCrypto(SecureRandom())
    val identity = channel.toByteArray()
    val input = socket.getInputStream()
    val output = socket.getOutputStream()
    if (!listen) {
      val client = object : PSKTlsClient(crypto, identity, key) {
        override fun getSupportedVersions() = arrayOf(ProtocolVersion.TLSv12)
        override fun getSupportedCipherSuites() = intArrayOf(CipherSuite.TLS_PSK_WITH_AES_128_GCM_SHA256)
      }
      return TlsClientProtocol(input, output).apply { connect(client) }
    }
    val credentials = object : TlsPSKIdentityManager {
      override fun getHint(): ByteArray? = null
      // The TLS stack erases the key returned from this callback after use.
      override fun getPSK(offered: ByteArray): ByteArray? =
        if (identity.contentEquals(offered)) key.copyOf() else null
    }
    val server = object : PSKTlsServer(crypto, credentials) {
      // A PSK handshake has no certificate. Apple's TLS client rejects the
      // server's OCSP-status extension when there is no certificate to staple.
      override fun allowCertificateStatus() = false
      override fun allowMultiCertStatus() = false
      override fun getSupportedVersions() = arrayOf(ProtocolVersion.TLSv12)
      override fun getSupportedCipherSuites() = intArrayOf(CipherSuite.TLS_PSK_WITH_AES_128_GCM_SHA256)
    }
    return TlsServerProtocol(input, output).apply { accept(server) }
  }

  fun frame(text: String): ByteArray? {
    if (text.length > MAX_FRAME) return null
    val bytes = text.toByteArray()
    if (bytes.size > MAX_FRAME) return null
    return ByteBuffer.allocate(bytes.size + 4).putInt(bytes.size).put(bytes).array()
  }

  fun receive(input: DataInputStream): String {
    val length = input.readInt()
    if (length !in 0..MAX_FRAME) throw IOException("Invalid nearby frame length")
    val body = ByteArray(length)
    input.readFully(body)
    return body.decodeToString(throwOnInvalidSequence = true)
  }
}
