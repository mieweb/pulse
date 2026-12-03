import SwiftUI
import WidgetKit

@main
struct PulseCameraWidgets: WidgetBundle {
  var body: some Widget {
    PulseRecorderAccessory()
    PulseCameraControl()
  }
}

private struct RecorderIconProvider: TimelineProvider {
  struct Entry: TimelineEntry {
    let date = Date()
  }

  func placeholder(in context: Context) -> Entry { Entry() }

  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
    completion(Entry())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    completion(Timeline(entries: [Entry()], policy: .never))
  }
}

private struct PulseRecorderAccessory: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "com.mieweb.pulse.recorder-widget", provider: RecorderIconProvider()) { _ in
      ZStack {
        AccessoryWidgetBackground()
        Image("PulseMark")
          .font(.title)
          .widgetAccentable()
      }
      .containerBackground(.clear, for: .widget)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("Open Pulse recorder")
      .widgetURL(URL(string: "pulsecam:///recorder"))
    }
    .configurationDisplayName("Pulse Camera")
    .description("Open Pulse to record a video.")
    .supportedFamilies([.accessoryCircular])
  }
}

struct PulseCameraControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.mieweb.pulse.camera") {
      ControlWidgetButton(action: PulseLockScreenCaptureIntent()) {
        Label("Pulse Camera", image: "PulseMark")
      }
    }
    .displayName("Pulse Camera")
    .description("Open Pulse to record a video.")
  }
}
