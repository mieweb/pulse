package expo.modules.pulsedesktopremote

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import java.net.InetAddress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

internal data class DesktopLink(
  val wifi: Boolean,
  val ethernet: Boolean,
  val cellular: Boolean,
  val notVpn: Boolean,
)

internal fun <T> desktopLans(
  networks: Array<T>,
  link: (T) -> DesktopLink?,
  reachesMac: (T) -> Boolean,
): List<T> = networks.filter { network ->
  val caps = link(network) ?: return@filter false
  caps.notVpn && !caps.cellular && (caps.wifi || caps.ethernet) && reachesMac(network)
}

// Wi-Fi may have no internet while Android uses cellular or a VPN by default.
// Take a fresh snapshot per request so a disconnected LAN never falls back to cellular.
@Suppress("DEPRECATION")
internal fun Context.desktopNetworks(host: String? = null): List<Network> {
  val manager = getSystemService(ConnectivityManager::class.java) ?: return emptyList()
  val address = host?.let {
    require(isLanAddress(it))
    InetAddress.getByName(it)
  }
  return desktopLans(manager.allNetworks, link = { network ->
    manager.getNetworkCapabilities(network)?.let {
      DesktopLink(
        wifi = it.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
        ethernet = it.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET),
        cellular = it.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
        notVpn = it.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN),
      )
    }
  }, reachesMac = { network ->
    // The Mac listener only accepts directly connected peers. A default route
    // on an unrelated LAN must not win over the interface on the Mac's subnet.
    address == null || manager.getLinkProperties(network)?.routes?.any {
      !it.isDefaultRoute && !it.hasGateway() && it.matches(address)
    } == true
  })
}

internal data class DesktopResolution(val endpoint: Map<String, Any>? = null, val busy: Boolean = false)

// Through Android 13, NSD accepts only one resolution per client and has no
// stopServiceResolution. The native request can outlive a cancelled waiter.
internal class LegacyDesktopResolver {
  private val slot = Mutex()
  private var pending: CompletableDeferred<DesktopResolution>? = null

  suspend fun <T> resolve(
    lans: List<T>, start: (T?, CompletableDeferred<DesktopResolution>) -> Unit,
  ): Map<String, Any>? {
    var backoff = 100L
    while (true) {
      val reply = slot.withLock {
        // Allow a late callback to finish. If it was lost, let Android tell
        // us whether the client is still busy instead of blocking forever.
        pending?.let { withTimeoutOrNull(500L) { it.join() } }
        val result = CompletableDeferred<DesktopResolution>()
        // A null network lets Android search all interfaces in one request.
        // A quiet first LAN could otherwise consume every discovery timeout.
        start(lans.singleOrNull(), result)
        pending = result
        result.await().also { pending = null }
      }
      if (!reply.busy) return reply.endpoint
      // Another NSD user (e.g. nearby invitations) can own the same client.
      delay(backoff)
      backoff = minOf(500L, backoff * 2)
    }
  }
}

private val legacyResolver = LegacyDesktopResolver()

/** Resolve only the previously paired service. Every result still needs a pinned, authenticated probe. */
internal suspend fun Context.discoverDesktop(pin: String): Map<String, Any>? {
  if (!desktopPin.matches(pin)) return null
  val lans = desktopNetworks()
  if (lans.isEmpty()) return null
  val nsd = getSystemService(NsdManager::class.java) ?: return null
  val lock = if (Build.VERSION.SDK_INT < 34) {
    applicationContext.getSystemService(WifiManager::class.java)?.createMulticastLock("PulseDesktop")
  } else null
  lock?.acquire()
  try {
    return withTimeoutOrNull(3000L) {
      if (Build.VERSION.SDK_INT < 34) {
        return@withTimeoutOrNull legacyResolver.resolve(lans) { lan, result ->
          nsd.startResolution(pin, lan, lans, result)
        }
      }
      channelFlow<Map<String, Any>> {
        for (lan in lans) launch {
          val result = CompletableDeferred<DesktopResolution>()
          val listener = nsd.startResolution(pin, lan, lans, result)
          try {
            result.await().endpoint?.let { send(it) }
          } finally {
            if (!result.isCompleted) runCatching { nsd.stopServiceResolution(listener) }
          }
        }
      }.firstOrNull()
    }
  } finally {
    lock?.release()
  }
}

@Suppress("DEPRECATION") // Single-shot resolution also covers Android 10–13.
private fun NsdManager.startResolution(
  pin: String, lan: Network?, lans: List<Network>, result: CompletableDeferred<DesktopResolution>,
): NsdManager.ResolveListener {
  val service = NsdServiceInfo().apply {
    serviceName = "Pulse-" + pin.take(24)
    serviceType = "_pulsecam-ptt._tcp."
    if (Build.VERSION.SDK_INT >= 33) network = lan
  }
  val listener = object : NsdManager.ResolveListener {
    override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
      result.complete(DesktopResolution(busy = errorCode == NsdManager.FAILURE_ALREADY_ACTIVE))
    }

    override fun onServiceResolved(info: NsdServiceInfo) {
      val eligible = Build.VERSION.SDK_INT < 33 || lan != null || info.network in lans
      val addresses = if (Build.VERSION.SDK_INT >= 34) info.hostAddresses else listOfNotNull(info.host)
      val host = addresses.mapNotNull { it.hostAddress }.firstOrNull(::isLanAddress)
      val endpoint = if (eligible && host != null && info.port in 1..65535) {
        mapOf("host" to host, "port" to info.port)
      } else null
      result.complete(DesktopResolution(endpoint))
    }
  }
  resolveService(service, listener)
  return listener
}
