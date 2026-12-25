import CryptoKit
import Foundation
import Network

private let offerService = "_pulse-offer._tcp"

private func offerID() -> String {
  UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
}

private func validID(_ id: String) -> Bool {
  id.utf8.count == 32 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

private func validName(_ name: String) -> Bool {
  !name.isEmpty && name.utf16.count <= 60 &&
    name == name.trimmingCharacters(in: .whitespacesAndNewlines) &&
    !name.unicodeScalars.contains { $0.properties.generalCategory == .control || $0.properties.isBidiControl }
}

// Only exchange private Pulse invitation URLs. JS still checks the expiry and
// redeems the one-time grant through the existing authenticated editing channel.
private func validInvitation(_ value: String) -> Bool {
  value.utf8.count < 160 && value.range(
    of: #"\A(?:pulsecam|pulsenearby)://nearby#1\.[0-9a-f]{32}\.[0-9a-f]{64}\.[0-9]{13}\z"#,
    options: .regularExpression
  ) != nil
}

private func offerParameters() -> NWParameters {
  let options = NWParameters.tcp
  options.prohibitedInterfaceTypes = [.cellular]
  options.includePeerToPeer = true
  return options
}

// Discovery has its own lifecycle. Withdrawing an offer must never close an
// active edit channel or revoke an already accepted collaborator.
final class NearbyOffers {
  typealias Event = [String: Any]
  private let queue = DispatchQueue(label: "com.mieweb.pulse.nearby.offers")
  private let emit: (Event) -> Void
  private var active: OfferSession?

  init(emit: @escaping (Event) -> Void) { self.emit = emit }

  func offerNearby(session: String, name: String) {
    queue.sync { begin(session).advertise(name) }
  }

  func browseNearby(session: String) {
    queue.sync { begin(session).browse() }
  }

  func requestNearby(session: String, offer: String, name: String) {
    queue.sync { current(session)?.join(offer, name: name) }
  }

  func approveNearby(session: String, request: String, invitation: String) {
    queue.sync { current(session)?.answer(request, invitation: invitation) }
  }

  func declineNearby(session: String, request: String) {
    queue.sync { current(session)?.answer(request, invitation: nil) }
  }

  func stopNearby(session: String) {
    queue.sync { current(session)?.finish("ended") }
  }

  func end() { queue.sync { active?.finish("ended") } }

  private func current(_ id: String) -> OfferSession? { active?.id == id ? active : nil }

  private func begin(_ id: String) -> OfferSession {
    active?.finish("ended")
    let session = OfferSession(id, queue: queue, emit: emit)
    active = session
    queue.asyncAfter(deadline: .now() + 120) { [weak session] in session?.finish("ended") }
    return session
  }
}

private final class OfferSession {
  let id: String
  private let queue: DispatchQueue
  private let emit: (NearbyOffers.Event) -> Void
  private var finished = false
  private var listener: NWListener?
  private var browser: NWBrowser?
  private var visible: [String: (name: String, result: NWBrowser.Result)] = [:]
  private var peer: NWConnection?
  private var pending: (request: String, keys: OfferKeys)?
  private var outcome: String?

  init(_ id: String, queue: DispatchQueue, emit: @escaping (NearbyOffers.Event) -> Void) {
    self.id = id
    self.queue = queue
    self.emit = emit
  }

  private func event(_ type: String, _ fields: NearbyOffers.Event = [:]) {
    var event = fields
    event["session"] = id
    event["type"] = type
    emit(event)
  }

  func finish(_ type: String, _ fields: NearbyOffers.Event = [:]) {
    guard !finished else { return }
    finished = true
    listener?.cancel()
    listener = nil
    browser?.cancel()
    browser = nil
    visible.removeAll()
    peer?.cancel()
    peer = nil
    pending = nil
    event(type, fields)
  }

  func advertise(_ name: String) {
    guard validID(id), validName(name) else { finish("error"); return }
    let offer = offerID()
    let options = offerParameters()
    #if targetEnvironment(simulator)
    options.requiredInterfaceType = .loopback
    #else
    options.acceptLocalOnly = true
    #endif
    do {
      let server = try NWListener(using: options)
      listener = server
      var ad = NWListener.Service(
        name: offer, type: offerService, domain: "local.",
        txtRecord: NWTXTRecord(["v": "1", "name": name])
      )
      ad.noAutoRename = true
      server.service = ad
      server.stateUpdateHandler = { [weak self] state in
        guard let self, self.listener != nil else { return }
        switch state {
        case .failed, .cancelled, .waiting: self.finish("error")
        default: break
        }
      }
      server.newConnectionHandler = { [weak self] connection in
        guard let self, self.listener != nil, self.peer == nil else { connection.cancel(); return }
        self.attach(connection)
        self.accept(offer, owner: name)
      }
      server.start(queue: queue)
    } catch { finish("error") }
  }

  func browse() {
    guard validID(id) else { finish("error"); return }
    let search = NWBrowser(
      for: .bonjourWithTXTRecord(type: offerService, domain: "local."), using: offerParameters()
    )
    browser = search
    search.stateUpdateHandler = { [weak self] state in
      guard let self, self.browser != nil else { return }
      switch state {
      case .failed, .cancelled, .waiting: self.finish("error")
      default: break
      }
    }
    search.browseResultsChangedHandler = { [weak self] results, _ in
      guard let self, self.browser != nil else { return }
      self.visible.removeAll()
      for result in results {
        guard case let .service(offer, _, _, _) = result.endpoint, validID(offer),
              case let .bonjour(record) = result.metadata, record["v"] == "1",
              let name = record["name"], validName(name) else { continue }
        self.visible[offer] = (name, result)
        if self.visible.count >= 64 { break }
      }
      let offers = self.visible.map { ["id": $0.key, "name": $0.value.name] }
      self.event("offers", ["offers": offers])
    }
    search.start(queue: queue)
  }

  func join(_ offer: String, name: String) {
    guard let browser else { return }
    guard validName(name), let (owner, result) = visible[offer] else { finish("error"); return }
    self.browser = nil
    browser.cancel()
    visible.removeAll()
    let options = offerParameters()
    var target = result.endpoint
    if let local = result.interfaces.first(where: { $0.type == .loopback }),
       case let .service(id, type, domain, _) = target {
      options.includePeerToPeer = false
      options.requiredInterface = local
      target = .service(name: id, type: type, domain: domain, interface: local)
    }
    attach(NWConnection(to: target, using: options))

    // Commit before the owner discloses its ephemeral key. Neither endpoint
    // can choose its key after seeing the other's to target a displayed code.
    let guest = Curve25519.KeyAgreement.PrivateKey()
    let key = guest.publicKey.rawRepresentation
    send(Data(SHA256.hash(data: key)))
    receive(32) { session, ownerKey in
      let keys = try OfferKeys(guest, remote: ownerKey, guestKey: key, offer: offer, owner: owner)
      session.send(key + (try keys.seal(name, as: "name")))
      session.handshakeComplete = true
      session.event("verify", ["code": keys.code])
      session.receive(OfferKeys.frameSize) { session, data in
        let reply = try keys.open(data, as: "answer")
        guard reply.isEmpty || validInvitation(reply) else { session.finish("error"); return }
        session.send(try keys.seal("received", as: "receipt")) { session in
          if reply.isEmpty { session.finish("declined") }
          else { session.finish("invitation", ["invitation": reply]) }
        }
      }
    }
  }

  private func accept(_ offer: String, owner: String) {
    receive(32) { session, commitment in
      let host = Curve25519.KeyAgreement.PrivateKey()
      session.send(host.publicKey.rawRepresentation)
      session.receive(32 + OfferKeys.frameSize) { session, data in
        let guest = data.prefix(32)
        guard Data(SHA256.hash(data: guest)) == commitment else { session.disconnect(); return }
        let keys = try OfferKeys(host, remote: guest, guestKey: guest, offer: offer, owner: owner)
        let name = try keys.open(data.dropFirst(32), as: "name")
        guard validName(name) else { session.disconnect(); return }
        session.listener?.cancel()
        session.listener = nil
        let request = offerID()
        session.handshakeComplete = true
        session.pending = (request, keys)
        session.event("request", ["request": request, "name": name, "code": keys.code])
        // Also observe EOF if the guest cancels while approval is on screen.
        session.receive(OfferKeys.frameSize) { session, data in
          guard let outcome = session.outcome, try keys.open(data, as: "receipt") == "received"
          else { session.finish("error"); return }
          session.finish(outcome)
        }
      }
    }
  }

  func answer(_ request: String, invitation: String?) {
    guard let pending, pending.request == request, let peer else { return }
    self.pending = nil
    if let invitation, !validInvitation(invitation) { finish("error"); return }
    outcome = invitation == nil ? "ended" : "sent"
    do { send(try pending.keys.seal(invitation ?? "", as: "answer")) }
    catch { finish("error") }
    queue.asyncAfter(deadline: .now() + 8) { [weak self, weak peer] in
      guard let self, let peer, self.peer === peer else { return }
      self.finish("error")
    }
  }

  private func attach(_ connection: NWConnection) {
    peer = connection
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      guard let self, let connection, self.peer === connection else { return }
      switch state {
      case .failed, .cancelled: self.disconnect()
      default: break
      }
    }
    connection.start(queue: queue)
    queue.asyncAfter(deadline: .now() + 12) { [weak self, weak connection] in
      guard let self, let connection, self.peer === connection, !self.handshakeComplete else { return }
      self.disconnect()
    }
  }

  private var handshakeComplete = false

  private func disconnect() {
    // An incomplete or malformed handshake must not consume the owner's offer.
    if listener != nil {
      peer?.cancel()
      peer = nil
    } else { finish("ended") }
  }

  private func send(_ data: Data, then: ((OfferSession) -> Void)? = nil) {
    guard let peer else { return }
    peer.send(content: data, completion: .contentProcessed { [weak self, weak peer] error in
      guard let self, let peer, self.peer === peer else { return }
      if error != nil { self.disconnect() }
      else { then?(self) }
    })
  }

  private func receive(_ count: Int, then: @escaping (OfferSession, Data) throws -> Void) {
    guard let peer else { return }
    peer.receive(minimumIncompleteLength: count, maximumLength: count) { [weak self, weak peer] data, _, _, error in
      guard let self, let peer, self.peer === peer else { return }
      guard error == nil, let data, data.count == count else { self.disconnect(); return }
      do { try then(self, data) }
      catch { self.disconnect() }
    }
  }
}

private struct OfferKeys {
  private let key: SymmetricKey
  let code: String

  init(_ local: Curve25519.KeyAgreement.PrivateKey, remote: Data, guestKey: Data,
       offer: String, owner: String) throws {
    let shared = try local.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: remote))
    let ownerKey = guestKey == remote ? local.publicKey.rawRepresentation : remote
    let context = Data("pulse-offer/v1/".utf8) + Data(offer.utf8) + ownerKey + guestKey + Data(owner.utf8)
    func derive(_ purpose: String) -> SymmetricKey {
      shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: context,
                                     sharedInfo: Data(purpose.utf8), outputByteCount: 32)
    }
    key = derive("encryption")
    let number = derive("comparison").withUnsafeBytes { buffer in
      buffer.prefix(4).reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    }
    code = String(format: "%06u", number % 1_000_000)
  }

  // Fixed-size records hide name length and keep reads bounded. Each carries
  // one UTF-8 length byte, 180 padded bytes, a 12-byte nonce and a 16-byte tag.
  static let frameSize = 1 + 180 + 12 + 16
  private enum Failure: Error { case invalidFrame }

  func seal(_ text: String, as purpose: String) throws -> Data {
    let bytes = Data(text.utf8)
    guard bytes.count <= 180 else { throw Failure.invalidFrame }
    let padded = Data([UInt8(bytes.count)]) + bytes + Data(count: 180 - bytes.count)
    let box = try AES.GCM.seal(padded, using: key, authenticating: Data(purpose.utf8))
    guard let data = box.combined else { throw Failure.invalidFrame }
    return data
  }

  func open(_ data: Data, as purpose: String) throws -> String {
    let box = try AES.GCM.SealedBox(combined: data)
    let padded = try AES.GCM.open(box, using: key, authenticating: Data(purpose.utf8))
    guard let length = padded.first, length <= 180,
          let text = String(data: padded.dropFirst().prefix(Int(length)), encoding: .utf8)
    else { throw Failure.invalidFrame }
    return text
  }
}
