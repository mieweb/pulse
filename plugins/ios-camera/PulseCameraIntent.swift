import AppIntents

#if PULSE_CAMERA_HOST
internal import PulseCameraCapture
#endif

@available(iOS 18.0, *)
struct PulseCameraIntent: CameraCaptureIntent {
  static let title: LocalizedStringResource = "Open Pulse Camera"
  static let description = IntentDescription("Open the Pulse video recorder.")

  @MainActor
  func perform() async throws -> some IntentResult {
    #if PULSE_CAMERA_HOST
    PulseCameraLaunch.request()
    #endif
    return .result()
  }
}
