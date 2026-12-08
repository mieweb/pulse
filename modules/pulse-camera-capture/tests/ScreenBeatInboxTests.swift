import Foundation

// swiftc ios/PulseScreenBeatInbox.swift tests/ScreenBeatInboxTests.swift -o /tmp/screen-beats && /tmp/screen-beats
@main
struct ScreenBeatInboxTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let suite = "PulseScreenBeatTests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer {
      defaults.removePersistentDomain(forName: suite)
      try? FileManager.default.removeItem(at: root)
    }
    let inbox = PulseScreenBeatInbox(directory: root.appendingPathComponent("inbox"), preferences: defaults)
    let now = Date()
    let blank = inbox.destination(at: now)
    precondition(blank["project"] == nil)
    inbox.selectProject("A")
    let external = inbox.destination(at: now)
    inbox.selectProject("B")
    inbox.prepare(project: "B", anchor: "before:marker", mic: true, expires: now.timeIntervalSince1970 * 1000 + 60_000)
    let inApp = inbox.destination(at: now.addingTimeInterval(1))
    precondition(inApp["mic"] as? Bool == true && inApp["anchor"] as? String == "before:marker")
    precondition(inbox.destination(at: now)["anchor"] == nil, "the in-app insert point is claimed once")
    inbox.prepare(project: "B", anchor: "end", mic: false, expires: 0)
    precondition(inbox.destination(at: now)["anchor"] == nil, "an expired picker cannot claim an outside capture")
    func publish(_ metadata: [String: Any], _ content: String) throws {
      let tmp = root.appendingPathComponent(UUID().uuidString)
      try Data(content.utf8).write(to: tmp)
      try inbox.publish(tmp, destination: metadata, micEnabled: content == "second")
    }
    try publish(inApp, "second")
    try publish(external, "first")
    let waiting = try inbox.waiting()
    precondition(waiting.compactMap { $0["project"] as? String } == ["A", "B"], "pinned at broadcast start; chronological")
    precondition(waiting[0]["micEnabled"] as? Bool == false && waiting[1]["micEnabled"] as? Bool == true)
    let first = waiting[0]["id"] as! String
    try inbox.acknowledge("../inbox")
    let intact = try inbox.waiting()
    precondition(intact.count == 2, "a receipt cannot delete a directory by path")
    try inbox.acknowledge(first)
    try inbox.acknowledge(first)
    let remaining = try inbox.waiting()
    precondition(remaining.count == 1, "only the acknowledged capture was removed")
    let movie = try Data(contentsOf: URL(string: remaining[0]["path"] as! String)!)
    precondition(String(decoding: movie, as: UTF8.self) == "second")
    let legacyDir = root.appendingPathComponent("Documents")
    try FileManager.default.createDirectory(at: legacyDir, withIntermediateDirectories: true)
    let legacyID = UUID().uuidString
    let legacy = legacyDir.appendingPathComponent(legacyID + ".mp4")
    let other = legacyDir.appendingPathComponent(UUID().uuidString + ".mp4")
    try Data().write(to: legacy)
    try Data().write(to: other)
    try inbox.acknowledgeLegacyCopy("file:///cache/ScreenRecordings/" + legacyID + "-12345.mp4")
    precondition(!FileManager.default.fileExists(atPath: legacy.path))
    precondition(FileManager.default.fileExists(atPath: other.path), "legacy cleanup must preserve later movies")
    let stillReady = try inbox.waiting()
    precondition(stillReady.count == 1)
    print("Screen beat destination, chronological queue and per-file acknowledgement passed")
  }
}
