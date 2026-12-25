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

  func find(_ name: String) -> String {
    nearby.browseNearby(session: id)
    let deadline = Date(timeIntervalSinceNow: 20)
    while let event = next(until: deadline) {
      precondition(event["type"] as? String == "offers", "Discovery failed")
      let offers = event["offers"] as! [[String: String]]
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
  }
}
