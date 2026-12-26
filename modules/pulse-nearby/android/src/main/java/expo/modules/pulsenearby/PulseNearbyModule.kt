package expo.modules.pulsenearby

import android.content.Context
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URI
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.security.MessageDigest

class PulseNearbyModule : Module() {
  private lateinit var transport: NearbyTransport
  private var wifi: NearbyAware? = null
  private lateinit var offers: NearbyOffers

  override fun definition() = ModuleDefinition {
    Name("PulseNearby")
    Events("onNearby", "onNearbyOffer")

    OnCreate {
      val context = requireNotNull(appContext.reactContext).applicationContext
      wifi = NearbyAware.create(context)
      transport = NearbyTransport(context, wifi) { sendEvent("onNearby", it) }
      offers = NearbyOffers(context, wifi) { sendEvent("onNearbyOffer", it) }
    }
    OnActivityEntersForeground {
      wifi?.setActive(true)
      transport.resume()
    }
    OnActivityEntersBackground {
      offers.end()
      wifi?.setActive(false)
    }
    OnDestroy {
      offers.destroy()
      transport.destroy()
      wifi?.destroy()
    }

    Function("wifiAwarePermissions") { wifi?.permissions() }
    Function("refreshNearby") { wifi?.refresh() }
    Function("devicePublicKey") { privateKey: String -> DeviceAgreement.publicKey(privateKey) }
    Function("devicePair") { privateKey: String, localId: String, remotePublic: String, remoteId: String ->
      DeviceAgreement.pair(privateKey, localId, remotePublic, remoteId)
    }

    Function("start") { channel: String, secret: String, listen: Boolean ->
      transport.start(channel, secret, listen)
    }
    Function("startMedia") { channel: String, secret: String, listen: Boolean ->
      transport.startMedia(channel, secret, listen)
    }
    Function("startWithPresence") { channel: String, secret: String, listen: Boolean ->
      transport.startWithPresence(channel, secret, listen)
    }
    Function("receiveMedia") { channel: String, transfer: String, uri: String, offset: String, total: String ->
      transport.receiveMedia(channel, transfer, uri, offset, total)
    }
    Function("sendMedia") { channel: String, transfer: String, uri: String, offset: String, total: String, expires: String ->
      transport.sendMedia(channel, transfer, uri, offset, total, expires)
    }
    Function("stop") { channel: String -> transport.stop(channel) }
    Function("send") { channel: String, data: String -> transport.send(channel, data) }
    AsyncFunction("hashFile") { uri: String ->
      digest(requireNotNull(appContext.reactContext), uri)
    }

    Function("offerNearby") { session: String, name: String -> offers.offerNearby(session, name) }
    Function("browseNearby") { session: String -> offers.browseNearby(session) }
    Function("offerDevice") { session: String, name: String -> offers.offerNearby(session, name, OfferPurpose.DEVICE) }
    Function("browseDevices") { session: String -> offers.browseNearby(session, OfferPurpose.DEVICE) }
    Function("requestNearby") { session: String, offer: String, name: String ->
      offers.requestNearby(session, offer, name)
    }
    Function("approveNearby") { session: String, request: String, invitation: String ->
      offers.approveNearby(session, request, invitation)
    }
    Function("declineNearby") { session: String, request: String ->
      offers.declineNearby(session, request)
    }
    Function("stopNearby") { session: String -> offers.stopNearby(session) }
  }
}

// Open only regular, private files. Recheck the descriptor to catch a path
// component replaced by a symlink between canonicalization and open.
internal fun openPrivateFile(file: File, write: Boolean): FileChannel {
  val mode = if (write) OsConstants.O_WRONLY or OsConstants.O_APPEND else OsConstants.O_RDONLY
  val flags = mode or OsConstants.O_CLOEXEC or OsConstants.O_NOFOLLOW or OsConstants.O_NONBLOCK
  val fd = Os.open(file.path, flags, 0)
  try {
    require(OsConstants.S_ISREG(Os.fstat(fd).st_mode))
    val copy = ParcelFileDescriptor.dup(fd)
    try {
      require(Os.readlink("/proc/self/fd/" + copy.fd) == file.path)
      // Closing the channel closes its parent stream and the duplicate descriptor.
      return if (write) ParcelFileDescriptor.AutoCloseOutputStream(copy).channel
      else ParcelFileDescriptor.AutoCloseInputStream(copy).channel
    } catch (e: Exception) {
      copy.close()
      throw e
    }
  } finally {
    Os.close(fd)
  }
}

private fun digest(context: Context, uri: String): String {
  val file = File(URI(uri)).canonicalFile
  val roots = listOf(context.filesDir, context.cacheDir).map { it.canonicalPath + "/" }
  require(roots.any { file.path.startsWith(it) })
  openPrivateFile(file, false).use { source ->
    val sha = MessageDigest.getInstance("SHA-256")
    val buffer = ByteBuffer.allocate(256 * 1024)
    while (source.read(buffer) >= 0) {
      buffer.flip()
      sha.update(buffer)
      buffer.clear()
    }
    return sha.digest().joinToString("") { "%02x".format(it) }
  }
}
