import AppKit
import AVKit
import SwiftUI
import UniformTypeIdentifiers

private struct Snapshot: Decodable {
  var projects: [Project] = []
  var current: Session?
  var error: String?
  var fatal: Bool?
}

private struct Project: Decodable, Identifiable {
  let id, title, owner: String
}

private struct Session: Decodable, Identifiable {
  let id, owner, role, status: String
  let host, folder: String?
  let left: Bool
  let recovered: Bool?
  let hosting, canUndo, canRedo: Bool
  let peers: [Peer]
  let revision: Revision

  struct Peer: Decodable {
    let channel, name, role: String
    let connected: Bool
  }
  struct Revision: Decodable {
    let title, version: String
    let beats: [Beat]
  }
}

private struct Beat: Decodable, Identifiable {
  let id, title, caption, assetId: String
  let sourceDurationMs, startMs, endMs, durationMs: Double
  let conflicts: [Cut]
  let uri: String?
  let bounds: Bounds?
  let preview: PreviewSettings
  var window: PreviewWindow {
    PreviewWindow(beatId: id, assetId: assetId, start: startMs, end: endMs, speed: preview.speed)
  }

  struct Bounds: Decodable, Equatable {
    let startMs, endMs: Double
    let locked: Bool
  }

  struct Cut: Decodable, Equatable {
    let startMs, endMs: Double
  }
}

struct EditorFocus: Decodable, Equatable {
  var activity: String
  var beatId, assetId: String?
  var sourceMs: Double?

  var fields: [String: Any] {
    var fields: [String: Any] = ["activity": activity]
    if let beatId, let assetId {
      fields["beatId"] = beatId
      fields["assetId"] = assetId
      fields["sourceMs"] = sourceMs
    }
    return fields
  }

  var label: String {
    switch activity {
    case "playing": return "Playing"
    case "trimming": return "Trimming"
    case "captions": return "Editing captions"
    case "editing": return "Editing"
    case "scrubbing": return "Scrubbing"
    default: return "Viewing"
    }
  }
}

// AVKit plays a single trimmed, speed-adjusted composition. Exchange original
// source time, and never seek to a replacement asset or outside the local cut.
struct PreviewWindow: Equatable {
  let beatId, assetId: String
  let start, end, speed: Double

  func position(_ focus: EditorFocus) -> Double? {
    guard focus.beatId == beatId, focus.assetId == assetId,
          let ms = focus.sourceMs, ms >= start, ms < end else { return nil }
    return (ms - start) / speed
  }

  func focus(_ activity: String, position: Double?) -> EditorFocus {
    var result = EditorFocus(activity: activity, beatId: beatId, assetId: assetId)
    if let position, position.isFinite, position >= 0 {
      let source = start + position * speed
      if source >= start, source < end { result.sourceMs = source }
    }
    return result
  }
}

private struct RoomActivity: Decodable {
  let project: String
  let here: [Editor]
  let events: [Event]

  struct Editor: Decodable, Identifiable {
    let id, name, initial, color: String
    let focus: EditorFocus
    var tint: Color {
      let rgb = Int(color.dropFirst(), radix: 16) ?? 0xbdbdbd
      return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255,
                   blue: Double(rgb & 255) / 255)
    }
  }
  struct Event: Decodable, Identifiable {
    let id, name, action: String
    let at: Double
  }
}

// Only the avatars, their popover and each beat's dots observe playhead updates.
@MainActor
private final class RoomPeople: ObservableObject {
  @Published var activity: RoomActivity?
}

private func timecode(_ milliseconds: Double) -> String {
  let ms = Int(clamping: Int64(exactly: milliseconds.rounded()) ?? 0)
  return String(format: "%ld:%02ld.%03ld", ms / 60_000, ms / 1000 % 60, ms % 1000)
}

func pictureDurationMs(_ asset: AVAsset) async throws -> Double {
  // The container can keep playing audio after the last picture.
  guard let video = try await asset.loadTracks(withMediaType: .video).first else {
    throw CocoaError(.fileReadCorruptFile)
  }
  let ms = try await video.load(.timeRange).duration.seconds * 1000
  guard ms.isFinite, ms > 0 else { throw CocoaError(.fileReadCorruptFile) }
  return ms
}

struct PreviewSettings: Decodable {
  let muted: Bool
  let speed: Double
  let unavailable: String?
}

// Give AVKit only the edited interval. Its seek, replay, rate and volume controls
// must not reveal a trimmed section or restore audio that an editor muted.
func previewComposition(_ asset: AVAsset, start: Double, end: Double,
                        settings: PreviewSettings) async throws -> AVMutableComposition {
  let invalid = CocoaError(.fileReadCorruptFile)
  guard settings.unavailable == nil, (0.25...4).contains(settings.speed),
        start.isFinite, end.isFinite, start >= 0, end > start,
        let video = try await asset.loadTracks(withMediaType: .video).first else { throw invalid }
  let source = try await video.load(.timeRange)
  // Probes can round a recording's duration to the nearest millisecond.
  guard end <= source.duration.seconds * 1000 + 1 else { throw invalid }
  let from = source.start + CMTime(seconds: start / 1000, preferredTimescale: 60_000)
  let to = min(source.end, source.start + CMTime(seconds: end / 1000, preferredTimescale: 60_000))
  guard to > from else { throw invalid }
  let range = CMTimeRange(start: from, end: to)
  let cut = AVMutableComposition()
  func insert(_ track: AVAssetTrack, _ type: AVMediaType, _ part: CMTimeRange) throws -> AVMutableCompositionTrack {
    guard let output = cut.addMutableTrack(withMediaType: type, preferredTrackID: kCMPersistentTrackID_Invalid)
    else { throw invalid }
    try output.insertTimeRange(part, of: track, at: part.start - range.start)
    return output
  }
  let picture = try insert(video, .video, range)
  picture.preferredTransform = try await video.load(.preferredTransform)
  if !settings.muted, let audio = try await asset.loadTracks(withMediaType: .audio).first {
    let overlap = range.intersection(try await audio.load(.timeRange))
    if overlap.duration > .zero { _ = try insert(audio, .audio, overlap) }
  }
  if settings.speed != 1 {
    let duration = CMTime(seconds: range.duration.seconds / settings.speed, preferredTimescale: 60_000)
    cut.scaleTimeRange(CMTimeRange(start: .zero, duration: range.duration), toDuration: duration)
  }
  return cut
}

struct SaveReply: Decodable {
  let requestId: String
  let saved: Bool
  let error: String?
}

// Both the display name and its default stay editable before joining. Reading
// the Mac account name needs no contact access.
enum CollaboratorName {
  static let key = "collaboratorDisplayName"

  static func valid(_ text: String) -> String? {
    let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard (1...60).contains(name.utf16.count),
          !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
    else { return nil }
    return name
  }

  static func suggestion(defaults: UserDefaults = .standard, account: String = NSFullUserName()) -> String {
    defaults.string(forKey: key).flatMap(valid) ?? valid(account) ?? ""
  }
}

// Snapshots can arrive before an edit or join finishes. Only the matching
// successful reply can close the sheet or remember the submitted name.
@MainActor
final class PendingSave {
  private var pending: (id: String, finish: (String?) -> Void)?

  func begin(_ finish: @escaping (String?) -> Void) -> String {
    let id = UUID().uuidString
    pending = (id, finish)
    return id
  }

  func beginJoin(name: String, defaults: UserDefaults = .standard,
                 finish: @escaping (String?) -> Void) -> String {
    begin { error in
      if error == nil { defaults.set(name, forKey: CollaboratorName.key) }
      finish(error)
    }
  }

  func cancel() { pending = nil }

  func receive(_ reply: SaveReply) {
    guard reply.requestId == pending?.id else { return }
    complete(reply.saved ? nil : (reply.error ?? "Could not save. Try again."))
  }

  func fail(_ error: String) { complete(error) }

  private func complete(_ error: String?) {
    let finish = pending?.finish
    pending = nil
    finish?(error)
  }
}

// The bundled service owns the document and all credentials. Never echo either pipe.
@MainActor
private final class DesktopService: ObservableObject {
  #if PULSE_DESKTOP
  @Published private(set) var devices = DeviceState()
  #endif
  private let movieSave = PendingSave()
  @Published private(set) var state = Snapshot()
  @Published private(set) var failure: String?
  let people = RoomPeople()
  private var process: Process?
  private let input = Pipe()
  private let writes = DispatchQueue(label: "com.mieweb.pulse.desktop.commands")
  private var reader: Task<Void, Never>?
  private let save = PendingSave()

  private func fail(_ message: String) {
    #if PULSE_DESKTOP
    SharedWindow.remote?(nil)
    #endif
    failure = message
    save.fail(message)
    movieSave.fail(message)
  }

  func start() {
    guard process == nil else { return }
    guard let node = Bundle.main.url(forResource: "node", withExtension: nil),
          let service = Bundle.main.url(forResource: "service", withExtension: "cjs") else {
      failure = "The nearby service is missing. Reinstall the app."
      return
    }
    // A service exit during an edit must surface as a failed write, not a SIGPIPE crash.
    signal(SIGPIPE, SIG_IGN)
    let child = Process()
    let output = Pipe()
    child.executableURL = node
    #if PULSE_DESKTOP
    // The signed recorder needs no JIT exception for the collaboration process.
    child.arguments = ["--jitless", service.path]
    #else
    child.arguments = [service.path]
    #endif
    child.environment = ProcessInfo.processInfo.environment.filter {
      $0.key != "NODE_OPTIONS" && $0.key != "NODE_PATH"
    }
    // Keep the service in the app user’s library even if the launcher overrides HOME.
    child.environment?["HOME"] = NSHomeDirectory()
    child.currentDirectoryURL = service.deletingLastPathComponent()
    child.standardInput = input
    child.standardOutput = output
    child.standardError = FileHandle.nullDevice
    do { try child.run() } catch {
      failure = "Could not start the nearby service. Quit and reopen the app."
      return
    }
    process = child
    reader = Task { [weak self] in
      do {
        for try await line in output.fileHandleForReading.bytes.lines {
          guard !Task.isCancelled else { return }
          let data = Data(line.utf8)
          #if PULSE_DESKTOP
          if let event = try? JSONDecoder().decode(DeviceUpdate.self, from: data) {
            if let devices = event.deviceState {
              self?.devices = devices
              continue
            }
            if let command = event.deviceRemote {
              if let bytes = try? JSONEncoder().encode(command) {
                String(decoding: bytes, as: UTF8.self).withCString { SharedWindow.remote?($0) }
              }
              continue
            }
          }
          #endif
          if let reply = try? JSONDecoder().decode(SaveReply.self, from: data) {
            self?.save.receive(reply)
            self?.movieSave.receive(reply)
            continue
          }
          if let activity = try? JSONDecoder().decode(RoomActivity.self, from: data) {
            if self?.state.current?.id == activity.project { self?.people.activity = activity }
            continue
          }
          guard let state = try? JSONDecoder().decode(Snapshot.self, from: data) else {
            self?.fail("Could not read an update from the nearby service.")
            continue
          }
          if state.fatal == true, let message = state.error {
            self?.fail(message)
            return
          }
          if state.current?.id != self?.state.current?.id || state.current?.left == true {
            self?.people.activity = nil
          }
          self?.state = state
          self?.failure = nil
        }
      } catch {}
      if !Task.isCancelled {
        self?.people.activity = nil
        self?.fail("The nearby service stopped. Quit and reopen the app.")
      }
    }
  }

  func stop() {
    reader?.cancel()
    try? input.fileHandleForWriting.close()
    // EOF disposes the rooms and closes the transport. Keep the parent responsive.
    if let process {
      self.process = nil
      DispatchQueue.global().asyncAfter(deadline: .now() + 2) {
        if process.isRunning { process.terminate() }
      }
    }
  }

  func send(_ op: String, _ fields: [String: Any] = [:]) {
    guard process?.isRunning == true else { return fail("The nearby service stopped. Quit and reopen the app.") }
    var command = fields
    command["op"] = op
    guard var line = try? JSONSerialization.data(withJSONObject: command) else {
      return fail("Could not prepare the change. Check the values and try again.")
    }
    line.append(0x0a)
    let message = line
    writes.async { [weak self, handle = input.fileHandleForWriting] in
      do { try handle.write(contentsOf: message) } catch {
        Task { @MainActor in self?.fail("Could not send the command. Quit and reopen the app.") }
      }
    }
  }

  func edit(_ command: [Any], in session: Session) {
    send("edit", ["command": command, "project": session.id])
  }

  func join(code: String, name: String, finish: @escaping (String?) -> Void) {
    let id = save.beginJoin(name: name, finish: finish)
    send("join", ["code": code, "displayName": name, "requestId": id])
  }

  func cancelJoin() {
    save.cancel()
    send("cancelJoin")
  }

  func saveEdit(_ command: [Any], in session: Session, finish: @escaping (String?) -> Void) {
    let id = save.begin(finish)
    send("edit", ["command": command, "requestId": id, "project": session.id,
                  "version": session.revision.version])
  }

  func addVideo(_ url: URL, project: String, recordingIdentity: String? = nil,
                finish: ((String?) -> Void)? = nil) async {
    do {
      let duration = try await pictureDurationMs(AVURLAsset(url: url))
      guard state.current?.id == project, state.current?.left == false, state.current?.recovered != true else {
        finish?("The shared Pulse changed. Select it again.")
        return
      }
      var fields: [String: Any] = ["project": project, "path": url.path, "durationMs": duration]
      if let recordingIdentity { fields["recordingIdentity"] = recordingIdentity }
      if let finish { fields["requestId"] = movieSave.begin(finish) }
      send("addVideo", fields)
    } catch {
      let message = "Could not read this video. Choose a playable local movie."
      // A bad movie must not disable the device controls on a healthy service.
      if let finish { finish(message) } else { state.error = message }
    }
  }
}

#if PULSE_DESKTOP
// Pulse Desktop supplies the window. The editor, service and project storage are shared
// with the standalone companion and never pass through the recorder webview.
@MainActor
final class SharedLibrary {
  private let service = DesktopService()
  let handoff = RecordingHandoff()

  func start() { service.start() }
  func stop() { service.stop() }
  func cancelLink() { service.send("cancelDevice") }
  func reply(_ fields: [String: Any]) { service.send("deviceRemoteReply", fields) }
  var devicesView: some View { DevicePanel(service: service) }
  var view: some View {
    VStack(spacing: 0) {
      HandoffBar(handoff: handoff)
      LibraryView()
    }
    .environmentObject(service)
    .frame(minWidth: 940, minHeight: 610)
  }
}

private struct DevicePanel: View {
  @ObservedObject var service: DesktopService

  var body: some View {
    DevicesView(state: service.devices, failure: service.failure, send: service.send)
  }
}

private struct HandoffBar: View {
  @EnvironmentObject var service: DesktopService
  @ObservedObject var handoff: RecordingHandoff

  var body: some View {
    if let clip = handoff.clip {
      let current = service.state.current
      let editable = current?.left == false && current?.recovered != true && service.failure == nil
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Image(systemName: "film.stack")
          Text(clip.url.lastPathComponent).bold().lineLimit(1).truncationMode(.middle)
          Spacer()
          if handoff.saving { ProgressView().controlSize(.small) }
          Button("Cancel") { handoff.cancel() }
          Button("Add to Pulse…") {
            if let current, editable {
              handoff.destination = .init(id: current.id, title: current.revision.title, owner: current.owner)
            }
          }.buttonStyle(.borderedProminent).disabled(!editable)
        }
        Text(handoff.error ?? (editable ? "Review the destination before sharing this recording."
                               : "Select a shared Pulse in the sidebar or join one to add a copy of this recording."))
          .font(.callout).foregroundStyle(handoff.error == nil ? Color.secondary : Color.red)
      }
      .disabled(handoff.saving)
      .padding().background(.bar)
      .alert(item: $handoff.destination) { target in
        Alert(title: Text("Add “" + clip.url.lastPathComponent + "” to “" + target.name + "”?"),
              message: Text(target.owner + " and other editors can keep the entire original recording, even if you remove it later."),
              primaryButton: .default(Text("Add Recording")) {
                guard handoff.confirm(clip, target: target, selected: service.state.current?.id) else { return }
                Task {
                  await service.addVideo(clip.url, project: target.id, recordingIdentity: clip.identity) {
                    handoff.finished($0)
                  }
                }
              }, secondaryButton: .cancel())
      }
      Divider()
    }
  }
}
#else
#if !PULSE_NEARBY_CHECK
@main
#endif
struct PulseNearbyApp: App {
  @StateObject private var service = DesktopService()

  var body: some Scene {
    Window("Pulse Nearby", id: "library") {
      LibraryView()
        .environmentObject(service)
        .frame(minWidth: 940, minHeight: 610)
        .onAppear { service.start() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) {
          _ in service.stop()
        }
    }
    .defaultSize(width: 1160, height: 750)
  }
}

#endif

private struct LibraryView: View {
  @EnvironmentObject var service: DesktopService
  @State private var joining = false
  @State private var editing: EditTarget?

  var body: some View {
    NavigationSplitView {
      List(selection: Binding(get: { service.state.current?.id }, set: { id in
        if let id, service.state.current?.id != id { service.send("open", ["id": id]) }
      })) {
        Section("Shared Pulses") {
          ForEach(service.state.projects) { project in
            HStack {
              Image(systemName: "film.stack").foregroundStyle(.secondary)
              VStack(alignment: .leading, spacing: 3) {
                Text(project.title.isEmpty ? "Untitled" : project.title).lineLimit(1)
                Text(project.owner).font(.caption).foregroundStyle(.secondary).lineLimit(1)
              }
            }
            .padding(.vertical, 4)
            .tag(project.id)
          }
        }
      }
      .safeAreaInset(edge: .bottom) {
        Button { joining = true } label: {
          Label("Join a Pulse", systemImage: "plus.circle").frame(maxWidth: .infinity)
        }
        .controlSize(.large).padding()
      }
      .navigationSplitViewColumnWidth(min: 165, ideal: 220, max: 320)
    } detail: {
      VStack(spacing: 0) {
        if let error = service.failure ?? service.state.error {
          Label(error, systemImage: "exclamationmark.triangle.fill")
            .foregroundStyle(.red).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading).padding()
          Divider()
        }
        if let session = service.state.current {
          ProjectView(session: session, joining: joining, editing: editing) { panel in
            editing = EditTarget(project: session.id, panel: panel)
          }.id(session.id)
        } else {
          ContentUnavailableView {
            Label("Edit together nearby", systemImage: "person.2.wave.2")
          } description: {
            Text("Open a shared Pulse from the sidebar or paste an invitation from its owner.")
          } actions: {
            Button("Join a Pulse") { joining = true }.buttonStyle(.borderedProminent)
          }
        }
      }
    }
    .sheet(isPresented: $joining) { JoinView() }
    // A failed commit can temporarily remove the current session. Keep its
    // unsaved input above ProjectView so the user can still copy or retry it.
    .sheet(item: $editing) { EditSheet(project: $0.project, panel: $0.panel) }
  }
}

private struct JoinView: View {
  @EnvironmentObject var service: DesktopService
  @Environment(\.dismiss) var dismiss
  @State private var code = ""
  @State private var name = CollaboratorName.suggestion()
  @State private var busy = false
  @State private var error: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text("Join a Pulse").font(.title2.bold())
      Text("Paste the owner’s invitation and choose your display name. Editors can keep earlier edits, text and original recordings, including deleted and trimmed footage. While you edit, other editors can see your name, activity and playhead position.")
        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      Form {
        TextField("Display name", text: $name, prompt: Text("My Mac"))
        HStack {
          SecureField("Invitation", text: $code)
          Button("Paste") { code = NSPasteboard.general.string(forType: .string) ?? "" }
        }
      }.disabled(busy)
      if let error {
        Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
      }
      HStack {
        if busy { ProgressView().controlSize(.small); Text("Connecting…") }
        Spacer()
        Button("Cancel") {
          if busy { service.cancelJoin() }
          dismiss()
        }.keyboardShortcut(.cancelAction)
        Button("Join") {
          guard let display = CollaboratorName.valid(name) else { return }
          busy = true
          error = nil
          service.join(code: code.trimmingCharacters(in: .whitespacesAndNewlines), name: display) { failure in
            busy = false
            if let failure { error = failure } else { dismiss() }
          }
          code = ""
        }
        .keyboardShortcut(.defaultAction)
        .disabled(busy || CollaboratorName.valid(name) == nil ||
                  code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
    .padding(24).frame(width: 440)
    .interactiveDismissDisabled(busy)
  }
}

// A focus change can precede video preparation or outlive the old player.
// Let only the selected composition supply a time, including for a one-shot jump.
@MainActor
final class PreviewCursor {
  struct Selection: Equatable {
    let window: PreviewWindow?
    let activity: String
  }
  private var selection: Selection?
  private var loaded: (window: PreviewWindow, player: AVPlayer, token: Any)?
  private var pending: (window: PreviewWindow, position: Double)?
  private var report: ((EditorFocus?) -> Void)?
  private var last: EditorFocus?

  func select(_ next: Selection?, report: @escaping (EditorFocus?) -> Void) {
    if pending?.window != next?.window { pending = nil }
    self.report = report
    selection = next
    update()
  }

  func attach(_ player: AVPlayer, window: PreviewWindow) {
    if let old = loaded { detach(old.player) }
    let token = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 5), queue: .main) {
      [weak self] _ in MainActor.assumeIsolated { self?.update() }
    }
    loaded = (window, player, token)
    if let pending, pending.window == window { jump(window, to: pending.position) }
    update()
  }

  func detach(_ player: AVPlayer) {
    guard let old = loaded, old.player === player else { return }
    player.removeTimeObserver(old.token)
    loaded = nil
    update()
  }

  func jump(_ window: PreviewWindow, to position: Double) {
    guard let loaded, loaded.window == window else { pending = (window, position); return }
    pending = nil
    loaded.player.pause()
    loaded.player.seek(to: CMTime(seconds: position / 1000, preferredTimescale: 60_000),
                       toleranceBefore: .zero, toleranceAfter: .zero)
  }

  private func update() {
    let next = selection.map { selection in
      guard let window = selection.window else { return EditorFocus(activity: selection.activity) }
      let player = loaded?.window == window ? loaded?.player : nil
      let playing = selection.activity == "viewing" && player?.timeControlStatus == .playing
      return window.focus(playing ? "playing" : selection.activity,
                          position: player.map { $0.currentTime().seconds * 1000 })
    }
    guard next != last else { return }
    last = next
    report?(next)
  }
}

private struct ProjectView: View {
  @EnvironmentObject var service: DesktopService
  @Environment(\.scenePhase) private var phase
  @Environment(\.controlActiveState) private var windowState
  let session: Session
  let joining: Bool
  let editing: EditTarget?
  let edit: (EditPanel) -> Void
  @State private var cursor = PreviewCursor()
  @State private var selected: String?
  @State private var importing = false
  @State private var leaving = false
  @State private var removing: Beat?
  private var beats: [Beat] { session.revision.beats }
  private var index: Int? { beats.firstIndex { $0.id == selected } ?? beats.indices.first }
  private var beat: Beat? { index.map { beats[$0] } }

  private var focus: PreviewCursor.Selection? {
    guard phase == .active, !session.left, !joining, !importing,
          !leaving, removing == nil else { return nil }
    if let editing {
      guard editing.project == session.id else { return nil }
      switch editing.panel {
      case .project: return .init(window: nil, activity: "editing")
      case .beat(let item): return .init(window: item.window, activity: "editing")
      case .caption(let item): return .init(window: item.window, activity: "captions")
      case .trim(let item): return .init(window: item.window, activity: "trimming")
      }
    }
    guard windowState != .inactive else { return nil }
    return .init(window: beat?.window, activity: "viewing")
  }

  private func updateFocus(_ selection: PreviewCursor.Selection?) {
    cursor.select(selection) { [weak service, project = session.id] next in
      var fields: [String: Any] = ["project": project]
      fields["focus"] = next?.fields
      service?.send("focus", fields)
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      Divider()
      HStack(spacing: 0) {
        timeline.frame(minWidth: 215, idealWidth: 260, maxWidth: 310)
        Divider()
        if let beat {
          preview(beat)
        } else {
          ContentUnavailableView("No beats yet", systemImage: "film",
            description: Text(session.left ? "No beats are saved on this Mac." : "Add a video to start this Pulse."))
        }
      }
    }
    .navigationTitle(session.revision.title.isEmpty ? "Untitled" : session.revision.title)
    .onChange(of: focus, initial: true) { _, next in updateFocus(next) }
    .onDisappear { updateFocus(nil) }
    .toolbar {
      ToolbarItemGroup {
        Button("Undo", systemImage: "arrow.uturn.backward") { service.edit(["undo"], in: session) }
          .disabled(session.left || !session.canUndo).help("Undo my last edit")
        Button("Redo", systemImage: "arrow.uturn.forward") { service.edit(["redo"], in: session) }
          .disabled(session.left || !session.canRedo).help("Redo my edit")
        Button("Add Video", systemImage: "plus.rectangle.on.rectangle") { importing = true }
          .disabled(session.left).help("Add a video to this Pulse")
      }
    }
    .fileImporter(isPresented: $importing, allowedContentTypes: [.movie]) { result in
      guard service.state.current?.id == session.id, service.state.current?.left == false else { return }
      if case .success(let file) = result { Task { await service.addVideo(file, project: session.id) } }
    }
    .confirmationDialog("Leave this Pulse on this Mac?", isPresented: $leaving) {
      Button("Leave Pulse", role: .destructive) { service.send("leave", ["project": session.id]) }
    } message: {
      Text("Syncing will stop permanently. A read-only copy and downloaded media will remain on this Mac.")
    }
    .confirmationDialog("Remove this beat for everyone?", isPresented: Binding(
      get: { removing != nil }, set: { if !$0 { removing = nil } }
    ), presenting: removing) { item in
      Button("Remove Beat", role: .destructive) {
        service.edit(["remove", item.id], in: session)
      }.disabled(session.left)
    }
  }

  private var header: some View {
    HStack(spacing: 15) {
      VStack(alignment: .leading, spacing: 5) {
        HStack {
          Text("Owner").foregroundStyle(.secondary)
          Text(session.owner).lineLimit(1)
          Divider().frame(height: 12)
          Text("Host").foregroundStyle(.secondary)
          Text(session.hosting ? "This Mac" : session.host ?? "None connected").lineLimit(1)
        }
        Label(session.left ? "Read-only copy on this Mac" : session.status,
              systemImage: session.left ? "lock" : "arrow.triangle.2.circlepath")
          .font(.callout).foregroundStyle(.secondary)
      }
      Spacer()
      if session.left {
        if let folder = session.folder {
          Button("Show in Finder") {
            let url = folder.hasPrefix("file:") ? URL(string: folder) : URL(fileURLWithPath: folder)
            if let url, url.isFileURL { NSWorkspace.shared.activateFileViewerSelecting([url]) }
          }
        }
      } else {
        HereNow(people: service.people, session: session) { id in
          // Recheck both sides on click. A peer can leave or the source can
          // change since this row's last draw.
          guard let current = service.state.current, current.id == session.id, !current.left,
                let peer = service.people.activity?.here.first(where: { $0.id == id }),
                let item = current.revision.beats.first(where: { $0.id == peer.focus.beatId }),
                item.uri != nil, let position = item.window.position(peer.focus) else { return }
          selected = item.id
          cursor.jump(item.window, to: position)
        }
        if session.role == "host" || session.role == "owner" {
          Button(session.hosting ? "Stop Hosting" : "Host on This Mac") {
            service.send("setHosting", ["project": session.id, "enabled": !session.hosting])
          }
        }
        Menu {
          Button("Rename Pulse…") { edit(.project(session.revision.title)) }
          if !session.peers.isEmpty {
            Section("Collaborators") {
              ForEach(session.peers, id: \.channel) { peer in
                Label("\(peer.name) · \(peer.role.capitalized) · \(peer.connected ? "Connected" : "Offline")",
                      systemImage: peer.connected ? "person.fill" : "person")
              }
            }
          }
          Divider()
          Button("Leave Pulse…", role: .destructive) { leaving = true }
        } label: { Image(systemName: "ellipsis.circle") }
        .menuStyle(.borderlessButton).fixedSize().accessibilityLabel("Pulse options")
      }
    }.padding(16)
  }

  private var timeline: some View {
    VStack(spacing: 0) {
      HStack {
        Text("Beats").font(.headline)
        Spacer()
        Text("\(beats.count)").monospacedDigit().foregroundStyle(.secondary)
      }.padding(14)
      List(selection: Binding(get: { beat?.id }, set: { selected = $0 })) {
        ForEach(Array(beats.enumerated()), id: \.element.id) { i, item in
          HStack(spacing: 10) {
            Text("\(i + 1)").monospacedDigit().foregroundStyle(.secondary).frame(minWidth: 18)
            VStack(alignment: .leading, spacing: 4) {
              Text(item.title.isEmpty ? "Untitled beat" : item.title).lineLimit(1)
              Text(timecode(item.durationMs)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
            Spacer()
            BeatPresence(people: service.people, item: item)
            if !item.conflicts.isEmpty {
              Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                .accessibilityLabel("Competing trims")
            } else if item.preview.unavailable != nil {
              Image(systemName: "eye.slash").accessibilityLabel("Preview unavailable on Mac")
            } else if item.uri == nil {
              Image(systemName: "icloud.and.arrow.down").accessibilityLabel("Awaiting video")
            }
          }.padding(.vertical, 6).tag(item.id)
        }
      }
      Divider()
      HStack {
        Button("Move up", systemImage: "arrow.up") {
          guard let i = index, i > 0 else { return }
          let after: Any = i > 1 ? beats[i - 2].id as Any : NSNull()
          selected = beats[i].id
          service.edit(["placeAfter", beats[i].id, after], in: session)
        }.disabled((index ?? 0) == 0).help("Move beat up")
        Button("Move down", systemImage: "arrow.down") {
          guard let i = index, i + 1 < beats.count else { return }
          selected = beats[i].id
          service.edit(["placeAfter", beats[i].id, beats[i + 1].id], in: session)
        }.disabled((index ?? 0) + 1 >= beats.count).help("Move beat down")
        Spacer()
        Button("Remove beat", systemImage: "trash") { removing = beat }.help("Remove beat")
      }.disabled(session.left || beat == nil).labelStyle(.iconOnly).padding(12)
    }
  }

  private func preview(_ item: Beat) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Text(item.title.isEmpty ? "Untitled beat" : item.title).font(.title2.bold()).lineLimit(1)
        Spacer()
        Button("Rename…") { edit(.beat(item)) }.disabled(session.left)
      }
      if let reason = item.preview.unavailable {
        ContentUnavailableView("Preview unavailable on Mac", systemImage: "eye.slash",
          description: Text("\(reason) Preview it in Pulse on iPhone or iPad."))
          .frame(maxWidth: .infinity, minHeight: 140, maxHeight: .infinity)
      } else if let uri = item.uri, let url = URL(string: uri), url.isFileURL {
        ClipPlayer(url: url, window: item.window, settings: item.preview, cursor: cursor)
          .id([item.id, uri, String(item.startMs), String(item.endMs), String(item.preview.muted), String(item.preview.speed)])
          .clipShape(RoundedRectangle(cornerRadius: 10))
      } else {
        ContentUnavailableView(session.left ? "Video unavailable" : "Waiting for video",
                               systemImage: "icloud.and.arrow.down")
          .frame(maxWidth: .infinity, minHeight: 140, maxHeight: .infinity)
      }
      HStack {
        Label("\(timecode(item.startMs)) – \(timecode(item.endMs))", systemImage: "scissors")
          .font(.body.monospacedDigit())
        Spacer()
        if item.bounds?.locked == true {
          Label("Trim locked", systemImage: "lock").foregroundStyle(.secondary)
        } else {
          Button(item.conflicts.isEmpty ? "Trim…" : "Resolve Trims…") { edit(.trim(item)) }
            .disabled(session.left)
        }
      }
      Divider()
      HStack {
        Text("Caption").font(.headline)
        Spacer()
        Button("Edit Caption…") { edit(.caption(item)) }.disabled(session.left)
      }
      ScrollView {
        Text(item.caption.isEmpty ? "No caption" : item.caption)
          .foregroundStyle(item.caption.isEmpty ? .secondary : .primary)
          .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
      }.frame(height: 58)
    }.padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

private struct BeatPresence: View {
  @ObservedObject var people: RoomPeople
  let item: Beat

  var body: some View {
    let peers = (people.activity?.here ?? []).filter {
      $0.focus.beatId == item.id && $0.focus.assetId == item.assetId
    }
    if !peers.isEmpty {
      let names = peers.map(\.name).joined(separator: ", ")
      HStack(spacing: 2) {
        ForEach(peers.prefix(3)) { peer in
          Circle().fill(peer.tint).stroke(.primary.opacity(0.3)).frame(width: 8, height: 8)
        }
      }.help(names).accessibilityElement(children: .ignore).accessibilityLabel("Here now: \(names)")
    }
  }
}

private struct HereNow: View {
  @ObservedObject var people: RoomPeople
  let session: Session
  let jump: (String) -> Void
  @State private var showing = false

  var body: some View {
    if let room = people.activity, room.project == session.id,
       !room.here.isEmpty || !room.events.isEmpty || showing {
      Button { showing.toggle() } label: {
        HStack(spacing: -4) {
          ForEach(room.here.prefix(2)) { avatar($0) }
          if room.here.count > 2 { Text("+\(room.here.count - 2)").padding(.leading, 9) }
          if room.here.isEmpty {
            Image(systemName: "clock.arrow.circlepath").foregroundStyle(.secondary)
          }
        }
      }
      .buttonStyle(.plain)
      .help(room.here.isEmpty ? "Recent activity" : "Here now and recent activity")
      .accessibilityLabel(room.here.isEmpty ? "Recent activity" :
        "Here now: \(room.here.map(\.name).joined(separator: ", "))")
      .popover(isPresented: $showing) {
        VStack(alignment: .leading, spacing: 12) {
          Text("Here now").font(.headline)
          if room.here.isEmpty { Text("No other editors are showing activity.").foregroundStyle(.secondary) }
          if room.here.count > 5 {
            ScrollView {
              VStack(spacing: 12) { ForEach(room.here) { peerRow($0) } }
            }.frame(height: 225)
          } else {
            ForEach(room.here) { peerRow($0) }
          }
          if !room.events.isEmpty {
            Divider()
            Text("Recent activity").font(.headline)
            ForEach(room.events) { event in
              HStack {
                Text("\(event.name) \(event.action)").lineLimit(2)
                Spacer()
                Text(Date(timeIntervalSince1970: event.at / 1000), style: .relative).foregroundStyle(.secondary)
              }.font(.callout)
            }
          }
        }.padding(16).frame(width: 340)
      }
    }
  }

  private func peerRow(_ peer: RoomActivity.Editor) -> some View {
    let beat = session.revision.beats.first {
      $0.id == peer.focus.beatId && $0.assetId == peer.focus.assetId
    }
    return HStack {
      avatar(peer)
      VStack(alignment: .leading) {
        Text(peer.name).lineLimit(1)
        Text([peer.focus.label, beat?.title].compactMap { $0 }.joined(separator: " · "))
          .font(.caption).foregroundStyle(.secondary).lineLimit(1)
      }
      Spacer()
      if let beat, beat.uri != nil, let position = beat.window.position(peer.focus) {
        Button("Go to \(timecode(position))") {
          showing = false
          jump(peer.id)
        }.monospacedDigit().accessibilityLabel("Go to \(peer.name)’s position in this beat")
      }
    }
  }

  private func avatar(_ peer: RoomActivity.Editor) -> some View {
    Text(peer.initial).font(.caption.bold()).foregroundStyle(.black)
      .frame(width: 25, height: 25).background(peer.tint, in: Circle())
      .overlay(Circle().stroke(Color(nsColor: .windowBackgroundColor)))
      .accessibilityHidden(true)
  }
}

private struct ClipPlayer: View {
  let url: URL
  let window: PreviewWindow
  let settings: PreviewSettings
  let cursor: PreviewCursor
  @State private var player: AVPlayer?
  @State private var failed = false

  var body: some View {
    ZStack {
      if let player {
        VideoPlayer(player: player).background(.black)
      } else if failed {
        ContentUnavailableView("Cannot preview this edit", systemImage: "eye.slash",
          description: Text("This Mac could not prepare the edited recording. Check the local file."))
      } else {
        ProgressView("Preparing preview…")
      }
    }
    .frame(maxWidth: .infinity, minHeight: 140, maxHeight: .infinity)
    .task {
      failed = false
      do {
        let cut = try await previewComposition(AVURLAsset(url: url), start: window.start,
                                               end: window.end, settings: settings)
        guard !Task.isCancelled else { return }
        let clip = AVPlayerItem(asset: cut)
        clip.audioTimePitchAlgorithm = .spectral
        let preview = AVPlayer(playerItem: clip)
        player = preview
        cursor.attach(preview, window: window)
      } catch {
        if !Task.isCancelled { failed = true }
      }
    }
    .onDisappear {
      if let player { cursor.detach(player); player.pause() }
      player = nil
    }
  }
}

private struct EditTarget: Identifiable {
  let id = UUID()
  let project: String
  let panel: EditPanel
}

private enum EditPanel {
  case project(String), beat(Beat), caption(Beat), trim(Beat)
  var id: String {
    switch self {
    case .project: return "Rename Pulse"
    case .beat: return "Rename Beat"
    case .caption: return "Edit Caption"
    case .trim(let beat): return beat.conflicts.isEmpty ? "Trim Beat" : "Resolve Trims"
    }
  }
}

private struct EditSheet: View {
  let project: String
  @State private var panel: EditPanel
  @EnvironmentObject var service: DesktopService
  @Environment(\.dismiss) var dismiss
  @State private var text = ""
  @State private var start = ""
  @State private var end = ""
  @State private var saving = false
  @State private var error: String?

  init(project: String, panel: EditPanel) {
    self.project = project
    _panel = State(initialValue: panel)
    switch panel {
    case .project(let title): _text = State(initialValue: title)
    case .beat(let item): _text = State(initialValue: item.title)
    case .caption(let item): _text = State(initialValue: item.caption)
    case .trim(let item):
      _start = State(initialValue: String(item.startMs))
      _end = State(initialValue: String(item.endMs))
    }
  }

  // A sheet may outlive a remote edit to this field. Never apply a stale full-field replacement.
  private var changed: Bool {
    guard let current = service.state.current, current.id == project, !current.left else { return true }
    let revision = current.revision
    switch panel {
    case .project(let title): return revision.title != title
    case .beat(let item): return revision.beats.first { $0.id == item.id }?.title != item.title
    case .caption(let item): return revision.beats.first { $0.id == item.id }?.caption != item.caption
    case .trim(let item):
      guard let latest = revision.beats.first(where: { $0.id == item.id }) else { return true }
      return latest.startMs != item.startMs || latest.endMs != item.endMs || latest.conflicts != item.conflicts || latest.bounds != item.bounds
    }
  }

  private var latest: (panel: EditPanel, value: String)? {
    guard let current = service.state.current, current.id == project, !current.left else { return nil }
    let revision = current.revision
    switch panel {
    case .project: return (.project(revision.title), revision.title)
    case .beat(let item), .caption(let item), .trim(let item):
      guard let fresh = revision.beats.first(where: { $0.id == item.id }) else { return nil }
      switch panel {
      case .beat: return (.beat(fresh), fresh.title)
      case .caption: return (.caption(fresh), fresh.caption)
      case .trim where fresh.bounds?.locked != true:
        return (.trim(fresh), "\(timecode(fresh.startMs)) – \(timecode(fresh.endMs))")
      default: return nil
      }
    }
  }

  private var command: [Any]? {
    let title = text.trimmingCharacters(in: .whitespacesAndNewlines)
    switch panel {
    case .project: return title.isEmpty ? nil : ["renameProject", title]
    case .beat(let item): return ["rename", item.id, title]
    case .caption(let item): return ["setCaption", item.id, text]
    case .trim(let item):
      guard let from = Double(start.replacingOccurrences(of: ",", with: ".")),
            let to = Double(end.replacingOccurrences(of: ",", with: ".")),
            from >= (item.bounds?.startMs ?? 0), to > from,
            to <= (item.bounds?.endMs ?? item.sourceDurationMs) else { return nil }
      return ["trim", item.id, from, to]
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text(panel.id).font(.title2.bold())
      switch panel {
      case .caption:
        TextEditor(text: $text).font(.body).padding(6).frame(height: 140)
          .overlay(RoundedRectangle(cornerRadius: 6).stroke(.quaternary))
          .accessibilityLabel("Caption")
      case .trim(let item):
        if !item.conflicts.isEmpty {
          Text("Choose a proposed cut or enter a new range to resolve the competing trims.")
            .fixedSize(horizontal: false, vertical: true)
          ScrollView {
            ForEach(item.conflicts.indices, id: \.self) { index in
              let cut = item.conflicts[index]
              Button("\(timecode(cut.startMs)) – \(timecode(cut.endMs))") {
                start = String(cut.startMs)
                end = String(cut.endMs)
              }
            }
          }.frame(maxHeight: 120)
        }
        Form {
          TextField("Start (ms)", text: $start)
          TextField("End (ms)", text: $end)
        }.monospacedDigit()
        Text("Enter a range between \(String(item.bounds?.startMs ?? 0)) and \(String(item.bounds?.endMs ?? item.sourceDurationMs)) ms.")
          .foregroundStyle(.secondary)
      default:
        TextField("Title", text: $text)
      }
      if let error {
        Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
      }
      if changed && !saving {
        if let latest {
          Text("Another editor changed this field. Review their version before saving yours.")
            .foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
          ScrollView {
            Text(latest.value).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
          }.frame(maxHeight: 80)
          Button("Keep My Draft") { panel = latest.panel; error = nil }
        } else {
          Text("This field can no longer be edited. You can still copy your draft.")
            .foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
        }
      }
      HStack {
        if saving { ProgressView().controlSize(.small); Text("Saving…") }
        Spacer()
        Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
        Button("Save") {
          guard !saving, !changed, let command, let current = service.state.current else { return }
          saving = true
          error = nil
          service.saveEdit(command, in: current) { failure in
            saving = false
            if let failure { error = failure } else { dismiss() }
          }
        }.keyboardShortcut(.defaultAction).disabled(changed || command == nil)
      }
    }.padding(24).frame(width: 440)
      .disabled(saving)
      .interactiveDismissDisabled(saving)
  }
}
