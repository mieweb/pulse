// Interruptions invalidate earlier camera operations, even when the scene has already
// become active again by the time the session queue delivers their results.
struct LockedCameraLifecycle {
    private(set) var generation = 0
    private var starting = false

    mutating func beginStart() -> Int? {
        guard !starting else { return nil }
        starting = true
        return generation
    }

    mutating func finishStart(_ generation: Int) -> Bool {
        guard starting, self.generation == generation else { return false }
        starting = false
        return true
    }

    mutating func invalidate() {
        generation += 1
        starting = false
    }
}
