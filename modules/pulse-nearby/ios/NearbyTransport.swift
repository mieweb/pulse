import Foundation
import Network
import Security

// Shared by the Expo module and the macOS helper. The queue serializes all lifecycle
// transitions so replacing/stopping a channel also invalidates pending network callbacks.
final class NearbyTransport {
  typealias Event = [String: String]
  private let queue = DispatchQueue(label: "com.mieweb.pulse.nearby")
  private let emit: (Event) -> Void
  private let mediaRoot: URL?
  private let aware: NearbyAwareRouting?
  private var links: [String: NearbyLink] = [:]

  init(mediaRoot: URL?, aware: NearbyAwareRouting? = nil, emit: @escaping (Event) -> Void) {
    self.mediaRoot = mediaRoot
    self.aware = aware
    self.emit = emit
  }

  func start(channel: String, secret: String, listen: Bool, media: Bool = false,
             presence: Bool = false) {
    queue.sync {
      links.removeValue(forKey: channel)?.stop()
      guard isHex(channel, count: 32), isHex(secret, count: 64) else {
        emit(["channel": isHex(channel, count: 32) ? channel : "", "type": "error"])
        return
      }
      let link = NearbyLink(channel: channel, secret: secret, listen: listen,
                            media: media && mediaRoot != nil, presence: presence,
                            queue: queue, aware: aware, emit: emit)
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
  func media(channel: String, transfer: String, uri: String, offset: String, total: String,
             expires: String? = nil) {
    queue.sync {
      let file = NearbyMedia(root: mediaRoot, transfer: transfer, uri: uri,
                             offset: offset, total: total, expires: expires ?? "0")
      links[channel]?.beginMedia(file, sending: expires != nil)
    }
  }

  private func isHex(_ text: String, count: Int) -> Bool {
    text.utf8.count == count && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }
}

private let service = "_pulse-edit._tcp"
private let maxFrame = 2 * 1024 * 1024
// RFC 5487. Apple's typed cipher list omits the legacy PSK names.
private let pskSuite: UInt16 = 0x00a8 // TLS_PSK_WITH_AES_128_GCM_SHA256

private let mediaProtocol = "pulse-media/1"
// ALPN selects exactly one protocol. Keep the existing binary protocol as a
// fallback, and require both JS bundles to opt in to the extra room messages.
private let presenceProtocol = "pulse-media-presence/1"

private func selectedProtocol(_ metadata: sec_protocol_metadata_t) -> String? {
  if #available(iOS 18.5, macOS 15.5, *) {
    guard let value = sec_protocol_metadata_copy_negotiated_protocol(metadata) else { return nil }
    defer { free(UnsafeMutableRawPointer(mutating: value)) }
    return String(cString: value)
  } else {
    return sec_protocol_metadata_get_negotiated_protocol(metadata).map { String(cString: $0) }
  }
}

func nearbyParameters(channel: String, secret: String, media: Bool,
                      presence: Bool = false) -> NWParameters {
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
  if media {
    if presence { sec_protocol_options_add_tls_application_protocol(options, presenceProtocol) }
    sec_protocol_options_add_tls_application_protocol(options, mediaProtocol)
  }

  let tcp = NWProtocolTCP.Options()
  tcp.noDelay = true
  tcp.enableKeepalive = true
  tcp.keepaliveIdle = 15
  tcp.keepaliveInterval = 5
  tcp.keepaliveCount = 3
  let result = NWParameters(tls: tls, tcp: tcp)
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
  private let aware: NearbyAwareRouting?
  private var publisher: NearbyPublisher?
  private var routes: NearbyRoutes?
  private var connection: NWConnection?
  private var stopped = false
  private var open = false
  private var retrying = false
  private var delay = 0.5
  private var queuedControl = 0
  private var input = Data()
  private var bodyLength: Int?
  private var binary = false
  private var mediaBody = false
  private var incoming: NearbyMedia?
  private var outgoing: NearbyMedia?

  init(channel: String, secret: String, listen: Bool, media: Bool, presence: Bool,
       queue: DispatchQueue, aware: NearbyAwareRouting?, emit: @escaping (NearbyTransport.Event) -> Void) {
    self.aware = aware
    self.channel = channel
    self.listen = listen
    self.queue = queue
    self.emit = emit
    configuration = nearbyParameters(channel: channel, secret: secret, media: media, presence: presence)
  }

  private func event(_ type: String, _ data: String? = nil, presence: Bool = false) {
    guard !stopped else { return }
    var message = ["channel": channel, "type": type]
    #if PULSE_DESKTOP
    // Local metadata only. Prefer the interface that actually reached the personal
    // device when a Mac has both Ethernet and Wi-Fi connected.
    if type == "open", let path = connection?.currentPath,
       case let .hostPort(host, _) = path.localEndpoint {
      message["interface"] = host.interface?.name ??
        path.availableInterfaces.first(where: { path.usesInterfaceType($0.type) })?.name
    }
    #endif
    if type == "open" && binary { message["binary"] = "1" }
    if presence { message["presence"] = "1" }
    message["data"] = data
    emit(message)
  }

  func stop() {
    stopped = true
    cancelMedia()
    publisher?.stop()
    publisher = nil
    routes?.stop()
    routes = nil
    guard let peer = connection else { return }
    connection = nil
    guard open && queuedControl > 0 else {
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
    guard connection == nil else { return }
    if publisher?.waiting == true { publisher?.stop(); publisher = nil }
    routes?.stop()
    routes = nil
    begin()
  }

  func begin() {
    guard !stopped, !retrying, connection == nil else { return }
    if listen {
      guard publisher == nil else { return }
      let server = NearbyPublisher()
      publisher = server
      server.start(service: service, id: channel, name: nil, parameters: configuration,
                   queue: queue, aware: aware, ready: { [weak self] in self?.delay = 0.5 },
                   failed: { [weak self, weak server] in
        guard let self, let server, self.publisher === server else { return }
        server.stop()
        self.publisher = nil
        if self.connection == nil { self.retry() }
      }, accept: { [weak self, weak server] peer in
        guard let self, let server, self.publisher === server, self.connection == nil else {
          peer.cancel()
          return
        }
        self.attach(peer)
      })
    } else {
      guard routes == nil else { return }
      let search = NearbyRoutes(service: service, parameters: configuration, queue: queue, aware: aware)
      routes = search
      search.start { [weak self, weak search] in
        guard let self, let search, self.routes === search else { return }
        search.stop()
        self.routes = nil
        self.retry()
      }
      search.select(id: channel) { [weak self, weak search] peer in
        guard let self, let search, self.routes === search, self.connection == nil else {
          peer.cancel()
          return
        }
        self.attach(peer)
      }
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
        let negotiated = selectedProtocol(tls.securityProtocolMetadata)
        self.binary = negotiated == mediaProtocol || negotiated == presenceProtocol
        self.routes?.stop()
        self.routes = nil
        self.publisher?.setBusy(true)
        self.delay = 0.5
        self.event("open", presence: negotiated == presenceProtocol)
        self.receive(peer)
      case .waiting where self.routes?.waitsForPeerPath == true: break
      case .failed, .cancelled, .waiting: self.drop(peer)
      default: break
      }
    }
    peer.start(queue: queue)
    // A stalled unauthenticated handshake must not permanently occupy the channel.
    queue.asyncAfter(deadline: .now() + (routes?.connectTimeout ?? 10)) { [weak self, weak peer] in
      if let self, let peer, !self.open { self.drop(peer) }
    }
  }

  private func drop(_ peer: NWConnection) {
    guard connection === peer else { return }
    connection = nil
    peer.forceCancel()
    cancelMedia()
    input = Data()
    bodyLength = nil
    queuedControl = 0
    let wasOpen = open
    if wasOpen { event("close") }
    open = false
    if wasOpen { publisher?.setBusy(false) }
    if !wasOpen, let routes {
      routes.attemptFailed()
    } else if !listen {
      retry(reportError: !wasOpen)
    } else if publisher == nil { begin() }
  }

  func send(_ text: String) {
    guard let peer = connection, open, text.utf8.count <= maxFrame else { event("error"); return }
    let size = text.utf8.count
    guard queuedControl + size + 4 <= 8 * maxFrame else { drop(peer); return }
    var length = UInt32(size).bigEndian
    var frame = withUnsafeBytes(of: &length) { Data($0) }
    frame.append(contentsOf: text.utf8)
    queuedControl += size + 4
    peer.send(content: frame, completion: .contentProcessed { [weak self, weak peer] error in
      guard let self, let peer, self.connection === peer else { return }
      self.queuedControl -= size + 4
      if error != nil { self.drop(peer); return }
      if let file = self.outgoing { self.pump(file, on: peer) }
    })
  }

  private func cancelMedia() {
    incoming?.cancel()
    outgoing?.cancel()
    incoming = nil
    outgoing = nil
    binary = false
    mediaBody = false
  }

  func beginMedia(_ file: NearbyMedia?, sending: Bool) {
    guard let peer = connection, open else { event("error"); return }
    guard binary, let file, !file.expired, (sending ? outgoing : incoming) == nil else {
      drop(peer)
      return
    }
    if sending {
      outgoing = file
      pump(file, on: peer)
    } else {
      incoming = file
    }
  }

  private func report(_ type: String, _ file: NearbyMedia) {
    emit(["channel": channel, "type": type, "transfer": file.transfer, "offset": String(file.offset)])
  }

  // At most eight media frames (~1 MiB) precede a control message. Reading the
  // next chunk overlaps the network writes without tying up the lifecycle queue.
  private func pump(_ file: NearbyMedia, on peer: NWConnection) {
    guard !file.reading, file.pending < 8 else { return }
    if file.offset == file.total {
      if file.pending == 0 {
        outgoing = nil
        report("sent", file)
      }
      return
    }
    guard queuedControl == 0 else { return }
    guard !file.expired else { drop(peer); return }
    let start = file.offset, count = file.count
    file.reading = true
    file.io.async { [weak self, weak peer, queue] in
      let frame = try? file.readFrame(at: start, count: count)
      queue.async { [weak self, weak peer] in
        guard let self, let peer, self.connection === peer, self.outgoing === file else { return }
        guard let frame, !file.expired else { self.drop(peer); return }
        file.reading = false
        file.offset += Int64(count)
        file.pending += 1
        peer.send(content: frame, completion: .contentProcessed { [weak self, weak peer] error in
          guard let self, let peer, self.connection === peer, self.outgoing === file else { return }
          if error != nil { self.drop(peer); return }
          file.pending -= 1
          self.pump(file, on: peer)
        })
        self.pump(file, on: peer)
      }
    }
  }

  // Hold off further socket reads until the current bounded write completes.
  private func writeMedia(_ body: Data, to file: NearbyMedia, on peer: NWConnection, ended: Bool) {
    let start = file.offset
    file.io.async { [weak self, weak peer, queue] in
      let success = (try? file.writeBody(body, at: start)) != nil
      queue.async { [weak self, weak peer] in
        guard let self, let peer, self.connection === peer, self.incoming === file else { return }
        guard success else { self.drop(peer); return }
        file.offset += Int64(body.count - NearbyMedia.header)
        if file.offset == file.total {
          self.incoming = nil
          self.report("received", file)
        } else if .now() >= file.nextProgress {
          file.nextProgress = .now() + .milliseconds(250)
          self.report("progress", file)
        }
        if ended { self.drop(peer) } else { self.receive(peer) }
      }
    }
  }

  private func receive(_ peer: NWConnection) {
    let remaining = (bodyLength ?? 4) - input.count
    peer.receive(minimumIncompleteLength: 1, maximumLength: min(remaining, 64 * 1024)) {
      [weak self, weak peer] chunk, _, complete, error in
      guard let self, let peer, self.connection === peer else { return }
      if let chunk { self.input.append(chunk) }
      if self.bodyLength == nil && self.input.count == 4 {
        let prefix = self.input.reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
        self.mediaBody = prefix & NearbyMedia.flag != 0
        let size = Int(prefix & ~NearbyMedia.flag)
        if self.mediaBody {
          guard self.binary, let file = self.incoming, size == NearbyMedia.header + file.count
          else { self.drop(peer); return }
        } else if size > maxFrame { self.drop(peer); return }
        self.bodyLength = size
        self.input = Data()
      }
      if self.bodyLength == self.input.count {
        let body = self.input
        self.bodyLength = nil
        self.input = Data()
        if self.mediaBody {
          guard let file = self.incoming else { self.drop(peer); return }
          self.writeMedia(body, to: file, on: peer, ended: complete || error != nil)
          return
        }
        guard let text = String(data: body, encoding: .utf8) else { self.drop(peer); return }
        self.event("message", text)
      }
      if complete || error != nil { self.drop(peer) } else { self.receive(peer) }
    }
  }
}
