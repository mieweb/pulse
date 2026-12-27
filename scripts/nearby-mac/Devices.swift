import SwiftUI

struct DeviceState: Decodable {
  struct Peer: Decodable, Identifiable {
    let id, name: String
    let connected, allowRemote: Bool
  }
  var devices: [Peer] = []
  var phase = "idle"
  var name, request, code, error: String?
}

// Device state and native control frames share the service pipe, but credentials
// never enter observable UI state or the recorder webview.
struct DeviceUpdate: Decodable {
  let deviceState: DeviceState?
  let deviceRemote: [String: String]?
}

@MainActor
struct DevicesView: View {
  let state: DeviceState
  let failure: String?
  let send: (String, [String: Any]) -> Void
  @State private var name = String((Host.current().localizedName ?? "My Mac").prefix(60))
  @State private var removing: DeviceState.Peer?

  var body: some View {
    Form {
      Section {
        switch state.phase {
        case "request":
          if let code = state.code, let peer = state.name, let request = state.request {
            VStack(alignment: .leading, spacing: 10) {
              Text("Link \(peer)?").font(.headline)
              Text("Compare all six digits on both devices.")
              Text(code).font(.system(size: 32, weight: .semibold, design: .monospaced))
                .accessibilityLabel("Code " + code.map(String.init).joined(separator: " "))
              Text("Only link devices you own. Your devices can introduce each other. Each linked device can preview and record this Mac’s selected frame with the selected audio.")
                .fixedSize(horizontal: false, vertical: true)
              HStack {
                Button("Decline", role: .cancel) { send("cancelDevice", [:]) }
                Spacer()
                Button("Codes match") { send("confirmDevice", ["request": request]) }
                  .buttonStyle(.borderedProminent)
              }
            }
            .id(request)
          }
        case "linking", "offering":
          HStack {
            ProgressView().controlSize(.small)
            Text(state.phase == "linking" ? "Waiting for confirmation on both devices…" :
              "This Mac is visible for two minutes. In Pulse, choose + → Browse devices → Link device → Find device.")
              .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("Cancel") { send("cancelDevice", [:]) }.keyboardShortcut(.cancelAction)
          }
        default:
          TextField("Mac name", text: $name)
          HStack {
            Text("Show this name to nearby devices for two minutes.")
              .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("Show this Mac") {
              send("showDevice", ["name": name.trimmingCharacters(in: .whitespacesAndNewlines)])
            }
            .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .buttonStyle(.borderedProminent)
          }
        }
      } header: {
        Label("Link a device", systemImage: "laptopcomputer.and.iphone")
      }
      if let message = failure ?? state.error {
        Label(message, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red)
          .fixedSize(horizontal: false, vertical: true)
      }
      Section {
        if state.devices.isEmpty {
          Text("No linked devices yet").foregroundStyle(.secondary)
        }
        ForEach(state.devices) { peer in
          HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
              Text(peer.name).font(.headline).lineLimit(2)
              Text(peer.connected ? "Connected" : "Offline").foregroundStyle(.secondary)
            }
            Spacer()
            Toggle("Remote recording", isOn: Binding(
              get: { peer.allowRemote },
              set: { send("setDeviceRemote", ["id": peer.id, "enabled": $0]) }
            )).toggleStyle(.switch).accessibilityLabel("Remote recording for \(peer.name)")
            Button("Unlink…") { removing = peer }.accessibilityLabel("Unlink \(peer.name)")
          }
        }
      } header: {
        Text("My devices")
      } footer: {
        Text("Choose a 9:16 frame in Pulse Desktop. On a linked device, open a project and choose + → Mac display. Turning off Remote recording stops this device’s preview and recording. Separate QR pairings stay in place.")
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .formStyle(.grouped)
    .disabled(failure != nil)
    .frame(minWidth: 490, minHeight: 440)
    .alert(item: $removing) { peer in
      Alert(title: Text("Unlink \(peer.name)?"),
        message: Text("This stops remote access through My Devices. Saved clips and shared project memberships stay in place."),
        primaryButton: .destructive(Text("Unlink")) { send("unlinkDevice", ["id": peer.id]) },
        secondaryButton: .cancel())
    }
  }
}
