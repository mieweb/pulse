package expo.modules.pulsedesktopremote

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

// Pin each socket to a physical LAN. A Wi-Fi disconnect must not route a retry over cellular.
internal fun Context.desktopNetwork(): Network? {
  val manager = getSystemService(ConnectivityManager::class.java) ?: return null
  val network = manager.activeNetwork ?: return null
  val capabilities = manager.getNetworkCapabilities(network) ?: return null
  return network.takeIf {
    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
      !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) &&
      (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
        capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
  }
}

/** Resolve only the previously paired service. Every result still needs a pinned, authenticated probe. */
@Suppress("DEPRECATION") // Single-shot resolution also covers Android 10–13.
internal suspend fun Context.discoverDesktop(pin: String): Map<String, Any>? {
  if (!desktopPin.matches(pin)) return null
  val lan = desktopNetwork() ?: return null
  val nsd = getSystemService(NsdManager::class.java) ?: return null
  val service = NsdServiceInfo().apply {
    serviceName = "Pulse-" + pin.take(24)
    serviceType = "_pulsecam-ptt._tcp."
    if (Build.VERSION.SDK_INT >= 33) network = lan
  }
  val lock = if (Build.VERSION.SDK_INT < 34) {
    applicationContext.getSystemService(WifiManager::class.java)?.createMulticastLock("PulseDesktop")
  } else null
  lock?.acquire()
  try {
    return withTimeoutOrNull(3000L) {
      suspendCancellableCoroutine { result ->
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
        nsd.resolveService(service, listener)
        result.invokeOnCancellation {
          if (Build.VERSION.SDK_INT >= 34) runCatching { nsd.stopServiceResolution(listener) }
        }
      }
    }
  } finally {
    lock?.release()
  }
}
