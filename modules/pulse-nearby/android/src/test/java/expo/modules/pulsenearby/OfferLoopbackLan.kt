package expo.modules.pulsenearby

import java.io.Closeable
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ScheduledExecutorService

// Only discovery is simulated. Transport and invitation tests use real TCP on loopback.
internal class LoopbackLan {
  private val host = InetAddress.getLoopbackAddress()
  private val services = mutableListOf<Pair<String, NearbyService>>()
  private val browsers = mutableSetOf<(String, NearbyService, Boolean) -> Unit>()
  val advertised = LinkedBlockingQueue<NearbyService>()

  fun network(queue: ScheduledExecutorService): NearbyNetwork = object : NearbyNetwork {
    override fun listen() = ServerSocket(0, 10, host)
    override fun isLocal(address: InetAddress) = address.isLoopbackAddress

    override fun connect(socket: Socket, address: InetSocketAddress) {
      require(isLocal(address.address))
      socket.connect(address, 5_000)
    }

    override fun advertise(type: String, name: String, port: Int, attributes: Map<String, String>,
                           failed: () -> Unit): Closeable {
      val service = NearbyService(name, InetSocketAddress(host, port), attributes)
      synchronized(this@LoopbackLan) {
        services.add(type to service)
        advertised.add(service)
        browsers.forEach { it(type, service, true) }
      }
      return Closeable {
        synchronized(this@LoopbackLan) {
          if (services.remove(type to service)) browsers.forEach { it(type, service, false) }
        }
      }
    }

    override fun browse(type: String, found: (NearbyService) -> Unit, lost: (String) -> Unit,
                        failed: () -> Unit, channel: String?): Closeable {
      var active = true
      val notify = { kind: String, service: NearbyService, visible: Boolean ->
        if (kind == type && (channel == null || channel == service.name)) {
          queue.execute {
            if (active) {
              if (visible) found(service) else lost(service.name)
            }
          }
        }
      }
      synchronized(this@LoopbackLan) {
        browsers.add(notify)
        services.forEach { (kind, service) -> notify(kind, service, true) }
      }
      return Closeable {
        synchronized(this@LoopbackLan) {
          active = false
          browsers.remove(notify)
        }
      }
    }
  }
}
