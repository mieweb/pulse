// On macOS, from modules/pulse-nearby:
// swiftc ios/NearbyRoutes.swift tests/RouteCheck.swift -o /tmp/pulse-route-check && /tmp/pulse-route-check
import Foundation
import Network

// Simulate an OS-paired device appearing without a shared LAN or Apple route.
// No pairing UI, Wi-Fi Aware hardware or device permissions are involved.
private final class PairedDevice: NearbyAwareRouting {
  let id = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
  let requested = DispatchSemaphore(value: 0)
  var handoff: ((NWConnection?) -> Void)?
  var cancelled = 0

  func publish(service: String, id: String, name: String?, parameters: NWParameters,
               queue: DispatchQueue, accept: @escaping (NWConnection) -> Void) -> () -> Void {
    fatalError("A browser must not publish")
  }

  func browse(service: String, queue: DispatchQueue,
              update: @escaping ([String: String]) -> Void) -> () -> Void {
    update([id: ""])
    return { self.cancelled += 1 }
  }

  func connect(service: String, id: String, parameters: NWParameters, queue: DispatchQueue,
               complete: @escaping (NWConnection?) -> Void) -> () -> Void {
    precondition(self.id == id && handoff == nil)
    precondition(!parameters.includePeerToPeer && parameters.prohibitedInterfaceTypes?.contains(.cellular) == true)
    handoff = complete
    requested.signal()
    return { self.cancelled += 1 }
  }
}

@main
private enum RouteCheck {
  static func main() {
    typealias Path = NearbyRoutePlan.Path
    let all = Set(Path.allCases)
    var plan = NearbyRoutePlan()
    precondition(plan.next([.apple, .aware]) == nil)
    precondition(plan.next(all) == .lan)
    precondition(plan.next(all) == nil)
    plan.through = .apple
    precondition(plan.next(all) == .apple)
    precondition(plan.next(all) == nil)
    plan.through = .aware
    precondition(plan.next(all) == .aware)
    precondition(plan.next(all) == nil)

    // The LAN can arrive after fallback discovery started. Prefer it on the
    // next attempt, even when a previously selected route failed.
    plan = NearbyRoutePlan()
    plan.through = .aware
    precondition(plan.next([.apple, .aware]) == .apple)
    precondition(plan.next(all) == .lan)
    precondition(plan.next(all) == .aware)
    plan = NearbyRoutePlan()
    plan.through = .aware
    precondition(plan.next([.aware]) == .aware)
    plan.deferAware()
    precondition(plan.next([.lan, .aware]) == .lan)
    precondition(plan.next([.aware]) == .aware)
    plan = NearbyRoutePlan()
    precondition(plan.next(all) == .lan)

    let queue = DispatchQueue(label: "nearby.route.test")
    let adapter = PairedDevice()
    let options = NWParameters.tcp
    options.prohibitedInterfaceTypes = [.cellular]
    let search = NearbyRoutes(service: "_pulse-edit._tcp", parameters: options, queue: queue, aware: adapter)
    let start = DispatchTime.now()
    queue.sync {
      search.start { fatalError("Unexpected attempt failure") }
      search.select(id: adapter.id) { _ in fatalError("A stopped connection was delivered") }
    }
    precondition(adapter.requested.wait(timeout: .now() + 10) == .success)
    precondition(DispatchTime.now() >= start + NearbyRoutePlan.awareDelay)
    queue.sync {
      search.stop()
      search.stop()
      precondition(adapter.cancelled == 2)
      adapter.handoff?(NWConnection(host: "127.0.0.1", port: 9, using: .tcp))
    }
    print("LAN first, Apple second, Aware third, delayed LAN, retry and late cancellation passed.")
  }
}
