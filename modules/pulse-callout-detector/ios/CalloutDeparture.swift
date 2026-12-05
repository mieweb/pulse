import AVFoundation
import CoreVideo
import Foundation

/// All times are source presentation timestamps. Read once in display order and only touch
/// the small luma region around the tap. No RGB conversion, encoded images or JS frame traffic.
enum CalloutDeparture {
  static func find(in url: URL, startMs: Double, endMs: Double, x: Double, y: Double,
                   current: () -> Bool) -> Double? {
    guard startMs.isFinite, endMs.isFinite, startMs >= 0, startMs < endMs,
          (0...1).contains(x), (0...1).contains(y), current() else { return nil }
    let asset = AVURLAsset(url: url)
    guard let track = asset.tracks(withMediaType: .video).first,
          let reader = try? AVAssetReader(asset: asset) else { return nil }
    let size = track.naturalSize
    guard size.width > 0, size.height > 0 else { return nil }
    let transform = track.preferredTransform
    let bounds = CGRect(origin: .zero, size: size).applying(transform)
    let uprightTap = CGPoint(x: bounds.minX + x * bounds.width, y: bounds.minY + y * bounds.height)
    let tap = uprightTap.applying(transform.inverted())
    let source = CGPoint(x: tap.x / size.width, y: tap.y / size.height)

    // Editor times start at the video track's first instant. The asset reader uses asset times.
    // When the range cuts through a long VFR sample, AVFoundation returns the held picture at
    // the range start. Include a short lead-in for the picture at a tap between frame starts.
    let trackRange = track.timeRange
    let from = trackRange.start + CMTime(seconds: max(0, startMs - 250) / 1000, preferredTimescale: 1_000_000)
    let to = CMTimeMinimum(trackRange.end, trackRange.start + CMTime(seconds: endMs / 1000, preferredTimescale: 1_000_000))
    guard from < to else { return nil }
    let readEndMs = (to - trackRange.start).seconds * 1000
    reader.timeRange = CMTimeRange(start: from, end: to)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { return nil }
    reader.add(output)
    guard current(), reader.startReading() else { return nil }
    defer { reader.cancelReading() }

    var reference: Reference?
    var firstMismatchMs: Double?
    while current() {
      var exhausted = false
      let found: Double? = autoreleasepool {
        guard let sample = output.copyNextSampleBuffer() else {
          exhausted = true
          // A final VFR picture can be held for seconds without a second decoded frame.
          if reader.status == .completed, let first = firstMismatchMs, readEndMs - first >= 90 { return first }
          return nil
        }
        let time = (CMSampleBufferGetPresentationTimeStamp(sample) - trackRange.start).seconds * 1000
        guard time.isFinite, let image = CMSampleBufferGetImageBuffer(sample) else {
          exhausted = true
          return nil
        }
        // The preceding picture stayed on screen until this timestamp, even if this new frame
        // matches again. Measure time shown, including variable-rate holds.
        if let first = firstMismatchMs, min(time, readEndMs) - first >= 90 { return first }
        guard time < readEndMs else { exhausted = true; return nil }
        if time <= startMs + 0.001 {
          reference = Reference.make(image, tap: source)
          return nil
        }
        guard let reference else {
          // A blank or indistinct tap has no reliable signature.
          exhausted = true
          return nil
        }
        guard let patch = Patch.read(image, tap: source, extent: reference.extent) else {
          exhausted = true
          return nil
        }
        if reference.hasDeparted(patch) {
          firstMismatchMs = firstMismatchMs ?? time
        } else {
          firstMismatchMs = nil
        }
        return nil
      }
      if let found { return found }
      if exhausted { break }
    }
    return nil
  }
}

private struct Patch {
  static let side = 24
  let luma: [UInt8]

  static func read(_ image: CVPixelBuffer, tap: CGPoint, extent: Double) -> Patch? {
    guard CVPixelBufferGetPlaneCount(image) >= 1,
          CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return nil }
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddressOfPlane(image, 0) else { return nil }
    let bytes = base.assumingMemoryBound(to: UInt8.self)
    let width = CVPixelBufferGetWidthOfPlane(image, 0)
    let height = CVPixelBufferGetHeightOfPlane(image, 0)
    guard width >= 2, height >= 2 else { return nil }
    let stride = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
    let clean = CVImageBufferGetCleanRect(image)
    let centerX = clean.minX + tap.x * (clean.width - 1)
    let centerY = clean.minY + tap.y * (clean.height - 1)
    let step = max(1, extent * min(clean.width, clean.height) / Double(side))
    let half = Double(side - 1) / 2
    // Four adjacent luma samples per cell suppress compression speckle and text aliasing.
    let cols = (0..<side).map { min(width - 2, max(0, Int((centerX + (Double($0) - half) * step).rounded()))) }
    var values = [UInt8]()
    values.reserveCapacity(side * side)
    for row in 0..<side {
      let y = min(height - 2, max(0, Int((centerY + (Double(row) - half) * step).rounded())))
      let offset = y * stride
      for x in cols {
        let i = offset + x
        let sum = Int(bytes[i]) + Int(bytes[i + 1]) + Int(bytes[i + stride]) + Int(bytes[i + stride + 1])
        values.append(UInt8(sum / 4))
      }
    }
    return Patch(luma: values)
  }
}

private struct Reference {
  struct Edge {
    let index: Int
    let luma: Int
    let dx: Int
    let dy: Int
    let strength: Int
    let weight: Int
  }

  let extent: Double
  let edges: [Edge]
  let weight: Int

  static func make(_ image: CVPixelBuffer, tap: CGPoint) -> Reference? {
    // Start on the icon itself. Expand only when a flat button needs its outline for context.
    for extent in [0.055, 0.12] {
      guard let patch = Patch.read(image, tap: tap, extent: extent) else { return nil }
      let side = Patch.side
      var edges = [Edge]()
      var weight = 0
      for y in 2..<(side - 2) {
        for x in 2..<(side - 2) {
          let i = y * side + x
          let dx = Int(patch.luma[i + 1]) - Int(patch.luma[i - 1])
          let dy = Int(patch.luma[i + side]) - Int(patch.luma[i - side])
          let strength = abs(dx) + abs(dy)
          guard strength >= 22 else { continue }
          // Favor features closest to the tapped point over adjacent decorations.
          let distance = max(abs(2 * x - side + 1), abs(2 * y - side + 1))
          let w = min(100, strength) * (side - distance)
          edges.append(Edge(index: i, luma: Int(patch.luma[i]), dx: dx, dy: dy, strength: strength, weight: w))
          weight += w
        }
      }
      if edges.count >= 12 { return Reference(extent: extent, edges: edges, weight: weight) }
    }
    return nil
  }

  func hasDeparted(_ patch: Patch) -> Bool {
    let side = Patch.side
    // Allow tiny shifts of the entire signature (rounding, compression or capture jitter).
    // Stop on the first shift that retains enough of the reference's original features.
    for offset in [0, -1, 1, -side, side, -side - 1, -side + 1, side - 1, side + 1] {
      var matched = 0
      for edge in edges {
        let i = edge.index + offset
        let dx = Int(patch.luma[i + 1]) - Int(patch.luma[i - 1])
        let dy = Int(patch.luma[i + side]) - Int(patch.luma[i - side])
        let change = abs(dx - edge.dx) + abs(dy - edge.dy)
        let lumaChange = abs(Int(patch.luma[i]) - edge.luma)
        if change <= max(18, edge.strength * 2 / 5)
            || (lumaChange < 25 && change <= max(25, edge.strength * 3 / 4)) {
          matched += edge.weight
          if matched * 100 >= weight * 40 { return false }
        }
      }
    }
    return true
  }
}
