package expo.modules.pulsenearby

import android.content.Context
import java.io.Closeable
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit.SECONDS

private const val OFFER_SERVICE = "_pulse-offer._tcp"
private fun offerId() = UUID.randomUUID().toString().replace("-", "")

private fun Closeable?.release() {
  try { this?.close() } catch (_: Exception) {}
}

// One short-lived, user-initiated offer or search. All state changes happen on queue.
// A pending owner reads the receipt while the other worker can write an approved reply.
internal class NearbyOffers(
  network: (ScheduledExecutorService) -> NearbyNetwork,
  private val emit: (Map<String, Any>) -> Unit,
) {
  constructor(context: Context, emit: (Map<String, Any>) -> Unit) : this({ NearbyLan(context, it) }, emit)

  private val queue = ScheduledThreadPoolExecutor(1).apply {
    removeOnCancelPolicy = true
    setExecuteExistingDelayedTasksAfterShutdownPolicy(false)
  }
  private val io = Executors.newFixedThreadPool(2)
  private val lan = network(queue)
  private var active: Session? = null

  private fun post(task: () -> Unit): Boolean = try {
    queue.execute(task)
    true
  } catch (_: RejectedExecutionException) {
    false // Native module was destroyed while a socket was closing.
  }

  private fun begin(id: String, start: Session.() -> Unit) {
    active?.finish("ended")
    val session = Session(id)
    active = session
    try {
      require(OfferWire.validId(id))
      session.start()
    } catch (_: Exception) {
      session.finish("error")
    }
  }

  private fun current(id: String) = active?.takeIf { it.id == id }

  fun offerNearby(session: String, name: String) {
    post { begin(session) { advertise(name) } }
  }

  fun browseNearby(session: String) {
    post { begin(session) { browse() } }
  }

  fun requestNearby(session: String, offer: String, name: String) {
    post { current(session)?.join(offer, name) }
  }

  fun approveNearby(session: String, request: String, invitation: String) {
    post { current(session)?.answer(request, invitation) }
  }

  fun declineNearby(session: String, request: String) {
    post { current(session)?.answer(request, null) }
  }

  fun stopNearby(session: String) {
    post { current(session)?.finish("ended") }
  }

  fun end() {
    post { active?.finish("ended") }
  }

  fun destroy() {
    post {
      active?.finish("ended")
      io.shutdownNow()
      queue.shutdown()
    }
  }

  private data class Request(val id: String, val keys: OfferKeys)

  private inner class Session(val id: String) {
    private val expiry = queue.schedule({ finish("ended") }, 120, SECONDS)
    private var deadline: ScheduledFuture<*>? = null
    private var server: ServerSocket? = null
    private var advertisement: Closeable? = null
    private var browser: Closeable? = null
    private val visible = mutableMapOf<String, NearbyService>()
    private var peer: Socket? = null
    private var pending: Request? = null
    private var outcome: String? = null
    private val localOffer = offerId()
    private var owner = ""

    private fun event(type: String, fields: Map<String, Any> = emptyMap()) {
      emit(fields + mapOf("type" to type, "session" to id))
    }

    private fun stopAdvertising() {
      advertisement.release()
      advertisement = null
      server.release()
      server = null
    }

    private fun stopBrowsing() {
      browser.release()
      browser = null
      visible.clear()
    }

    fun finish(type: String, fields: Map<String, Any> = emptyMap()) {
      if (active !== this) return
      active = null
      expiry.cancel(false)
      deadline?.cancel(false)
      stopAdvertising()
      stopBrowsing()
      peer.release()
      peer = null
      pending = null
      event(type, fields)
    }

    fun advertise(name: String) {
      require(OfferWire.validName(name))
      owner = name
      val listener = lan.listen()
      server = listener
      advertisement = lan.advertise(
        OFFER_SERVICE, localOffer, listener.localPort, mapOf("v" to "1", "name" to name)
      ) { if (server === listener) finish("error") }
      waitForGuest()
    }

    private fun waitForGuest() {
      val listener = server ?: return
      io.execute {
        try {
          val socket = listener.accept()
          val queued = post {
            if (server !== listener) socket.release() else accept(socket)
          }
          if (!queued) socket.release()
        } catch (_: Exception) {
          post { if (server === listener) finish("error") }
        }
      }
    }

    // An invalid or unfinished handshake must never consume the owner's advertised offer.
    private fun disconnected() {
      deadline?.cancel(false)
      peer.release()
      peer = null
      if (server != null) waitForGuest() else finish("ended")
    }

    private fun attach(socket: Socket) {
      peer = socket
      deadline = queue.schedule({ if (peer === socket) disconnected() }, 12, SECONDS)
    }

    private fun <T> exchange(socket: Socket, work: () -> T, done: (T) -> Unit) {
      io.execute {
        val result = try { Result.success(work()) } catch (e: Exception) { Result.failure(e) }
        post {
          if (peer === socket) result.fold(done) { disconnected() }
        }
      }
    }

    private fun accept(socket: Socket) {
      attach(socket)
      exchange(socket, {
        require(lan.isLocal(socket.inetAddress))
        OfferWire.accept(socket, localOffer, owner)
      }) { (name, keys) ->
        deadline?.cancel(false)
        stopAdvertising()
        val request = Request(offerId(), keys)
        pending = request
        event("request", mapOf("request" to request.id, "code" to keys.code, "name" to name))
        // Watch for cancellation while waiting for the owner to explicitly approve.
        exchange(socket, { OfferWire.receiveReceipt(socket, keys) }) {
          finish(outcome ?: "error")
        }
      }
    }

    fun answer(request: String, invitation: String?) {
      val keys = pending?.takeIf { it.id == request }?.keys ?: return
      val socket = peer ?: return
      pending = null
      if (invitation != null && !OfferWire.validInvitation(invitation)) return finish("error")
      outcome = if (invitation == null) "ended" else "sent"
      deadline = queue.schedule({ finish("error") }, 8, SECONDS)
      exchange(socket, { OfferWire.answer(socket, keys, invitation) }) {}
    }

    private fun publish() {
      val offers = visible.map { (id, service) -> mapOf("id" to id, "name" to service.attributes.getValue("name")) }
      event("offers", mapOf("offers" to offers))
    }

    fun browse() {
      browser = lan.browse(OFFER_SERVICE, { service ->
        val name = service.attributes["name"]
        if (browser != null && service.attributes["v"] == "1" && OfferWire.validId(service.name) &&
          name != null && OfferWire.validName(name) && (service.name in visible || visible.size < 64)) {
          visible[service.name] = service
          publish()
        }
      }, { id ->
        if (visible.remove(id) != null) publish()
      }, { if (browser != null) finish("error") })
    }

    fun join(offer: String, name: String) {
      if (browser == null) return
      val target = visible[offer] ?: return finish("error")
      if (!OfferWire.validName(name)) return finish("error")
      stopBrowsing()
      val socket = Socket()
      attach(socket)
      exchange(socket, {
        lan.connect(socket, target.address)
        OfferWire.request(socket, offer, target.attributes.getValue("name"), name)
      }) { keys ->
        deadline?.cancel(false)
        event("verify", mapOf("code" to keys.code))
        exchange(socket, { OfferWire.receiveAnswer(socket, keys) }) { invitation ->
          if (invitation == null) finish("declined")
          else finish("invitation", mapOf("invitation" to invitation))
        }
      }
    }
  }
}
