import CryptoKit
import Foundation
import Network

private let offerService = "_pulse-offer._tcp"

private func offerID() -> String {
  UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
}

private func validHex(_ text: String, count: Int) -> Bool {
  text.utf8.count == count && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

private func validID(_ id: String) -> Bool { validHex(id, count: 32) }

// A trusted device introduces two public keys. Only the endpoints derive their
// direct connection credentials. Match DeviceAgreement in Android OfferWire.kt.
enum DeviceAgreement {
  private enum Failure: Error { case invalidKey }

  private static func bytes(_ text: String) throws -> Data {
    guard validHex(text, count: 64) else { throw Failure.invalidKey }
    return Data(stride(from: 0, to: 64, by: 2).map { UInt8(text.dropFirst($0).prefix(2), radix: 16)! })
  }

  private static func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }

  private static func localKey(_ text: String) throws -> Curve25519.KeyAgreement.PrivateKey {
    let seed = try bytes(text)
    guard seed.contains(where: { $0 != 0 }) else { throw Failure.invalidKey }
    return try .init(rawRepresentation: seed)
  }

  static func publicKey(_ privateKey: String) throws -> String {
    hex(try localKey(privateKey).publicKey.rawRepresentation)
  }

  static func pair(_ privateKey: String, _ localID: String, _ remotePublic: String,
                   _ remoteID: String) throws -> [String: String] {
    guard validID(localID), validID(remoteID), localID != remoteID else { throw Failure.invalidKey }
    let local = try localKey(privateKey)
    let localPublic = hex(local.publicKey.rawRepresentation)
    let remote = try bytes(remotePublic)
    // Accept only the canonical little-endian encoding, below 2^255 - 19.
    let modulus: [UInt8] = [0xed] + Array(repeating: 0xff, count: 30) + [0x7f]
    guard localPublic != remotePublic, remote.reversed().lexicographicallyPrecedes(modulus.reversed())
    else { throw Failure.invalidKey }
    let shared = try local.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: remote))
    guard shared.withUnsafeBytes({ $0.contains(where: { $0 != 0 }) }) else { throw Failure.invalidKey }
    let endpoints = [localID + localPublic, remoteID + remotePublic].sorted().joined()
    func derive(_ purpose: String, _ size: Int) -> String {
      let key = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(endpoints.utf8),
        sharedInfo: Data(("pulse-introduction/v1/" + purpose).utf8), outputByteCount: size)
      return key.withUnsafeBytes { hex(Data($0)) }
    }
    return ["channel": derive("channel", 16), "secret": derive("psk", 32)]
  }
}

private func validName(_ name: String) -> Bool {
  !name.isEmpty && name.utf16.count <= 60 &&
    name == name.trimmingCharacters(in: .whitespacesAndNewlines) &&
    !name.unicodeScalars.contains { $0.properties.generalCategory == .control || $0.properties.isBidiControl }
}

// The TXT version filters the picker. Bind the selected purpose to the handshake
// as well, since an advertised name or version isn't proof of identity.
private enum OfferPurpose: String {
  case project = "1"
  case device = "2"

  var context: String { self == .device ? "pulse-device/v1/" : "pulse-offer/v1/" }

  func accepts(_ value: String) -> Bool {
    let prefix = self == .device ? #"\Apulsecam://device"# : #"\A(?:pulsecam|pulsenearby)://nearby"#
    return value.utf8.count < 160 && value.range(
      of: prefix + #"#1\.[0-9a-f]{32}\.[0-9a-f]{64}\.[0-9]{13}\z"#,
      options: .regularExpression
    ) != nil
  }
}

private func offerParameters() -> NWParameters {
  let options = NWParameters.tcp
  options.prohibitedInterfaceTypes = [.cellular]
  return options
}

// Discovery has its own lifecycle. Withdrawing an offer must never close an
// active edit channel or revoke an already accepted collaborator.
final class NearbyOffers {
  typealias Event = [String: Any]
  private let queue = DispatchQueue(label: "com.mieweb.pulse.nearby.offers")
  private let emit: (Event) -> Void
  private let aware: NearbyAwareRouting?
  private var active: OfferSession?

  init(aware: NearbyAwareRouting? = nil, emit: @escaping (Event) -> Void) {
    self.aware = aware
    self.emit = emit
  }

  func offerNearby(session: String, name: String) {
    queue.sync { begin(session, .project).advertise(name) }
  }

  func browseNearby(session: String) {
    queue.sync { begin(session, .project).browse() }
  }

  func offerDevice(session: String, name: String) {
    queue.sync { begin(session, .device).advertise(name) }
  }

  func browseDevices(session: String) {
    queue.sync { begin(session, .device).browse() }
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

  private func begin(_ id: String, _ purpose: OfferPurpose) -> OfferSession {
    active?.finish("ended")
    // The current Aware directory only carries unversioned project offers.
    let session = OfferSession(id, purpose: purpose, queue: queue,
                               aware: purpose == .project ? aware : nil, emit: emit)
    active = session
    queue.asyncAfter(deadline: .now() + 120) { [weak session] in session?.finish("ended") }
    return session
  }
}

private final class OfferSession {
  let id: String
  private let purpose: OfferPurpose
  private let queue: DispatchQueue
  private let emit: (NearbyOffers.Event) -> Void
  private var finished = false
  private let aware: NearbyAwareRouting?
  private var publisher: NearbyPublisher?
  private var routes: NearbyRoutes?
  private var visible: [String: String] = [:]
  private var peer: NWConnection?
  private var pending: (request: String, keys: OfferKeys)?
  private var outcome: String?

  init(_ id: String, purpose: OfferPurpose, queue: DispatchQueue, aware: NearbyAwareRouting?,
       emit: @escaping (NearbyOffers.Event) -> Void) {
    self.id = id
    self.purpose = purpose
    self.aware = aware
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
    publisher?.stop()
    publisher = nil
    routes?.stop()
    routes = nil
    visible.removeAll()
    peer?.cancel()
    peer = nil
    pending = nil
    event(type, fields)
  }

  func advertise(_ name: String) {
    guard validID(id), validName(name) else { finish("error"); return }
    let offer = offerID()
    let server = NearbyPublisher()
    publisher = server
    server.start(service: offerService, id: offer, name: name, offerVersion: purpose.rawValue,
                 parameters: offerParameters(),
                 queue: queue, aware: aware, ready: {}, failed: { [weak self] in self?.finish("error") },
                 accept: { [weak self, weak server] connection in
      guard let self, let server, self.publisher === server, self.peer == nil else {
        connection.cancel()
        return
      }
      self.attach(connection)
      self.accept(offer, owner: name)
    })
  }

  func browse() {
    guard validID(id) else { finish("error"); return }
    let search = NearbyRoutes(service: offerService, offerVersion: purpose.rawValue,
                              parameters: offerParameters(), queue: queue, aware: aware)
    routes = search
    search.start(update: { [weak self] matches in
      guard let self, !self.finished else { return }
      self.visible.removeAll()
      for (offer, name) in matches where validID(offer) && validName(name) {
        self.visible[offer] = name
        if self.visible.count >= 64 { break }
      }
      let offers = self.visible.map { ["id": $0.key, "name": $0.value] }
      self.event("offers", ["offers": offers])
    }, failed: { [weak self] in self?.finish("error") })
  }

  func join(_ offer: String, name: String) {
    guard let routes, peer == nil else { return }
    guard validName(name), let owner = visible[offer] else { finish("error"); return }
    visible.removeAll()
    routes.select(id: offer, label: owner) { [weak self, weak routes] connection in
      guard let self, let routes, self.routes === routes, self.peer == nil else {
        connection.cancel()
        return
      }
      self.attach(connection) { session in session.request(offer, owner: owner, name: name) }
    }
  }

  private func request(_ offer: String, owner: String, name: String) {
    // Commit before the owner discloses its ephemeral key. Neither endpoint
    // can choose its key after seeing the other's to target a displayed code.
    let guest = Curve25519.KeyAgreement.PrivateKey()
    let key = guest.publicKey.rawRepresentation
    send(Data(SHA256.hash(data: key)))
    receive(32) { session, ownerKey in
      let keys = try OfferKeys(guest, remote: ownerKey, guestKey: key, offer: offer,
                               owner: owner, purpose: session.purpose)
      session.send(key + (try keys.seal(name, as: "name")))
      session.handshakeComplete = true
      session.event("verify", ["code": keys.code])
      session.receive(OfferKeys.frameSize) { session, data in
        let reply = try keys.open(data, as: "answer")
        guard reply.isEmpty || session.purpose.accepts(reply) else { session.finish("error"); return }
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
        let keys = try OfferKeys(host, remote: guest, guestKey: guest, offer: offer,
                                 owner: owner, purpose: session.purpose)
        let name = try keys.open(data.dropFirst(32), as: "name")
        guard validName(name) else { session.disconnect(); return }
        session.publisher?.stop()
        session.publisher = nil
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
    if let invitation, !purpose.accepts(invitation) { finish("error"); return }
    outcome = invitation == nil ? "ended" : "sent"
    do { send(try pending.keys.seal(invitation ?? "", as: "answer")) }
    catch { finish("error") }
    queue.asyncAfter(deadline: .now() + 8) { [weak self, weak peer] in
      guard let self, let peer, self.peer === peer else { return }
      self.finish("error")
    }
  }

  private func attach(_ connection: NWConnection, ready: ((OfferSession) -> Void)? = nil) {
    peer = connection
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      guard let self, let connection, self.peer === connection else { return }
      switch state {
      case .ready:
        if let ready, let routes = self.routes {
          routes.stop()
          self.routes = nil
          ready(self)
        }
      case .waiting where self.routes?.waitsForPeerPath == true: break
      case .failed, .cancelled, .waiting: self.disconnect()
      default: break
      }
    }
    connection.start(queue: queue)
    if let routes {
      queue.asyncAfter(deadline: .now() + routes.connectTimeout) { [weak self, weak connection] in
        guard let self, let connection, self.peer === connection, self.routes != nil else { return }
        self.disconnect()
      }
    }
    queue.asyncAfter(deadline: .now() + 12) { [weak self, weak connection] in
      guard let self, let connection, self.peer === connection, !self.handshakeComplete else { return }
      self.disconnect()
    }
  }

  private var handshakeComplete = false

  private func disconnect() {
    // An incomplete or malformed handshake must not consume the owner's offer.
    if let routes {
      peer?.cancel()
      peer = nil
      routes.attemptFailed()
    } else if publisher != nil {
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
       offer: String, owner: String, purpose: OfferPurpose) throws {
    let shared = try local.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: remote))
    let ownerKey = guestKey == remote ? local.publicKey.rawRepresentation : remote
    let context = Data((purpose.context + offer).utf8) + ownerKey + guestKey + Data(owner.utf8)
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
