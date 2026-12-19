import AVFoundation
import ExpoModulesCore

private func takeFolder(_ id: String) throws -> URL {
  guard let uuid = UUID(uuidString: id) else { throw NarrationFailure("Invalid take ID.") }
  return try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                     appropriateFor: nil, create: true)
    .appendingPathComponent("PulseDesktopNarration", isDirectory: true)
    .appendingPathComponent(uuid.uuidString, isDirectory: true)
}

@MainActor
private final class PhoneMicrophone {
  private var recorder: AVAudioRecorder?
  private var take: String?
  private var restoreSession: (() -> Void)?

  func start(_ id: String) throws {
    if take == id && recorder?.isRecording == true { return }
    guard recorder == nil else { throw NarrationFailure("Another take is using the microphone.") }
    let session = AVAudioSession.sharedInstance()
    guard session.recordPermission == .granted else {
      throw NarrationFailure("Allow microphone access in Settings to narrate on the iPhone.")
    }
    let directory = try takeFolder(id)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let file = directory.appendingPathComponent("voice.caf")
    guard !FileManager.default.fileExists(atPath: file.path) else {
      throw NarrationFailure("This take already has iPhone narration.")
    }
    let category = session.category, mode = session.mode, options = session.categoryOptions
    restoreSession = {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      try? session.setCategory(category, mode: mode, options: options)
    }
    do {
      try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP])
      try session.setActive(true)
      guard session.isInputAvailable, !session.currentRoute.inputs.isEmpty else {
        throw NarrationFailure("No microphone is connected. Check the iPhone audio input and try again.")
      }
      let recording = try AVAudioRecorder(url: file, settings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1,
        AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
      ])
      guard recording.record() else { throw NarrationFailure("Could not start the iPhone microphone.") }
      recorder = recording
      take = id
    } catch {
      restoreSession?()
      restoreSession = nil
      throw error
    }
  }

  func markVideoStarted(_ id: String) throws {
    guard take == id, let recorder else { return }
    // The reply arrives just after the first frame. A release racing it may already have
    // finalized the microphone. A missing marker on recovery aligns the first samples.
    let elapsed = recorder.currentTime
    let url = try takeFolder(id).appendingPathComponent("lead.json")
    try JSONEncoder().encode(elapsed).write(to: url, options: .atomic)
  }

  func stop(_ id: String) {
    guard take == id else { return }
    recorder?.stop()
    recorder = nil
    take = nil
    restoreSession?()
    restoreSession = nil
  }

  func stopActive() { if let take { stop(take) } }
}

public final class PulsePhoneNarrationModule: Module {
  @MainActor private lazy var mic = PhoneMicrophone()

  public func definition() -> ModuleDefinition {
    Name("PulsePhoneNarration")
    AsyncFunction("enable") { () async throws in
      let allowed = await withCheckedContinuation { continuation in
        AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
      }
      guard allowed else { throw NarrationFailure("Allow microphone access in Settings to narrate on the iPhone.") }
    }
    AsyncFunction("start") { (id: String) async throws in try await self.mic.start(id) }
    AsyncFunction("markVideoStarted") { (id: String) async throws in try await self.mic.markVideoStarted(id) }
    AsyncFunction("stop") { (id: String) async in await self.mic.stop(id) }
    AsyncFunction("prepareAudio") { (video: String, microphone: Bool) async throws -> [String: String] in
      guard let input = URL(string: video), input.isFileURL else { throw NarrationFailure("Missing desktop clip.") }
      let checked = try await DesktopClipAudio.prepare(input, improveQuietMic: microphone)
      return ["uri": checked.url.absoluteString, "status": checked.status]
    }
    AsyncFunction("mix") { (id: String, video: String) async throws -> String in
      let folder = try takeFolder(id)
      let voice = folder.appendingPathComponent("voice.caf")
      guard FileManager.default.fileExists(atPath: voice.path) else {
        throw NarrationFailure("The iPhone could not recover the narration for this take.")
      }
      guard let input = URL(string: video), input.isFileURL else { throw NarrationFailure("Missing desktop clip.") }
      let leadFile = folder.appendingPathComponent("lead.json")
      let lead = (try? JSONDecoder().decode(Double.self, from: Data(contentsOf: leadFile))) ?? 0
      let output = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
      try await DesktopNarrationMix.render(video: input, audio: voice, lead: lead, output: output)
      return output.absoluteString
    }
    AsyncFunction("clear") { (id: String) async throws in
      await self.mic.stop(id)
      let path = try takeFolder(id)
      if FileManager.default.fileExists(atPath: path.path) { try FileManager.default.removeItem(at: path) }
    }
    OnAppEntersBackground { Task { @MainActor in self.mic.stopActive() } }
    OnDestroy { Task { @MainActor in self.mic.stopActive() } }
  }
}
