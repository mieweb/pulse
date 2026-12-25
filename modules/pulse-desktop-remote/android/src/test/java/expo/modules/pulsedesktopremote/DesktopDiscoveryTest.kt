package expo.modules.pulsedesktopremote

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class DesktopDiscoveryTest {
  private val wifi = DesktopLink(wifi = true, ethernet = false, cellular = false, notVpn = true)
  private val ethernet = wifi.copy(wifi = false, ethernet = true)
  private val links = mapOf(
    "cell" to wifi.copy(wifi = false, cellular = true),
    "vpn" to wifi.copy(notVpn = false),
    "hybrid" to wifi.copy(cellular = true),
    "other" to wifi.copy(wifi = false),
    "wifi" to wifi,
    "ethernet" to ethernet,
  )

  @Test fun discoversPhysicalLansEvenWhenCellularOrVpnIsDefault() {
    val networks = arrayOf("cell", "vpn", "wifi", "ethernet")
    assertEquals(listOf("wifi", "ethernet"), desktopLans(networks, links::get) { true })
  }

  @Test fun selectsTheMacSubnetWhenMultipleLansAreConnected() {
    val networks = arrayOf("ethernet", "wifi")
    assertEquals(listOf("wifi"), desktopLans(networks, links::get) { it == "wifi" })
    assertEquals(emptyList<String>(), desktopLans(networks, links::get) { false })
  }

  @Test fun neverFallsBackToCellularVpnOrDisconnectedNetworks() {
    val networks = arrayOf("cell", "vpn", "hybrid", "other", "gone")
    assertEquals(emptyList<String>(), desktopLans(networks, links::get) { true })
  }

  private val mac = mapOf("host" to "192.168.1.20", "port" to 8000)

  @Test fun legacySearchesBothLansInOneRequestAndRetriesABusyClient() = runBlocking {
    val resolver = LegacyDesktopResolver()
    val requests = mutableListOf<String?>()
    val found = withTimeout(2000) {
      resolver.resolve(listOf("ethernet", "wifi")) { lan, reply ->
        requests.add(lan)
        if (requests.size == 1) reply.complete(DesktopResolution(busy = true))
        else reply.complete(DesktopResolution(mac))
      }
    }
    // Android's null network searches all interfaces without competing calls.
    assertEquals(listOf(null, null), requests)
    assertEquals(mac, found)
  }

  @Test fun legacyWaitsForALateCallbackAndDiscardsItsStaleResult() = runBlocking {
    val resolver = LegacyDesktopResolver()
    lateinit var pending: CompletableDeferred<DesktopResolution>
    val first = async(start = CoroutineStart.UNDISPATCHED) {
      resolver.resolve(listOf("wifi")) { _, reply -> pending = reply }
    }
    first.cancelAndJoin()
    var started = false
    val second = async(start = CoroutineStart.UNDISPATCHED) {
      resolver.resolve(listOf("ethernet")) { lan, reply ->
        started = true
        assertEquals("ethernet", lan)
        reply.complete(DesktopResolution())
      }
    }
    assertFalse(started)
    pending.complete(DesktopResolution(mac))
    assertNull(withTimeout(2000) { second.await() })
  }

  @Test fun lostCallbackCannotPermanentlyBlockLegacyDiscovery() = runBlocking {
    val resolver = LegacyDesktopResolver()
    val first = async(start = CoroutineStart.UNDISPATCHED) {
      resolver.resolve(listOf("wifi")) { _, _ -> /* No callback. */ }
    }
    first.cancelAndJoin()
    val found = withTimeout(2000) {
      resolver.resolve(listOf("wifi")) { _, reply -> reply.complete(DesktopResolution(mac)) }
    }
    assertEquals(mac, found)
  }

  @Test fun dispatchFailureReleasesTheLegacySlot() {
    val resolver = LegacyDesktopResolver()
    assertThrows(IllegalArgumentException::class.java) {
      runBlocking { resolver.resolve(listOf("wifi")) { _, _ -> throw IllegalArgumentException() } }
    }
    runBlocking {
      val found = withTimeout(2000) {
        resolver.resolve(listOf("wifi")) { _, reply -> reply.complete(DesktopResolution(mac)) }
      }
      assertEquals(mac, found)
    }
  }
}
