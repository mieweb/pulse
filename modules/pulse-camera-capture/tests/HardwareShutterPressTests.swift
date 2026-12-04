import Dispatch

// From this module's directory, run:
// swiftc ios/HardwareShutterPress.swift tests/HardwareShutterPressTests.swift -o /tmp/pulse-shutter-tests && /tmp/pulse-shutter-tests
@main
struct HardwareShutterPressTests {
  static func main() {
    let deadline = DispatchTime(uptimeNanoseconds: 250_000_000)
    let justBefore = deadline - .milliseconds(1)
    let justAfter = deadline + .milliseconds(1)
    var press = HardwareShutterPress()

    // A view may mount or resume between the system's down and up events.
    precondition(press.finish(at: justBefore, cancelled: false) == nil, "orphan release")
    precondition(press.begin(deadline: deadline))
    precondition(!press.begin(deadline: justAfter), "duplicate begin")
    precondition(press.finish(at: justBefore, cancelled: false) == .tap, "short press")
    precondition(press.finish(at: justBefore, cancelled: false) == nil, "duplicate release")

    // Cancellation before the hold threshold must leave both kinds of recording alone.
    precondition(press.begin(deadline: deadline))
    precondition(press.finish(at: justBefore, cancelled: true) == nil, "cancelled short press")

    // The next press can begin before a cancelled timer from the first press gets serviced.
    precondition(press.begin(deadline: justAfter))
    precondition(!press.recognizeHold(deadline: deadline), "stale timer")
    precondition(press.recognizeHold(deadline: justAfter), "held press starts")
    precondition(!press.recognizeHold(deadline: justAfter), "hold starts once")
    precondition(press.finish(at: justAfter, cancelled: false) == .holdEnd, "held release")

    // The same end action releases a hold when the app deactivates or the view detaches.
    precondition(press.begin(deadline: deadline))
    precondition(press.recognizeHold(deadline: deadline))
    precondition(press.finish(at: justAfter, cancelled: true) == .holdEnd, "cancelled hold")
    precondition(press.finish(at: justAfter, cancelled: false) == nil, "release after cancellation")

    // A busy main queue can deliver the release before the scheduled timer. That late
    // release must neither latch a tap-started recording nor create a take after release.
    for release in [deadline, justAfter] {
      precondition(press.begin(deadline: deadline))
      precondition(press.finish(at: release, cancelled: false) == nil, "late release")
      precondition(!press.recognizeHold(deadline: deadline), "timer after release")
    }
    print("Hardware shutter press tests passed")
  }
}
