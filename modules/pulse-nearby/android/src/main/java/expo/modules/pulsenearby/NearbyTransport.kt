package expo.modules.pulsenearby

import android.content.Context
import java.io.Closeable
import java.io.DataInputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit.MILLISECONDS
import java.util.concurrent.TimeUnit.SECONDS
import org.bouncycastle.tls.TlsProtocol

private const val EDIT_SERVICE = "_pulse-edit._tcp"

private fun Closeable?.dispose() {
  try { this?.close() } catch (_: Exception) {}
}

// One state queue owns the link map, registrations, timers and write buffers.
// Only blocking work runs on workers. Every completion checks the link/socket
// identity so a stopped or replaced channel can never publish another event.
internal class NearbyTransport(
  network: (ScheduledExecutorService) -> NearbyNetwork,
  private val emit: (Map<String, String>) -> Unit,
) {
  constructor(context: Context, emit: (Map<String, String>) -> Unit) :
    this({ NearbyLan(context, it) }, emit)

  private val queue = ScheduledThreadPoolExecutor(1).apply {
    removeOnCancelPolicy = true
    setExecuteExistingDelayedTasksAfterShutdownPolicy(false)
  }
  private val io = Executors.newCachedThreadPool()
  private val lan = network(queue)
  private val links = mutableMapOf<String, Link>()
  private val draining = mutableSetOf<Peer>()

  private fun post(task: () -> Unit): Boolean = try {
    queue.execute(task)
    true
  } catch (_: RejectedExecutionException) {
    false
  }

  fun start(channel: String, secret: String, listen: Boolean) {
    post {
      links.remove(channel)?.stop()
      val key = NearbyWire.key(secret)
      if (!NearbyWire.channelPattern.matches(channel) || key == null) {
        emit(mapOf("channel" to channel.takeIf(NearbyWire.channelPattern::matches).orEmpty(), "type" to "error"))
        return@post
      }
      val link = Link(channel, key, listen)
      links[channel] = link
      link.begin()
    }
  }

  fun send(channel: String, data: String) {
    post { links[channel]?.send(data) }
  }

  fun stop(channel: String) {
    post { links.remove(channel)?.stop() }
  }

  fun resume() {
    post { links.values.forEach { it.begin() } }
  }

  fun destroy() {
    post {
      links.values.forEach { it.stop() }
      links.clear()
      draining.toList().forEach { it.close() }
      io.shutdownNow()
      queue.shutdown()
    }
  }

  private inner class Link(val channel: String, val key: ByteArray, val listen: Boolean) {
    private var discovery: Closeable? = null
    private var server: ServerSocket? = null
    private var retry: ScheduledFuture<*>? = null
    private var delay = 500L
    private var peer: Peer? = null

    fun event(type: String, data: String? = null) {
      if (links[channel] !== this) return
      val fields = mutableMapOf("channel" to channel, "type" to type)
      if (data != null) fields["data"] = data
      emit(fields)
    }

    private fun stopDiscovery() {
      discovery.dispose()
      discovery = null
      server.dispose()
      server = null
    }

    fun stop() {
      retry?.cancel(false)
      stopDiscovery()
      peer?.let { current ->
        peer = null
        // The JS room stops immediately after a join receipt or leave notice.
        // Allow these final frames to flush without delivering further events.
        if (current.queued > 0) {
          draining.add(current)
          current.timeout = queue.schedule({ current.close() }, 2, SECONDS)
        } else current.close()
      }
    }

    fun begin() {
      if (links[channel] !== this || discovery != null || retry != null) return
      try {
        if (listen) {
          val listener = lan.listen()
          server = listener
          discovery = lan.advertise(EDIT_SERVICE, channel, listener.localPort, emptyMap(), ::failed)
          accept(listener)
        } else {
          discovery = lan.browse(EDIT_SERVICE, { service ->
            if (service.name == channel && peer == null && links[channel] === this) {
              attach(Socket(), service.address)
            }
          }, {}, ::failed, channel)
        }
      } catch (_: Exception) {
        failed()
      }
    }

    private fun failed() {
      if (links[channel] !== this || retry != null) return
      stopDiscovery()
      val current = peer
      peer = null
      current?.close()
      event(if (current?.open == true) "close" else "error")
      retry = queue.schedule({
        retry = null
        begin()
      }, delay, MILLISECONDS)
      delay = minOf(8_000L, delay * 2)
    }

    private fun accept(listener: ServerSocket) {
      io.execute {
        try {
          val socket = listener.accept()
          if (!post {
              if (server === listener) {
                if (peer == null) attach(socket, null) else socket.dispose()
                accept(listener)
              } else socket.dispose()
            }) socket.dispose()
        } catch (_: Exception) {
          post { if (server === listener) failed() }
        }
      }
    }

    private fun attach(socket: Socket, address: InetSocketAddress?) {
      val current = Peer(this, socket)
      peer = current
      current.timeout = queue.schedule({ drop(current) }, 10, SECONDS)
      io.execute {
        try {
          if (address != null) lan.connect(socket, address) else require(lan.isLocal(socket.inetAddress))
          socket.tcpNoDelay = true
          socket.keepAlive = true
          val tls = NearbyWire.authenticate(socket, channel, key, listen)
          post {
            if (peer !== current) return@post
            current.timeout?.cancel(false)
            current.tls = tls
            delay = 500L
            event("open")
            current.read(DataInputStream(tls.inputStream))
          }
        } catch (_: Exception) {
          post { drop(current) }
        }
      }
    }

    fun drop(current: Peer) {
      if (peer !== current) return
      if (!listen) return failed()
      peer = null
      current.close()
      if (current.open) event("close")
    }

    fun receive(current: Peer, data: String, input: DataInputStream) {
      if (peer !== current) return
      event("message", data)
      current.read(input)
    }

    fun send(data: String) {
      val current = peer
      if (current == null || !current.open) return event("error")
      val frame = NearbyWire.frame(data) ?: return event("error")
      if (current.queued + frame.size > 8 * NearbyWire.MAX_FRAME) return drop(current)
      current.enqueue(frame)
    }
  }

  private inner class Peer(val link: Link, val socket: Socket) {
    lateinit var tls: TlsProtocol
    val open get() = ::tls.isInitialized
    var timeout: ScheduledFuture<*>? = null
    private val frames = ArrayDeque<ByteArray>()
    var queued = 0
      private set

    fun close() {
      timeout?.cancel(false)
      socket.dispose()
      draining.remove(this)
      frames.clear()
      queued = 0
    }

    // At most one read and one write in flight per TLS session.
    fun read(input: DataInputStream) {
      io.execute {
        try {
          val data = NearbyWire.receive(input)
          post { link.receive(this, data, input) }
        } catch (_: Exception) {
          post { link.drop(this) }
        }
      }
    }

    fun enqueue(frame: ByteArray) {
      frames.addLast(frame)
      queued += frame.size
      if (frames.size == 1) write()
    }

    private fun write() {
      val frame = frames.first()
      io.execute {
        try {
          tls.outputStream.write(frame)
          post {
            if (frames.isEmpty()) return@post
            queued -= frames.removeFirst().size
            if (frames.isNotEmpty()) write() else if (this in draining) close()
          }
        } catch (_: Exception) {
          post { if (this in draining) close() else link.drop(this) }
        }
      }
    }
  }
}
