import ExpoModulesCore
import Foundation

private struct DepartureRegion: Record {
  @Field var startMs: Double = 0
  @Field var endMs: Double = 0
  @Field var x: Double = 0
  @Field var y: Double = 0
}

public final class PulseCalloutDetectorModule: Module {
  private let queue = DispatchQueue(label: "pulse.callout.analysis", qos: .utility)
  private let lock = NSLock()
  private var request = 0

  private func replaceRequest() -> Int {
    lock.lock()
    defer { lock.unlock() }
    request += 1
    return request
  }

  private func isCurrent(_ id: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return request == id
  }

  public func definition() -> ModuleDefinition {
    Name("PulseCalloutDetector")
    Function("replaceRequest") { self.replaceRequest() }
    AsyncFunction("detectDeparture") { (id: Int, uri: String, region: DepartureRegion, promise: Promise) in
      self.queue.async {
        guard self.isCurrent(id), let url = URL(string: uri), url.isFileURL else {
          promise.resolve(nil)
          return
        }
        let end = CalloutDeparture.find(in: url, startMs: region.startMs, endMs: region.endMs,
                                       x: region.x, y: region.y, current: { self.isCurrent(id) })
        promise.resolve(self.isCurrent(id) ? end : nil)
      }
    }
    OnDestroy { _ = self.replaceRequest() }
  }
}
