import AVFoundation

@main
struct WindowCheck {
  @MainActor
  static func desktopHandoff() throws {
    let files = FileManager.default
    let root = files.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent(UUID().uuidString)
    defer { try? files.removeItem(at: root) }
    let lock = try LibraryLock(root: root)
    withExtendedLifetime(lock) {
      precondition((try? LibraryLock(root: root)) == nil)
    }
    let clip = root.appendingPathComponent("Field notes.mp4")
    try Data([1, 2, 3]).write(to: clip)
    let original = DesktopRecording(clip)!
    let offer = RecordingHandoff()
    let target = RecordingHandoff.Destination(id: "one", title: "Field notes", owner: "Alice")
    precondition(offer.offer(original) && !offer.offer(original))
    precondition(!offer.confirm(original, target: target, selected: "two"))
    precondition(!offer.saving && offer.error != nil)
    try Data([4, 5, 6]).write(to: clip, options: .atomic)
    precondition(!offer.confirm(original, target: target, selected: "one"))
    offer.cancel()
    let latest = DesktopRecording(clip)!
    precondition(offer.offer(latest))
    precondition(offer.confirm(latest, target: target, selected: "one"))
    precondition(!offer.confirm(latest, target: target, selected: "one"))
    offer.cancel()
    precondition(offer.saving && offer.clip != nil)
    offer.finished("Save failed")
    precondition(!offer.saving && offer.clip == latest && offer.error == "Save failed")
    precondition(offer.confirm(latest, target: target, selected: "one"))
    offer.finished(nil)
    precondition(offer.clip == nil && offer.error == nil)
    let alias = root.appendingPathComponent("Alias.mp4")
    try files.createSymbolicLink(at: alias, withDestinationURL: clip)
    precondition(DesktopRecording(alias) == nil)
    print("Exclusive library access, recording identity, destination checks and save receipts passed.")
  }

  @MainActor
  static func main() async throws {
    if CommandLine.arguments.count == 2 {
      let url = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
      print(DesktopRecording(url)!.identity)
      return
    }
    try desktopHandoff()
    // Only the timing metadata matters. No movie samples or audio need to be rendered.
    let asset = AVMutableComposition()
    func addTrack(_ type: AVMediaType, seconds: Int64) {
      let track = asset.addMutableTrack(withMediaType: type, preferredTrackID: kCMPersistentTrackID_Invalid)!
      let range = CMTimeRange(start: .zero, duration: CMTime(value: seconds, timescale: 1))
      track.segments = [
        AVCompositionTrackSegment(url: URL(fileURLWithPath: "/dev/null"), trackID: track.trackID,
                                  sourceTimeRange: range, targetTimeRange: range)
      ]
    }
    addTrack(.video, seconds: 1)
    addTrack(.audio, seconds: 3)
    let container = try await asset.load(.duration).seconds
    let picture = try await pictureDurationMs(asset)
    precondition(container == 3 && picture == 1000)
    print("A three-second container imported its one-second picture duration.")

    let muted = try await previewComposition(asset, start: 100, end: 900,
      settings: PreviewSettings(muted: true, speed: 2, unavailable: nil))
    let mutedAudio = try await muted.loadTracks(withMediaType: .audio)
    let fastVideo = try await muted.loadTracks(withMediaType: .video).first!
    let segment = try await fastVideo.load(.segments).first!.timeMapping
    precondition(mutedAudio.isEmpty && segment.source.start.seconds == 0.1)
    precondition(segment.source.duration.seconds == 0.8 && segment.target.duration.seconds == 0.4)

    let slow = try await previewComposition(asset, start: 100, end: 900,
      settings: PreviewSettings(muted: false, speed: 0.5, unavailable: nil))
    let audio = try await slow.loadTracks(withMediaType: .audio).first!
    let soundDuration = try await audio.load(.timeRange).duration.seconds
    let slowDuration = try await slow.load(.duration).seconds
    precondition(slowDuration == 1.6 && soundDuration == slowDuration)
    let unsupported = PreviewSettings(muted: false, speed: 1, unavailable: "Unsupported effect")
    let blocked = try? await previewComposition(asset, start: 0, end: 1000, settings: unsupported)
    precondition(blocked == nil)
    print("Preview removed muted audio, bounded trims and scaled picture and sound together.")

    let window = PreviewWindow(beatId: "A", assetId: "asset", start: 100, end: 900, speed: 2)
    let sample = window.focus("playing", position: 150)
    precondition(sample.sourceMs == 400 && window.position(sample) == 150)
    let otherCut = PreviewWindow(beatId: "A", assetId: "asset", start: 200, end: 800, speed: 0.5)
    precondition(otherCut.position(sample) == 400)
    precondition(otherCut.position(window.focus("viewing", position: 0)) == nil)
    precondition(otherCut.position(window.focus("viewing", position: 350)) == nil)
    precondition(window.focus("viewing", position: .nan).sourceMs == nil)
    precondition(window.focus("viewing", position: 400).sourceMs == nil)
    precondition(window.focus("editing", position: nil).fields["sourceMs"] == nil)
    var moved = sample
    moved.assetId = "replacement"
    precondition(window.position(moved) == nil)
    moved = sample
    moved.beatId = "B"
    precondition(window.position(moved) == nil)
    let cursor = PreviewCursor()
    var reported = [EditorFocus?]()
    func report(_ value: EditorFocus?) { reported.append(value) }
    let captions = PreviewCursor.Selection(window: window, activity: "captions")
    cursor.select(captions, report: report)
    cursor.select(captions, report: report)
    cursor.select(nil, report: report)
    cursor.select(nil, report: report)
    precondition(reported == [window.focus("captions", position: nil), nil])
    print("Presence mapped source time through speed and trim, hiding stale or unavailable frames.")

    let save = PendingSave()
    var failures = [String]()
    var dismissals = 0
    func finish(_ error: String?) {
      if let error { failures.append(error) } else { dismissals += 1 }
    }
    let first = save.begin(finish)
    save.receive(SaveReply(requestId: "unrelated", saved: true, error: nil))
    precondition(dismissals == 0 && failures.isEmpty)
    save.receive(SaveReply(requestId: first, saved: false, error: "Disk full"))
    precondition(failures == ["Disk full"] && dismissals == 0)
    let retry = save.begin(finish)
    save.receive(SaveReply(requestId: first, saved: true, error: nil))
    precondition(dismissals == 0)
    save.receive(SaveReply(requestId: retry, saved: true, error: nil))
    save.receive(SaveReply(requestId: retry, saved: true, error: nil))
    precondition(dismissals == 1)
    _ = save.begin(finish)
    save.fail("Service stopped")
    precondition(failures == ["Disk full", "Service stopped"] && dismissals == 1)
    print("Only a matching successful edit reply dismissed the sheet.")

    let suite = "PulseNearbyTest." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    precondition(CollaboratorName.suggestion(defaults: defaults, account: "  Taylor Reed ") == "Taylor Reed")
    precondition(CollaboratorName.suggestion(defaults: defaults, account: " \n ") == "")
    precondition(CollaboratorName.valid("A\nB") == nil)
    precondition(CollaboratorName.valid(String(repeating: "🎬", count: 31)) == nil)
    let join = save.beginJoin(name: "Zoë 李", defaults: defaults, finish: finish)
    precondition(defaults.object(forKey: CollaboratorName.key) == nil)
    save.receive(SaveReply(requestId: join, saved: true, error: nil))
    let rejected = save.beginJoin(name: "Failed", defaults: defaults, finish: finish)
    save.receive(SaveReply(requestId: rejected, saved: false, error: "Expired"))
    let cancelled = save.beginJoin(name: "Cancelled", defaults: defaults, finish: finish)
    save.cancel()
    save.receive(SaveReply(requestId: cancelled, saved: true, error: nil))
    precondition(dismissals == 2 && failures.last == "Expired")
    let reopened = UserDefaults(suiteName: suite)!
    precondition(CollaboratorName.suggestion(defaults: reopened, account: "Local account") == "Zoë 李")
    let changed = save.beginJoin(name: "New name", defaults: defaults, finish: finish)
    save.receive(SaveReply(requestId: changed, saved: true, error: nil))
    precondition(CollaboratorName.suggestion(defaults: reopened, account: "Local account") == "New name")
    print("The Mac suggested the local account and remembered only confirmed joins.")
  }
}
