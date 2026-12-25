import Foundation
import Network

// One Wi-Fi Aware service per installation. A paired device can ask for the same
// public IDs and labels we advertise via Bonjour, or select one of those IDs.
// The invitation, membership key and file paths never enter this directory.
protocol AwareRadio {
  func listen() throws -> NWListener
  func browse() -> NWBrowser
  func connect(_ endpoint: NWEndpoint) -> NWConnection
  func permits(_ connection: NWConnection) async -> Bool
}

final class NearbyAware: NearbyAwareRouting {
  private let radio: AwareRadio
  private let queue = DispatchQueue(label: "com.mieweb.pulse.aware")
  private static let maxListing = 32 * 1024
  private static let maxPeers = 16
  private struct Publication {
    let token: UUID
    let label: String
    let parameters: NWParameters
    let deliver: (NWConnection) -> Void
  }
  private struct Watch {
    let prefix: Character
    let update: ([String: String]) -> Void
  }
  private var publications: [String: Publication] = [:]
  private var watches: [UUID: Watch] = [:]
  private var listener: NWListener?
  private var browser: NWBrowser?
  private var listings: [NWEndpoint: [String: String]] = [:]
  private var probes: [NWEndpoint: NWConnection] = [:]
  private var pending: [UUID: NWConnection] = [:]
  private var accepting: [ObjectIdentifier: NWConnection] = [:]
  private var available = false

  init(radio: AwareRadio) { self.radio = radio }

  // Pairing changes invalidate only discovery. A handed-off stream is owned by
  // the room, and loss of its underlying system path closes that stream.
  func devicesChanged(available: Bool) {
    queue.async { [self] in
      self.available = available
      stopListener()
      stopBrowser()
      startListener()
      startBrowser()
    }
  }

  private func prefix(_ service: String) -> Character {
    service == "_pulse-edit._tcp" ? "E" : "O"
  }

  func publish(service: String, id: String, name: String?, parameters: NWParameters,
               queue callback: DispatchQueue, accept: @escaping (NWConnection) -> Void) -> () -> Void {
    let key = String(prefix(service)) + id, token = UUID()
    queue.async { [self] in
      publications[key] = Publication(token: token, label: name ?? "", parameters: parameters) { peer in
        callback.async { accept(peer) }
      }
      startListener()
    }
    return { [weak self] in
      self?.queue.async { [weak self] in
        guard let self, self.publications[key]?.token == token else { return }
        self.publications[key] = nil
        if self.publications.isEmpty { self.stopListener() }
      }
    }
  }

  func browse(service: String, queue callback: DispatchQueue,
              update: @escaping ([String: String]) -> Void) -> () -> Void {
    let token = UUID()
    queue.async { [self] in
      watches[token] = Watch(prefix: prefix(service)) { values in callback.async { update(values) } }
      notify()
      startBrowser()
    }
    return { [weak self] in
      self?.queue.async { [weak self] in
        guard let self else { return }
        self.watches[token] = nil
        if self.watches.isEmpty { self.stopBrowser() }
      }
    }
  }

  private func startListener() {
    guard available, !publications.isEmpty, listener == nil else { return }
    do {
      let server = try radio.listen()
      listener = server
      server.newConnectionHandler = { [weak self, weak server] peer in
        guard let self, let server, self.listener === server, self.accepting.count < Self.maxPeers
        else { peer.cancel(); return }
        self.accepting[ObjectIdentifier(peer)] = peer
        self.start(peer) { [weak self] peer in self?.readRequest(peer) }
      }
      server.stateUpdateHandler = { [weak self, weak server] state in
        guard let self, let server, self.listener === server else { return }
        if case .failed = state {
          self.stopListener()
          self.retryListener()
        }
      }
      server.start(queue: queue)
    } catch { retryListener() }
  }

  private func retryListener() {
    queue.asyncAfter(deadline: .now() + 5) { [weak self] in self?.startListener() }
  }

  private func stopListener() {
    listener?.cancel()
    listener = nil
    for peer in accepting.values { peer.cancel() }
    accepting.removeAll()
  }

  // All requests have a fixed 33-byte preamble. No remote host, port, path,
  // or transport parameters are accepted.
  private func readRequest(_ peer: NWConnection) {
    peer.receive(minimumIncompleteLength: 33, maximumLength: 33) { [weak self] data, _, _, error in
      guard let self, self.accepting.removeValue(forKey: ObjectIdentifier(peer)) != nil, error == nil,
            let data, data.count == 33, let key = String(data: data, encoding: .utf8) else {
        peer.cancel(); return
      }
      if key == Self.query {
        guard let body = try? JSONEncoder().encode(self.publications.mapValues(\.label)),
              body.count <= Self.maxListing else { peer.cancel(); return }
        var size = UInt16(body.count).bigEndian
        let frame = withUnsafeBytes(of: &size) { Data($0) } + body
        peer.send(content: frame, completion: .contentProcessed { _ in peer.cancel() })
        return
      }
      guard let entry = self.publications[key] else { peer.cancel(); return }
      AwarePipe.open(peer, parameters: entry.parameters, hosting: true, queue: self.queue) {
        if let connection = $0 { entry.deliver(connection) }
      }
    }
  }

  private static let query = "?" + String(repeating: "0", count: 32)

  private func startBrowser() {
    guard available, !watches.isEmpty, browser == nil else { return }
    let search = radio.browse()
    browser = search
    search.stateUpdateHandler = { [weak self, weak search] state in
      guard let self, let search, self.browser === search else { return }
      if case .failed = state {
        self.stopBrowser()
        self.queue.asyncAfter(deadline: .now() + 5) { [weak self] in self?.startBrowser() }
      }
    }
    search.browseResultsChangedHandler = { [weak self, weak search] results, _ in
      guard let self, let search, self.browser === search else { return }
      let endpoints = Set(results.prefix(Self.maxPeers).map(\.endpoint))
      for address in self.listings.keys where !endpoints.contains(address) {
        self.listings[address] = nil
        self.probes.removeValue(forKey: address)?.cancel()
      }
      for address in endpoints where self.listings[address] == nil {
        self.listings[address] = [:]
        self.probe(address)
      }
      self.notify()
    }
    search.start(queue: queue)
  }

  private func stopBrowser() {
    browser?.cancel()
    browser = nil
    for peer in probes.values { peer.cancel() }
    probes.removeAll()
    listings.removeAll()
    notify()
  }

  private func notify() {
    var routes: [String: String] = [:]
    for snapshot in listings.values { routes.merge(snapshot) { first, _ in first } }
    for watch in watches.values {
      var result: [String: String] = [:]
      for (key, value) in routes where key.first == watch.prefix {
        result[String(key.dropFirst())] = value
      }
      watch.update(result)
    }
  }

  // Poll only while searching, then release the data path. A new invitation
  // changes the directory without changing the underlying Wi-Fi Aware service.
  private func probe(_ address: NWEndpoint) {
    guard listings[address] != nil, probes[address] == nil else { return }
    let peer = radio.connect(address)
    probes[address] = peer
    func finish(_ entries: [String: String]) {
      guard probes[address] === peer else { return }
      probes[address] = nil
      peer.cancel()
      if listings[address] != entries {
        listings[address] = entries
        notify()
      }
      queue.asyncAfter(deadline: .now() + 5) { [weak self] in self?.probe(address) }
    }
    start(peer, failed: { finish([:]) }) { peer in
      peer.send(content: Data(Self.query.utf8), completion: .contentProcessed { error in
        if error != nil { finish([:]) }
      })
      peer.receive(minimumIncompleteLength: 2, maximumLength: 2) { bytes, _, _, _ in
        guard let bytes, bytes.count == 2 else { finish([:]); return }
        let count = bytes.reduce(0) { ($0 << 8) | Int($1) }
        guard count > 0, count <= Self.maxListing else { finish([:]); return }
        peer.receive(minimumIncompleteLength: count, maximumLength: count) { body, _, _, _ in
          guard let body, body.count == count,
                let entries = try? JSONDecoder().decode([String: String].self, from: body),
                entries.count <= 512,
                entries.allSatisfy({ key, value in
                  key.range(of: #"\A[EO][0-9a-f]{32}\z"#, options: .regularExpression) != nil &&
                    (key.first == "E" ? value.isEmpty : value.utf16.count <= 60)
                }) else { finish([:]); return }
          finish(entries)
        }
      }
    }
  }

  func connect(service: String, id: String, parameters: NWParameters, queue callback: DispatchQueue,
               complete: @escaping (NWConnection?) -> Void) -> () -> Void {
    let key = String(prefix(service)) + id, token = UUID()
    queue.async { [self] in
      guard let address = listings.first(where: { $0.value[key] != nil })?.key
      else { callback.async { complete(nil) }; return }
      let peer = radio.connect(address)
      pending[token] = peer
      func finish(_ connection: NWConnection?) {
        guard pending.removeValue(forKey: token) != nil else { connection?.cancel(); return }
        if connection == nil { peer.cancel() }
        callback.async { complete(connection) }
      }
      start(peer, failed: { finish(nil) }) { [self] peer in
        peer.send(content: Data(key.utf8), completion: .contentProcessed { error in
          guard error == nil, self.pending[token] === peer else { finish(nil); return }
          AwarePipe.open(peer, parameters: parameters, hosting: false, queue: self.queue, ready: finish)
        })
      }
    }
    return { [weak self] in
      self?.queue.async { [weak self] in self?.pending.removeValue(forKey: token)?.cancel() }
    }
  }

  private func start(_ peer: NWConnection, failed: (() -> Void)? = nil,
                     ready: @escaping (NWConnection) -> Void) {
    // Drop the setup callbacks once connected. A long-lived stream should
    // retain neither its directory query nor the room that requested it.
    let abandon = { [weak self, weak peer] in
      guard let self, let peer else { return }
      self.accepting[ObjectIdentifier(peer)] = nil
      peer.cancel()
      failed?()
    }
    var onReady: ((NWConnection) -> Void)? = ready
    var onFailure: (() -> Void)? = abandon
    peer.stateUpdateHandler = { [weak self, weak peer] state in
      guard let self, let peer else { return }
      switch state {
      case .ready:
        guard let deliver = onReady, let reject = onFailure else { return }
        onReady = nil
        onFailure = nil
        Task {
          let permitted = await self.radio.permits(peer)
          self.queue.async {
            guard permitted, case .ready = peer.state else { reject(); return }
            deliver(peer)
          }
        }
      case .failed, .cancelled:
        onFailure?()
        onReady = nil
        onFailure = nil
      default: break
      }
    }
    peer.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 10) { [weak self, weak peer] in
      guard let self, let peer else { return }
      if self.accepting[ObjectIdentifier(peer)] != nil || self.probes.values.contains(where: { $0 === peer }) ||
          self.pending.values.contains(where: { $0 === peer }) { abandon() }
    }
  }
}

// Wi-Fi Aware publishes a service once, while the TLS identity is different
// for every membership. After selecting a channel, bridge the opaque TCP bytes
// to a loopback-only socket configured with that channel's original parameters.
// This keeps TLS end-to-end and the media and offer protocols identical across
// all routes. Each direction waits for its write before reading again.
private final class AwarePipe {
  static func open(_ remote: NWConnection, parameters: NWParameters, hosting: Bool,
                   queue: DispatchQueue, ready: @escaping (NWConnection?) -> Void) {
    let inner = parameters.copy()
    inner.includePeerToPeer = false
    inner.acceptLocalOnly = false
    inner.requiredInterfaceType = .loopback
    let plain = NWParameters.tcp
    plain.requiredInterfaceType = .loopback
    let server: NWListener
    do { server = try NWListener(using: hosting ? inner : plain) }
    catch { remote.cancel(); ready(nil); return }

    var connected = false
    var handedOff = false
    var local: NWConnection?
    func fail() {
      guard !connected else { return }
      connected = true
      if !handedOff { ready(nil) }
      handedOff = true
      local?.cancel()
      remote.cancel()
      server.cancel()
    }
    server.stateUpdateHandler = { [weak server] state in
      guard let server else { return }
      switch state {
      case .ready:
        guard let port = server.port else { fail(); return }
        let peer = NWConnection(host: .ipv6(.loopback), port: port, using: hosting ? plain : inner)
        if hosting {
          local = peer
          peer.start(queue: queue)
        } else {
          handedOff = true
          ready(peer)
        }
      case .failed: fail()
      default: break
      }
    }
    server.newConnectionHandler = { [weak server] peer in
      guard let server, !connected, let bridge = hosting ? local : peer else { peer.cancel(); return }
      connected = true
      server.cancel()
      if hosting {
        handedOff = true
        ready(peer)
      } else {
        bridge.start(queue: queue)
      }
      pump(from: remote, to: bridge)
      pump(from: bridge, to: remote)
    }
    server.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 5) { fail() }
  }

  private static func pump(from input: NWConnection, to output: NWConnection) {
    input.receive(minimumIncompleteLength: 1, maximumLength: 128 * 1024) { data, _, eof, error in
      guard let data, !data.isEmpty else { input.cancel(); output.cancel(); return }
      output.send(content: data, completion: .contentProcessed { failure in
        if failure != nil || error != nil || eof {
          input.cancel()
          output.cancel()
        } else {
          pump(from: input, to: output)
        }
      })
    }
  }
}
