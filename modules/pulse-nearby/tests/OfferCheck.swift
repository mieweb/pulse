// On macOS, from modules/pulse-nearby:
// swiftc ios/NearbyRoutes.swift ios/NearbyOffers.swift tests/OfferCheck.swift -o /tmp/pulse-offer-check && /tmp/pulse-offer-check
import Foundation

private func randomID() -> String {
  UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
}

private final class Device {
  let id = randomID()
  private let condition = NSCondition()
  private var events: [NearbyOffers.Event] = []
  lazy var nearby = NearbyOffers { [weak self] event in
    guard let self else { return }
    precondition(event["session"] as? String == self.id)
    self.condition.lock()
    self.events.append(event)
    self.condition.signal()
    self.condition.unlock()
  }

  private func next(until deadline: Date) -> NearbyOffers.Event? {
    condition.lock()
    defer { condition.unlock() }
    while events.isEmpty {
      if !condition.wait(until: deadline) { return nil }
    }
    return events.removeFirst()
  }

  @discardableResult
  func expect(_ type: String) -> NearbyOffers.Event {
    let deadline = Date(timeIntervalSinceNow: 20)
    while let event = next(until: deadline) {
      let received = event["type"] as! String
      if received == type { return event }
      if received != "offers" { fatalError("Expected \(type), got \(received)") }
    }
    fatalError("Timeout waiting for \(type)")
  }

  func expectQuiet() {
    let deadline = Date(timeIntervalSinceNow: 0.3)
    while let event = next(until: deadline) {
      precondition(event["type"] as? String == "offers", "Unexpected event before owner approval")
    }
  }

  func advertise(_ name: String, devices: Bool) {
    if devices { nearby.offerDevice(session: id, name: name) }
    else { nearby.offerNearby(session: id, name: name) }
  }

  func find(_ name: String, devices: Bool = false, excluding other: String? = nil) -> String {
    if devices { nearby.browseDevices(session: id) }
    else { nearby.browseNearby(session: id) }
    let deadline = Date(timeIntervalSinceNow: 20)
    while let event = next(until: deadline) {
      precondition(event["type"] as? String == "offers", "Discovery failed")
      let offers = event["offers"] as! [[String: String]]
      if let other { precondition(!offers.contains { $0["name"] == other }, "Wrong offer type") }
      guard let offer = offers.first(where: { $0["name"] == name }) else { continue }
      precondition(Set(offer.keys) == ["id", "name"])
      return offer["id"]!
    }
    fatalError("Did not discover the local offer")
  }
}

@main
private enum OfferCheck {
  static func main() {
    let invalid = Device()
    invalid.nearby.offerNearby(session: invalid.id, name: String(repeating: "a", count: 61))
    invalid.expect("error")
    let owner = Device(), guest = Device()
    let ownerName = String(repeating: "甲", count: 28) + randomID()
    let guestName = String(repeating: "乙", count: 60)
    let invitation = "pulsecam://nearby#1.\(randomID()).\(randomID())\(randomID()).\(Int(Date().timeIntervalSince1970 * 1000) + 60_000)"
    var previous = randomID()
    for action in ["decline", "guest cancel", "owner background", "approve"] {
      owner.nearby.offerNearby(session: owner.id, name: ownerName)
      let offer = guest.find(ownerName)
      guest.nearby.requestNearby(session: guest.id, offer: offer, name: guestName)
      let request = owner.expect("request")
      let verify = guest.expect("verify")
      let code = verify["code"] as! String
      let requestID = request["request"] as! String
      precondition(request["name"] as? String == guestName && request["code"] as? String == code)
      precondition(code.count == 6 && code.allSatisfy(\.isNumber))
      precondition(requestID != previous && requestID != offer && requestID.count == 32)
      owner.nearby.approveNearby(session: owner.id, request: previous, invitation: invitation)
      owner.nearby.approveNearby(session: randomID(), request: requestID, invitation: invitation)
      owner.nearby.stopNearby(session: randomID())
      guest.expectQuiet()
      previous = requestID
      switch action {
      case "decline":
        owner.nearby.declineNearby(session: owner.id, request: requestID)
        guest.expect("declined")
        owner.expect("ended")
      case "guest cancel":
        guest.nearby.stopNearby(session: guest.id)
        guest.expect("ended")
        owner.expect("ended")
      case "owner background":
        owner.nearby.end()
        guest.expect("ended")
        owner.expect("ended")
      default:
        owner.nearby.approveNearby(session: owner.id, request: requestID, invitation: invitation)
        owner.nearby.declineNearby(session: owner.id, request: requestID)
        precondition(guest.expect("invitation")["invitation"] as? String == invitation)
        owner.expect("sent")
      }
      print("Nearby offer \(action) passed")
    }

    let device = invitation.replacingOccurrences(of: "://nearby", with: "://device")
    for devices in [false, true] {
      // Keep a live, discoverable offer of the other kind on the same service.
      let decoy = Device(), probe = Device(), other = randomID()
      decoy.advertise(other, devices: !devices)
      _ = probe.find(other, devices: !devices)
      probe.nearby.end()
      for token in [invitation, device] {
        let from = Device(), to = Device(), name = randomID()
        from.advertise(name, devices: devices)
        let id = to.find(name, devices: devices, excluding: other)
        to.nearby.requestNearby(session: to.id, offer: id, name: guestName)
        let request = from.expect("request")
        let code = to.expect("verify")["code"] as! String
        precondition(code.count == 6 && code.allSatisfy(\.isNumber) && request["code"] as? String == code)
        from.nearby.approveNearby(session: from.id, request: request["request"] as! String,
                                  invitation: token)
        if devices == (token == device) {
          precondition(to.expect("invitation")["invitation"] as? String == token)
          from.expect("sent")
        } else {
          from.expect("error")
          to.expect("ended")
        }
      }
      decoy.nearby.end()
    }
    print("Project and My Devices discovery, confirmation and invitation isolation passed")
  }
}
