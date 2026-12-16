import Foundation

@main enum SpotlightCheck {
  static func main() throws {
    checkGridTranslation()
    checkChangingAppearance()
    checkDisappearingDetail()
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
    do {
      _ = try SpotlightVideo.track(recording, from: 0, to: 4000, reference: 3500,
          x: 0.5, y: 0.5, current: { true })
      preconditionFailure("A reference after the last presentation returned a trajectory")
    } catch SpotlightError.invalid {}

    // After leaving the left edge, the original returns on the opposite side. Its first
    // picture (2400 ms) and its confirming picture (2600 ms) have different coordinates.
    // The stationary lookalike, a one-picture impostor and the EOF impostor remain lost.
    func labelledTrack(_ name: String, labels labelName: String? = nil) throws -> (URL, [[NSNumber]]) {
      let labels = try JSONSerialization.jsonObject(with: Data(contentsOf:
          fixtures.appendingPathComponent("\(labelName ?? name)-labels.json"))) as! [String: Any]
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
    for name in ["spotlight-duplicate-pts", "spotlight-duplicate-pts-bframes"] {
      let (duplicate, distinct) = try labelledTrack(name, labels: "spotlight-duplicate-pts")
      try checkUnconfirmed(duplicate, distinct, index: 4, end: 1100)
      let returnFrames = Array(distinct.suffix(2))
      // The picture at 600 ms is still on screen at 900 ms, even with a decode-time offset.
      let held = try SpotlightVideo.track(duplicate, from: 900, to: 1400, reference: 1000,
          x: returnFrames[0][1].doubleValue, y: returnFrames[0][2].doubleValue, current: { true })
      precondition(stride(from: 0, to: held.count, by: 5).map { held[$0] } == [600, 1000, 1200])
      for reference in [1000.0, 1100.0] {
        let path = try SpotlightVideo.track(duplicate, from: reference, to: 1400,
            reference: reference, x: returnFrames[0][1].doubleValue,
            y: returnFrames[0][2].doubleValue, current: { true })
        check(path, returnFrames, width: 240, height: 320)
      }
    }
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

  static func checkChangingAppearance() {
    let w = 128, h = 96, x = 45, y = 48
    // Move one cell per picture while the detail changes progressively.
    // The background stays fixed so the tracker must follow the detail itself.
    func picture(_ step: Int) -> [UInt8] {
      var pixels = [UInt8](repeating: 105, count: w * h)
      for dy in -16...16 {
        for dx in -16...16 {
          let shear = Int((Double(dy * step) / 150).rounded())
          let seed = UInt32((dy + 17) * 36 + dx + shear + 18) &* 0x9e3779b9
          let texture = Int(((seed ^ (seed >> 16)) &* 0x85ebca6b) >> 25)
          pixels[(y + dy) * w + x + step + dx] = UInt8(28 + texture + step * 3 / 2)
        }
      }
      return pixels
    }
    let first = picture(0), refX = Double(x) / Double(w - 1), refY = Double(y) / Double(h - 1)
    let tracker = spotlightCreate(first, Int32(w), Int32(h), Int32(w), 1, refX, refY)!
    defer { spotlightDestroy(tracker) }
    precondition(spotlightRecentFrame(tracker) == -1)
    for step in 0...36 {
      let p = spotlightLocate(tracker, picture(step), Int32(w), Int32(h), Int32(w), 1, step == 0 ? 1 : 0)
      precondition(p.locked == 1 && abs((p.x - refX) * Double(w) - Double(step)) < (step <= 14 ? 0.01 : 1.0),
                   "Appearance change at picture \(step): \(p)")
    }
    precondition(spotlightRecentFrame(tracker) > 0 && spotlightRecentFrame(tracker) <= 36)
    let blank = [UInt8](repeating: 105, count: w * h)
    let lost = spotlightLocate(tracker, blank, Int32(w), Int32(h), Int32(w), 1, 0)
    precondition(spotlightRecentFrame(tracker) == -1)
    precondition(lost.locked == 0, "Blank picture must break the adaptive lock")
  }

  static func checkDisappearingDetail() {
    // A narrow mark disappears. Patches on either side still vote for zero motion.
    let w = 128, h = 96, x = 60, y = 48
    let background = (0..<(w * h)).map { i -> UInt8 in
      let seed = UInt32(i) &* 0x9e3779b9
      return UInt8(((seed ^ (seed >> 16)) &* 0x85ebca6b) >> 24)
    }
    var marked = background
    for dy in -7...7 {
      for dx in -2...2 {
        let i = (y + dy) * w + x + dx
        marked[i] = 255 - background[i]
      }
    }
    let tracker = spotlightCreate(marked, Int32(w), Int32(h), Int32(w), 1,
        Double(x) / Double(w - 1), Double(y) / Double(h - 1))!
    defer { spotlightDestroy(tracker) }
    func locate(_ picture: [UInt8], reference: Bool = false) -> SpotlightPoint {
      spotlightLocate(tracker, picture, Int32(w), Int32(h), Int32(w), 1, reference ? 1 : 0)
    }
    precondition(locate(marked, reference: true).locked == 1)
    for _ in 0..<6 {
      let missing = locate(background)
      precondition(missing.locked == 0 && missing.confidence < 0.5,
                   "Locked onto the background after the mark disappeared")
      precondition(spotlightRecentFrame(tracker) == -1)
    }
    precondition(locate(marked).locked == 0)
    precondition(locate(marked).locked == 1)
    var confirmed = SpotlightPoint()
    precondition(spotlightConfirmedPrevious(tracker, &confirmed) == 1 && confirmed.locked == 1)
  }

  static func checkGridTranslation() {
    // At 4K one cell in the 320 × 180 luma grid spans 12 source pixels on both axes.
    let width = 3840, height = 2160, cell = 12
    func picture(_ centerX: Int, _ centerY: Int) -> [UInt8] {
      var pixels = [UInt8](repeating: 192, count: width * height)
      for dy in -16...16 {
        for dx in -16...16 {
          let value = UInt8(truncatingIfNeeded: (dx + 16) * 71 ^ (dy + 16) * 83)
          let x = (centerX + dx) * cell, y = (centerY + dy) * cell
          for row in y..<y + cell {
            for col in x..<x + cell { pixels[row * width + col] = value }
          }
        }
      }
      return pixels
    }
    let first = picture(32, 144), moved = picture(272, 24)
    // Tap away from the center of its sampled cell. The sub-cell offset must survive.
    let x = 388.0 / Double(width), y = 1738.0 / Double(height)
    let tracker = spotlightCreate(first, Int32(width), Int32(height), Int32(width), 1, x, y)!
    defer { spotlightDestroy(tracker) }
    func locate(_ frame: [UInt8], reference: Bool = false) -> SpotlightPoint {
      spotlightLocate(tracker, frame, Int32(width), Int32(height), Int32(width), 1, reference ? 1 : 0)
    }
    let origin = locate(first, reference: true)
    precondition(origin.locked == 1 && origin.x == x && origin.y == y)
    let p = locate(moved)
    let dx = (p.x - x) * Double(width), dy = (p.y - y) * Double(height)
    precondition(p.locked == 1 && abs(dx - 2880) < 0.001 && abs(dy + 1440) < 0.001,
        "4K target moved (2880, -1440) source pixels, measured (\(dx), \(dy)), locked \(p.locked)")
    let back = locate(first)
    precondition(back.locked == 1 && abs(back.x - x) < 1e-12 && abs(back.y - y) < 1e-12)
    print(String(format: "4K translation: %.3f, %.3f source pixels; returned to the original tap.", dx, dy))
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
