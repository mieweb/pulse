package expo.modules.pulsedesktopremote

import org.junit.Assert.assertEquals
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
}
