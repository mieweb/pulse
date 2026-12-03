import AppIntents

#if PULSE_CAMERA_HOST
internal import PulseCameraCapture
#endif

// iOS selects the capture extension or the containing app for this control at launch.
@available(iOS 18.0, *)
struct PulseLockScreenCaptureIntent: CameraCaptureIntent {
  static let title: LocalizedStringResource = "Capture a Pulse beat"

  @MainActor
  func perform() async throws -> some IntentResult {
    #if PULSE_CAMERA_HOST
    PulseCameraLaunch.request()
    #endif
    return .result()
  }
}

// Keep the existing Shortcuts action and its saved destination parameter.
@available(iOS 18.0, *)
enum PulseCameraDestination: String, AppEnum {
  case recorder

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Pulse screen"
  static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [.recorder: "Recorder"]
}

@available(iOS 18.0, *)
struct PulseCameraIntent: OpenIntent {
  static let title: LocalizedStringResource = "Open Pulse Camera"
  static let description = IntentDescription("Open the Pulse video recorder.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  static let openAppWhenRun = true

  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground(.immediate) }

  @Parameter(title: "Destination", default: .recorder)
  var target: PulseCameraDestination

  @MainActor
  func perform() async throws -> some IntentResult {
    #if PULSE_CAMERA_HOST
    PulseCameraLaunch.request()
    #endif
    return .result()
  }
}

#if PULSE_CAMERA_HOST
@available(iOS 18.0, *)
struct PulseAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: PulseCameraIntent(),
      phrases: ["Open \(.applicationName) recorder"],
      shortTitle: "Open Pulse Recorder",
      systemImageName: "video.fill"
    )
  }
}
#endif
