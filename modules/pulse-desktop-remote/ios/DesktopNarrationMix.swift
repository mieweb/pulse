@preconcurrency import AVFoundation

struct NarrationFailure: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

// Write a single MP4 on the phone microphone clock. The first and last screen frames cover
// startup and release latency. This retains every word, including speech before the first frame.
enum DesktopNarrationMix {
  static func render(video: URL, audio: URL, lead: Double, output: URL) async throws {
    let screen = AVURLAsset(url: video), voice = AVURLAsset(url: audio)
    guard let image = try await screen.loadTracks(withMediaType: .video).first,
          let speech = try await voice.loadTracks(withMediaType: .audio).first else {
      throw NarrationFailure("The screen clip or iPhone narration has no playable track.")
    }
    let size = try await image.load(.naturalSize)
    let duration = try await speech.load(.timeRange).duration
    guard duration.isNumeric, duration > .zero else { throw NarrationFailure("The narration is empty.") }
    let videoReader = try AVAssetReader(asset: screen), audioReader = try AVAssetReader(asset: voice)
    let frames = AVAssetReaderTrackOutput(track: image, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    ])
    let samples = AVAssetReaderTrackOutput(track: speech, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
    let writer = try AVAssetWriter(outputURL: output, fileType: .mp4)
    let pictures = AVAssetWriterInput(mediaType: .video, outputSettings: [
      AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: Int(size.width), AVVideoHeightKey: Int(size.height),
      AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 5_000_000, AVVideoAllowFrameReorderingKey: false],
    ])
    pictures.transform = try await image.load(.preferredTransform)
    let pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: pictures, sourcePixelBufferAttributes: nil)
    let sound = AVAssetWriterInput(mediaType: .audio, outputSettings: [
      AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 96_000,
    ])
    guard videoReader.canAdd(frames), audioReader.canAdd(samples), writer.canAdd(pictures), writer.canAdd(sound) else {
      throw NarrationFailure("Cannot prepare the narrated clip.")
    }
    videoReader.add(frames)
    audioReader.add(samples)
    writer.add(pictures)
    writer.add(sound)
    var completed = false
    defer {
      if !completed {
        if writer.status == .writing { writer.cancelWriting() }
        try? FileManager.default.removeItem(at: output)
      }
    }
    guard videoReader.startReading(), audioReader.startReading(), writer.startWriting() else {
      throw writer.error ?? videoReader.error ?? audioReader.error ?? NarrationFailure("Cannot open this take.")
    }
    writer.startSession(atSourceTime: .zero)
    let offset = CMTime(seconds: min(max(0, lead), duration.seconds), preferredTimescale: 60_000)
    let nextFrame = frameWriter(frames, pixels: pixels, offset: offset, duration: duration)
    async let videoDone: Void = write(pictures, reader: videoReader, writer: writer, next: nextFrame)
    async let audioDone: Void = write(sound, reader: audioReader, writer: writer) {
      guard let sample = samples.copyNextSampleBuffer() else { return false }
      guard sound.append(sample) else { throw NarrationFailure("Could not write iPhone narration.") }
      return true
    }
    _ = try await (videoDone, audioDone)
    writer.endSession(atSourceTime: duration)
    await writer.finishWriting()
    guard writer.status == .completed else { throw writer.error ?? NarrationFailure("Could not save the narrated clip.") }
    completed = true
  }

  // Only the video input's serial queue calls the returned closure.
  private static func frameWriter(_ frames: AVAssetReaderTrackOutput,
                                  pixels: AVAssetWriterInputPixelBufferAdaptor, offset: CMTime,
                                  duration: CMTime) -> () throws -> Bool {
    // Sample buffers are delivered in presentation order by the uncompressed reader. The
    // adaptor accepts display-order timestamps. Drop desktop audio when phone narration was chosen.
    var firstPTS: CMTime?
    var lastPTS = CMTime.invalid
    var lastImage: CVPixelBuffer?
    var videoEnded = false
    return {
      if videoEnded { return false }
      if let frame = frames.copyNextSampleBuffer(), let pixel = CMSampleBufferGetImageBuffer(frame) {
        let pts = CMSampleBufferGetPresentationTimeStamp(frame)
        if firstPTS == nil {
          firstPTS = pts
          guard pixels.append(pixel, withPresentationTime: .zero) else { throw NarrationFailure("Could not write the first screen frame.") }
          lastImage = pixel
          lastPTS = .zero
        }
        let time = pts - (firstPTS ?? pts) + offset
        if time < duration {
          if time > lastPTS {
            guard pixels.append(pixel, withPresentationTime: time) else { throw NarrationFailure("Could not write a screen frame.") }
            lastPTS = time
            lastImage = pixel
          }
          return true
        }
      }
      guard let lastImage else { throw NarrationFailure("No frames were captured on the Mac.") }
      let end = duration - CMTime(value: 1, timescale: 30)
      if end > lastPTS && !pixels.append(lastImage, withPresentationTime: end) {
        throw NarrationFailure("Could not write the final screen frame.")
      }
      videoEnded = true
      return false
    }
  }

  static func write(_ input: AVAssetWriterInput, reader: AVAssetReader, writer: AVAssetWriter,
                            next: @escaping () throws -> Bool) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      var done = false
      input.requestMediaDataWhenReady(on: DispatchQueue(label: "Pulse.desktop-narration." + input.mediaType.rawValue)) {
        guard !done else { return }
        do {
          guard writer.status == .writing else { throw writer.error ?? NarrationFailure("Media export stopped.") }
          while input.isReadyForMoreMediaData {
            if try next() { continue }
            if let error = reader.error { throw error }
            done = true
            input.markAsFinished()
            continuation.resume()
            return
          }
        } catch {
          done = true
          input.markAsFinished()
          continuation.resume(throwing: error)
        }
      }
    }
  }
}
