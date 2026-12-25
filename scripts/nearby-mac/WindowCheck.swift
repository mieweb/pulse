import AVFoundation

@main
struct WindowCheck {
  @MainActor
  static func main() async throws {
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

    let save = PendingSave()
    var failures = [String]()
    var dismissals = 0
    func finish(_ error: String?) {
      if let error { failures.append(error) } else { dismissals += 1 }
    }
    let first = save.begin(finish)
    save.receive(EditReply(requestId: "unrelated", saved: true, error: nil))
    precondition(dismissals == 0 && failures.isEmpty)
    save.receive(EditReply(requestId: first, saved: false, error: "Disk full"))
    precondition(failures == ["Disk full"] && dismissals == 0)
    let retry = save.begin(finish)
    save.receive(EditReply(requestId: first, saved: true, error: nil))
    precondition(dismissals == 0)
    save.receive(EditReply(requestId: retry, saved: true, error: nil))
    save.receive(EditReply(requestId: retry, saved: true, error: nil))
    precondition(dismissals == 1)
    _ = save.begin(finish)
    save.fail("Service stopped")
    precondition(failures == ["Disk full", "Service stopped"] && dismissals == 1)
    print("Only a matching successful edit reply dismissed the sheet.")
  }
}
