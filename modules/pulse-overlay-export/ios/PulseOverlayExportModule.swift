import ExpoModulesCore
import Foundation

private struct RasterInterval: Record {
  @Field var startMs: Double = 0
  @Field var endMs: Double = 0
  @Field var uri: String = ""
  @Field var x: Int = 0
  @Field var y: Int = 0
  @Field var width: Int = 0
  @Field var height: Int = 0
}

private struct CropRecord: Record {
  @Field var ms: Double = 0
  @Field var x: Double = 0
  @Field var y: Double = 0
  @Field var angle: Double = 0
  @Field var w: Double = 1
}

private func fileURL(_ value: String) throws -> URL {
  if value.hasPrefix("/") { return URL(fileURLWithPath: value) }
  guard let url = URL(string: value), url.isFileURL else {
    throw OverlayMovieError("Video export needs a local file.")
  }
  return url
}

public final class PulseOverlayExportModule: Module {
  private let lock = NSLock()
  private var jobs: [String: OverlayMovieJob] = [:]

  private func job(_ id: String) -> OverlayMovieJob? {
    lock.lock()
    defer { lock.unlock() }
    return jobs[id]
  }

  private func remove(_ id: String) {
    lock.lock()
    defer { lock.unlock() }
    jobs.removeValue(forKey: id)
  }

  public func definition() -> ModuleDefinition {
    Name("PulseOverlayExport")
    Function("createJob") { () -> String in
      let id = UUID().uuidString
      self.lock.lock()
      defer { self.lock.unlock() }
      self.jobs[id] = OverlayMovieJob()
      return id
    }
    Function("cancel") { (id: String) in self.job(id)?.cancel() }
    Function("progress") { (id: String) in self.job(id)?.progress ?? 0 }
    AsyncFunction("encode") { (id: String, source: String, width: Int, height: Int, frames: [RasterInterval]) async throws -> String in
      guard let job = self.job(id) else { throw CancellationError() }
      defer { self.remove(id) }
      let overlays = try frames.map {
        MovieOverlay(startMs: $0.startMs, endMs: $0.endMs, image: try fileURL($0.uri),
                     x: $0.x, y: $0.y, width: $0.width, height: $0.height)
      }
      let cache = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      let output = cache.appendingPathComponent("pulse-overlay-\(id).mp4")
      do {
        try await job.run(input: try fileURL(source), output: output, width: width, height: height, intervals: overlays)
        return output.absoluteString
      } catch {
        try? FileManager.default.removeItem(at: output)
        throw error
      }
    }
    AsyncFunction("stabilize") { (id: String, source: String, width: Int, height: Int, frames: [CropRecord]) async throws -> String in
      guard let job = self.job(id) else { throw CancellationError() }
      defer { self.remove(id) }
      let output = FileManager.default.temporaryDirectory.appendingPathComponent("pulse-stable-\(id).mp4")
      do {
        try await job.run(input: try fileURL(source), output: output, width: width, height: height, intervals: [], crops: frames.map { StabilizationFrame(ms: $0.ms, x: $0.x, y: $0.y, w: $0.w, angle: $0.angle) })
        return output.absoluteString
      } catch {
        try? FileManager.default.removeItem(at: output)
        throw error
      }
    }
    OnDestroy {
      self.lock.lock()
      let active = self.jobs
      self.jobs.removeAll()
      self.lock.unlock()
      for job in active.values { job.cancel() }
    }
  }
}
