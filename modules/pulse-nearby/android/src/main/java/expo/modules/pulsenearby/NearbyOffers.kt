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
  private val wifi: DirectWifi? = null,
  private val emit: (Map<String, Any>) -> Unit,
) {
  constructor(context: Context, wifi: DirectWifi?, emit: (Map<String, Any>) -> Unit) : this({ NearbyLan(context, it) }, wifi, emit)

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

  private fun begin(id: String, purpose: OfferPurpose, start: Session.() -> Unit) {
    active?.finish("ended")
    val session = Session(id, purpose)
    active = session
    try {
      require(OfferWire.validId(id))
      session.start()
    } catch (_: Exception) {
      session.finish("error")
    }
  }

  private fun current(id: String) = active?.takeIf { it.id == id }

  fun offerNearby(session: String, name: String, purpose: OfferPurpose = OfferPurpose.PROJECT) {
    post { begin(session, purpose) { advertise(name) } }
  }

  fun browseNearby(session: String, purpose: OfferPurpose = OfferPurpose.PROJECT) {
    post { begin(session, purpose) { browse() } }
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

  private data class Selection(val id: String, val owner: String, val guest: String)
  private data class Request(val id: String, val keys: OfferKeys)

  private inner class Session(val id: String, private val purpose: OfferPurpose) {
    // Aware listings have no TXT version and always represent project invitations.
    private val offerWifi = wifi.takeIf { purpose == OfferPurpose.PROJECT }
    private val expiry = queue.schedule({ finish("ended") }, 120, SECONDS)
    private var deadline: ScheduledFuture<*>? = null
    private var server: ServerSocket? = null
    private var advertisement: Closeable? = null
    private var browser: NearbyDiscovery? = null
    private val visible = mutableMapOf<String, NearbyTarget>()
    private var selection: Selection? = null
    private var localAttempt = false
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
      selection = null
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
      peer?.let { offerWifi?.release(it) }
      peer = null
      pending = null
      event(type, fields)
    }

    fun advertise(name: String) {
      require(OfferWire.validName(name))
      owner = name
      val listener = lan.listen()
      server = listener
      val search = NearbyDiscovery(queue, lan, offerWifi, { if (server === listener) finish("error") })
      advertisement = search
      search.advertise(OFFER_SERVICE, localOffer, listener.localPort, mapOf("v" to purpose.version, "name" to name))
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
      peer?.let { offerWifi?.release(it) }
      peer = null
      val selected = selection
      if (localAttempt && selected != null && browser?.tryDirect(selected.id) == true) return
      if (server != null) waitForGuest() else finish("ended")
    }

    private fun attach(socket: Socket, direct: Boolean = false) {
      peer = socket
      deadline = queue.schedule({ if (peer === socket) disconnected() }, if (direct) 28 else 12, SECONDS)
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
        require(offerWifi?.accept(socket) == true || lan.isLocal(socket.inetAddress))
        OfferWire.accept(socket, localOffer, owner, purpose)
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
      if (invitation != null && !purpose.validInvitation(invitation)) return finish("error")
      outcome = if (invitation == null) "ended" else "sent"
      deadline = queue.schedule({ finish("error") }, 8, SECONDS)
      exchange(socket, { OfferWire.answer(socket, keys, invitation) }) {}
    }

    private fun publish() {
      val offers = visible.map { (id, service) -> mapOf("id" to id, "name" to service.attributes.getValue("name")) }
      event("offers", mapOf("offers" to offers))
    }

    fun browse() {
      val search = NearbyDiscovery(queue, lan, offerWifi, { if (browser != null) finish("error") })
      browser = search
      search.browse(OFFER_SERVICE, null, { service ->
        val name = service.attributes["name"]
        if (browser != null && service.attributes["v"] == purpose.version && OfferWire.validId(service.name) &&
          name != null && OfferWire.validName(name) && (service.name in visible || visible.size < 64)) {
          val selected = selection
          if (selected == null) {
            visible[service.name] = service
            publish()
          } else if (service.direct && peer == null && service.name == selected.id) {
            if (name == selected.owner) connect(service, selected) else finish("error")
          }
        }
      }, { id ->
        if (selection == null && visible.remove(id) != null) publish()
      })
    }

    fun join(offer: String, name: String) {
      if (browser == null || selection != null) return
      val target = visible[offer] ?: return finish("error")
      if (!OfferWire.validName(name)) return finish("error")
      val selected = Selection(offer, target.attributes.getValue("name"), name)
      selection = selected
      connect(target, selected)
    }

    private fun connect(target: NearbyTarget, selected: Selection) {
      val socket = Socket()
      localAttempt = !target.direct
      attach(socket, target.direct)
      exchange(socket, {
        target.connect(socket)
        OfferWire.request(socket, selected.id, selected.owner, selected.guest, purpose)
      }) { keys ->
        deadline?.cancel(false)
        stopBrowsing()
        event("verify", mapOf("code" to keys.code))
        exchange(socket, { OfferWire.receiveAnswer(socket, keys) }) { invitation ->
          if (invitation == null) finish("declined")
          else finish("invitation", mapOf("invitation" to invitation))
        }
      }
    }
  }
}
