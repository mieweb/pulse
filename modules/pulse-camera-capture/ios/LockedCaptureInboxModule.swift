import ExpoModulesCore
import Foundation
import LockedCameraCapture

public final class LockedCaptureInboxModule: Module {
  private var updates: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("LockedCaptureInbox")
    Events("onSessionsChanged")

    AsyncFunction("sessions") { () -> [String] in
      guard #available(iOS 18.0, *) else { return [] }
      return LockedCameraCaptureManager.shared.sessionContentURLs.map(\.absoluteString)
    }

    // Only acknowledge the snapshot that JS imported. iOS deletes the whole directory.
    AsyncFunction("acknowledge") { (sessionURL: String, files: [String]) async throws in
      guard #available(iOS 18.0, *) else { return }
      let manager = LockedCameraCaptureManager.shared
      guard let url = manager.sessionContentURLs.first(where: { $0.absoluteString == sessionURL }) else {
        // The device may have relocked during the import. Keep its receipt until iOS
        // confirms invalidation so the next unlock can safely retry.
        throw CocoaError(.fileReadNoSuchFile)
      }
      var current = try FileManager.default.contentsOfDirectory(atPath: url.path)
      if current.contains("Recording") {
        let recording = url.appendingPathComponent("Recording", isDirectory: true)
        current += try FileManager.default.contentsOfDirectory(atPath: recording.path).map { "Recording/" + $0 }
      }
      guard Set(current) == Set(files) else {
        throw NSError(domain: "PulseCameraCapture", code: 1, userInfo: [
          NSLocalizedDescriptionKey: "The locked camera session changed before it could be cleared."
        ])
      }
      try await manager.invalidateSessionContent(at: url)
    }

    OnStartObserving { [weak self] in
      guard #available(iOS 18.0, *) else { return }
      self?.updates = Task { [weak self] in
        for await update in LockedCameraCaptureManager.shared.sessionContentUpdates {
          guard !Task.isCancelled else { return }
          switch update {
          case .initial, .added: self?.sendEvent("onSessionsChanged")
          default: break
          }
        }
      }
    }
    OnStopObserving { updates?.cancel() }
    OnDestroy { updates?.cancel() }
  }
}
