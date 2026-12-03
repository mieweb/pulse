import AVKit
import ExpoModulesCore
import LockedCameraCapture

/// The intent can arrive before React Native starts or while the library is migrating.
@MainActor
public enum PulseCameraLaunch {
  private static var pending = false
  fileprivate nonisolated static let notification = Notification.Name("PulseCameraLaunchRequested")

  public static func request() {
    pending = true
    NotificationCenter.default.post(name: notification, object: nil)
  }

  fileprivate static func take() -> Bool {
    defer { pending = false }
    return pending
  }
}

public final class PulseCameraActivitySubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    guard #available(iOS 18.0, *),
          userActivity.activityType == NSUserActivityTypeLockedCameraCapture else { return false }
    PulseCameraLaunch.request()
    return true
  }
}

public final class PulseCameraLauncherModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PulseCameraLauncher")
    Events("onLaunchRequested")

    OnCreate {
      NotificationCenter.default.addObserver(
        self, selector: #selector(self.requested), name: PulseCameraLaunch.notification, object: nil
      )
    }
    OnDestroy { NotificationCenter.default.removeObserver(self) }

    AsyncFunction("takeLaunchRequest") { () async -> Bool in
      await PulseCameraLaunch.take()
    }

    View(PulseCameraShutterView.self) {
      Events("onShutter")
    }
  }

  @objc private func requested() { sendEvent("onLaunchRequested", [:]) }
}

/// Mounted only over the live standalone viewfinder while its on-screen shutter is enabled.
final class PulseCameraShutterView: ExpoView {
  let onShutter = EventDispatcher()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    if #available(iOS 17.2, *) {
      addInteraction(AVCaptureEventInteraction { [weak self] event in
        if event.phase == .ended { self?.onShutter() }
      })
    }
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }
}
