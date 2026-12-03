// From plugins/ios-camera, run:
// swiftc LockedCameraLifecycle.swift tests/LockedCameraLifecycleTests.swift -o /tmp/pulse-camera-lifecycle && /tmp/pulse-camera-lifecycle
@main
struct LockedCameraLifecycleTests {
    static func main() {
        var lifecycle = LockedCameraLifecycle()

        // The session queue receives start, stop and a second start before the first
        // completion is delivered to the main actor.
        let first = lifecycle.beginStart()!
        precondition(lifecycle.beginStart() == nil, "duplicate activation while starting")
        lifecycle.invalidate()
        let second = lifecycle.beginStart()!
        precondition(!lifecycle.finishStart(first), "the stopped session must not enable the shutter")
        precondition(lifecycle.beginStart() == nil, "an old completion must not clear the new start")
        precondition(lifecycle.finishStart(second), "the foreground start must enable the shutter")

        // A late result can also arrive after the new session has already reported ready.
        precondition(!lifecycle.finishStart(first))
        let pending = lifecycle.beginStart()!
        lifecycle.invalidate()
        precondition(!lifecycle.finishStart(pending), "backgrounded session must stay inactive")
        print("Locked camera lifecycle tests passed")
    }
}
