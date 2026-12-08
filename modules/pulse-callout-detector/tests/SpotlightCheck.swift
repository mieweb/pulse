import Foundation

@main enum SpotlightCheck {
  static func main() throws {
    let root = URL(fileURLWithPath: CommandLine.arguments[1])
    let recording = root.appendingPathComponent("assets/callouts/spotlight.mp4")
    let fixtures = root.appendingPathComponent("modules/pulse-callout-detector/tests")
    let labels = try JSONSerialization.jsonObject(
        with: Data(contentsOf: fixtures.appendingPathComponent("spotlight-labels.json"))) as! [String: Any]
    let frames = labels["frames"] as! [[NSNumber]]
    let reference = labels["referenceMs"] as! Double
    let ref = frames.last { $0[0].doubleValue <= reference }!
    let start = Date()
    var firstMs = 0.0
    let samples = try SpotlightVideo.track(recording, from: 0, to: labels["durationMs"] as! Double,
        reference: reference, x: ref[1].doubleValue, y: ref[2].doubleValue, current: { true },
        firstResult: { firstMs = Date().timeIntervalSince(start) * 1000 })
    check(samples, frames, width: labels["width"] as! Double, height: labels["height"] as! Double)
    let total = Date().timeIntervalSince(start) * 1000
    print(String(format: "Matched %d labelled samples. First %.1f ms, total %.1f ms.", frames.count, firstMs, total))
    // The empty top bar has no visual signature, including on the actual reference picture.
    let blank = try SpotlightVideo.track(recording, from: 0, to: 3000, reference: 0,
        x: 0.75, y: 0.06, current: { true })
    precondition(!blank.isEmpty && stride(from: 0, to: blank.count, by: 5).allSatisfy {
      blank[$0 + 3] == 0 && blank[$0 + 4] == 0
    })
    let held = try SpotlightVideo.track(recording, from: 1510, to: 2090, reference: reference,
        x: ref[1].doubleValue, y: ref[2].doubleValue, current: { true })
    precondition(stride(from: 0, to: held.count, by: 5).map { held[$0] } == [1280, 1920, 2000, 2080])

    // After leaving the left edge, the original returns on the opposite side. Its first
    // picture (2400 ms) and its confirming picture (2600 ms) have different coordinates.
    // The stationary lookalike, a one-picture impostor and the EOF impostor remain lost.
    func labelledTrack(_ name: String) throws -> (URL, [[NSNumber]]) {
      let labels = try JSONSerialization.jsonObject(with: Data(contentsOf:
          fixtures.appendingPathComponent("\(name)-labels.json"))) as! [String: Any]
      let positions = labels["frames"] as! [[NSNumber]]
      let movie = fixtures.appendingPathComponent("\(name).mp4")
      let result = try SpotlightVideo.track(movie, from: 0, to: labels["durationMs"] as! Double,
          reference: 0, x: positions[0][1].doubleValue, y: positions[0][2].doubleValue, current: { true })
      check(result, positions, width: labels["width"] as! Double, height: labels["height"] as! Double)
      return (movie, positions)
    }
    let (jump, positions) = try labelledTrack("spotlight-jump")
    func checkUnconfirmed(_ movie: URL, _ positions: [[NSNumber]], index: Int, end: Double) throws {
      let partial = try SpotlightVideo.track(movie, from: 0, to: end, reference: 0,
          x: positions[0][1].doubleValue, y: positions[0][2].doubleValue, current: { true })
      var prefix = Array(positions.prefix(index + 1))
      prefix[index] = [positions[index][0], positions[index - 1][1], positions[index - 1][2], false]
      check(partial, prefix, width: 240, height: 320)
    }
    // Ending before confirmation must also leave the candidate's original PTS unconfirmed.
    try checkUnconfirmed(jump, positions, index: 4, end: 1000)
    try checkUnconfirmed(jump, positions, index: 12, end: 2500)
    // Two differently positioned decoder pictures at 1000 ms are only one observation.
    let (duplicate, distinct) = try labelledTrack("spotlight-duplicate-pts")
    try checkUnconfirmed(duplicate, distinct, index: 4, end: 1100)
    _ = try labelledTrack("spotlight-zoom")
    _ = try labelledTrack("spotlight-held-zoom")

    let bookmarks = root.appendingPathComponent("assets/callouts/bookmarks.mp4")
    for (x, y, shouldDisappear) in [(0.186, 0.433, true), (0.86, 0.118, false)] {
      let path = try SpotlightVideo.track(bookmarks, from: 0, to: 6000, reference: 415,
          x: x, y: y, current: { true })
      precondition(path.count == 180 * 5)
      for i in stride(from: 0, to: path.count, by: 5) {
        let expectedLock = !shouldDisappear || path[i] < 3000
        precondition((path[i + 4] == 1) == expectedLock, "Bookmarks lock mismatch at \(path[i])")
      }
    }

    var active = true
    do {
      _ = try SpotlightVideo.track(recording, from: 0, to: 3000, reference: reference,
          x: ref[1].doubleValue, y: ref[2].doubleValue, current: { active }, firstResult: { active = false })
      preconditionFailure("A superseded request returned a partial trajectory")
    } catch SpotlightError.cancelled {}
    print("Verified VFR predecessor, rotated transition, stationary lookalike, camera zoom, loss, reacquisition and cancellation.")
  }

  static func check(_ samples: [Double], _ frames: [[NSNumber]], width: Double, height: Double) {
    precondition(samples.count == frames.count * 5)
    for (i, label) in frames.enumerated() {
      let p = Array(samples[i*5..<i*5+5])
      // For an unfamiliar size, the first few visible frames may still hold the lost position.
      let optionalHold = label.count == 5 && label[4].boolValue && p[4] == 0
      let x = optionalHold ? samples[(i - 1) * 5 + 1] : label[1].doubleValue
      let y = optionalHold ? samples[(i - 1) * 5 + 2] : label[2].doubleValue
      let locked = label[3].boolValue && !optionalHold
      precondition(abs(p[0] - label[0].doubleValue) < 0.002
        && abs(p[1] - x) * width < 2
        && abs(p[2] - y) * height < 2
        && ((p[4] == 1) == locked)
        && (locked ? p[3] >= 0.5 : p[3] < 0.5), "label \(label), actual \(p)")
    }
  }
}
