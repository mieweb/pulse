package expo.modules.pulsenearby

import java.io.Closeable
import java.net.Socket
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit.MILLISECONDS
import java.util.concurrent.TimeUnit.SECONDS

// An Aware result is a discovery handle, not an IP address. Request a data
// path only for a selected offer or the exact channel the room already knows.
internal data class NearbyTarget(
  val name: String,
  val attributes: Map<String, String>,
  val direct: Boolean,
  val connect: (Socket) -> Unit,
)

internal interface DirectWifi {
  fun publish(id: String, port: Int, label: String?): Closeable
  fun browse(channel: String?, found: (NearbyTarget) -> Unit, lost: (String) -> Unit): Closeable
  fun accept(socket: Socket): Boolean
  fun release(socket: Socket)
}

// One per offer or edit channel. Give DNS-SD the first attempt, then allow
// direct discovery alongside it. A viable LAN result always wins a duplicate.
internal class NearbyDiscovery(
  private val queue: ScheduledExecutorService,
  private val lan: NearbyNetwork,
  private val wifi: DirectWifi?,
  private val failed: () -> Unit,
  private val graceMs: Long = 2_000,
) : Closeable {
  private var local: Closeable? = null
  private var direct: Closeable? = null
  private var fallback: ScheduledFuture<*>? = null
  private var retry: ScheduledFuture<*>? = null
  private var timeout: ScheduledFuture<*>? = null
  private var closed = false
  private var connected = false
  private var usingLan = false
  private val localTargets = mutableMapOf<String, NearbyTarget>()
  private val directTargets = mutableMapOf<String, NearbyTarget>()
  private var selected: String? = null
  private lateinit var searchLocal: () -> Closeable
  private lateinit var searchDirect: (DirectWifi) -> Closeable
  private lateinit var found: (NearbyTarget) -> Unit
  private lateinit var lost: (String) -> Unit

  fun advertise(type: String, name: String, port: Int, attributes: Map<String, String>) {
    searchLocal = { lan.advertise(type, name, port, attributes, ::unavailable) }
    searchDirect = { it.publish(name, port, attributes["name"]) }
    start()
  }

  fun browse(type: String, channel: String?, onFound: (NearbyTarget) -> Unit, onLost: (String) -> Unit) {
    found = onFound
    lost = onLost
    searchLocal = {
      lan.browse(type, { service ->
        val target = NearbyTarget(service.name, service.attributes, false) { lan.connect(it, service.address) }
        if (localTargets.size < 64 || service.name in localTargets) {
          localTargets[service.name] = target
          if (selected == null) found(target)
        }
      }, { name ->
        localTargets.remove(name)
        if (selected == null) directTargets[name]?.let(found) ?: lost(name)
      }, ::unavailable, channel)
    }
    searchDirect = { radio ->
      radio.browse(channel, { target ->
        dispatch {
          if (directTargets.size < 64 || target.name in directTargets) {
            directTargets[target.name] = target
            if (target.name == selected || (selected == null && target.name !in localTargets)) pick(target)
          }
        }
      }, { name ->
        dispatch {
          directTargets.remove(name)
          if (selected == null && name !in localTargets) lost(name)
        }
      })
    }
    start()
  }

  private fun dispatch(work: () -> Unit) {
    try { queue.execute { if (!closed) work() } } catch (_: RejectedExecutionException) {}
  }

  private fun start() {
    try {
      local = searchLocal()
      if (!connected && wifi != null && direct == null) fallback = queue.schedule(::startDirect, graceMs, MILLISECONDS)
    } catch (e: Exception) {
      if (wifi == null) throw e
      unavailable()
    }
  }

  private fun unavailable() {
    if (closed) return
    local?.close()
    local = null
    if (wifi == null || usingLan) return failed()
    val gone = localTargets.keys.toList()
    localTargets.clear()
    if (selected == null) for (id in gone) directTargets[id]?.let(found) ?: lost(id)
    startDirect()
    retry?.cancel(false)
    retry = queue.schedule({ if (!closed) start() }, 5, SECONDS)
  }

  private fun startDirect() {
    if (!closed && !connected && wifi != null && direct == null) direct = searchDirect(wifi)
  }

  // Keep monitoring the LAN while a LAN socket is open, and preserve a
  // listener's port between peers. Release unnecessary direct discovery.
  fun connected(value: Boolean, viaDirect: Boolean = false) {
    connected = value
    usingLan = value && !viaDirect
    if (value) {
      fallback?.cancel(false)
      direct?.close()
      direct = null
      directTargets.clear()
    } else if (wifi != null) {
      fallback = queue.schedule(::startDirect, graceMs, MILLISECONDS)
    }
  }

  // A LAN can advertise a service despite client isolation or a stale address.
  // Retry only the same target and never switch an authenticated connection.
  fun tryDirect(name: String): Boolean {
    if (closed || wifi == null || selected != null) return false
    selected = name
    startDirect()
    timeout = queue.schedule({ if (!closed) failed() }, 12, SECONDS)
    directTargets[name]?.let(::pick)
    return true
  }

  private fun pick(target: NearbyTarget) {
    timeout?.cancel(false)
    found(target)
  }

  override fun close() {
    if (closed) return
    closed = true
    fallback?.cancel(false)
    retry?.cancel(false)
    timeout?.cancel(false)
    local?.close()
    direct?.close()
  }
}
