package expo.modules.pulsenearby

import java.security.SecureRandom
import java.util.Base64
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters

// Tiny, unreliable discovery datagrams. Only a random public service ID and
// the owner's explicitly announced label may identify an offer. A membership
// is queried by its existing opaque channel. Never put a Pulse secret here.
internal object AwareWire {
  const val SERVICE = "com.mieweb.pulse.v1"
  data class Message(val op: Char, val id: String, val label: String? = null, val key: ByteArray? = null)

  fun query(channel: String?) = ("?" + channel.orEmpty()).toByteArray()
  fun listing(id: String, label: String?) = ("!" + id + label.orEmpty()).toByteArray()

  fun parse(bytes: ByteArray): Message? {
    if (bytes.size == 1 && bytes[0] == '?'.code.toByte()) return Message('?', "")
    if (bytes.size !in 33..255) return null
    val op = bytes[0].toInt().toChar()
    val id = bytes.decodeToString(1, 33)
    if (!OfferWire.validId(id)) return null
    return when (op) {
      '?' -> if (bytes.size == 33) Message(op, id) else null
      '!' -> {
        val label = if (bytes.size == 33) null else try {
          bytes.decodeToString(33, bytes.size, throwOnInvalidSequence = true)
        } catch (_: Exception) { return null }
        if (label != null && !OfferWire.validName(label)) return null
        Message(op, id, label)
      }
      '+', '=' -> if (bytes.size == 65) Message(op, id, key = bytes.copyOfRange(33, 65)) else null
      else -> null
    }
  }

  // This ephemeral exchange enables encrypted Aware data paths and port
  // negotiation. It conveys no identity. Offer code comparison / room TLS-PSK
  // still run end to end, just as they do on an untrusted LAN.
  class Exchange {
    private val local = X25519PrivateKeyParameters(SecureRandom())
    fun packet(id: String, publisher: Boolean) =
      ((if (publisher) "=" else "+") + id).toByteArray() + local.generatePublicKey().encoded

    fun passphrase(remote: ByteArray): String {
      val shared = ByteArray(32)
      local.generateSecret(X25519PublicKeyParameters(remote, 0), shared, 0)
      return Base64.getUrlEncoder().withoutPadding().encodeToString(shared)
    }
  }
}
