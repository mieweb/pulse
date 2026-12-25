package expo.modules.pulsenearby

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.aware.AttachCallback
import android.net.wifi.aware.DiscoverySession
import android.net.wifi.aware.DiscoverySessionCallback
import android.net.wifi.aware.PeerHandle
import android.net.wifi.aware.PublishConfig
import android.net.wifi.aware.PublishDiscoverySession
import android.net.wifi.aware.SubscribeConfig
import android.net.wifi.aware.SubscribeDiscoverySession
import android.net.wifi.aware.WifiAwareManager
import android.net.wifi.aware.WifiAwareNetworkInfo
import android.net.wifi.aware.WifiAwareNetworkSpecifier
import android.net.wifi.aware.WifiAwareSession
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.Closeable
import java.io.IOException
import java.net.Inet6Address
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit.SECONDS

// Android's Aware resources are device-wide and limited. Share a single
// publish/subscribe pair across offer discovery, invitations and rooms. All
// radio state and OS callbacks run on one handler. Socket IO stays on workers.
internal class NearbyAware private constructor(
  private val context: Context,
  private val manager: WifiAwareManager,
  private val connectivity: ConnectivityManager,
) : DirectWifi {
  companion object {
    fun create(context: Context): NearbyAware? {
      if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_WIFI_AWARE)) {
        return null
      }
      return NearbyAware(context, context.getSystemService(WifiAwareManager::class.java) ?: return null,
        context.getSystemService(ConnectivityManager::class.java) ?: return null)
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private var active = true
  private var destroyed = false
  private var attached: Attachment? = null
  private var publisher: Discovery? = null
  private var subscriber: Discovery? = null
  private val ads = mutableMapOf<String, Ad>()
  private val watches = mutableSetOf<Watch>()
  private val paths = mutableSetOf<Path>()
  private val tick = Runnable { update(poll = true) }
  private var messageId = 0
  private var monitoring = false
  private val availability = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (monitoring) update()
    }
  }

  private fun monitor(wanted: Boolean) {
    if (monitoring == wanted) return
    val filter = IntentFilter(WifiAwareManager.ACTION_WIFI_AWARE_STATE_CHANGED)
    runCatching {
      if (!wanted) context.unregisterReceiver(availability)
      else if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(availability, filter, Context.RECEIVER_NOT_EXPORTED)
      else context.registerReceiver(availability, filter)
      monitoring = wanted
    }
  }

  fun permissions(): List<String> {
    fun granted(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    return if (Build.VERSION.SDK_INT >= 33) {
      listOf(Manifest.permission.NEARBY_WIFI_DEVICES).filterNot(::granted)
    } else if (granted(Manifest.permission.ACCESS_FINE_LOCATION)) emptyList()
    else {
      // Android 12 requires requesting both at once, including when upgrading
      // an approximate grant to precise location.
      val location = listOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
      if (Build.VERSION.SDK_INT >= 31) location else location.filterNot(::granted)
    }
  }

  fun refresh() { handler.post { update(poll = true) } }
  fun setActive(value: Boolean) { handler.post { active = value; update() } }
  fun destroy() { handler.post { destroyed = true; update() } }

  private class Ad(val port: Int, val label: String?)
  private class Listing(val peer: PeerHandle, val label: String?, var expires: Long)
  private class Watch(val channel: String?, val found: (NearbyTarget) -> Unit, val lost: (String) -> Unit) {
    val visible = mutableMapOf<String, Listing>()

    fun expire(remove: (Listing) -> Boolean) {
      visible.filterValues(remove).keys.forEach { visible.remove(it); lost(it) }
    }
  }

  override fun publish(id: String, port: Int, label: String?): Closeable {
    val ad = Ad(port, label)
    handler.post { ads[id] = ad; update() }
    return Closeable {
      handler.post {
        if (ads[id] === ad) {
          ads.remove(id)
          // An accepted socket outlives discovery while the users compare codes.
          paths.filter { it.id == id && it.socket == null }.forEach { it.close() }
          update()
        }
      }
    }
  }

  override fun browse(channel: String?, found: (NearbyTarget) -> Unit, lost: (String) -> Unit): Closeable {
    val watch = Watch(channel, found, lost)
    handler.post { watches.add(watch); update(); subscriber?.query(watch) }
    return Closeable { handler.post { watches.remove(watch); update() } }
  }

  // Recheck availability while needed. This also retries failed attaches,
  // refreshes lossy discovery messages and expires stale pre-Android-12 peers.
  private fun update(poll: Boolean = false) {
    handler.removeCallbacks(tick)
    val publish = ads.isNotEmpty() || paths.any { it.side.host }
    val subscribe = watches.isNotEmpty() || paths.any { !it.side.host }
    val wanted = active && !destroyed && (publish || subscribe) && permissions().isEmpty()
    monitor(wanted)
    if (wanted) handler.postDelayed(tick, 4_000)
    if (!wanted || !runCatching { manager.isAvailable }.getOrDefault(false)) {
      publisher?.close()
      subscriber?.close()
      attached?.close()
      return
    }
    if (!publish) publisher?.close()
    if (!subscribe) subscriber?.close()
    if (attached == null) {
      val callback = Attachment()
      attached = callback
      runCatching { manager.attach(callback, handler) }.onFailure { callback.close() }
      return
    }
    val session = attached?.session ?: return
    if (publish && publisher == null) {
      val callback = Discovery(true)
      publisher = callback
      callback.start(session)
    }
    if (subscribe && subscriber == null) {
      val callback = Discovery(false)
      subscriber = callback
      callback.start(session)
    }
    if (poll) for (watch in watches) {
      watch.expire { it.expires <= SystemClock.elapsedRealtime() }
      subscriber?.query(watch)
    }
  }

  private inner class Attachment : AttachCallback() {
    var session: WifiAwareSession? = null

    override fun onAttached(value: WifiAwareSession) {
      if (attached !== this) {
        runCatching { value.close() }
        return
      }
      session = value
      update()
    }

    override fun onAttachFailed() = close()
    override fun onAwareSessionTerminated() = close()

    fun close() {
      if (attached !== this) return
      attached = null
      publisher?.close()
      subscriber?.close()
      runCatching { session?.close() }
    }
  }

  private inner class Discovery(val host: Boolean) : DiscoverySessionCallback() {
    var session: DiscoverySession? = null
    val peers = mutableSetOf<PeerHandle>()
    private val current get() = this === if (host) publisher else subscriber

    fun start(radio: WifiAwareSession) {
      try {
        if (host) radio.publish(PublishConfig.Builder().setServiceName(AwareWire.SERVICE).build(), this, handler)
        else radio.subscribe(SubscribeConfig.Builder().setServiceName(AwareWire.SERVICE).build(), this, handler)
      } catch (_: SecurityException) {
        // A grant may have changed since update() checked permissions.
        attached?.close()
      } catch (_: Exception) {
        close()
      }
    }

    private fun started(value: DiscoverySession) {
      if (current) session = value else runCatching { value.close() }
    }
    override fun onPublishStarted(value: PublishDiscoverySession) = started(value)
    override fun onSubscribeStarted(value: SubscribeDiscoverySession) = started(value)
    override fun onSessionConfigFailed() = close()
    override fun onSessionTerminated() = close()

    fun close() {
      if (!current) return
      if (host) publisher = null else {
        subscriber = null
        watches.forEach { watch -> watch.expire { true } }
      }
      paths.filter { it.side === this }.forEach { it.close() }
      runCatching { session?.close() }
    }

    fun send(peer: PeerHandle, bytes: ByteArray) {
      if (current) runCatching { session?.sendMessage(peer, ++messageId, bytes) }
    }

    fun query(watch: Watch) = peers.forEach { send(it, AwareWire.query(watch.channel)) }

    override fun onServiceDiscovered(peer: PeerHandle, info: ByteArray?, filter: List<ByteArray>?) {
      if (!current || host || !peers.add(peer)) return
      if (peers.size > 64) forget(peers.first())
      for (watch in watches) send(peer, AwareWire.query(watch.channel))
    }

    override fun onServiceLost(peer: PeerHandle, reason: Int) = forget(peer)

    private fun forget(peer: PeerHandle) {
      if (!current || !peers.remove(peer)) return
      watches.forEach { watch -> watch.expire { it.peer == peer } }
    }

    override fun onMessageReceived(peer: PeerHandle, bytes: ByteArray?) {
      if (!current || bytes == null || (!host && peer !in peers)) return
      val message = AwareWire.parse(bytes) ?: return
      val id = message.id
      if (host) {
        when (message.op) {
          '?' -> for ((name, ad) in ads) {
            val matches = if (id.isEmpty()) ad.label != null else name == id && ad.label == null
            if (matches) send(peer, AwareWire.listing(name, ad.label))
          }
          '+' -> {
            val ad = ads[id] ?: return
            val existing = paths.firstOrNull { it.side === this && it.id == id }
            if (existing == null && paths.size < 16) {
              Path(this, peer, id, ad.port, null).request(checkNotNull(message.key))
            } else if (existing?.peer == peer) existing.reply()
          }
        }
      } else when (message.op) {
        '!' -> for (watch in watches) {
          val matches = if (message.label != null) watch.channel == null else watch.channel == id
          if (!matches) continue
          val expires = SystemClock.elapsedRealtime() + 12_000
          val existing = watch.visible[id]
          if (existing?.peer == peer && existing.label == message.label) {
            existing.expires = expires
          } else if (existing != null || watch.visible.size < 64) {
            val listing = Listing(peer, message.label, expires)
            watch.visible[id] = listing
            val attrs = message.label?.let { mapOf("v" to "1", "name" to it) } ?: emptyMap()
            watch.found(NearbyTarget(id, attrs, true) { socket -> dial(socket, watch, id, listing) })
          }
        }
        '=' -> paths.firstOrNull { it.side === this && it.peer == peer && it.id == id }
          ?.request(checkNotNull(message.key))
      }
    }
  }

  private data class Endpoint(val network: Network, val peer: Inet6Address, val port: Int)

  private inner class Path(
    val side: Discovery,
    val peer: PeerHandle,
    val id: String,
    val port: Int,
    var socket: Socket?,
  ) : ConnectivityManager.NetworkCallback() {
    val endpoint = CompletableFuture<Endpoint>()
    private val exchange = AwareWire.Exchange()
    private var requested = false
    private val timeout = Runnable { if (!endpoint.isDone || socket == null) close() }
    private val resend = Runnable { initiate() }

    init {
      paths.add(this)
      handler.postDelayed(timeout, 15_000)
    }

    fun initiate() {
      if (this !in paths || requested) return
      side.send(peer, exchange.packet(id, false))
      handler.postDelayed(resend, 1_000)
    }

    fun reply() = side.send(peer, exchange.packet(id, true))

    fun request(key: ByteArray) {
      if (requested) return
      try {
        val spec = WifiAwareNetworkSpecifier.Builder(checkNotNull(side.session), peer)
          .setPskPassphrase(exchange.passphrase(key))
        if (side.host) spec.setPort(port)
        val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI_AWARE)
          .setNetworkSpecifier(spec.build()).build()
        connectivity.requestNetwork(request, this, handler)
        requested = true
        // The responder must be listening for a data path before the
        // initiator requests it. Retransmitted requests get the same reply.
        if (side.host) reply()
      } catch (_: Exception) {
        close()
      }
    }

    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
      if (this !in paths || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI_AWARE)) return
      val info = caps.transportInfo as? WifiAwareNetworkInfo ?: return
      val address = info.peerIpv6Addr ?: return
      if (!address.isLinkLocalAddress || (!side.host && info.port !in 1..65535)) return
      endpoint.complete(Endpoint(network, address, info.port))
    }

    override fun onLost(network: Network) = close()
    override fun onUnavailable() = close()

    fun close() {
      if (!paths.remove(this)) return
      handler.removeCallbacks(timeout)
      handler.removeCallbacks(resend)
      endpoint.completeExceptionally(IOException("Direct Wi-Fi disconnected"))
      runCatching { socket?.close() }
      if (requested) runCatching { connectivity.unregisterNetworkCallback(this) }
      handler.post { update() }
    }
  }

  private fun dial(socket: Socket, watch: Watch, id: String, listing: Listing) {
    val ready = CompletableFuture<Endpoint>()
    handler.post {
      val side = subscriber
      if (side == null || socket.isClosed || watch !in watches || watch.visible[id] !== listing || paths.size >= 16) {
        ready.completeExceptionally(IOException("Direct Wi-Fi peer unavailable"))
      } else {
        val path = Path(side, listing.peer, id, 0, socket)
        path.endpoint.whenComplete { address, error ->
          if (error == null) ready.complete(address) else ready.completeExceptionally(error)
        }
        path.initiate()
      }
    }
    val endpoint = ready.get(15, SECONDS)
    endpoint.network.bindSocket(socket)
    socket.connect(InetSocketAddress(endpoint.peer, endpoint.port), 4_000)
  }

  // A wildcard listening socket can also see ordinary LAN connections.
  // Only accept a direct peer matching an OS-provided address *and* interface
  // on a requested inbound path to this particular listener.
  override fun accept(socket: Socket): Boolean {
    val address = socket.inetAddress as? Inet6Address ?: return false
    if (!address.isLinkLocalAddress) return false
    val accepted = CompletableFuture<Boolean>()
    handler.post {
      val path = paths.firstOrNull { it.side.host && it.socket == null && it.port == socket.localPort }
      if (path == null) {
        accepted.complete(false)
        return@post
      }
      // The kernel may accept TCP before the responder's capabilities
      // callback runs. Wait only for this port's outstanding network request.
      path.endpoint.whenComplete { endpoint, error ->
        val matches = error == null && !socket.isClosed && path in paths &&
          endpoint.peer == address && runCatching {
            connectivity.getLinkProperties(endpoint.network)?.linkAddresses?.any {
              it.address == socket.localAddress
            } == true
          }.getOrDefault(false)
        if (accepted.complete(matches) && matches) path.socket = socket
      }
    }
    return try { accepted.get(2, SECONDS) } finally { accepted.cancel(false) }
  }

  override fun release(socket: Socket) {
    handler.post { paths.firstOrNull { it.socket === socket }?.close() }
  }
}
