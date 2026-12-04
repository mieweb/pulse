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
//
// Adding or removing a control while the system's Camera Control overlay presents it can stall
// AVFoundation's capture-graph rebuild for good: the session never reconfigures again, so no
// later recording starts or finishes (iPhone 17 Pro Max, iOS 26.5). Session control changes wait
// until the overlay closes. Its callbacks and every change run on the session queue.
@available(iOS 18.0, *)
private final class PickerControlsDelegate: NSObject, AVCaptureSessionControlsDelegate {
  static let shared = PickerControlsDelegate()
  private var active = Set<ObjectIdentifier>()
  private var deferred: [ObjectIdentifier: [() -> Void]] = [:]

  /// Runs `change` now, or once this session's controls overlay closes.
  func whenInactive(_ session: AVCaptureSession, _ change: @escaping () -> Void) {
    let id = ObjectIdentifier(session)
    guard session.controlsDelegate === self, active.contains(id) else { return change() }
    deferred[id, default: []].append(change)
  }

  func sessionControlsDidBecomeActive(_ session: AVCaptureSession) {
    active.insert(ObjectIdentifier(session))
  }

  func sessionControlsDidBecomeInactive(_ session: AVCaptureSession) {
    let id = ObjectIdentifier(session)
    active.remove(id)
    for change in deferred.removeValue(forKey: id) ?? [] { change() }
  }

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
  private var pendingChanges = 0

  init(session: AVCaptureSession, queue: DispatchQueue, selected: @escaping Selected) {
    self.session = session
    self.queue = queue
    self.selected = selected
  }

  func update(_ props: InsertionPickerProps?, generation: Int) {
    // Use VisionCamera's capture queue for both AVFoundation configuration and picker actions.
    queue.async {
      self.generation = generation
      // A step on the attached picker leaves the session alone. Anything that adds or removes
      // a control waits for the overlay to close, and later updates queue behind it in order.
      if self.pendingChanges == 0, self.isSelectionOnly(props) { return self.apply(props) }
      self.pendingChanges += 1
      PickerControlsDelegate.shared.whenInactive(self.session) {
        self.pendingChanges -= 1
        self.apply(props)
      }
    }
  }

  private func isSelectionOnly(_ props: InsertionPickerProps?) -> Bool {
    guard let props, picker != nil, let prior = rendered else { return false }
    return props.titles.indices.contains(props.selectedIndex) && prior.revision == props.revision
      && prior.titles == props.titles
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
