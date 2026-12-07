import AVFoundation
import AVKit
import ExpoModulesCore
import LockedCameraCapture

/// The intent can arrive before React Native starts or while the library is migrating.
@MainActor
public enum PulseCameraLaunch {
  private static var pending: String?
  fileprivate nonisolated static let notification = Notification.Name("PulseCameraLaunchRequested")

  public static func request() {
    request("recorder")
  }

  fileprivate static func request(_ destination: String) {
    pending = destination
    NotificationCenter.default.post(name: notification, object: nil)
  }

  fileprivate static func take() -> String? {
    defer { pending = nil }
    return pending
  }
}

public final class PulseLockedCameraActivitySubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    guard #available(iOS 18.0, *), userActivity.activityType == NSUserActivityTypeLockedCameraCapture
    else { return false }
    PulseCameraLaunch.request(userActivity.userInfo?["destination"] as? String == "recorder" ? "recorder" : "library")
    return true
  }
}

public final class PulseCameraLauncherModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PulseCameraLauncher")
    Events("onLaunchRequested")

    Constant("setupExtensionNames") {
      let directories = [
        Bundle.main.builtInPlugInsURL,
        Bundle.main.bundleURL.appendingPathComponent("Extensions", isDirectory: true),
      ]
      return directories.compactMap { $0 }.flatMap {
        (try? FileManager.default.contentsOfDirectory(atPath: $0.path)) ?? []
      }
    }
    Function("supportsCameraControl") {
      guard #available(iOS 18.0, *) else { return false }
      return AVCaptureSession().supportsControls
    }
    AsyncFunction("quickCaptureConfigured") { () async -> Bool? in
      await PulseQuickCapture.configured()
    }
    #if targetEnvironment(simulator)
    // uname reports the host architecture here. The simulator supplies the modeled hardware ID.
    Constant("simulatedModelId") { ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] }
    #endif

    OnCreate {
      NotificationCenter.default.addObserver(
        self, selector: #selector(self.requested), name: PulseCameraLaunch.notification, object: nil
      )
    }
    OnDestroy { NotificationCenter.default.removeObserver(self) }

    // A Lock Screen widget tap while Pulse is open follows the same route as the control intent.
    AsyncFunction("requestLaunch") { () async in await PulseCameraLaunch.request() }

    AsyncFunction("takeLaunchRequest") { () async -> String? in
      await PulseCameraLaunch.take()
    }

    Function("activeProject") { PulseScreenBeatInbox.shared()?.project }
    Function("selectProject") { (project: String?) in
      PulseScreenBeatInbox.shared()?.selectProject(project)
    }
    Function("prepareScreenBeat") { (project: String, anchor: String, mic: Bool, expires: Double) in
      PulseScreenBeatInbox.shared()?.prepare(project: project, anchor: anchor, mic: mic, expires: expires)
    }
    Function("isScreenBeatFinishing") { PulseScreenBeatInbox.shared()?.isFinishing ?? false }
    Function("waitingScreenBeats") { () throws -> [[String: Any]] in
      try PulseScreenBeatInbox.shared()?.waiting() ?? []
    }
    Function("acknowledgeLegacyScreenBeat") { (path: String) throws -> Void in
      try PulseScreenBeatInbox.shared()?.acknowledgeLegacyCopy(path)
    }
    Function("acknowledgeScreenBeat") { (id: String) throws -> Void in
      try PulseScreenBeatInbox.shared()?.acknowledge(id)
    }

    View(PulseCameraShutterView.self) {
      Events("onShutter", "onHoldStart", "onHoldEnd", "onInsertionSelected")
      Prop("holdDurationMs") { (view, duration: Double) in view.holdDurationMs = duration }
      Prop("cameraViewTag") { (view, tag: Int?) in view.cameraViewTag = tag }
      Prop("insertionPicker") { (view, props: InsertionPickerProps?) in view.insertionPicker = props }
      OnViewDidUpdateProps { view in view.updatePicker() }
    }
  }

  @objc private func requested() { sendEvent("onLaunchRequested", [:]) }
}

/// Mounted only over the live standalone viewfinder while its on-screen shutter is enabled.
final class PulseCameraShutterView: ExpoView {
  let onShutter = EventDispatcher()
  let onHoldStart = EventDispatcher()
  let onHoldEnd = EventDispatcher()
  let onInsertionSelected = EventDispatcher()
  var cameraViewTag: Int?
  var insertionPicker: InsertionPickerProps? {
    didSet {
      if insertionPicker?.revision != oldValue?.revision || insertionPicker?.titles != oldValue?.titles {
        // Invalidate callbacks already en route to main, even if this clip order returns later.
        unbindPicker()
      } else if insertionPicker?.selectionId == nil, insertionPicker?.selectedIndex != oldValue?.selectedIndex {
        pickerSelectionGeneration += 1
      }
    }
  }
  private var pickerBinding: InsertionPickerBinding?
  private var pickerSelectionGeneration = 0
  private var press = HardwareShutterPress()
  var holdDurationMs: Double = 0 {
    didSet { updateInteraction() }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    if #available(iOS 17.2, *) {
      let interaction = AVCaptureEventInteraction { [weak self] event in self?.handle(event.phase) }
      interaction.isEnabled = false
      addInteraction(interaction)
      let center = NotificationCenter.default
      for name in [UIScene.willDeactivateNotification, UIScene.didActivateNotification] {
        center.addObserver(self, selector: #selector(sceneChanged(_:)), name: name, object: nil)
      }
      center.addObserver(self, selector: #selector(previewChanged), name: .init("VisionCamera.previewSessionDidChange"), object: nil)
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateInteraction()
    updatePicker()
  }

  @objc private func sceneChanged(_ note: Notification) {
    guard let scene = note.object as? UIScene, scene === window?.windowScene else { return }
    let deactivating = note.name == UIScene.willDeactivateNotification
    updateInteraction(deactivating: deactivating)
    if deactivating { unbindPicker() } else { updatePicker() }
  }

  @objc private func previewChanged() { updatePicker() }

  private func unbindPicker() {
    pickerBinding?.update(nil, generation: pickerSelectionGeneration)
    pickerBinding = nil
  }

  func updatePicker() {
    guard #available(iOS 18.0, *), canCapture, let props = insertionPicker,
          props.titles.indices.contains(props.selectedIndex), let cameraViewTag,
          let preview = appContext?.findView(withTag: cameraViewTag, ofType: UIView.self)
    else { unbindPicker(); return }

    // The scoped VisionCamera patch replies synchronously on main for this specific React
    // preview. A session replacement or front/back reconfiguration refreshes the binding.
    var attached: AVCaptureSession?
    let reply: (AVCaptureSession, DispatchQueue) -> Void = { session, queue in
      attached = session
      if self.pickerBinding?.session !== session {
        self.unbindPicker()
        self.pickerBinding = InsertionPositionPicker(session: session, queue: queue) {
          [weak self] binding, revision, index, selectionId, generation in
          guard let self, self.pickerBinding === binding, self.canCapture,
                self.insertionPicker?.revision == revision, self.pickerSelectionGeneration == generation else { return }
          self.onInsertionSelected(["revision": revision, "index": index, "selectionId": selectionId])
        }
      }
      self.pickerBinding?.update(props, generation: self.pickerSelectionGeneration)
    }
    NotificationCenter.default.post(name: .init("VisionCamera.requestPreviewSession"),
                                    object: preview, userInfo: ["reply": reply])
    if attached == nil { unbindPicker() }
  }

  private var canCapture: Bool {
    window?.windowScene?.activationState == .foregroundActive &&
      holdDurationMs.isFinite && holdDurationMs > 0
  }

  private func updateInteraction(deactivating: Bool = false) {
    guard #available(iOS 17.2, *),
          let interaction = interactions.compactMap({ $0 as? AVCaptureEventInteraction }).first
    else { return }
    let enabled = !deactivating && canCapture
    if !enabled { finish(cancelled: true) }
    interaction.isEnabled = enabled
  }

  @available(iOS 17.2, *)
  func handle(_ phase: AVCaptureEventPhase) {
    switch phase {
    case .began:
      guard canCapture else { return }
      let deadline = DispatchTime.now() + holdDurationMs / 1000
      guard press.begin(deadline: deadline) else { return }
      DispatchQueue.main.asyncAfter(deadline: deadline) { [weak self] in
        guard let self, self.canCapture, self.press.recognizeHold(deadline: deadline) else { return }
        self.onHoldStart()
      }
    case .ended: finish(cancelled: !canCapture)
    case .cancelled: finish(cancelled: true)
    @unknown default: finish(cancelled: true)
    }
  }

  private func finish(cancelled: Bool) {
    switch press.finish(at: .now(), cancelled: cancelled) {
    case .tap: onShutter()
    case .holdEnd: onHoldEnd()
    case nil: break
    }
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }
}
