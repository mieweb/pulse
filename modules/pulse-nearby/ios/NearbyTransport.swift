import Foundation
import Network
import Security

// Shared by the Expo module and the macOS helper. The queue serializes all lifecycle
// transitions so replacing/stopping a channel also invalidates pending network callbacks.
final class NearbyTransport {
  typealias Event = [String: String]
  private let queue = DispatchQueue(label: "com.mieweb.pulse.nearby")
  private let emit: (Event) -> Void
  private var links: [String: NearbyLink] = [:]

  init(emit: @escaping (Event) -> Void) { self.emit = emit }

  func start(channel: String, secret: String, listen: Bool) {
    queue.sync {
      links.removeValue(forKey: channel)?.stop()
      guard isHex(channel, count: 32), isHex(secret, count: 64) else {
        emit(["channel": isHex(channel, count: 32) ? channel : "", "type": "error"])
        return
      }
      let link = NearbyLink(channel: channel, secret: secret, listen: listen, queue: queue, emit: emit)
      links[channel] = link
      link.begin()
    }
  }

  func stop(channel: String) { queue.sync { links.removeValue(forKey: channel)?.stop() } }
  func resume() { queue.sync { links.values.forEach { $0.resume() } } }
  func stopAll() {
    queue.sync {
      links.values.forEach { $0.stop() }
      links.removeAll()
    }
  }
  func send(channel: String, data: String) { queue.sync { links[channel]?.send(data) } }

  private func isHex(_ text: String, count: Int) -> Bool {
    text.utf8.count == count && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }
}

private let service = "_pulse-edit._tcp"
private let maxFrame = 2 * 1024 * 1024
// RFC 5487. Apple's typed cipher list omits the legacy PSK names.
private let pskSuite: UInt16 = 0x00a8 // TLS_PSK_WITH_AES_128_GCM_SHA256

private func parameters(channel: String, secret: String) -> NWParameters {
  let tls = NWProtocolTLS.Options()
  let options = tls.securityProtocolOptions
  let bytes = stride(from: 0, to: 64, by: 2).map { offset in
    UInt8(secret.dropFirst(offset).prefix(2), radix: 16)!
  }
  let key = bytes.withUnsafeBytes { DispatchData(bytes: $0) }
  let identity = Array(channel.utf8).withUnsafeBytes { DispatchData(bytes: $0) }
  sec_protocol_options_add_pre_shared_key(options, key as __DispatchData, identity as __DispatchData)
  sec_protocol_options_set_min_tls_protocol_version(options, .TLSv12)
  sec_protocol_options_set_max_tls_protocol_version(options, .TLSv12)
  sec_protocol_options_append_tls_ciphersuite(options, tls_ciphersuite_t(rawValue: pskSuite)!)
  sec_protocol_options_set_tls_tickets_enabled(options, false)
  sec_protocol_options_set_tls_resumption_enabled(options, false)

  let tcp = NWProtocolTCP.Options()
  tcp.noDelay = true
  tcp.enableKeepalive = true
  tcp.keepaliveIdle = 15
  tcp.keepaliveInterval = 5
  tcp.keepaliveCount = 3
  let result = NWParameters(tls: tls, tcp: tcp)
  result.includePeerToPeer = true
  result.acceptLocalOnly = true
  result.prohibitedInterfaceTypes = [.cellular]
  return result
}

private final class NearbyLink {
  private let channel: String
  private let listen: Bool
  private let queue: DispatchQueue
  private let emit: (NearbyTransport.Event) -> Void
  private let configuration: NWParameters
  private var listener: NWListener?
  private var browser: NWBrowser?
  private var connection: NWConnection?
  private var stopped = false
  private var open = false
  private var retrying = false
  private var tryAllInterfaces = false
  private var delay = 0.5
  private var queued = 0
  private var input = Data()
  private var bodyLength: Int?

  init(channel: String, secret: String, listen: Bool, queue: DispatchQueue,
       emit: @escaping (NearbyTransport.Event) -> Void) {
    self.channel = channel
    self.listen = listen
    self.queue = queue
    self.emit = emit
    configuration = parameters(channel: channel, secret: secret)
  }

  private func event(_ type: String, _ data: String? = nil) {
    guard !stopped else { return }
    var message = ["channel": channel, "type": type]
    message["data"] = data
    emit(message)
  }

  func stop() {
    stopped = true
    listener?.cancel()
    listener = nil
    browser?.cancel()
    browser = nil
    guard let peer = connection else { return }
    connection = nil
    guard open && queued > 0 else {
      peer.cancel()
      return
    }
    // Join receipts and leave notices are immediately followed by stop. Detach
    // callbacks now, but finish the queued frames before cancelling the socket.
    peer.send(content: nil, contentContext: .finalMessage, isComplete: true,
              completion: .contentProcessed { _ in peer.cancel() })
    queue.asyncAfter(deadline: .now() + 2) { [weak peer] in peer?.forceCancel() }
  }

  func resume() {
    if case .waiting = listener?.state { listener?.cancel(); listener = nil }
    if case .waiting = browser?.state { browser?.cancel(); browser = nil }
    begin()
  }

  func begin() {
    guard !stopped && !retrying else { return }
    if listen {
      guard listener == nil else { return }
      do {
        #if targetEnvironment(simulator)
        // The simulator resets inbound TLS when the local-link socket filter cannot
        // attach to its virtual process. Restrict its listener to this Mac instead.
        let loopback = configuration.copy()
        loopback.requiredInterfaceType = .loopback
        loopback.acceptLocalOnly = false
        let server = try NWListener(using: loopback)
        #else
        let server = try NWListener(using: configuration)
        #endif
        listener = server
        var ad = NWListener.Service(name: channel, type: service, domain: "local.")
        ad.noAutoRename = true
        server.service = ad
        server.newConnectionHandler = { [weak self, weak server] peer in
          guard let self, let server, self.listener === server, self.connection == nil else {
            peer.cancel()
            return
          }
          self.attach(peer)
        }
        server.stateUpdateHandler = { [weak self, weak server] state in
          guard let self, let server, self.listener === server else { return }
          switch state {
          case .ready: self.delay = 0.5
          case .failed, .cancelled:
            self.listener = nil
            server.cancel()
            self.retry()
          case .waiting: self.event("error")
          default: break
          }
        }
        server.start(queue: queue)
      } catch { retry() }
    } else {
      guard browser == nil else { connectIfVisible(); return }
      let discovery = NWParameters.tcp
      discovery.includePeerToPeer = true
      discovery.prohibitedInterfaceTypes = [.cellular]
      let search = NWBrowser(for: .bonjour(type: service, domain: "local."), using: discovery)
      browser = search
      search.browseResultsChangedHandler = { [weak self, weak search] _, _ in
        guard let self, let search, self.browser === search else { return }
        self.connectIfVisible()
      }
      search.stateUpdateHandler = { [weak self, weak search] state in
        guard let self, let search, self.browser === search else { return }
        switch state {
        case .failed, .cancelled:
          self.browser = nil
          search.cancel()
          self.retry()
        case .waiting: self.event("error")
        default: break
        }
      }
      search.start(queue: queue)
    }
  }

  private func connectIfVisible() {
    guard !stopped, !retrying, connection == nil, let browser else { return }
    for result in browser.browseResults {
      guard case let .service(name, type, domain, _) = result.endpoint, name == channel else { continue }
      // Bonjour can report one local service on loopback, LAN and peer-to-peer
      // interfaces at once. An unscoped connection can repeatedly pick an unusable
      // virtual interface. Prefer the advertised loopback or LAN, then allow all
      // nearby paths on retry so devices without a common Wi-Fi network can join.
      let options = configuration.copy()
      var target = result.endpoint
      if !tryAllInterfaces {
        options.includePeerToPeer = false
        if let local = result.interfaces.first(where: { $0.type == .loopback }) {
          options.requiredInterface = local
          target = .service(name: name, type: type, domain: domain, interface: local)
        }
      }
      tryAllInterfaces.toggle()
      attach(NWConnection(to: target, using: options))
      return
    }
  }

  private func retry(reportError: Bool = true) {
    guard !stopped, !retrying else { return }
    retrying = true
    if reportError { event("error") }
    queue.asyncAfter(deadline: .now() + delay) { [weak self] in
      guard let self else { return }
      self.retrying = false
      self.begin()
    }
    delay = min(8, delay * 2)
  }

  private func attach(_ peer: NWConnection) {
    connection = peer
    peer.stateUpdateHandler = { [weak self, weak peer] state in
      guard let self, let peer, self.connection === peer else { return }
      switch state {
      case .ready:
        // Never expose a link that selected a certificate suite or omitted TLS.
        guard let tls = peer.metadata(definition: NWProtocolTLS.definition) as? NWProtocolTLS.Metadata,
              sec_protocol_metadata_get_negotiated_tls_ciphersuite(tls.securityProtocolMetadata).rawValue == pskSuite else {
          self.drop(peer)
          return
        }
        self.open = true
        self.tryAllInterfaces = false
        self.delay = 0.5
        self.event("open")
        self.receive(peer)
      case .failed, .cancelled, .waiting: self.drop(peer)
      default: break
      }
    }
    peer.start(queue: queue)
    // A stalled unauthenticated handshake must not permanently occupy the channel.
    queue.asyncAfter(deadline: .now() + 10) { [weak self, weak peer] in
      if let self, let peer, !self.open { self.drop(peer) }
    }
  }

  private func drop(_ peer: NWConnection) {
    guard connection === peer else { return }
    connection = nil
    peer.forceCancel()
    input = Data()
    bodyLength = nil
    queued = 0
    let wasOpen = open
    if wasOpen { event("close") }
    open = false
    if !listen { retry(reportError: !wasOpen) }
  }

  func send(_ text: String) {
    guard let peer = connection, open, text.utf8.count <= maxFrame else { event("error"); return }
    let size = text.utf8.count
    guard queued + size + 4 <= 8 * maxFrame else { drop(peer); return }
    var length = UInt32(size).bigEndian
    var frame = withUnsafeBytes(of: &length) { Data($0) }
    frame.append(contentsOf: text.utf8)
    queued += size + 4
    peer.send(content: frame, completion: .contentProcessed { [weak self, weak peer] error in
      guard let self, let peer, self.connection === peer else { return }
      self.queued -= size + 4
      if error != nil { self.drop(peer) }
    })
  }

  private func receive(_ peer: NWConnection) {
    let remaining = (bodyLength ?? 4) - input.count
    peer.receive(minimumIncompleteLength: 1, maximumLength: min(remaining, 64 * 1024)) {
      [weak self, weak peer] chunk, _, complete, error in
      guard let self, let peer, self.connection === peer else { return }
      if let chunk { self.input.append(chunk) }
      if self.bodyLength == nil && self.input.count == 4 {
        let size = self.input.reduce(0) { ($0 << 8) | Int($1) }
        guard size <= maxFrame else { self.drop(peer); return }
        self.bodyLength = size
        self.input = Data()
      }
      if self.bodyLength == self.input.count {
        guard let text = String(data: self.input, encoding: .utf8) else { self.drop(peer); return }
        self.event("message", text)
        self.bodyLength = nil
        self.input = Data()
      }
      if complete || error != nil { self.drop(peer) } else { self.receive(peer) }
    }
  }
}
