import WidgetKit

enum PulseQuickCapture {
  static let widgetKind = "com.mieweb.pulse.recorder-widget"
  static let controlKind = "com.mieweb.pulse.camera"

  // ControlInfo identifies the control, but doesn't report its placement in iOS.
  static func configured() async -> Bool? {
    guard #available(iOS 18.0, *) else { return nil }

    let widgets = try? await WidgetCenter.shared.currentConfigurations()
    if widgets?.contains(where: { $0.kind == widgetKind }) == true { return true }

    let controls = try? await ControlCenter.shared.currentControls()
    if controls?.contains(where: { $0.kind == controlKind }) == true { return true }

    return widgets != nil && controls != nil ? false : nil
  }
}
