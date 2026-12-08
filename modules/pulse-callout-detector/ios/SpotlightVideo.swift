import AVFoundation
import CoreVideo
import Foundation

enum SpotlightError: LocalizedError {
  case invalid, decode, cancelled, tooLong

  var errorDescription: String? {
    switch self {
    case .invalid: return "Select a point and a frame inside the spotlight."
    case .decode: return "The video frames could not be read."
    case .cancelled: return "Tracking was cancelled."
    case .tooLong: return "Shorten the spotlight to track fewer than 36,001 video frames."
    }
  }
}

/// The shared matcher consumes encoded-orientation luma. Convert only the point, leaving
/// the native buffer in place. A reference can lie between PTS or after the first frame.
enum SpotlightVideo {
  static func track(_ url: URL, from start: Double, to end: Double, reference: Double,
                    x: Double, y: Double, current: () -> Bool,
                    firstResult: (() -> Void)? = nil) throws -> [Double] {
    guard start >= 0, end.isFinite, start <= reference, reference < end,
          (0...1).contains(x), (0...1).contains(y) else { throw SpotlightError.invalid }
    let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    guard let track = asset.tracks(withMediaType: .video).first,
          track.naturalSize.width > 0, track.naturalSize.height > 0 else { throw SpotlightError.decode }
    let size = track.naturalSize, transform = track.preferredTransform
    let bounds = CGRect(origin: .zero, size: size).applying(transform)
    let upright = CGPoint(x: bounds.minX + x * bounds.width, y: bounds.minY + y * bounds.height)
    let raw = upright.applying(transform.inverted())
    var matcher: OpaquePointer?
    var referencePTS = -Double.infinity
    defer { if let matcher { spotlightDestroy(matcher) } }
    try frames(asset, track, from: reference, to: end, current: current) { buffer, time in
      referencePTS = time
      matcher = try withLuma(buffer) { base, w, h, row in
        spotlightCreate(base, w, h, row, 1, raw.x / size.width, raw.y / size.height)
      }
      return false
    }
    guard let matcher else { throw SpotlightError.decode }
    var output = [Double]()
    func displayValues(_ point: SpotlightPoint) -> [Double] {
      let display = CGPoint(x: point.x * size.width, y: point.y * size.height).applying(transform)
      return [min(1, max(0, (display.x - bounds.minX) / bounds.width)),
              min(1, max(0, (display.y - bounds.minY) / bounds.height)),
              point.confidence, point.locked == 1 ? 1 : 0]
    }
    try frames(asset, track, from: start, to: end, current: current) { buffer, time in
      guard output.count < 36_000 * 5 else { throw SpotlightError.tooLong }
      let p = try withLuma(buffer) { base, w, h, row in
        spotlightLocate(matcher, base, w, h, row, 1, abs(time - referencePTS) < 0.000_1 ? 1 : 0)
      }
      var previous = SpotlightPoint()
      if output.count >= 5, spotlightConfirmedPrevious(matcher, &previous) != 0 {
        // Keep the first sighting's PTS when the next decoded picture confirms it.
        output.replaceSubrange((output.count - 4)..<output.count, with: displayValues(previous))
      }
      if output.isEmpty { firstResult?() }
      output.append(time)
      output.append(contentsOf: displayValues(p))
      return true
    }
    guard !output.isEmpty else { throw SpotlightError.decode }
    return output
  }

  private static func withLuma<T>(_ buffer: CVPixelBuffer,
      _ read: (UnsafePointer<UInt8>, Int32, Int32, Int32) -> T) throws -> T {
    guard CVPixelBufferGetPlaneCount(buffer) > 0,
          CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else {
      throw SpotlightError.decode
    }
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let plane = CVPixelBufferGetBaseAddressOfPlane(buffer, 0) else { throw SpotlightError.decode }
    let w = CVPixelBufferGetWidthOfPlane(buffer, 0), h = CVPixelBufferGetHeightOfPlane(buffer, 0)
    let rect = CVImageBufferGetCleanRect(buffer).intersection(CGRect(x: 0, y: 0, width: w, height: h))
    let row = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
    guard rect.width >= 2, rect.height >= 2 else { throw SpotlightError.decode }
    return read(plane.assumingMemoryBound(to: UInt8.self) + Int(rect.minY) * row + Int(rect.minX),
                Int32(rect.width), Int32(rect.height), Int32(row))
  }

  /// Emit the real sample held at start, then each subsequent PTS. Starting an asset reader
  /// exactly at a non-sample time can manufacture a clipped timestamp in the middle of a hold.
  private static func frames(_ asset: AVAsset, _ track: AVAssetTrack, from start: Double,
      to end: Double, current: () -> Bool, consume: (CVPixelBuffer, Double) throws -> Bool) throws {
    guard current() else { throw SpotlightError.cancelled }
    let origin = track.timeRange.start
    let at = origin + CMTime(seconds: start / 1000, preferredTimescale: 1_000_000)
    let stop = CMTimeMinimum(track.timeRange.end,
        origin + CMTime(seconds: end / 1000, preferredTimescale: 1_000_000))
    guard at < stop else { throw SpotlightError.invalid }
    let sample = track.makeSampleCursor(presentationTimeStamp: at)?.presentationTimeStamp
    let begin = sample.flatMap { $0.isNumeric && $0 <= at ? CMTimeMaximum(origin, $0) : nil } ?? origin
    let reader = try AVAssetReader(asset: asset)
    reader.timeRange = CMTimeRange(start: begin, end: stop)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { throw SpotlightError.decode }
    reader.add(output)
    guard reader.startReading() else { throw reader.error ?? SpotlightError.decode }
    defer { reader.cancelReading() }
    var held: (CVPixelBuffer, Double)?
    while current() {
      var done = false
      try autoreleasepool {
        guard let sample = output.copyNextSampleBuffer() else {
          guard reader.status == .completed else { throw reader.error ?? SpotlightError.decode }
          if let held { _ = try consume(held.0, held.1) }
          done = true
          return
        }
        guard let image = CMSampleBufferGetImageBuffer(sample) else { throw SpotlightError.decode }
        let time = (CMSampleBufferGetPresentationTimeStamp(sample) - origin).seconds * 1000
        guard time.isFinite else { throw SpotlightError.decode }
        // Only the final picture at a shared presentation timestamp is displayed.
        // Keep its native buffer until the next timestamp or end of stream.
        if let preceding = held, time > preceding.1, time > start + 0.000_1,
           try !consume(preceding.0, preceding.1) {
          done = true
          return
        }
        if time >= end { done = true; return }
        held = (image, time)
      }
      if done { return }
    }
    throw SpotlightError.cancelled
  }
}
