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

    // Encoded at 320×240, displayed 90° clockwise. Target jumps more than the
    // local search radius, disappears for two frames, and returns elsewhere.
    let path = fixtures.appendingPathComponent("spotlight-jump.mp4")
    let encoded: [(Double, Double, Bool)] = [(45,65,true), (204,148,true), (204,148,false),
                                             (204,148,false), (72,160,true)]
    let rotated: [[NSNumber]] = encoded.enumerated().map { index, item in
      [NSNumber(value: index * 200), NSNumber(value: 1 - item.1 / 240),
       NSNumber(value: item.0 / 320), NSNumber(value: item.2)]
    }
    let jump = try SpotlightVideo.track(path, from: 0, to: 1000, reference: 0,
        x: rotated[0][1].doubleValue, y: rotated[0][2].doubleValue, current: { true })
    check(jump, rotated, width: 240, height: 320)

    // The original sign shrinks to 30%, disappears with both its surroundings
    // and a similar sign still visible, then returns as the camera zooms in.
    let zoom = try JSONSerialization.jsonObject(
        with: Data(contentsOf: fixtures.appendingPathComponent("spotlight-zoom-labels.json"))) as! [String: Any]
    let positions = zoom["frames"] as! [[NSNumber]]
    let zoomPath = try SpotlightVideo.track(fixtures.appendingPathComponent("spotlight-zoom.mp4"),
        from: 0, to: zoom["durationMs"] as! Double, reference: 0,
        x: positions[0][1].doubleValue, y: positions[0][2].doubleValue, current: { true })
    check(zoomPath, positions, width: zoom["width"] as! Double, height: zoom["height"] as! Double)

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
      let locked = label[3].boolValue
      precondition(abs(p[0] - label[0].doubleValue) < 0.002
        && abs(p[1] - label[1].doubleValue) * width < 2
        && abs(p[2] - label[2].doubleValue) * height < 2
        && ((p[4] == 1) == locked)
        && (locked ? p[3] >= 0.5 : p[3] < 0.5), "label \(label), actual \(p)")
    }
  }
}
