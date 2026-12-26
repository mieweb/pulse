import AppKit
import SwiftUI

// File identity is checked again after the user picks a destination. A new file
// dropped at the same path must never inherit the earlier confirmation.
struct DesktopRecording: Equatable {
  let url: URL
  let identity: String

  init?(_ url: URL) {
    var fields = stat()
    guard url.isFileURL, url.path == url.resolvingSymlinksInPath().path,
          lstat(url.path, &fields) == 0, fields.st_mode & S_IFMT == S_IFREG,
          fields.st_size > 0 else { return nil }
    self.url = url
    // Keep inode and nanosecond precision across the JSON boundary. The service
    // compares this identity with the file descriptor it actually copies from.
    let time = fields.st_mtimespec
    self.identity = "\(fields.st_dev):\(fields.st_ino):\(fields.st_size):\(time.tv_sec):\(time.tv_nsec)"
  }
}

@MainActor
final class RecordingHandoff: ObservableObject {
  struct Destination: Identifiable {
    let id, title, owner: String
    var name: String { title.isEmpty ? "Untitled" : title }
  }
  @Published private(set) var clip: DesktopRecording?
  @Published private(set) var saving = false
  @Published private(set) var error: String?
  @Published var destination: Destination?

  func offer(_ recording: DesktopRecording) -> Bool {
    guard clip == nil else { return false }
    clip = recording
    return true
  }

  func confirm(_ recording: DesktopRecording, target: Destination, selected: String?) -> Bool {
    guard !saving, clip == recording else { return false }
    guard selected == target.id else {
      error = "The selected Pulse changed. Choose the destination again."
      return false
    }
    guard DesktopRecording(recording.url) == recording else {
      error = "The original recording changed. Cancel and choose the clip again."
      return false
    }
    error = nil
    saving = true
    return true
  }

  func finished(_ message: String?) {
    saving = false
    if let message { error = message } else { cancel() }
  }

  func cancel() {
    guard !saving else { return }
    clip = nil
    destination = nil
    error = nil
  }
}

// The Tauri main loop owns the application. One reusable native editor window
// can go away without interrupting hosting, or splitting the service in two.
@MainActor
private final class SharedWindow: NSObject, NSWindowDelegate {
  static let instance = SharedWindow()
  private var library: SharedLibrary?
  private var window: NSWindow?
  private static let legacyID = "com.mieweb.pulse.nearby"

  override init() {
    super.init()
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(otherAppStarted(_:)),
      name: NSWorkspace.didLaunchApplicationNotification, object: nil)
  }

  @objc private func otherAppStarted(_ note: Notification) {
    guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
          app.bundleIdentifier == Self.legacyID, library != nil else { return }
    // Old builds predate the library lock. Do not let them race the new writer.
    stop()
    let alert = NSAlert()
    alert.messageText = "Shared Pulses closed because Pulse Nearby opened."
    alert.informativeText = "Quit Pulse Nearby before reopening Shared Pulses in Pulse Desktop."
    alert.runModal()
  }

  func show(_ path: UnsafePointer<CChar>?) -> Int32 {
    guard NSRunningApplication.runningApplications(withBundleIdentifier: Self.legacyID).isEmpty
      else { return 1 }
    let library = self.library ?? SharedLibrary()
    if let path {
      guard let text = String(validatingUTF8: path), text.hasPrefix("/"),
            let clip = DesktopRecording(URL(fileURLWithPath: text)) else { return 3 }
      guard window?.attachedSheet == nil, library.handoff.offer(clip) else {
        window?.makeKeyAndOrderFront(nil)
        return 2
      }
    }
    if self.library == nil {
      self.library = library
      library.start()
    }
    if window == nil {
      let panel = NSWindow(contentViewController: NSHostingController(rootView: library.view))
      panel.styleMask = [.titled, .closable, .miniaturizable, .resizable]
      panel.title = "Shared Pulses"
      panel.setContentSize(NSSize(width: 1160, height: 750))
      panel.center()
      panel.isReleasedWhenClosed = false
      panel.delegate = self
      window = panel
    }
    window?.makeKeyAndOrderFront(nil)
    return 0
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    library?.handoff.saving != true && sender.attachedSheet == nil
  }

  func windowWillClose(_ notification: Notification) {
    library?.handoff.cancel()
    window = nil
  }

  func stop() {
    window?.close()
    library?.stop()
    library = nil
  }
}

// Synchronous calls from the host's main thread. The optional path is borrowed
// for this call only. A zero return acknowledges presentation, never an import.
@_cdecl("pulse_shared_open_v1")
@MainActor public func pulseSharedOpen(_ path: UnsafePointer<CChar>?) -> Int32 {
  SharedWindow.instance.show(path)
}

@_cdecl("pulse_shared_stop_v1")
@MainActor public func pulseSharedStop() {
  SharedWindow.instance.stop()
}
