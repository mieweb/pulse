import ExpoModulesCore
import Foundation

private struct DepartureRegion: Record {
  @Field var startMs: Double = 0
  @Field var endMs: Double = 0
  @Field var includeMotion = false
  @Field var includeReferences = false
  @Field var referenceMs: Double = 0
  @Field var x: Double = 0
  @Field var y: Double = 0
}

public final class PulseCalloutDetectorModule: Module {
  private let queue = DispatchQueue(label: "pulse.callout.analysis", qos: .utility)
  private let lock = NSLock()
  private var request = 0
  private var trackingRequest = 0

  private func replaceTrackingRequest() -> Int {
    lock.lock()
    defer { lock.unlock() }
    trackingRequest += 1
    return trackingRequest
  }

  private func isTracking(_ id: Int) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return trackingRequest == id
  }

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
    Constant("supportsSceneMotion") { true }
    Constant("supportsReferenceFrames") { true }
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
    Function("replaceTrackingRequest") { self.replaceTrackingRequest() }
    AsyncFunction("trackTarget") { (id: Int, uri: String, region: DepartureRegion, promise: Promise) in
      self.queue.async {
        do {
          guard let url = URL(string: uri), url.isFileURL else { throw SpotlightError.invalid }
          let samples = try SpotlightVideo.track(url, from: region.startMs, to: region.endMs,
              reference: region.referenceMs, x: region.x, y: region.y, current: { self.isTracking(id) }, includeReferences: region.includeReferences, includeMotion: region.includeMotion)
          guard self.isTracking(id) else { throw SpotlightError.cancelled }
          promise.resolve(samples)
        } catch {
          promise.reject("ERR_SPOTLIGHT", error.localizedDescription)
        }
      }
    }
    OnDestroy {
      _ = self.replaceRequest()
      _ = self.replaceTrackingRequest()
    }
  }
}
