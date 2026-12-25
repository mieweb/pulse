package expo.modules.pulsenearby

import android.content.Context
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URI
import java.security.MessageDigest

class PulseNearbyModule : Module() {
  private lateinit var transport: NearbyTransport
  private lateinit var offers: NearbyOffers

  override fun definition() = ModuleDefinition {
    Name("PulseNearby")
    Events("onNearby", "onNearbyOffer")

    OnCreate {
      val context = requireNotNull(appContext.reactContext).applicationContext
      transport = NearbyTransport(context) { sendEvent("onNearby", it) }
      offers = NearbyOffers(context) { sendEvent("onNearbyOffer", it) }
    }
    OnActivityEntersForeground { transport.resume() }
    OnActivityEntersBackground { offers.end() }
    OnDestroy {
      offers.destroy()
      transport.destroy()
    }

    Function("start") { channel: String, secret: String, listen: Boolean ->
      transport.start(channel, secret, listen)
    }
    Function("stop") { channel: String -> transport.stop(channel) }
    Function("send") { channel: String, data: String -> transport.send(channel, data) }
    AsyncFunction("hashFile") { uri: String ->
      digest(requireNotNull(appContext.reactContext), uri)
    }

    Function("offerNearby") { session: String, name: String -> offers.offerNearby(session, name) }
    Function("browseNearby") { session: String -> offers.browseNearby(session) }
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

// Hash only regular, private files. Recheck the open descriptor to catch a path
// component replaced by a symlink between canonicalization and open.
private fun digest(context: Context, uri: String): String {
  val file = File(URI(uri)).canonicalFile
  val roots = listOf(context.filesDir, context.cacheDir).map { it.canonicalPath + "/" }
  require(roots.any { file.path.startsWith(it) })
  val flags = OsConstants.O_RDONLY or OsConstants.O_CLOEXEC or OsConstants.O_NOFOLLOW or OsConstants.O_NONBLOCK
  val fd = Os.open(file.path, flags, 0)
  try {
    require(OsConstants.S_ISREG(Os.fstat(fd).st_mode))
    ParcelFileDescriptor.dup(fd).use {
      require(Os.readlink("/proc/self/fd/" + it.fd) == file.path)
    }
    val sha = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(256 * 1024)
    while (true) {
      val count = Os.read(fd, buffer, 0, buffer.size)
      if (count == 0) break
      sha.update(buffer, 0, count)
    }
    return sha.digest().joinToString("") { "%02x".format(it) }
  } finally {
    Os.close(fd)
  }
}
