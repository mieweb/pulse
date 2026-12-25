package expo.modules.pulsenearby

import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit.SECONDS
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NearbyOffersTest {
  private val lan = LoopbackLan()
  private val owner = Device("a".repeat(32))
  private val guest = Device("b".repeat(32))
  private val invitation = "pulsecam://nearby#1.${"c".repeat(32)}.${"d".repeat(64)}.1800000000000"
  private val deviceInvitation = invitation.replace("://nearby#", "://device#")

  private inner class Device(val id: String) {
    private val events = LinkedBlockingQueue<Map<String, Any>>()
    val offers = NearbyOffers(lan::network) { events.add(it) }

    fun next(type: String): Map<String, Any> {
      val event = checkNotNull(events.poll(5, SECONDS)) { "Missing $type event" }
      assertEquals(id, event["session"])
      assertEquals(type, event["type"])
      return event
    }
  }

  @After fun cleanup() {
    owner.offers.destroy()
    guest.offers.destroy()
  }

  private fun request(purpose: OfferPurpose = OfferPurpose.PROJECT): String {
    owner.offers.offerNearby(owner.id, "Anna", purpose)
    val ad = checkNotNull(lan.advertised.poll(5, SECONDS))
    val version = if (purpose == OfferPurpose.PROJECT) "1" else "2"
    assertEquals(mapOf("v" to version, "name" to "Anna"), ad.attributes)
    assertTrue(OfferWire.validId(ad.name))
    // A guest disconnecting during the handshake cannot consume the offer.
    Socket(ad.address.address, ad.address.port).close()
    guest.offers.browseNearby(guest.id, purpose)
    assertEquals(listOf(mapOf("id" to ad.name, "name" to "Anna")), guest.next("offers")["offers"])
    guest.offers.requestNearby(guest.id, ad.name, "凯")
    val verify = guest.next("verify")
    val request = owner.next("request")
    assertEquals("凯", request["name"])
    assertTrue((verify["code"] as String).matches(Regex("[0-9]{6}")))
    assertEquals(verify["code"], request["code"])
    return request["request"] as String
  }

  @Test fun requiresTheCurrentRequestAndSessionBeforeDeliveringTheInvitation() {
    val request = request()
    owner.offers.declineNearby(guest.id, request)
    owner.offers.declineNearby(owner.id, "stale")
    owner.offers.approveNearby(owner.id, request, invitation)
    assertEquals(invitation, guest.next("invitation")["invitation"])
    owner.next("sent")
  }

  @Test fun deviceLinkRequiresComparisonAndDeliversOnlyTheApprovedDeviceInvitation() {
    owner.offers.approveNearby(owner.id, request(OfferPurpose.DEVICE), deviceInvitation)
    assertEquals(deviceInvitation, guest.next("invitation")["invitation"])
    owner.next("sent")
  }

  @Test fun rejectsApprovalForAnotherPurpose() {
    for ((purpose, wrong) in listOf(OfferPurpose.PROJECT to deviceInvitation, OfferPurpose.DEVICE to invitation)) {
      owner.offers.approveNearby(owner.id, request(purpose), wrong)
      owner.next("error")
      guest.next("ended")
    }
  }

  @Test fun eachBrowserSeesOnlyItsOwnVersion() {
    val queue = Executors.newSingleThreadScheduledExecutor()
    val network = lan.network(queue)
    try {
      for (version in listOf("3", "1", "2")) {
        network.advertise("_pulse-offer._tcp", version.repeat(32), 1000, mapOf("v" to version, "name" to "Anna")) {}
      }
      for ((purpose, version) in listOf(OfferPurpose.PROJECT to "1", OfferPurpose.DEVICE to "2")) {
        guest.offers.browseNearby(guest.id, purpose)
        assertEquals(listOf(mapOf("id" to version.repeat(32), "name" to "Anna")), guest.next("offers")["offers"])
        guest.offers.stopNearby(guest.id)
        guest.next("ended")
      }
    } finally {
      queue.shutdownNow()
    }
  }

  @Test fun guestReceivesDeclineAndOwnerEnds() {
    owner.offers.declineNearby(owner.id, request())
    guest.next("declined")
    owner.next("ended")
  }

  @Test fun guestCancellationDismissesThePendingRequest() {
    request()
    guest.offers.stopNearby(guest.id)
    guest.next("ended")
    owner.next("ended")
  }

  @Test fun backgroundWithdrawsAnOfferAndAStaleSelectionCannotJoin() {
    guest.offers.browseNearby(guest.id)
    owner.offers.offerNearby(owner.id, "Anna")
    val ad = checkNotNull(lan.advertised.poll(5, SECONDS))
    guest.next("offers")
    owner.offers.end()
    owner.next("ended")
    assertEquals(emptyList<Any>(), guest.next("offers")["offers"])
    guest.offers.requestNearby(guest.id, ad.name, "Kai")
    guest.next("error")
  }
}
