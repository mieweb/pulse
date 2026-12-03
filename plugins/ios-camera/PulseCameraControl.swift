import SwiftUI
import WidgetKit

@main
struct PulseCameraWidgets: WidgetBundle {
  var body: some Widget { PulseCameraControl() }
}

struct PulseCameraControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.mieweb.pulse.camera") {
      ControlWidgetButton(action: PulseCameraIntent()) {
        Label("Pulse Camera", image: "PulseMark")
      }
    }
    .displayName("Pulse Camera")
    .description("Open Pulse to record a video.")
  }
}
