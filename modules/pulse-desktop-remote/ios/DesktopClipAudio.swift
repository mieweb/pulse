@preconcurrency import AVFoundation
import Accelerate

/// Inspect the finished take, including any phone narration. Only quiet microphone takes
/// need a second pass. Never modify the transfer or the original recording in place.
enum DesktopClipAudio {
  static func prepare(_ input: URL, improveQuietMic: Bool) async throws -> (url: URL, status: String) {
    let asset = AVURLAsset(url: input, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    let tracks = try await asset.loadTracks(withMediaType: .audio)
    guard let audio = tracks.first, let peak = try peakLevel(asset, audio) else { return (input, "missing") }
    // Full-scale peak in dB. Don't amplify an empty input, noise floor or a healthy recording.
    if peak < -72 { return (input, "silent") }
    if peak < -42 { return (input, "quiet") }
    guard improveQuietMic, peak < -12, tracks.count == 1,
          let format = try await audio.load(.formatDescriptions).first,
          let stream = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee,
          stream.mChannelsPerFrame == 1, stream.mSampleRate == 48_000,
          let video = try await asset.loadTracks(withMediaType: .video).first else { return (input, "ok") }
    // Aim for 6 dB of headroom. One gain across the whole clip preserves speech dynamics.
    let gain = pow(Float(10), min(15, -6 - peak) / 20)
    let url = try await boost(asset, video: video, audio: audio, gain: gain)
    return (url, "boosted")
  }

  private static func pcm(_ track: AVAssetTrack) -> AVAssetReaderTrackOutput {
    AVAssetReaderTrackOutput(track: track, outputSettings: [
      AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 32,
      AVLinearPCMIsFloatKey: true, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
    ])
  }

  private static func peakLevel(_ asset: AVAsset, _ track: AVAssetTrack) throws -> Float? {
    let reader = try AVAssetReader(asset: asset)
    let samples = pcm(track)
    samples.alwaysCopiesSampleData = false
    guard reader.canAdd(samples) else { throw NarrationFailure("Cannot read this clip’s audio.") }
    reader.add(samples)
    guard reader.startReading() else { throw reader.error ?? NarrationFailure("Cannot check this clip’s audio.") }
    defer { if reader.status == .reading { reader.cancelReading() } }
    var peak: Float = -1
    while let sample = samples.copyNextSampleBuffer() {
      try Task.checkCancellation()
      guard let block = sample.dataBuffer, block.dataLength >= MemoryLayout<Float>.size else { continue }
      let level = try block.withContiguousStorage { vDSP.maximumMagnitude($0.bindMemory(to: Float.self)) }
      peak = max(peak, level)
      if peak >= 0.26 { break } // Already above -12 dB.
    }
    if let error = reader.error { throw error }
    return peak < 0 ? nil : 20 * log10(peak)
  }

  private static func boost(_ asset: AVAsset, video: AVAssetTrack, audio: AVAssetTrack,
                            gain: Float) async throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
    let reader = try AVAssetReader(asset: asset)
    let audioReader = try AVAssetReader(asset: asset)
    // Decoding an initial empty edit as PCM would move the audio track to zero and add
    // silence. Restrict only the audio reader so the pictures still begin at their own start.
    let segments = try await audio.load(.segments)
    if let start = segments.first(where: { !$0.isEmpty })?.timeMapping.target.start, start > .zero {
      audioReader.timeRange = CMTimeRange(start: start, end: try await audio.load(.timeRange).end)
    }
    let duration = try await asset.load(.duration)
    let frames = AVAssetReaderTrackOutput(track: video, outputSettings: nil)
    frames.alwaysCopiesSampleData = false
    let samples = pcm(audio)
    // No decoding, reordering or retiming of compressed frames, including B-frames.
    guard let format = try await video.load(.formatDescriptions).first else {
      throw NarrationFailure("Cannot read the screen recording.")
    }
    let pictures = AVAssetWriterInput(mediaType: .video, outputSettings: nil, sourceFormatHint: format)
    pictures.transform = try await video.load(.preferredTransform)
    pictures.mediaTimeScale = try await video.load(.naturalTimeScale)
    let sound = AVAssetWriterInput(mediaType: .audio, outputSettings: [
      AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 128_000,
    ])
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    defer {
      if writer.status != .completed {
        if writer.status == .writing { writer.cancelWriting() }
        try? FileManager.default.removeItem(at: url)
      }
    }
    guard reader.canAdd(frames), audioReader.canAdd(samples), writer.canAdd(pictures), writer.canAdd(sound) else {
      throw NarrationFailure("Cannot prepare the microphone recording.")
    }
    reader.add(frames)
    audioReader.add(samples)
    writer.add(pictures)
    writer.add(sound)
    guard reader.startReading(), audioReader.startReading(), writer.startWriting() else {
      throw reader.error ?? audioReader.error ?? writer.error ?? NarrationFailure("Cannot open the microphone recording.")
    }
    writer.startSession(atSourceTime: .zero)
    let copyFrame = {
      guard let frame = frames.copyNextSampleBuffer() else { return false }
      // Reader edit markers contain no compressed picture. Forwarding the final marker
      // stretches the last decoded B-frame by the encoder's presentation delay.
      if frame.numSamples == 0 { return true }
      guard pictures.append(frame) else { throw NarrationFailure("Cannot copy the screen recording.") }
      return true
    }
    let boostSamples = {
      guard let sample = samples.copyNextSampleBuffer() else { return false }
      // The reader's default alwaysCopiesSampleData makes this block writable.
      if let block = sample.dataBuffer, block.dataLength > 0 {
        let louder = try block.withContiguousStorage { vDSP.multiply(gain, $0.bindMemory(to: Float.self)) }
        try louder.withUnsafeBytes { try block.replaceDataBytes(with: $0) }
      }
      guard sound.append(sample) else { throw NarrationFailure("Cannot write the microphone recording.") }
      return true
    }
    async let videoDone: Void = DesktopNarrationMix.write(pictures, reader: reader, writer: writer, next: copyFrame)
    async let audioDone: Void = DesktopNarrationMix.write(sound, reader: audioReader, writer: writer, next: boostSamples)
    _ = try await (videoDone, audioDone)
    writer.endSession(atSourceTime: duration)
    await writer.finishWriting()
    guard writer.status == .completed else { throw writer.error ?? NarrationFailure("Cannot save the microphone recording.") }
    return url
  }
}
