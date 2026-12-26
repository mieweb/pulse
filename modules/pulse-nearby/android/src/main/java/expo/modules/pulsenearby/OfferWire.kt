package expo.modules.pulsenearby

import java.io.DataInputStream
import java.math.BigInteger
import java.net.Socket
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.bouncycastle.crypto.digests.SHA256Digest
import org.bouncycastle.crypto.generators.HKDFBytesGenerator
import org.bouncycastle.crypto.params.HKDFParameters
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.bouncycastle.util.encoders.Hex

// Match DeviceAgreement in NearbyOffers.swift. The introducer only relays
// public keys. Each endpoint derives the same direct connection credentials.
internal object DeviceAgreement {
  private val key = Regex("[0-9a-f]{64}")
  private val modulus = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))

  private fun localKey(text: String): X25519PrivateKeyParameters {
    require(key.matches(text) && text.any { it != '0' })
    return X25519PrivateKeyParameters(Hex.decodeStrict(text), 0)
  }

  fun publicKey(privateKey: String): String =
    Hex.toHexString(localKey(privateKey).generatePublicKey().encoded)

  fun pair(privateKey: String, localId: String, remotePublic: String, remoteId: String): Map<String, String> {
    require(OfferWire.validId(localId) && OfferWire.validId(remoteId) && localId != remoteId)
    val local = localKey(privateKey)
    val localPublic = Hex.toHexString(local.generatePublicKey().encoded)
    require(key.matches(remotePublic) && localPublic != remotePublic)
    val remote = Hex.decodeStrict(remotePublic)
    require(BigInteger(1, remote.reversedArray()) < modulus)
    val shared = ByteArray(32)
    local.generateSecret(X25519PublicKeyParameters(remote, 0), shared, 0)
    require(shared.any { it != 0.toByte() })
    val endpoints = listOf(localId + localPublic, remoteId + remotePublic).sorted().joinToString("")
    fun derive(purpose: String, size: Int): String {
      val hkdf = HKDFBytesGenerator(SHA256Digest())
      val info = "pulse-introduction/v1/$purpose".toByteArray()
      hkdf.init(HKDFParameters(shared, endpoints.toByteArray(), info))
      return Hex.toHexString(ByteArray(size).also { hkdf.generateBytes(it, 0, size) })
    }
    return mapOf("channel" to derive("channel", 16), "secret" to derive("psk", 32))
  }
}

// The TXT version separates discovery. Bind that choice to the comparison code,
// sealed messages and invitation type even if the listing is mislabelled.
internal enum class OfferPurpose(val version: String, val context: String, prefix: String) {
  PROJECT("1", "pulse-offer/v1/", "(?:pulsecam|pulsenearby)://nearby"),
  DEVICE("2", "pulse-device/v1/", "pulsecam://device");

  private val invitation = Regex("""$prefix#1\.[0-9a-f]{32}\.[0-9a-f]{64}\.[0-9]{13}""")
  fun validInvitation(text: String) = invitation.matches(text)
}

// Match the Apple offer protocol in ios/NearbyOffers.swift. Only a one-time invitation
// travels over this socket. The authenticated channel redeems it separately.
internal object OfferWire {
  private val id = Regex("[0-9a-f]{32}")
  private val random = SecureRandom()

  fun validId(text: String) = id.matches(text)

  fun validName(name: String): Boolean {
    if (name.length !in 1..60 || name != name.trim { it.isWhitespace() || it == '\uFEFF' || it == '\u200B' }) return false
    // The same control and bidirectional formatting characters excluded by validOfferName.
    return name.none {
      it.isISOControl() || it == '\u061C' || it == '\u200E' || it == '\u200F' ||
        it in '\u202A'..'\u202E' || it in '\u2066'..'\u2069'
    } && Charsets.UTF_8.newEncoder().canEncode(name)
  }

  private fun hash(key: ByteArray) = MessageDigest.getInstance("SHA-256").digest(key)
  private fun read(socket: Socket, count: Int) =
    ByteArray(count).also { DataInputStream(socket.getInputStream()).readFully(it) }

  fun request(socket: Socket, offer: String, owner: String, name: String, purpose: OfferPurpose): OfferKeys {
    require(validName(name))
    val guest = X25519PrivateKeyParameters(random)
    val publicKey = guest.generatePublicKey().encoded
    // Commit before seeing the owner's public key. Neither side gets to pick its key
    // after learning the other's in order to choose the displayed comparison code.
    socket.getOutputStream().write(hash(publicKey))
    val keys = OfferKeys(guest, read(socket, 32), offer, owner, isOwner = false, purpose = purpose)
    socket.getOutputStream().write(publicKey + keys.seal(name, "name"))
    return keys
  }

  fun accept(socket: Socket, offer: String, owner: String, purpose: OfferPurpose): Pair<String, OfferKeys> {
    val commitment = read(socket, 32)
    val host = X25519PrivateKeyParameters(random)
    socket.getOutputStream().write(host.generatePublicKey().encoded)
    val guest = read(socket, 32)
    require(MessageDigest.isEqual(hash(guest), commitment))
    val keys = OfferKeys(host, guest, offer, owner, isOwner = true, purpose = purpose)
    val name = keys.open(read(socket, OfferKeys.FRAME_SIZE), "name")
    require(validName(name))
    return name to keys
  }

  fun answer(socket: Socket, keys: OfferKeys, text: String?) {
    require(text == null || keys.purpose.validInvitation(text))
    socket.getOutputStream().write(keys.seal(text.orEmpty(), "answer"))
  }

  fun receiveAnswer(socket: Socket, keys: OfferKeys): String? {
    val reply = keys.open(read(socket, OfferKeys.FRAME_SIZE), "answer")
    require(reply.isEmpty() || keys.purpose.validInvitation(reply))
    socket.getOutputStream().write(keys.seal("received", "receipt"))
    return reply.ifEmpty { null }
  }

  fun receiveReceipt(socket: Socket, keys: OfferKeys) {
    require(keys.open(read(socket, OfferKeys.FRAME_SIZE), "receipt") == "received")
  }
}

internal class OfferKeys(
  local: X25519PrivateKeyParameters,
  remote: ByteArray,
  offer: String,
  owner: String,
  isOwner: Boolean,
  val purpose: OfferPurpose,
) {
  companion object {
    // CryptoKit's combined representation: nonce, padded payload, authentication tag.
    private const val NONCE_SIZE = 12
    private const val TEXT_SIZE = 180
    private const val TAG_BITS = 128
    const val FRAME_SIZE = NONCE_SIZE + 1 + TEXT_SIZE + TAG_BITS / 8
    private val random = SecureRandom()
  }

  val code: String
  private val key: SecretKeySpec

  init {
    val localKey = local.generatePublicKey().encoded
    val publicKeys = if (isOwner) localKey + remote else remote + localKey
    val context = (purpose.context + offer).toByteArray() + publicKeys + owner.toByteArray()
    val shared = ByteArray(32)
    local.generateSecret(X25519PublicKeyParameters(remote, 0), shared, 0)
    fun derive(purpose: String): ByteArray {
      val hkdf = HKDFBytesGenerator(SHA256Digest())
      hkdf.init(HKDFParameters(shared, context, purpose.toByteArray()))
      return ByteArray(32).also { hkdf.generateBytes(it, 0, it.size) }
    }
    key = SecretKeySpec(derive("encryption"), "AES")
    val number = ByteBuffer.wrap(derive("comparison")).int.toLong() and 0xffffffffL
    code = (number % 1_000_000).toString().padStart(6, '0')
  }

  private fun cipher(mode: Int, nonce: ByteArray, purpose: String) =
    Cipher.getInstance("AES/GCM/NoPadding").apply {
      init(mode, key, GCMParameterSpec(TAG_BITS, nonce))
      updateAAD(purpose.toByteArray())
    }

  fun seal(text: String, purpose: String): ByteArray {
    val bytes = text.encodeToByteArray(throwOnInvalidSequence = true)
    require(bytes.size <= TEXT_SIZE)
    val padded = ByteArray(1 + TEXT_SIZE)
    padded[0] = bytes.size.toByte()
    bytes.copyInto(padded, 1)
    val nonce = ByteArray(NONCE_SIZE).also(random::nextBytes)
    return nonce + cipher(Cipher.ENCRYPT_MODE, nonce, purpose).doFinal(padded)
  }

  fun open(frame: ByteArray, purpose: String): String {
    require(frame.size == FRAME_SIZE)
    val padded = cipher(Cipher.DECRYPT_MODE, frame.copyOf(NONCE_SIZE), purpose)
      .doFinal(frame, NONCE_SIZE, frame.size - NONCE_SIZE)
    val size = padded[0].toInt() and 0xff
    require(size <= TEXT_SIZE)
    return padded.decodeToString(1, 1 + size, throwOnInvalidSequence = true)
  }
}
