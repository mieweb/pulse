@preconcurrency import AVFoundation
import UIKit

private enum ScannerFailure: LocalizedError {
  case permission, unavailable

  var errorDescription: String? {
    switch self {
    case .permission: return "Allow camera access for Pulse in Settings to scan the Mac’s QR code."
    case .unavailable: return "Camera unavailable. Close any other camera activity and try again."
    }
  }
}

/// Let UIKit size the preview as the stack lays out its children. A sublayer sized
/// from the controller's first layout can keep a zero frame until dismissal.
private final class CameraPreview: UIView {
  override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
  var videoLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
}

/// Scanning inside Pulse keeps a second installed app from claiming the pairing link.
/// The shared invitation parser validates the result before the phone can request pairing.
@MainActor
final class DesktopInviteScanner: UIViewController, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
  private static var scanning = false
  private let camera = AVCaptureSession()
  private let cameraQueue = DispatchQueue(label: "com.mieweb.pulse.desktop-scanner")
  private let preview = CameraPreview()
  private var completion: CheckedContinuation<String?, Error>?

  static func scan(from presenter: @MainActor () -> UIViewController?) async throws -> String? {
    guard !scanning else { throw ScannerFailure.unavailable }
    scanning = true
    defer { scanning = false }
    guard AVCaptureDevice.default(for: .video) != nil else { throw ScannerFailure.unavailable }
    guard await AVCaptureDevice.requestAccess(for: .video) else { throw ScannerFailure.permission }
    guard UIApplication.shared.applicationState != .background else { return nil }
    guard let parent = presenter(), parent.viewIfLoaded?.window != nil,
          !parent.isBeingDismissed, parent.presentedViewController == nil else {
      throw ScannerFailure.unavailable
    }
    return try await withCheckedThrowingContinuation { continuation in
      let scanner = DesktopInviteScanner()
      scanner.modalPresentationStyle = .fullScreen
      scanner.completion = continuation
      parent.present(scanner, animated: true)
    }
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    view.accessibilityViewIsModal = true
    let hint = UILabel()
    hint.text = "Scan the QR code on your Mac"
    hint.textColor = .white
    hint.font = .preferredFont(forTextStyle: .headline)
    hint.adjustsFontForContentSizeCategory = true
    hint.textAlignment = .center
    hint.numberOfLines = 0
    hint.accessibilityTraits.insert(.header)
    preview.videoLayer.videoGravity = .resizeAspectFill
    preview.videoLayer.session = camera
    preview.layer.cornerRadius = 20
    preview.clipsToBounds = true
    var style = UIButton.Configuration.filled()
    style.title = "Cancel"
    style.cornerStyle = .capsule
    style.baseBackgroundColor = .white
    style.baseForegroundColor = .black
    let cancel = UIButton(configuration: style)
    cancel.addTarget(self, action: #selector(cancelScan), for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [hint, preview, cancel])
    stack.axis = .vertical
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -16),
      stack.topAnchor.constraint(equalTo: safe.topAnchor, constant: 12),
      stack.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -12),
      cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 52),
    ])
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(cancelScan),
                       name: UIApplication.didEnterBackgroundNotification, object: nil)
    for name in [AVCaptureSession.runtimeErrorNotification, AVCaptureSession.wasInterruptedNotification] {
      center.addObserver(self, selector: #selector(cameraFailed), name: name, object: camera)
    }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard completion != nil else { return }
    cameraQueue.async { [camera, weak self] in
      guard let self else { return }
      let output = AVCaptureMetadataOutput()
      guard let device = AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device),
            camera.canAddInput(input) else { return self.cameraFailed() }
      camera.addInput(input)
      guard camera.canAddOutput(output) else { return self.cameraFailed() }
      camera.addOutput(output)
      guard output.availableMetadataObjectTypes.contains(.qr) else { return self.cameraFailed() }
      output.setMetadataObjectsDelegate(self, queue: .main)
      output.metadataObjectTypes = [.qr]
      camera.startRunning()
      if !camera.isRunning { self.cameraFailed() }
    }
  }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
                      from connection: AVCaptureConnection) {
    for case let code as AVMetadataMachineReadableCodeObject in objects {
      guard let raw = code.stringValue,
            raw.range(of: "^pulsecam://desktop(?:[/?#]|$)", options: [.regularExpression, .caseInsensitive]) != nil
      else { continue }
      finish(.success(raw))
      return
    }
  }

  @objc nonisolated private func cameraFailed() {
    Task { @MainActor in self.finish(.failure(ScannerFailure.unavailable)) }
  }

  @objc private func cancelScan() { finish(.success(nil)) }

  override func accessibilityPerformEscape() -> Bool {
    cancelScan()
    return true
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    cancelScan()
  }

  private func finish(_ result: Result<String?, Error>) {
    guard let completion else { return }
    self.completion = nil
    NotificationCenter.default.removeObserver(self)
    cameraQueue.async { [camera] in camera.stopRunning() }
    if presentingViewController != nil && !isBeingDismissed {
      dismiss(animated: true) { completion.resume(with: result) }
    } else {
      completion.resume(with: result)
    }
  }
}
