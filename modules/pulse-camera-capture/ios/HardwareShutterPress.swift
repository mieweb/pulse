import Dispatch

struct HardwareShutterPress {
  enum Action: Equatable {
    case tap, holdEnd
  }

  private enum State {
    case idle, pending(DispatchTime), holding
  }

  private var state = State.idle

  mutating func begin(deadline: DispatchTime) -> Bool {
    guard case .idle = state else { return false }
    state = .pending(deadline)
    return true
  }

  mutating func recognizeHold(deadline: DispatchTime) -> Bool {
    // A timer for a released or cancelled press can arrive while the next button is down.
    guard case .pending(let current) = state, current == deadline else { return false }
    state = .holding
    return true
  }

  mutating func finish(at time: DispatchTime, cancelled: Bool) -> Action? {
    defer { state = .idle }
    switch state {
    case .idle: return nil
    case .holding: return .holdEnd
    case .pending(let deadline):
      // If the main queue was busy until after release, a missed hold mustn't start a
      // latched recording or manufacture a clip after the button is already up.
      return !cancelled && time < deadline ? .tap : nil
    }
  }
}
