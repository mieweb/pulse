package expo.modules.pulsenearby

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import java.io.Closeable
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit.MILLISECONDS

internal data class NearbyService(
  val name: String,
  val address: InetSocketAddress,
  val attributes: Map<String, String>,
)

internal interface NearbyNetwork {
  fun listen(): ServerSocket
  fun isLocal(address: InetAddress): Boolean
  fun connect(socket: Socket, address: InetSocketAddress)
  fun advertise(type: String, name: String, port: Int, attributes: Map<String, String>, failed: () -> Unit): Closeable
  fun browse(type: String, found: (NearbyService) -> Unit, lost: (String) -> Unit,
             failed: () -> Unit, channel: String? = null): Closeable
}

// NSD callbacks and registration lifetimes are serialized on the caller's queue.
// A DNS-SD result alone never authorizes a destination. Check the route again at
// connect time and bind to that physical network, even if cellular is the default.
@Suppress("DEPRECATION") // Android 10 through 13 need the original NSD resolution API.
internal class NearbyLan(private val context: Context, private val queue: ScheduledExecutorService) : NearbyNetwork {
  private val nsd = requireNotNull(context.getSystemService(NsdManager::class.java))
  private val connectivity = requireNotNull(context.getSystemService(ConnectivityManager::class.java))

  private fun post(task: () -> Unit) {
    try { queue.execute(task) } catch (_: RejectedExecutionException) { /* module destroyed */ }
  }

  private val request = NetworkRequest.Builder()
    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
    .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
    .build()

  private fun network(address: InetAddress? = null): Network? {
    if (address != null && (address.isAnyLocalAddress || address.isLoopbackAddress || address.isMulticastAddress)) {
      return null
    }
    return connectivity.allNetworks.firstOrNull { candidate ->
      val caps = connectivity.getNetworkCapabilities(candidate) ?: return@firstOrNull false
      if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) ||
        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ||
        !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
          caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) return@firstOrNull false
      address == null || connectivity.getLinkProperties(candidate)?.routes?.any {
        !it.isDefaultRoute && !it.hasGateway() && it.matches(address)
      } == true
    }
  }

  override fun isLocal(address: InetAddress) = network(address) != null

  override fun listen(): ServerSocket = ServerSocket(0)

  override fun connect(socket: Socket, address: InetSocketAddress) {
    val host = address.address ?: throw IOException("Unresolved nearby address")
    val lan = network(host) ?: throw IOException("No local route")
    lan.bindSocket(socket)
    socket.connect(address, 10_000)
  }

  // Registrations are bound to the current LAN on Android 13+. Invalidate them
  // when it disappears, so callers can re-register on the replacement network.
  private val sessions = mutableMapOf<Session, Network>()
  private val monitor = object : ConnectivityManager.NetworkCallback() {
    override fun onLost(network: Network) = post {
      sessions.filterValues { it == network }.keys.forEach { it.fail() }
    }
  }

  private inner class Session(val lan: Network, private val failed: () -> Unit) : Closeable {
    var cancel: () -> Unit = {}

    fun start(register: () -> Unit) {
      try {
        if (sessions.isEmpty()) connectivity.registerNetworkCallback(request, monitor)
        sessions[this] = lan
        register()
      } catch (e: Exception) {
        close()
        throw e
      }
    }

    fun dispatch(block: () -> Unit) = post { if (this in sessions) block() }

    fun fail() {
      if (this !in sessions) return
      close()
      failed()
    }

    override fun close() {
      if (sessions.remove(this) == null) return
      runCatching { cancel() }
      if (sessions.isEmpty()) runCatching { connectivity.unregisterNetworkCallback(monitor) }
    }
  }

  override fun advertise(type: String, name: String, port: Int, attributes: Map<String, String>,
                         failed: () -> Unit): Closeable {
    val session = Session(network() ?: throw IOException("No local network"), failed)
    val info = NsdServiceInfo().apply {
      serviceName = name
      serviceType = type
      setPort(port)
      attributes.forEach { (key, value) -> setAttribute(key, value) }
      if (Build.VERSION.SDK_INT >= 33) network = session.lan
    }
    val listener = object : NsdManager.RegistrationListener {
      override fun onServiceRegistered(info: NsdServiceInfo) = session.dispatch {
        // Android can auto-rename a conflicting service. Peers know only the original ID.
        if (info.serviceName != name) session.fail()
      }
      override fun onRegistrationFailed(info: NsdServiceInfo, error: Int) = session.dispatch { session.fail() }
      override fun onServiceUnregistered(info: NsdServiceInfo) = Unit
      override fun onUnregistrationFailed(info: NsdServiceInfo, error: Int) = Unit
    }
    session.cancel = { nsd.unregisterService(listener) }
    session.start { nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener) }
    return session
  }

  override fun browse(type: String, found: (NearbyService) -> Unit, lost: (String) -> Unit,
                      failed: () -> Unit, channel: String?): Closeable {
    val session = Session(network() ?: throw IOException("No local network"), failed)
    val visible = mutableMapOf<String, NsdServiceInfo>()
    fun resolve(info: NsdServiceInfo, attempt: Int) {
      val name = info.serviceName
      if (visible[name] !== info) return
      fun retry() {
        // Older devices permit only one outstanding resolution, even across browsers.
        if (attempt < 5) {
          queue.schedule({ resolve(info, attempt + 1) }, 250L shl attempt, MILLISECONDS)
        } else if (channel != null) {
          session.fail()
        }
      }
      val resolver = object : NsdManager.ResolveListener {
        override fun onResolveFailed(service: NsdServiceInfo, error: Int) = session.dispatch {
          if (visible[name] === info) retry()
        }
        override fun onServiceResolved(service: NsdServiceInfo) = session.dispatch {
          if (visible[name] !== info || service.serviceName != name) return@dispatch
          val addresses = if (Build.VERSION.SDK_INT >= 34) service.hostAddresses else listOfNotNull(service.host)
          val host = addresses.sortedBy { it !is Inet4Address }.firstOrNull(::isLocal)
          if (host == null || service.port !in 1..65535) return@dispatch retry()
          val attributes = try {
            service.attributes.mapValues { it.value?.decodeToString(throwOnInvalidSequence = true).orEmpty() }
          } catch (_: Exception) {
            return@dispatch
          }
          found(NearbyService(name, InetSocketAddress(host, service.port), attributes))
        }
      }
      try { nsd.resolveService(info, resolver) } catch (_: Exception) { retry() }
    }
    val listener = object : NsdManager.DiscoveryListener {
      override fun onServiceFound(info: NsdServiceInfo) = session.dispatch {
        val id = info.serviceName
        if ((channel == null || id == channel) && NearbyWire.channelPattern.matches(id) &&
          id !in visible && visible.size < 64) {
          visible[id] = info
          resolve(info, 0)
        }
      }
      override fun onServiceLost(info: NsdServiceInfo) = session.dispatch {
        if (visible.remove(info.serviceName) != null) lost(info.serviceName)
      }
      override fun onStartDiscoveryFailed(type: String, error: Int) = session.dispatch { session.fail() }
      override fun onStopDiscoveryFailed(type: String, error: Int) = Unit
      override fun onDiscoveryStarted(type: String) = Unit
      override fun onDiscoveryStopped(type: String) = Unit
    }
    session.cancel = {
      visible.clear()
      nsd.stopServiceDiscovery(listener)
    }
    session.start {
      if (Build.VERSION.SDK_INT >= 33) {
        nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, session.lan, context.mainExecutor, listener)
      } else {
        nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener)
      }
    }
    return session
  }
}
