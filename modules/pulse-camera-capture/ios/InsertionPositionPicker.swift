import AVFoundation
import ExpoModulesCore

struct InsertionPickerProps: Record {
  @Field var titles: [String] = []
  @Field var revision: String = ""
  @Field var selectedIndex: Int = 0
  @Field var selectionId: Int?
}

protocol InsertionPickerBinding: AnyObject {
  var session: AVCaptureSession { get }
  func update(_ props: InsertionPickerProps?, generation: Int)
}

// Apple requires a controls delegate, including for custom pickers. If another client has
// already supplied one, keep it. The shared fallback stays alive for any controls left over.
@available(iOS 18.0, *)
private final class PickerControlsDelegate: NSObject, AVCaptureSessionControlsDelegate {
  static let shared = PickerControlsDelegate()
  func sessionControlsDidBecomeActive(_ session: AVCaptureSession) {}
  func sessionControlsDidBecomeInactive(_ session: AVCaptureSession) {}
  func sessionControlsWillEnterFullscreenAppearance(_ session: AVCaptureSession) {}
  func sessionControlsWillExitFullscreenAppearance(_ session: AVCaptureSession) {}
}

@available(iOS 18.0, *)
final class InsertionPositionPicker: InsertionPickerBinding {
  typealias Selected = (InsertionPickerBinding, String, Int, Int, Int) -> Void
  let session: AVCaptureSession
  private let queue: DispatchQueue
  private let selected: Selected
  private var picker: AVCaptureIndexPicker?
  private var rendered: InsertionPickerProps?
  private var effectiveIndex = 0
  private var lastSelectionId = 0
  private var generation = 0

  init(session: AVCaptureSession, queue: DispatchQueue, selected: @escaping Selected) {
    self.session = session
    self.queue = queue
    self.selected = selected
  }

  func update(_ props: InsertionPickerProps?, generation: Int) {
    // Use VisionCamera's capture queue for both AVFoundation configuration and picker actions.
    queue.async {
      self.generation = generation
      self.apply(props)
    }
  }

  private func apply(_ props: InsertionPickerProps?) {
    guard let props, props.titles.indices.contains(props.selectedIndex), session.supportsControls else {
      removePicker()
      return
    }
    if let picker, let prior = rendered, prior.revision == props.revision, prior.titles == props.titles {
      rendered = props
      guard prior.selectedIndex != props.selectedIndex || prior.selectionId != props.selectionId else { return }
      // React can acknowledge a previous step after the finger has already slid further.
      if let acknowledged = props.selectionId, acknowledged < lastSelectionId { return }
      effectiveIndex = props.selectedIndex
      if picker.selectedIndex != effectiveIndex { picker.selectedIndex = effectiveIndex }
      return
    }

    removePicker()
    let picker = AVCaptureIndexPicker("Insert Position", symbolName: "film",
                                      localizedIndexTitles: props.titles)
    picker.setActionQueue(queue) { [weak self, weak picker] index in
      guard let self, let picker, self.picker === picker, picker.selectedIndex == index,
            self.effectiveIndex != index else { return }
      self.effectiveIndex = index
      self.lastSelectionId += 1
      let id = self.lastSelectionId
      let generation = self.generation
      DispatchQueue.main.async { self.selected(self, props.revision, index, id, generation) }
    }
    effectiveIndex = props.selectedIndex
    picker.selectedIndex = effectiveIndex
    guard session.canAddControl(picker) else { return }
    if session.controlsDelegate == nil {
      session.setControlsDelegate(PickerControlsDelegate.shared, queue: queue)
    }
    session.addControl(picker)
    self.picker = picker
    rendered = props
  }

  private func removePicker() {
    guard let picker else { return }
    self.picker = nil
    rendered = nil
    if session.controls.contains(where: { $0 === picker }) { session.removeControl(picker) }
    if session.controls.isEmpty, session.controlsDelegate === PickerControlsDelegate.shared {
      session.setControlsDelegate(nil, queue: nil)
    }
  }
}
