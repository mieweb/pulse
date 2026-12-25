package expo.modules.pulsenearby

import android.content.Context
import java.io.Closeable
import java.io.DataInputStream
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit.MILLISECONDS
import java.util.concurrent.TimeUnit.SECONDS

private const val EDIT_SERVICE = "_pulse-edit._tcp"

private fun Closeable?.dispose() {
  try { this?.close() } catch (_: Exception) {}
}

// One state queue owns the link map, registrations, timers and write buffers.
// Only blocking work runs on workers. Every completion checks the link/socket
// identity so a stopped or replaced channel can never publish another event.
internal class NearbyTransport @JvmOverloads constructor(
  network: (ScheduledExecutorService) -> NearbyNetwork,
  private val files: MediaFiles? = null,
  private val wifi: DirectWifi? = null,
  private val emit: (Map<String, String>) -> Unit,
) {
  constructor(context: Context, wifi: DirectWifi?, emit: (Map<String, String>) -> Unit) :
    this({ NearbyLan(context, it) }, MediaFiles(context.filesDir, ::openPrivateFile), wifi, emit)

  private val queue = ScheduledThreadPoolExecutor(1).apply {
    removeOnCancelPolicy = true
    setExecuteExistingDelayedTasksAfterShutdownPolicy(false)
  }
  private val io = Executors.newCachedThreadPool()
  // A replacement receiver can resume the same .part. Serialize disk work so an
  // old write always finishes before that file is opened by a new connection.
  private val disk = Executors.newSingleThreadExecutor()
  private val lan = network(queue)
  private val links = mutableMapOf<String, Link>()
  private val draining = mutableSetOf<Peer>()

  private fun post(task: () -> Unit): Boolean = try {
    queue.execute(task)
    true
  } catch (_: RejectedExecutionException) {
    false
  }

  fun start(channel: String, secret: String, listen: Boolean) = start(channel, secret, listen, false)
  fun startMedia(channel: String, secret: String, listen: Boolean) = start(channel, secret, listen, true)
  fun startWithPresence(channel: String, secret: String, listen: Boolean) =
    start(channel, secret, listen, media = true, presence = true)

  private fun start(channel: String, secret: String, listen: Boolean, media: Boolean, presence: Boolean = false) {
    post {
      links.remove(channel)?.stop()
      val key = NearbyWire.key(secret)
      if (!NearbyWire.channelPattern.matches(channel) || key == null) {
        emit(mapOf("channel" to channel.takeIf(NearbyWire.channelPattern::matches).orEmpty(), "type" to "error"))
        return@post
      }
      val link = Link(channel, key, listen, media && files != null, presence)
      links[channel] = link
      link.begin()
    }
  }

  fun send(channel: String, data: String) {
    post { links[channel]?.send(data) }
  }

  fun receiveMedia(channel: String, transfer: String, uri: String, offset: String, total: String) {
    post { links[channel]?.transfer(transfer, uri, offset, total, null) }
  }

  fun sendMedia(channel: String, transfer: String, uri: String, offset: String, total: String, expires: String) {
    post { links[channel]?.transfer(transfer, uri, offset, total, expires) }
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
      disk.shutdown()
      io.shutdownNow()
      queue.shutdown()
    }
  }

  private inner class Link(
    val channel: String, val key: ByteArray, val listen: Boolean, val media: Boolean, val presence: Boolean,
  ) {
    private var discovery: NearbyDiscovery? = null
    private var server: ServerSocket? = null
    private var retry: ScheduledFuture<*>? = null
    private var delay = 500L
    private var peer: Peer? = null

    fun event(type: String, data: String? = null) {
      if (links[channel] !== this) return
      val fields = mutableMapOf("channel" to channel, "type" to type)
      if (data != null) fields["data"] = data
      if (type == "open" && peer?.session?.binary == true) fields["binary"] = "1"
      if (type == "open" && peer?.session?.presence == true) fields["presence"] = "1"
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
        current.cancelMedia()
        // The JS room stops immediately after a join receipt or leave notice.
        // Allow these final frames to flush without delivering further events.
        if (current.queued > 0) {
          draining.add(current)
          current.timeout = queue.schedule({ current.close() }, 2, SECONDS)
        } else current.close()
      }
    }

    fun begin() {
      if (links[channel] !== this || discovery != null || peer != null || retry != null) return
      try {
        val search = NearbyDiscovery(queue, lan, wifi, ::failed)
        discovery = search
        if (listen) {
          val listener = lan.listen()
          server = listener
          search.advertise(EDIT_SERVICE, channel, listener.localPort, emptyMap())
          accept(listener)
        } else {
          search.browse(EDIT_SERVICE, channel, { service ->
            if (service.name == channel && peer == null && links[channel] === this) {
              attach(Socket(), service)
            }
          }, {})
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

    private fun attach(socket: Socket, target: NearbyTarget?) {
      val current = Peer(this, socket, target?.direct == false)
      peer = current
      current.timeout = queue.schedule({ drop(current) }, if (target?.direct == true) 28 else 10, SECONDS)
      io.execute {
        try {
          val direct = target?.direct ?: (wifi?.accept(socket) == true)
          if (target != null) target.connect(socket)
          else require(direct || lan.isLocal(socket.inetAddress))
          socket.tcpNoDelay = true
          socket.keepAlive = true
          val session = NearbyWire.authenticate(socket, channel, key, listen, media, presence)
          post {
            if (peer !== current) return@post
            current.timeout?.cancel(false)
            if (!listen && direct) stopDiscovery() else discovery?.connected(true, direct)
            current.session = session
            delay = 500L
            event("open")
            current.read(DataInputStream(session.tls.inputStream))
          }
        } catch (_: Exception) {
          post { drop(current) }
        }
      }
    }

    fun drop(current: Peer) {
      if (peer !== current) return
      if (!listen) {
        if (!current.open && current.localAttempt && wifi != null) {
          peer = null
          current.close()
          if (discovery?.tryDirect(channel) == true) return
        }
        return failed()
      }
      peer = null
      current.close()
      if (current.open) {
        event("close")
        discovery?.connected(false)
      }
    }

    fun receive(current: Peer, frame: NearbyWire.Frame, input: DataInputStream) {
      if (peer !== current) return
      when (frame) {
        is NearbyWire.Frame.Text -> {
          event("message", frame.text)
          current.read(input)
        }
        is NearbyWire.Frame.Media -> current.append(frame, input)
      }
    }

    fun transfer(id: String, uri: String, offset: String, total: String, expires: String?) {
      val current = peer ?: return event("error")
      try {
        check(current.open && current.session.binary)
        current.begin(MediaTransfer(id, uri, offset, total, expires ?: "0"), expires == null)
      } catch (_: Exception) {
        drop(current)
      }
    }

    fun send(data: String) {
      val current = peer
      if (current == null || !current.open) return event("error")
      val frame = NearbyWire.frame(data) ?: return event("error")
      if (current.queued + frame.size > 8 * NearbyWire.MAX_FRAME) return drop(current)
      current.enqueue(frame)
    }
  }

  private inner class Peer(val link: Link, val socket: Socket, val localAttempt: Boolean) {
    lateinit var session: NearbyWire.Session
    val open get() = ::session.isInitialized
    var timeout: ScheduledFuture<*>? = null
    private val frames = ArrayDeque<ByteArray>()
    private var writing = false
    private var incoming: MediaTransfer? = null
    private var outgoing: MediaTransfer? = null
    private var nextBlock: MediaTransfer.Block? = null
    private var lastProgress = 0L
    var queued = 0
      private set

    fun close() {
      timeout?.cancel(false)
      cancelMedia()
      socket.dispose()
      wifi?.release(socket)
      draining.remove(this)
      frames.clear()
      queued = 0
    }

    // At most one read and one write in flight per TLS session.
    fun read(input: DataInputStream) {
      io.execute {
        try {
          val data = NearbyWire.receive(input, session.binary)
          post { link.receive(this, data, input) }
        } catch (_: Exception) {
          post { link.drop(this) }
        }
      }
    }

    fun enqueue(frame: ByteArray) {
      frames.addLast(frame)
      queued += frame.size
      write()
    }

    fun cancelMedia() {
      for (stream in listOfNotNull(incoming, outgoing)) {
        stream.cancel()
        disk.execute { stream.dispose() }
      }
      outgoing = null
      incoming = null
      nextBlock = null
    }

    fun begin(stream: MediaTransfer, receive: Boolean) {
      if (receive) {
        check(incoming == null)
        incoming = stream
        lastProgress = 0L
      } else {
        check(outgoing == null)
        outgoing = stream
        prefetch(stream)
      }
    }

    private fun mediaEvent(stream: MediaTransfer, type: String, end: Long) {
      emit(mapOf("channel" to link.channel, "type" to type,
                 "transfer" to stream.transfer, "offset" to end.toString()))
    }

    // Don't read another frame until this block has reached disk. Control messages
    // and the opposite direction can still progress on their own workers.
    fun append(frame: NearbyWire.Frame.Media, input: DataInputStream) {
      val stream = incoming ?: return link.drop(this)
      disk.execute {
        try {
          val end = stream.append(checkNotNull(files), frame.body)
          post {
            if (incoming !== stream) return@post
            val now = System.nanoTime()
            if (end == stream.length) {
              incoming = null
              mediaEvent(stream, "received", end)
            } else if (lastProgress == 0L || now - lastProgress >= MILLISECONDS.toNanos(250)) {
              lastProgress = now
              mediaEvent(stream, "progress", end)
            }
            read(input)
          }
        } catch (_: Exception) {
          post { link.drop(this) }
        }
      }
    }

    private fun prefetch(stream: MediaTransfer) {
      disk.execute {
        try {
          val block = stream.read(checkNotNull(files))
          post {
            if (outgoing !== stream) return@post
            nextBlock = block
            write()
          }
        } catch (_: Exception) {
          post { link.drop(this) }
        }
      }
    }

    // One frame on the wire, at most one prefetched media block. Control gets
    // the next available write even when a large recording is in progress.
    private fun write() {
      if (writing) return
      val control = frames.removeFirstOrNull()
      val block = if (control == null) nextBlock else null
      val frame = control ?: block?.frame ?: return
      val stream = outgoing
      if (block != null && stream != null) {
        nextBlock = null
        if (block.end < stream.length) prefetch(stream)
      }
      writing = true
      io.execute {
        try {
          // A stop can still need to flush an already queued leave notice.
          if (block == null || checkNotNull(stream).canSend()) session.tls.outputStream.write(frame)
          post {
            writing = false
            if (control != null && queued > 0) queued -= control.size
            if (block != null && stream != null && outgoing === stream && block.end == stream.length) {
              outgoing = null
              mediaEvent(stream, "sent", block.end)
            }
            if (this in draining && queued == 0) close() else write()
          }
        } catch (_: Exception) {
          post { if (this in draining) close() else link.drop(this) }
        }
      }
    }
  }
}
