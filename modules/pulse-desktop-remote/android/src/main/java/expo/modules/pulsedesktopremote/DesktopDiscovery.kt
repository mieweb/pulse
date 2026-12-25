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
import kotlin.coroutines.resume
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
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
      // Before Android 13 a single lookup covers all interfaces.
      if (Build.VERSION.SDK_INT < 33 || lans.size == 1) {
        return@withTimeoutOrNull nsd.resolveDesktop(pin, lans.first())
      }
      channelFlow<Map<String, Any>> {
        for (lan in lans) launch { nsd.resolveDesktop(pin, lan)?.let { send(it) } }
      }.firstOrNull()
    }
  } finally {
    lock?.release()
  }
}

@Suppress("DEPRECATION") // Single-shot resolution also covers Android 10–13.
private suspend fun NsdManager.resolveDesktop(pin: String, lan: Network): Map<String, Any>? =
  suspendCancellableCoroutine { result ->
    val service = NsdServiceInfo().apply {
      serviceName = "Pulse-" + pin.take(24)
      serviceType = "_pulsecam-ptt._tcp."
      if (Build.VERSION.SDK_INT >= 33) network = lan
    }
    val listener = object : NsdManager.ResolveListener {
      override fun onResolveFailed(info: NsdServiceInfo, errorCode: Int) {
        if (result.isActive) result.resume(null)
      }

      override fun onServiceResolved(info: NsdServiceInfo) {
        if (!result.isActive) return
        val addresses = if (Build.VERSION.SDK_INT >= 34) info.hostAddresses else listOfNotNull(info.host)
        val host = addresses.mapNotNull { it.hostAddress }.firstOrNull(::isLanAddress)
        result.resume(if (host != null && info.port in 1..65535) {
          mapOf("host" to host, "port" to info.port)
        } else null)
      }
    }
    resolveService(service, listener)
    result.invokeOnCancellation {
      if (Build.VERSION.SDK_INT >= 34) runCatching { stopServiceResolution(listener) }
    }
  }
