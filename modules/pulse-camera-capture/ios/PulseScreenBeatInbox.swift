import Foundation

/// Shared by the containing app and its ReplayKit broadcast extension. Each completed
/// recording has its own directory. Publishing the movie last makes it visible to readers.
struct PulseScreenBeatInbox {
  let directory: URL
  let preferences: UserDefaults
  private let manager = FileManager.default
  private let pendingRequestKey = "pulse.screen.request"
  private let startedKey = "pulse.screen.began"
  private let projectKey = "pulse.capture.project"

  static func shared() -> Self? {
    guard let id = Bundle.main.object(forInfoDictionaryKey: "BroadcastExtensionAppGroupIdentifier") as? String,
          let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id),
          let preferences = UserDefaults(suiteName: id) else { return nil }
    return Self(directory: group.appendingPathComponent("Library/PulseScreenBeats"), preferences: preferences)
  }

  var project: String? { preferences.string(forKey: projectKey) }

  func selectProject(_ id: String?) {
    preferences.set(id, forKey: projectKey)
  }

  /// The in-app picker supplies a precise insertion position. iOS also allows starting in
  /// Control Center while Pulse is terminated, where the active project and its end are used.
  func prepare(project: String, anchor: String, mic: Bool, expires: Double) {
    selectProject(project)
    preferences.set(["project": project, "anchor": anchor, "mic": mic, "expires": expires],
                    forKey: pendingRequestKey)
  }

  func destination(at date: Date) -> [String: Any] {
    let milliseconds = date.timeIntervalSince1970 * 1000
    preferences.set(date, forKey: startedKey)
    var result: [String: Any] = ["createdAt": milliseconds]
    if let project { result["project"] = project }
    let requested = preferences.dictionary(forKey: pendingRequestKey)
    preferences.removeObject(forKey: pendingRequestKey)
    if let requested, let expires = requested["expires"] as? Double, expires >= milliseconds,
       let target = requested["project"] as? String, target == project {
      result["anchor"] = requested["anchor"]
      result["mic"] = requested["mic"]
    }
    return result
  }

  // If the app opens while ReplayKit is still finalizing, briefly poll for the finished file.
  // A killed extension can leave the flag behind. Never wait indefinitely on a stale flag.
  var isFinishing: Bool {
    guard let began = preferences.object(forKey: startedKey) as? Date else { return false }
    return Date().timeIntervalSince(began) < 24 * 60 * 60
  }

  func publish(_ finishedMovie: URL, destination: [String: Any], micEnabled: Bool) throws {
    let item = directory.appendingPathComponent(UUID().uuidString)
    try manager.createDirectory(at: item, withIntermediateDirectories: true)
    var metadata = destination
    metadata["micEnabled"] = micEnabled
    let data = try JSONSerialization.data(withJSONObject: metadata)
    try data.write(to: item.appendingPathComponent("destination.json"), options: .atomic)
    try manager.moveItem(at: finishedMovie, to: item.appendingPathComponent("screen.mp4"))
    preferences.removeObject(forKey: startedKey)
  }

  func waiting() throws -> [[String: Any]] {
    guard manager.fileExists(atPath: directory.path) else { return [] }
    let entries = try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
    return try entries.compactMap { entry -> [String: Any]? in
      let movie = entry.appendingPathComponent("screen.mp4")
      guard UUID(uuidString: entry.lastPathComponent) != nil, manager.fileExists(atPath: movie.path)
      else { return nil }
      let data = try Data(contentsOf: entry.appendingPathComponent("destination.json"))
      var metadata = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
      metadata["id"] = entry.lastPathComponent
      metadata["path"] = movie.absoluteString
      return metadata
    }.sorted { ($0["createdAt"] as? Double ?? 0) < ($1["createdAt"] as? Double ?? 0) }
  }

  /// The earlier library copied UUID.mp4 (or UUID-<seconds>.mp4) from Library/Documents.
  /// Only that movie belongs to the completed import. Its siblings may still need recovery.
  func acknowledgeLegacyCopy(_ path: String) throws {
    guard let url = URL(string: path), url.isFileURL, url.pathExtension.lowercased() == "mp4" else { return }
    let stem = url.deletingPathExtension().lastPathComponent
    let id = String(stem.prefix(36))
    let suffix = stem.dropFirst(36)
    guard UUID(uuidString: id) != nil, suffix.isEmpty ||
            (suffix.first == "-" && suffix.count > 1 && suffix.dropFirst().allSatisfy(\.isNumber))
    else { return }
    let original = directory.deletingLastPathComponent()
      .appendingPathComponent("Documents").appendingPathComponent(id + ".mp4")
    if manager.fileExists(atPath: original.path) { try manager.removeItem(at: original) }
  }

  func acknowledge(_ id: String) throws {
    guard UUID(uuidString: id) != nil else { return }
    let item = directory.appendingPathComponent(id)
    if manager.fileExists(atPath: item.path) { try manager.removeItem(at: item) }
  }
}
