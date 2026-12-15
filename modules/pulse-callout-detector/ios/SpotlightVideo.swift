import AVFoundation
import CoreVideo
import Foundation
import VideoToolbox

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
  private struct SourcePictures {
    let start: CMTime
    let reference: CMTime
    let times: Set<CMTime>
    let ties: [CMTime: AVSampleCursor]
  }

  static func track(_ url: URL, from start: Double, to end: Double, reference: Double,
                    x: Double, y: Double, current: () -> Bool,
                    includeReferences: Bool = false, includeMotion: Bool = false, firstResult: (() -> Void)? = nil) throws -> [Double] {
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
    let origin = track.timeRange.start
    func time(_ ms: Double) -> CMTime { origin + CMTime(seconds: ms / 1000, preferredTimescale: 1_000_000) }
    let stop = CMTimeMinimum(track.timeRange.end, time(end))
    let pictures = try sourcePictures(asset, track, start: time(start), reference: time(reference), end: stop, current: current)
    try frames(asset, track, begin: pictures.reference, stop: stop, pictures: pictures, current: current) { buffer, time in
      referencePTS = time
      matcher = try withLuma(buffer) { base, w, h, row in
        spotlightCreate(base, w, h, row, 1, raw.x / size.width, raw.y / size.height)
      }
      return false
    }
    guard let matcher else { throw SpotlightError.decode }
    let stride = (includeReferences ? 6 : 5) + (includeMotion ? 5 : 0)
    var output = [Double]()
    func displayValues(_ point: SpotlightPoint) -> [Double] {
      let display = CGPoint(x: point.x * size.width, y: point.y * size.height).applying(transform)
      return [min(1, max(0, (display.x - bounds.minX) / bounds.width)),
              min(1, max(0, (display.y - bounds.minY) / bounds.height)),
              point.confidence, point.locked == 1 ? 1 : 0]
    }
    try frames(asset, track, begin: pictures.start, stop: stop, pictures: pictures, current: current) { buffer, time in
      guard output.count < 36_000 * stride else { throw SpotlightError.tooLong }
      let ref = abs(time - referencePTS) < 0.000_1
      let recent = includeReferences && !ref ? spotlightRecentFrame(matcher) : -1
      let p = try withLuma(buffer) { base, w, h, row in
        spotlightLocate(matcher, base, w, h, row, 1, ref ? 1 : 0)
      }
      var previous = SpotlightPoint()
      if output.count >= stride, spotlightConfirmedPrevious(matcher, &previous) != 0 {
        // Keep the first sighting's PTS when the next decoded picture confirms it.
        let start = output.count - stride + 1
        output.replaceSubrange(start..<(start + 4), with: displayValues(previous))
      }
      if output.isEmpty { firstResult?() }
      output.append(time)
      output.append(contentsOf: displayValues(p))
      if includeReferences { output.append(Double(recent)) }
      if includeMotion {
        let m = spotlightSceneMotion(matcher)
        let dx = m.dx * size.width, dy = m.dy * size.height
        let sign = transform.a * transform.d - transform.b * transform.c < 0 ? -1.0 : 1.0
        output.append(contentsOf: [(transform.a*dx + transform.c*dy)/bounds.width,
          (transform.b*dx + transform.d*dy)/bounds.height, sign*m.roll, m.scale, Double(m.valid)])
      }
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
  private static func frames(_ asset: AVAsset, _ track: AVAssetTrack, begin: CMTime, stop: CMTime,
      pictures: SourcePictures, current: () -> Bool, consume: (CVPixelBuffer, Double) throws -> Bool) throws {
    guard current() else { throw SpotlightError.cancelled }
    let origin = track.timeRange.start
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
    var previous = CMTime.invalid
    while current() {
      var done = false
      try autoreleasepool {
        guard let sample = output.copyNextSampleBuffer() else {
          guard reader.status == .completed else { throw reader.error ?? SpotlightError.decode }
          done = true
          return
        }
        let pts = CMSampleBufferGetPresentationTimeStamp(sample)
        // Skip repeated buffers and synthetic pictures that AVFoundation inserts for empty edits.
        guard pts != previous, pictures.times.contains(pts) else { return }
        previous = pts
        guard var image = CMSampleBufferGetImageBuffer(sample) else { throw SpotlightError.decode }
        if let winner = pictures.ties[pts] { image = try decode(winner, asset: asset, current: current) }
        done = try !consume(image, (pts - origin).seconds * 1000)
      }
      if done { return }
    }
    throw SpotlightError.cancelled
  }

  /// Read sample-table references in decode order without loading their media bytes. The output
  /// PTS is on the movie clock, even for B frames whose edit list shifts the media clock.
  private static func sourcePictures(_ asset: AVAsset, _ track: AVAssetTrack, start: CMTime,
      reference: CMTime, end: CMTime, current: () -> Bool) throws
      -> SourcePictures {
    guard reference < end else { throw SpotlightError.invalid }
    let reader = try AVAssetReader(asset: asset)
    // Include the preceding tick so a sync sample at start cannot exclude earlier packets at its PTS.
    let origin = track.timeRange.start
    let begin = CMTimeMaximum(origin, start - CMTime(value: 1, timescale: track.naturalTimeScale))
    reader.timeRange = CMTimeRange(start: begin, end: end)
    let output = AVAssetReaderSampleReferenceOutput(track: track)
    guard reader.canAdd(output) else { throw SpotlightError.decode }
    reader.add(output)
    guard reader.startReading() else { throw reader.error ?? SpotlightError.decode }
    defer { reader.cancelReading() }
    var seen = Set<CMTime>(), ties = [CMTime: AVSampleCursor]()
    var heldStart = CMTime.invalid, heldReference = CMTime.invalid
    while current() {
      guard let sample = output.copyNextSampleBuffer() else {
        guard reader.status == .completed else { throw reader.error ?? SpotlightError.decode }
        guard heldReference.isNumeric else { throw SpotlightError.decode }
        let first = heldStart.isNumeric ? heldStart : seen.min()!
        return SourcePictures(start: first, reference: heldReference, times: seen, ties: ties)
      }
      guard CMSampleBufferGetNumSamples(sample) > 0 else { continue }
      let pts = CMSampleBufferGetOutputPresentationTimeStamp(sample)
      guard pts.isNumeric, pts >= origin, pts < end else { continue }
      if pts <= start {
        if heldStart.isNumeric && pts < heldStart { continue }
        if heldStart.isNumeric && pts > heldStart {
          // Preroll can span a GOP. Keep only the picture actually held at the start.
          seen.remove(heldStart)
          ties.removeValue(forKey: heldStart)
        }
        heldStart = pts
      }
      if pts <= reference && (!heldReference.isNumeric || pts > heldReference) { heldReference = pts }
      if !seen.insert(pts).inserted {
        // Decoded AVAssetReader output loses DTS and can collapse a tie to either picture.
        // Locate the last packet from its original media times and storage offset.
        ties[pts] = try packetCursor(sample, track: track, current: current)
      }
      guard seen.count <= 36_000 else { throw SpotlightError.tooLong }
    }
    throw SpotlightError.cancelled
  }

  private static func packetCursor(_ sample: CMSampleBuffer, track: AVAssetTrack,
      current: () -> Bool) throws -> AVSampleCursor {
    let pts = CMSampleBufferGetPresentationTimeStamp(sample), dts = CMSampleBufferGetDecodeTimeStamp(sample)
    guard let cursor = track.makeSampleCursor(presentationTimeStamp: pts),
          let offset = CMGetAttachment(sample, key: kCMSampleBufferAttachmentKey_SampleReferenceByteOffset,
              attachmentModeOut: nil) as? NSNumber else { throw SpotlightError.decode }
    if cursor.currentSampleStorageRange.offset == offset.int64Value { return cursor }
    let time = dts.isNumeric ? dts : pts
    func cursorTime() -> CMTime {
      let dts = cursor.decodeTimeStamp
      return dts.isNumeric ? dts : cursor.presentationTimeStamp
    }
    // A rounded decode timestamp can also be shared. Match the packet's exact file offset.
    while cursorTime() >= time && cursor.stepInDecodeOrder(byCount: -1) < 0 {
      guard current() else { throw SpotlightError.cancelled }
    }
    while cursor.currentSampleStorageRange.offset != offset.int64Value {
      guard current() else { throw SpotlightError.cancelled }
      guard cursorTime() <= time, cursor.stepInDecodeOrder(byCount: 1) == 1 else { throw SpotlightError.decode }
    }
    return cursor
  }

  /// Decode the chosen packet with its reference pictures. Ordinary frames use the
  /// existing reader; this path is needed only when a timestamp cannot identify a picture.
  private static func decode(_ target: AVSampleCursor, asset: AVAsset,
      current: () -> Bool) throws -> CVPixelBuffer {
    let cursor = target.copy() as! AVSampleCursor
    while !cursor.currentSampleSyncInfo.sampleIsFullSync.boolValue && cursor.stepInDecodeOrder(byCount: -1) < 0 {
      guard current() else { throw SpotlightError.cancelled }
    }
    let generator = AVSampleBufferGenerator(asset: asset, timebase: nil)
    var session: VTDecompressionSession?
    defer { if let session { VTDecompressionSessionInvalidate(session) } }
    while current() {
      let request = AVSampleBufferRequest(start: cursor)
      let packet = try generator.makeSampleBuffer(for: request)
      if session == nil {
        let attributes = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
        guard let format = CMSampleBufferGetFormatDescription(packet),
              VTDecompressionSessionCreate(allocator: nil, formatDescription: format, decoderSpecification: nil,
                  imageBufferAttributes: attributes as CFDictionary, outputCallback: nil,
                  decompressionSessionOut: &session) == noErr else { throw SpotlightError.decode }
      }
      let isTarget = cursor.comparePositionInDecodeOrder(withPositionOf: target) == .orderedSame
      var result: CVPixelBuffer?
      guard let session, VTDecompressionSessionDecodeFrame(session, sampleBuffer: packet,
          flags: isTarget ? [] : [._DoNotOutputFrame], infoFlagsOut: nil, outputHandler: { status, _, image, _, _ in
            if status == noErr { result = image }
          }) == noErr else { throw SpotlightError.decode }
      if isTarget {
        guard let result else { throw SpotlightError.decode }
        return result
      }
      guard cursor.stepInDecodeOrder(byCount: 1) == 1 else { throw SpotlightError.decode }
    }
    throw SpotlightError.cancelled
  }
}
