import AVFoundation
import CoreImage
import ImageIO

/// A precomposited Skia picture at the given upright output rectangle. No text or shape
/// layout is performed by the encoder.
struct MovieOverlay {
  let startMs, endMs: Double
  let image: URL
  let x, y, width, height: Int
}

struct StabilizationFrame {
  var angle: Double = 0
  let ms, x, y, w: Double
  init(ms:Double,x:Double,y:Double,w:Double,angle:Double=0){self.ms=ms;self.x=x;self.y=y;self.w=w;self.angle=angle}
}

// Match SpotlightVideo's track-relative PTS. Overlay intervals stay on the asset clock.
func stabilizationFrame(in crops: [StabilizationFrame], at compositionTime: CMTime,
                        trackStart: CMTime) -> StabilizationFrame? {
  guard !crops.isEmpty else { return nil }
  let ms = (compositionTime - trackStart).seconds * 1000
  var lo = 0, hi = crops.count
  while lo < hi {
    let mid = (lo + hi) / 2
    if crops[mid].ms <= ms { lo = mid + 1 } else { hi = mid }
  }
  return crops[max(0, lo - 1)]
}

struct OverlayMovieError: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

private final class MoviePictures {
  let intervals: [MovieOverlay]
  private let lock = NSLock()
  private var cached: (URL, CIImage)?

  init(_ intervals: [MovieOverlay]) { self.intervals = intervals }

  func interval(at ms: Double) -> MovieOverlay? {
    var lo = 0, hi = intervals.count
    while lo < hi {
      let mid = lo + (hi - lo) / 2
      if intervals[mid].endMs <= ms { lo = mid + 1 } else { hi = mid }
    }
    return lo < intervals.count && intervals[lo].startMs <= ms ? intervals[lo] : nil
  }

  /// The compositor may request video frames concurrently or out of order. Keep one decoded
  /// raster; an in-flight request retains its own CIImage when the cached picture changes.
  func image(for overlay: MovieOverlay) throws -> CIImage {
    lock.lock()
    defer { lock.unlock() }
    if let (url, image) = cached, url == overlay.image { return image }
    guard let source = CGImageSourceCreateWithURL(overlay.image as CFURL, nil),
          let cg = CGImageSourceCreateImageAtIndex(source, 0, nil),
          cg.width == overlay.width, cg.height == overlay.height else {
      throw OverlayMovieError("Could not read a video overlay at its expected size.")
    }
    let image = CIImage(cgImage: cg)
    cached = (overlay.image, image)
    return image
  }
}

final class OverlayMovieJob {
  private let lock = NSLock()
  private var cancelled = false
  private var session: AVAssetExportSession?

  func cancel() {
    lock.lock()
    cancelled = true
    let current = session
    lock.unlock()
    current?.cancelExport()
  }

  var progress: Double {
    lock.lock()
    defer { lock.unlock() }
    return Double(session?.progress ?? 0)
  }

  func run(input: URL, output: URL, width: Int, height: Int, intervals: [MovieOverlay], crops: [StabilizationFrame] = []) async throws {
    try Task.checkCancellation()
    let asset = AVURLAsset(url: input, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    guard let track = try await asset.loadTracks(withMediaType: .video).first,
          let export = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetHighestQuality),
          export.supportedFileTypes.contains(.mp4) else {
      throw OverlayMovieError("This movie could not be opened for overlay export.")
    }
    let (size, transform, timeRange) = try await track.load(.naturalSize, .preferredTransform, .timeRange)
    let display = CGRect(origin: .zero, size: size).applying(transform).standardized
    guard width > 0, height > 0,
          Int(display.width.rounded()) == width, Int(display.height.rounded()) == height else {
      throw OverlayMovieError("The overlay canvas and the finished movie have different dimensions.")
    }
    let pictures = MoviePictures(intervals)
    let context = CIContext(options: [.cacheIntermediates: false])
    let composition = AVMutableVideoComposition(asset: asset, applyingCIFiltersWithHandler: { request in
      let input = request.sourceImage
      if let f = stabilizationFrame(in: crops, at: request.compositionTime, trackStart: timeRange.start) {
        let extent = input.extent
        let cx = extent.minX + (f.x + f.w/2)*extent.width
        let cy = extent.maxY - (f.y + f.w/2)*extent.height
        let scaled = input.transformed(by: CGAffineTransform(translationX: -cx, y: -cy))
          .transformed(by: CGAffineTransform(rotationAngle: f.angle))
          .transformed(by: CGAffineTransform(scaleX: 1 / f.w, y: 1 / f.w))
          .transformed(by: CGAffineTransform(translationX: extent.midX, y: extent.midY))
        request.finish(with: scaled.cropped(to: extent), context: context)
        return
      }
      guard let overlay = pictures.interval(at: request.compositionTime.seconds * 1000) else {
        request.finish(with: input, context: context)
        return
      }
      do {
        let raster = try pictures.image(for: overlay)
        // CI's origin is at the bottom left. The Skia rectangle is measured from the top.
        let at = CGAffineTransform(translationX: input.extent.minX + CGFloat(overlay.x),
                                   y: input.extent.maxY - CGFloat(overlay.y + overlay.height))
        let result = raster.transformed(by: at).composited(over: input).cropped(to: input.extent)
        request.finish(with: result, context: context)
      } catch {
        request.finish(with: error)
      }
    })
    // The editor exports a 30 fps canvas. Sample it at every output frame so a subtitle can
    // appear or change while a variable-frame-rate recording holds a single source picture.
    composition.sourceTrackIDForFrameTiming = kCMPersistentTrackID_Invalid
    composition.frameDuration = CMTime(value: 1, timescale: 30)
    if !crops.isEmpty { composition.sourceTrackIDForFrameTiming = track.trackID }
    composition.renderSize = CGSize(width: width, height: height)
    export.videoComposition = composition
    export.outputFileType = .mp4
    export.outputURL = output
    export.shouldOptimizeForNetworkUse = true

    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      lock.lock()
      defer { lock.unlock() }
      guard !cancelled else {
        continuation.resume(throwing: CancellationError())
        return
      }
      session = export
      export.exportAsynchronously {
        switch export.status {
        case .completed: continuation.resume()
        case .cancelled: continuation.resume(throwing: CancellationError())
        default: continuation.resume(throwing: export.error ?? OverlayMovieError("Video overlay export failed."))
        }
      }
    }
  }
}
