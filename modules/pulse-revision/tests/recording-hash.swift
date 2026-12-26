import Foundation

@main
struct RecordingHashCheck {
  static func main() throws {
    // The system temp path can start with /var, an alias for /private/var on Apple platforms.
    let manager = FileManager.default
    let folder = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try manager.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? manager.removeItem(at: folder) }
    let file = folder.appendingPathComponent("Beat 🎥.mov")
    try Data(repeating: 42, count: 2 * 256 * 1024 + 7).write(to: file)
    let hash = try recordingHash(file.absoluteString)
    precondition(hash == "4ef54f729761013548aa583076b61da14e27baf55c0f623358c53df23744eb44")
    precondition((try? recordingHash(folder.absoluteString)) == nil)
    precondition((try? recordingHash("https://example.invalid")) == nil)
    print("Pulse recording hash checks passed")
  }
}
