import AppKit
import AVKit
import SwiftUI
import UniformTypeIdentifiers

private struct Snapshot: Decodable {
  var projects: [Project] = []
  var current: Session?
  var joining = false
  var error: String?
}

private struct Project: Decodable, Identifiable {
  let id, title, owner: String
}

private struct Session: Decodable, Identifiable {
  let id, owner, role, status: String
  let host, folder: String?
  let left: Bool
  let hosting, canUndo, canRedo: Bool
  let peers: [Peer]
  let revision: Revision

  struct Peer: Decodable {
    let channel, name, role: String
    let connected: Bool
  }
  struct Revision: Decodable {
    let title: String
    let beats: [Beat]
  }
}

private struct Beat: Decodable, Identifiable {
  let id, title, caption: String
  let sourceDurationMs, startMs, endMs, durationMs: Double
  let conflicts: [Cut]
  let uri: String?
  let bounds: Bounds?

  struct Bounds: Decodable, Equatable {
    let startMs, endMs: Double
    let locked: Bool
  }

  struct Cut: Decodable, Equatable {
    let startMs, endMs: Double
  }
}

private func timecode(_ milliseconds: Double) -> String {
  let ms = Int(clamping: Int64(exactly: milliseconds.rounded()) ?? 0)
  return String(format: "%ld:%02ld.%03ld", ms / 60_000, ms / 1000 % 60, ms % 1000)
}

// The bundled service owns the document and all credentials. Never echo either pipe.
@MainActor
private final class DesktopService: ObservableObject {
  @Published private(set) var state = Snapshot()
  @Published private(set) var failure: String?
  private var process: Process?
  private let input = Pipe()
  private let writes = DispatchQueue(label: "com.mieweb.pulse.desktop.commands")
  private var reader: Task<Void, Never>?

  func start() {
    guard process == nil else { return }
    guard let node = Bundle.main.url(forResource: "node", withExtension: nil),
          let service = Bundle.main.url(forResource: "service", withExtension: "cjs") else {
      failure = "The nearby service is missing. Reinstall Pulse Nearby."
      return
    }
    // A service exit during an edit must surface as a failed write, not a SIGPIPE crash.
    signal(SIGPIPE, SIG_IGN)
    let child = Process()
    let output = Pipe()
    child.executableURL = node
    child.arguments = [service.path]
    child.environment = ProcessInfo.processInfo.environment.filter {
      $0.key != "NODE_OPTIONS" && $0.key != "NODE_PATH"
    }
    child.currentDirectoryURL = service.deletingLastPathComponent()
    child.standardInput = input
    child.standardOutput = output
    child.standardError = FileHandle.nullDevice
    do { try child.run() } catch {
      failure = "Could not start the nearby service. Reopen Pulse Nearby."
      return
    }
    process = child
    reader = Task { [weak self] in
      do {
        for try await line in output.fileHandleForReading.bytes.lines {
          guard !Task.isCancelled else { return }
          guard let state = try? JSONDecoder().decode(Snapshot.self, from: Data(line.utf8)) else {
            self?.failure = "Could not read an update from the nearby service."
            continue
          }
          self?.state = state
          self?.failure = nil
        }
      } catch {}
      if !Task.isCancelled { self?.failure = "The nearby service stopped. Reopen Pulse Nearby." }
    }
  }

  func stop() {
    reader?.cancel()
    try? input.fileHandleForWriting.close()
    if let process, process.isRunning { process.terminate() }
  }

  func send(_ op: String, _ fields: [String: Any] = [:]) {
    guard process?.isRunning == true else { return }
    var command = fields
    command["op"] = op
    guard var line = try? JSONSerialization.data(withJSONObject: command) else { return }
    line.append(0x0a)
    let message = line
    writes.async { [weak self, handle = input.fileHandleForWriting] in
      do { try handle.write(contentsOf: message) } catch {
        Task { @MainActor in self?.failure = "Could not send the command. Reopen Pulse Nearby." }
      }
    }
  }

  func edit(_ command: [Any]) { send("edit", ["command": command]) }

  func addVideo(_ url: URL, project: String) async {
    do {
      let asset = AVURLAsset(url: url)
      let duration = try await asset.load(.duration).seconds * 1000
      guard duration.isFinite, duration > 0, try await !asset.loadTracks(withMediaType: .video).isEmpty
      else { throw CocoaError(.fileReadCorruptFile) }
      guard state.current?.id == project, state.current?.left == false else { return }
      send("addVideo", ["path": url.path, "durationMs": duration])
    } catch {
      failure = "Could not read this video. Choose a playable local movie."
    }
  }
}

@main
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

private struct LibraryView: View {
  @EnvironmentObject var service: DesktopService
  @State private var joining = false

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
          ProjectView(session: session).id(session.id)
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
  }
}

private struct JoinView: View {
  @EnvironmentObject var service: DesktopService
  @Environment(\.dismiss) var dismiss
  @State private var code = ""
  @State private var name = ""
  @State private var submitted = false
  private var busy: Bool { submitted && service.state.joining }

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text("Join a Pulse").font(.title2.bold())
      Text("Paste the owner's invitation and choose the name other editors will see.")
        .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      Form {
        TextField("Display name", text: $name, prompt: Text("My Mac"))
        HStack {
          SecureField("Invitation", text: $code)
          Button("Paste") { code = NSPasteboard.general.string(forType: .string) ?? "" }
        }
      }.disabled(busy)
      if let error = service.failure ?? service.state.error, submitted {
        Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
      }
      HStack {
        if busy { ProgressView().controlSize(.small); Text("Connecting…") }
        Spacer()
        Button("Cancel") {
          if submitted { service.send("cancelJoin") }
          dismiss()
        }.keyboardShortcut(.cancelAction)
        Button("Join") {
          submitted = true
          service.send("join", ["code": code.trimmingCharacters(in: .whitespacesAndNewlines),
                                "displayName": name.trimmingCharacters(in: .whitespacesAndNewlines)])
          code = ""
        }
        .keyboardShortcut(.defaultAction)
        .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                  code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
    }
    .padding(24).frame(width: 440)
    .interactiveDismissDisabled(busy)
    .onChange(of: service.state.joining) { wasJoining, isJoining in
      if submitted && wasJoining && !isJoining && service.state.error == nil && service.state.current != nil {
        dismiss()
      }
    }
    .onChange(of: service.state.current?.id) { _, id in
      if submitted && id != nil && !service.state.joining && service.state.error == nil { dismiss() }
    }
  }
}

private struct ProjectView: View {
  @EnvironmentObject var service: DesktopService
  let session: Session
  @State private var selected: String?
  @State private var editing: EditPanel?
  @State private var importing = false
  @State private var leaving = false
  @State private var removing: Beat?
  private var beats: [Beat] { session.revision.beats }
  private var index: Int? { beats.firstIndex { $0.id == selected } ?? beats.indices.first }
  private var beat: Beat? { index.map { beats[$0] } }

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
    .toolbar {
      ToolbarItemGroup {
        Button("Undo", systemImage: "arrow.uturn.backward") { service.edit(["undo"]) }
          .disabled(session.left || !session.canUndo).help("Undo my last edit")
        Button("Redo", systemImage: "arrow.uturn.forward") { service.edit(["redo"]) }
          .disabled(session.left || !session.canRedo).help("Redo my edit")
        Button("Add Video", systemImage: "plus.rectangle.on.rectangle") { importing = true }
          .disabled(session.left).help("Add a video to this Pulse")
      }
    }
    .fileImporter(isPresented: $importing, allowedContentTypes: [.movie]) { result in
      guard service.state.current?.id == session.id, service.state.current?.left == false else { return }
      if case .success(let file) = result { Task { await service.addVideo(file, project: session.id) } }
    }
    .sheet(item: $editing) { EditSheet(panel: $0) }
    .confirmationDialog("Leave this Pulse on this Mac?", isPresented: $leaving) {
      Button("Leave Pulse", role: .destructive) { service.send("leave") }
    } message: {
      Text("Syncing will stop permanently. A read-only copy and downloaded media will remain on this Mac.")
    }
    .confirmationDialog("Remove this beat for everyone?", isPresented: Binding(
      get: { removing != nil }, set: { if !$0 { removing = nil } }
    ), presenting: removing) { item in
      Button("Remove Beat", role: .destructive) { service.edit(["remove", item.id]) }.disabled(session.left)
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
        if session.role == "host" || session.role == "owner" {
          Button(session.hosting ? "Stop Hosting" : "Host on This Mac") {
            service.send("setHosting", ["enabled": !session.hosting])
          }
        }
        Menu {
          Button("Rename Pulse…") { editing = .project(session.revision.title) }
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
            if !item.conflicts.isEmpty {
              Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                .accessibilityLabel("Competing trims")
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
          service.edit(["placeAfter", beats[i].id, after])
        }.disabled((index ?? 0) == 0).help("Move beat up")
        Button("Move down", systemImage: "arrow.down") {
          guard let i = index, i + 1 < beats.count else { return }
          selected = beats[i].id
          service.edit(["placeAfter", beats[i].id, beats[i + 1].id])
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
        Button("Rename…") { editing = .beat(item) }.disabled(session.left)
      }
      if let uri = item.uri, let url = URL(string: uri), url.isFileURL {
        ClipPlayer(url: url, start: item.startMs, end: item.endMs)
          .id([uri, String(item.startMs), String(item.endMs)])
          .clipShape(RoundedRectangle(cornerRadius: 10))
      } else {
        ContentUnavailableView(session.left ? "Video unavailable" : "Waiting for video",
                               systemImage: "icloud.and.arrow.down")
      }
      HStack {
        Label("\(timecode(item.startMs)) – \(timecode(item.endMs))", systemImage: "scissors")
          .font(.body.monospacedDigit())
        Spacer()
        if item.bounds?.locked == true {
          Label("Trim locked", systemImage: "lock").foregroundStyle(.secondary)
        } else {
          Button(item.conflicts.isEmpty ? "Trim…" : "Resolve Trims…") { editing = .trim(item) }
            .disabled(session.left)
        }
      }
      Divider()
      HStack {
        Text("Caption").font(.headline)
        Spacer()
        Button("Edit Caption…") { editing = .caption(item) }.disabled(session.left)
      }
      ScrollView {
        Text(item.caption.isEmpty ? "No caption" : item.caption)
          .foregroundStyle(item.caption.isEmpty ? .secondary : .primary)
          .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
      }.frame(height: 58)
    }.padding(20).frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

private struct ClipPlayer: View {
  let url: URL
  let start, end: Double
  @State private var player: AVPlayer?

  var body: some View {
    VideoPlayer(player: player)
      .frame(minHeight: 140, maxHeight: .infinity)
      .background(.black)
      .onAppear {
        let clip = AVPlayerItem(url: url)
        let begin = CMTime(seconds: start / 1000, preferredTimescale: 60_000)
        clip.reversePlaybackEndTime = begin
        clip.forwardPlaybackEndTime = CMTime(seconds: end / 1000, preferredTimescale: 60_000)
        let movie = AVPlayer(playerItem: clip)
        movie.seek(to: begin, toleranceBefore: .zero, toleranceAfter: .zero)
        player = movie
      }
      .onDisappear { player?.pause(); player = nil }
  }
}

private enum EditPanel: Identifiable {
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
  @State private var panel: EditPanel
  @EnvironmentObject var service: DesktopService
  @Environment(\.dismiss) var dismiss
  @State private var text = ""
  @State private var start = ""
  @State private var end = ""

  init(panel: EditPanel) {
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
    guard let current = service.state.current, !current.left else { return true }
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
    guard let current = service.state.current, !current.left else { return nil }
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
      if changed {
        if let latest {
          Text("Another editor changed this field. Review their version before saving yours.")
            .foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
          ScrollView {
            Text(latest.value).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
          }.frame(maxHeight: 80)
          Button("Keep My Draft") { panel = latest.panel }
        } else {
          Text("This field can no longer be edited. You can still copy your draft.")
            .foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
        }
      }
      HStack {
        Spacer()
        Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
        Button("Save") {
          guard !changed, let command else { return }
          service.edit(command)
          dismiss()
        }.keyboardShortcut(.defaultAction).disabled(changed || command == nil)
      }
    }.padding(24).frame(width: 440)
  }
}
