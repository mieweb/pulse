import AVFoundation

@main
struct OverlayFixture {
  static func main() async throws {
    func url(_ name: String) -> URL { URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(name) }
    let pictures = [
      MovieOverlay(startMs: 500, endMs: 1000, image: url("red.png"), x: 14, y: 12, width: 16, height: 24),
      MovieOverlay(startMs: 1000, endMs: 1500, image: url("green.png"), x: 60, y: 60, width: 12, height: 12),
    ]
    for (input, name, width, height) in [("base", "upright", 160, 96), ("rotated", "portrait", 96, 160), ("held", "still", 160, 96)] {
      try await OverlayMovieJob().run(input: url(input + ".mp4"), output: url(name + ".mp4"),
                                      width: width, height: height, intervals: pictures)
    }
    // Both marks land at output pixel (32, 32) despite changing position at 1 s.
    let crops = [
      StabilizationFrame(ms: 0, x: 6.0/160, y: 8.0/96, w: 0.5),
      StabilizationFrame(ms: 1000, x: 50.0/160, y: 50.0/96, w: 0.5),
    ]
    try await OverlayMovieJob().run(input: url("upright.mp4"), output: url("locked.mp4"),
                                    width: 160, height: 96, intervals: [], crops: crops)

    // A track starting at 100 ms must switch crops at asset time 1.1 s. An empty
    // edit on a zero-based track is already part of the tracker's timestamps.
    func time(_ ms: Int64) -> CMTime { CMTime(value: ms, timescale: 1000) }
    precondition(stabilizationFrame(in: crops, at: time(1099), trackStart: time(100))?.ms == 0)
    precondition(stabilizationFrame(in: crops, at: time(1100), trackStart: time(100))?.ms == 1000)
    precondition(stabilizationFrame(in: crops, at: time(1000), trackStart: .zero)?.ms == 1000)
    let cancelled = OverlayMovieJob()
    cancelled.cancel()
    do {
      try await cancelled.run(input: url("base.mp4"), output: url("cancelled.mp4"), width: 160, height: 96, intervals: pictures)
      fatalError("Cancelled encode succeeded")
    } catch is CancellationError {}
  }
}
