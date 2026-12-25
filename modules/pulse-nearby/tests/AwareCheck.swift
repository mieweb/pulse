import Foundation
import Network
import Security

// Replace only the paired radio with a loopback Bonjour service. The directory,
// channel selection, TLS, cancellation, and bidirectional byte pumps are real.
private struct LocalRadio: AwareRadio {
  let name: String
  var denied: DispatchSemaphore?
  let service = "_pulse-test._tcp"
  func listen() throws -> NWListener {
    let options = NWParameters.tcp
    options.requiredInterfaceType = .loopback
    let listener = try NWListener(using: options)
    listener.service = .init(name: name, type: service, domain: "local.")
    return listener
  }
  func browse() -> NWBrowser {
    let options = NWParameters.tcp
    options.requiredInterfaceType = .loopback
    return NWBrowser(for: .bonjour(type: service, domain: "local."), using: options)
  }
  func connect(_ endpoint: NWEndpoint) -> NWConnection {
    let options = NWParameters.tcp
    options.requiredInterfaceType = .loopback
    return NWConnection(to: endpoint, using: options)
  }
  func permits(_ connection: NWConnection) async -> Bool {
    if let denied { denied.signal(); return false }
    guard case .service(let instance, _, _, _) = connection.endpoint else { return true }
    return instance == name
  }
}

@main
struct AwareCheck {
  static func main() {
    let queue = DispatchQueue(label: "test")
    let name = UUID().uuidString
    let radio = LocalRadio(name: name)
    let host = NearbyAware(radio: radio)
    let guest = NearbyAware(radio: radio)
    let secret = String(repeating: "a5", count: 32)
    let id = String(repeating: "ab", count: 16)
    let offerID = String(repeating: "12", count: 16)
    let data = Data((0..<(2 * 1024 * 1024 + 7)).map { UInt8(truncatingIfNeeded: $0) })
    let edits = "_pulse-edit._tcp", offers = "_pulse-offer._tcp"
    let finished = DispatchSemaphore(value: 0)
    let listed = DispatchSemaphore(value: 0)
    let advertised = DispatchSemaphore(value: 0)
    func link() -> NWParameters { nearbyParameters(channel: id, secret: secret, media: true) }
    func exchange(_ peer: NWConnection) {
      peer.stateUpdateHandler = { state in
        switch state {
        case .ready:
          precondition(peer.metadata(definition: NWProtocolTLS.definition) != nil)
          peer.send(content: data, completion: .contentProcessed { error in precondition(error == nil) })
          peer.receive(minimumIncompleteLength: data.count, maximumLength: data.count) { bytes, _, _, error in
            precondition(bytes == data && error == nil)
            finished.signal()
          }
        case .failed(let error): fatalError("TLS failed: \(error)")
        default: break
        }
      }
      peer.start(queue: queue)
    }
    let stopHost = host.publish(service: edits, id: id, name: nil, parameters: link(),
                                queue: queue, accept: exchange)
    let stopOffer = host.publish(service: offers, id: offerID, name: "Guest 🎬",
                                 parameters: .tcp, queue: queue) { _ in fatalError("Wrong channel") }
    let stopSearch = guest.browse(service: edits, queue: queue) { labels in
      if labels == [id: ""] { listed.signal() }
    }
    let stopOffers = guest.browse(service: offers, queue: queue) { labels in
      if labels == [offerID: "Guest 🎬"] { advertised.signal() }
    }
    precondition(listed.wait(timeout: .now() + 0.2) == .timedOut)
    host.devicesChanged(available: true)
    let denied = DispatchSemaphore(value: 0)
    let rejected = NearbyAware(radio: LocalRadio(name: name, denied: denied))
    let stopRejected = rejected.browse(service: edits, queue: queue) { labels in
      precondition(labels.isEmpty, "Unpaired path exposed the directory")
    }
    rejected.devicesChanged(available: true)
    precondition(denied.wait(timeout: .now() + 10) == .success)
    stopRejected()
    guest.devicesChanged(available: true)
    precondition(listed.wait(timeout: .now() + 10) == .success, "Missing channel")
    precondition(advertised.wait(timeout: .now() + 2) == .success, "Missing offer")
    let cancel = guest.connect(service: edits, id: id, parameters: link(), queue: queue) { peer in
      guard let peer else { fatalError("No connection") }
      stopSearch()
      stopOffers()
      exchange(peer)
    }
    for _ in 0..<2 {
      precondition(finished.wait(timeout: .now() + 15) == .success, "Transfer did not complete")
    }
    cancel()
    stopHost()
    stopOffer()
    print("Paired directory, offer isolation, TLS and simultaneous bidirectional transfers passed.")
  }
}
