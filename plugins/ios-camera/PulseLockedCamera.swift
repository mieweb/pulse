import AVFoundation
import AVKit
import ExtensionKit
import LockedCameraCapture
import SwiftUI
import UIKit

@main
struct PulseLockedCamera: LockedCameraCaptureExtension {
    var body: some LockedCameraCaptureExtensionScene {
        LockedCameraCaptureUIScene { session in
            LockedRecorderView(session: session)
        }
    }
}

private struct LockedRecorderView: View {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var recorder: LockedRecorder

    init(session: LockedCameraCaptureSession) {
        _recorder = StateObject(wrappedValue: LockedRecorder(session: session))
    }

    var body: some View {
        ZStack {
            CameraPreview(recorder: recorder)
                .ignoresSafeArea()
                .accessibilityHidden(true)
            LockedRecorderOverlay(
                beats: recorder.beats, recordingSince: recorder.recordingSince, ready: recorder.ready,
                busy: recorder.busy, message: recorder.message,
                touchBegan: { recorder.beginPress(.touch) }, touchMoved: recorder.dragZoom,
                touchEnded: { recorder.endPress(.touch, cancelled: $0) },
                toggle: recorder.toggleRecording, openPulse: { Task { await recorder.openPulse() } },
                flipCamera: recorder.engine.canFlip ? { Task { await recorder.flipCamera() } } : nil,
                holding: recorder.holding, zoom: recorder.zoomFactor * recorder.displayZoomMultiplier,
                zoomRange: recorder.displayZoomRange, stepZoom: recorder.stepZoom
            )
        }
        .background(.black)
        .preferredColorScheme(.dark)
        .onChange(of: scenePhase, initial: true) { _, phase in
            switch phase {
            case .active: recorder.activate()
            case .inactive, .background: recorder.deactivate()
            @unknown default: break
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVCaptureSession.wasInterruptedNotification,
                                                        object: recorder.engine.session)) { _ in recorder.interrupt() }
        .onReceive(NotificationCenter.default.publisher(for: AVCaptureSession.interruptionEndedNotification,
                                                        object: recorder.engine.session)) { _ in
            if scenePhase == .active { recorder.activate() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVCaptureSession.runtimeErrorNotification,
                                                        object: recorder.engine.session)) { note in
            recorder.interrupt()
            if scenePhase == .active, (note.userInfo?[AVCaptureSessionErrorKey] as? AVError)?.code == .mediaServicesWereReset {
                recorder.activate()
            }
        }
        .onDisappear { recorder.deactivate() }
    }
}

struct LockedBeat: Identifiable {
    let id: URL
    var duration: TimeInterval
    var thumbnail: UIImage?
}

// Only this session's recently recorded beats may be visible on the Lock Screen.
struct LockedRecorderOverlay: View {
    let beats: [LockedBeat]
    let recordingSince: Date?
    let ready: Bool
    let busy: Bool
    let message: String?
    let touchBegan: () -> Void
    let touchMoved: (CGFloat) -> Void
    let touchEnded: (Bool) -> Void
    let toggle: () -> Void
    let openPulse: () -> Void
    var flipCamera: (() -> Void)? = nil
    var holding = false
    var zoom: CGFloat = 1
    var zoomRange: ClosedRange<CGFloat> = 1...1
    var stepZoom: (Bool) -> Void = { _ in }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let accent = Color(red: 1, green: 56 / 255, blue: 60 / 255)

    private static func duration(_ seconds: TimeInterval, live: Bool = false) -> String {
        let time = max(0, Int(live ? seconds.rounded(.down) : seconds.rounded()))
        return time >= 3600
            ? String(format: "%d:%02d:%02d", time / 3600, (time / 60) % 60, time % 60)
            : String(format: "%02d:%02d", time / 60, time % 60)
    }

    var body: some View {
        VStack(spacing: 16) {
            let savedTime = beats.reduce(0) { $0 + $1.duration }
            TimelineView(.periodic(from: .now, by: recordingSince == nil ? 3600 : 0.2)) { context in
                let elapsed = recordingSince.map { max(0, context.date.timeIntervalSince($0)) } ?? 0
                Text(verbatim: Self.duration(savedTime + elapsed, live: recordingSince != nil))
                    .font(.headline.monospacedDigit())
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(.thinMaterial, in: Capsule())
                    .accessibilityLabel("Total recording time")
                    .accessibilityValue(Self.duration(savedTime + elapsed))
            }
            Spacer(minLength: 8)
            if let message {
                Text(message)
                    .font(.callout)
                    .multilineTextAlignment(.center)
                    .padding(10)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
            }
            let recording = recordingSince != nil
            HStack(spacing: 16) {
                zoomButton(inward: false)
                ZStack {
                    Circle().strokeBorder(.white, lineWidth: PulseRecorderStyle.ringWidth)
                        .frame(width: PulseRecorderStyle.shutterSize, height: PulseRecorderStyle.shutterSize)
                        .scaleEffect(holding ? PulseRecorderStyle.holdRingScale : 1)
                    RoundedRectangle(cornerRadius: recording ? PulseRecorderStyle.recordingRadius : PulseRecorderStyle.discSize / 2)
                        .fill(accent)
                        .frame(width: PulseRecorderStyle.discSize, height: PulseRecorderStyle.discSize)
                        .scaleEffect((recording ? PulseRecorderStyle.recordingScale : 1) * (holding ? PulseRecorderStyle.holdDiscScale : 1))
                }
                .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: recording)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: holding)
                .opacity(ready ? 1 : 0.5)
                .overlay {
                    ShutterInput(enabled: ready, recording: recording, began: touchBegan, moved: touchMoved, ended: touchEnded, toggle: toggle)
                }
                zoomButton(inward: true)
            }
            if !beats.isEmpty {
                ScrollViewReader { proxy in
                    ScrollView(.horizontal) {
                        LazyHStack(spacing: 8) {
                            ForEach(Array(beats.enumerated()), id: \.element.id) { index, beat in
                                ZStack(alignment: .bottom) {
                                    if let image = beat.thumbnail {
                                        Image(uiImage: image).resizable().scaledToFill()
                                    } else {
                                        Color.white.opacity(0.18).overlay { Image(systemName: "video.fill") }
                                    }
                                }
                                .frame(width: PulseRecorderStyle.thumbWidth, height: PulseRecorderStyle.thumbHeight)
                                .clipShape(RoundedRectangle(cornerRadius: 10))
                                .overlay(alignment: .bottom) {
                                    Text(verbatim: Self.duration(beat.duration)).font(.system(size: 10, weight: .semibold).monospacedDigit())
                                        .padding(.horizontal, 3).background(.black.opacity(0.72), in: Capsule())
                                        .padding(.bottom, 3)
                                }
                                .overlay(alignment: .top) {
                                    Text(verbatim: String(index + 1)).font(.system(size: 12, weight: .semibold).monospacedDigit())
                                        .padding(.horizontal, 4).frame(minWidth: PulseRecorderStyle.badgeSize, minHeight: PulseRecorderStyle.badgeSize)
                                        .background(.black.opacity(0.8), in: Capsule())
                                        .overlay { Capsule().strokeBorder(.white.opacity(0.5)) }
                                        .offset(y: -PulseRecorderStyle.badgeSize / 2)
                                }
                                .id(beat.id)
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel("Beat \(index + 1)")
                                .accessibilityValue(Self.duration(beat.duration))
                            }
                        }
                        .padding(.horizontal, 16).padding(.vertical, 15)
                    }
                    .frame(height: PulseRecorderStyle.thumbHeight + 30)
                    .scrollIndicators(.hidden)
                    .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 16))
                    .onChange(of: beats.last?.id) { _, newest in
                        if let newest { proxy.scrollTo(newest, anchor: .trailing) }
                    }
                }
            }
            HStack(spacing: 12) {
                if let flipCamera {
                    Button(action: flipCamera) {
                        Image(systemName: "arrow.triangle.2.circlepath.camera")
                            .frame(minWidth: 44, minHeight: 44).background(.thinMaterial, in: Circle())
                    }
                    .accessibilityLabel("Flip camera")
                    .disabled(!ready || busy || recording)
                }
                Button(action: openPulse) {
                    Label("Open Pulse", systemImage: "lock.open")
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 15).frame(minHeight: 44)
                        .background(.thinMaterial, in: Capsule())
                }
                .accessibilityHint("Unlock to continue in Pulse.")
                .accessibilityIdentifier("lockedCamera.openPulse")
                .disabled(busy)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundStyle(.white)
    }
    @ViewBuilder private func zoomButton(inward: Bool) -> some View {
        if zoomRange.lowerBound < zoomRange.upperBound {
            Button { stepZoom(inward) } label: {
                Image(systemName: inward ? "plus.magnifyingglass" : "minus.magnifyingglass")
                    .frame(width: 44, height: 44)
                    .background(.thinMaterial, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(inward ? Text("Zoom in") : Text("Zoom out"))
            .accessibilityValue(Text("\(Double(zoom), format: .number.precision(.fractionLength(0...1)))×"))
            .disabled(!ready || holding || (inward ? zoom >= zoomRange.upperBound : zoom <= zoomRange.lowerBound))
        }
    }
}

// A UIControl receives separate down, up and cancellation even when iOS interrupts
// a long press. Assistive activation uses the same tap toggle as the standard recorder.
private struct ShutterInput: UIViewRepresentable {
    let enabled: Bool
    let recording: Bool
    let began: () -> Void
    let moved: (CGFloat) -> Void
    let ended: (Bool) -> Void
    let toggle: () -> Void

    final class Control: UIControl {
        var began: (() -> Void)?
        var moved: ((CGFloat) -> Void)?
        private var touchOriginY: CGFloat = 0
        var ended: ((Bool) -> Void)?
        var toggle: (() -> Void)?
        override func beginTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
            touchOriginY = touch.location(in: window).y
            began?()
            return true
        }
        override func continueTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
            // Window coordinates keep the drag continuous outside the shutter and over the beat strip.
            moved?(touch.location(in: window).y - touchOriginY)
            return true
        }
        override func endTracking(_ touch: UITouch?, with event: UIEvent?) {
            if let touch { moved?(touch.location(in: window).y - touchOriginY) }
            ended?(false)
        }
        override func cancelTracking(with event: UIEvent?) { ended?(true) }
        override func accessibilityActivate() -> Bool {
            guard isEnabled else { return false }
            toggle?()
            return true
        }
    }
    func makeUIView(context: Context) -> Control {
        let control = Control()
        control.isAccessibilityElement = true
        control.accessibilityIdentifier = "recorder.record"
        control.accessibilityHint = String(localized: "Tap to start or stop. Hold to record. While holding, slide up to zoom in or down to zoom out.")
        return control
    }
    func updateUIView(_ view: Control, context: Context) {
        view.began = began
        view.moved = moved
        view.ended = ended
        view.toggle = toggle
        view.isEnabled = enabled
        view.accessibilityTraits = enabled ? [.button] : [.button, .notEnabled]
        view.accessibilityLabel = recording ? String(localized: "Stop recording") : String(localized: "Start recording")
    }
}

// Serialize all blocking session configuration and start/stop calls off the UI thread.
// Record controls are available only after configuration has committed and the session is running.
private final class MovieSession: @unchecked Sendable {
    let session = AVCaptureSession()
    let output = AVCaptureMovieFileOutput()
    // A virtual camera can switch optical lenses during a take as its zoom crosses a lens boundary.
    let backCamera = AVCaptureDevice.DiscoverySession(
        deviceTypes: [.builtInTripleCamera, .builtInDualWideCamera, .builtInDualCamera, .builtInWideAngleCamera],
        mediaType: .video, position: .back
    ).devices.first
    let frontCamera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front)
    var canFlip: Bool { backCamera != nil && frontCamera != nil }
    private let queue = DispatchQueue(label: "Pulse.LockedCamera.session")

    var videoDevice: AVCaptureDevice? {
        (output.connection(with: .video)?.inputPorts.first?.input as? AVCaptureDeviceInput)?.device
    }

    static func zoomRange(_ camera: AVCaptureDevice) -> ClosedRange<CGFloat> {
        let minimum = camera.minAvailableVideoZoomFactor
        let maximum = min(camera.maxAvailableVideoZoomFactor, camera.activeFormat.videoMaxZoomFactor,
                          PulseRecorderStyle.maxZoomFactor)
        return minimum...max(minimum, maximum)
    }

    func setZoom(_ factor: CGFloat, on camera: AVCaptureDevice, corrected: @escaping @MainActor (CGFloat) -> Void) {
        queue.async { [self] in
            // A flip or interruption can finish before a queued touch sample reaches the camera.
            guard camera === videoDevice, session.isRunning, !session.isInterrupted else { return }
            if (try? camera.lockForConfiguration()) != nil {
                let range = Self.zoomRange(camera)
                camera.videoZoomFactor = min(max(factor, range.lowerBound), range.upperBound)
                camera.unlockForConfiguration()
            }
            let applied = camera.videoZoomFactor
            if applied != factor { Task { @MainActor in corrected(applied) } }
        }
    }

    // Enqueue synchronously so starts and stops follow the order of the scene events.
    func start(allowAudio: Bool, completion: @escaping @MainActor ((running: Bool, hasAudio: Bool)) -> Void) {
        queue.async { [self] in
            let state = startRunning(allowAudio: allowAudio)
            Task { @MainActor in completion(state) }
        }
    }

    private func startRunning(allowAudio: Bool) -> (running: Bool, hasAudio: Bool) {
        if session.inputs.isEmpty {
            guard configureVideo() else { return (false, false) }
            if let camera = (session.inputs.first as? AVCaptureDeviceInput)?.device {
                applyRecorderFormat(camera)
            }
        }
        // iOS expects a live viewfinder immediately, including while someone
        // decides whether to unlock the app to grant microphone access.
        if allowAudio, output.connection(with: .audio) == nil,
           let mic = AVCaptureDevice.default(for: .audio),
           let input = try? AVCaptureDeviceInput(device: mic) {
            session.beginConfiguration()
            if session.canAddInput(input) { session.addInput(input) }
            session.commitConfiguration()
        }
        if !session.isRunning { session.startRunning() }
        return (session.isRunning && !session.isInterrupted, output.connection(with: .audio) != nil)
    }

    func stop() {
        queue.async { [self] in
            if session.isRunning { session.stopRunning() }
        }
    }

    func flip() async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                guard let oldInput = session.inputs.compactMap({ $0 as? AVCaptureDeviceInput }).first(where: { $0.device.hasMediaType(.video) }),
                      let next = oldInput.device.position == .back ? frontCamera : backCamera,
                      let newInput = try? AVCaptureDeviceInput(device: next) else {
                    continuation.resume(returning: false)
                    return
                }
                session.beginConfiguration()
                session.removeInput(oldInput)
                let changed = session.canAddInput(newInput)
                if changed {
                    session.addInput(newInput)
                } else if session.canAddInput(oldInput) {
                    session.addInput(oldInput)
                }
                session.commitConfiguration()
                applyRecorderFormat(changed ? next : oldInput.device, resetZoom: changed)
                continuation.resume(returning: changed)
            }
        }
    }

    private func applyRecorderFormat(_ camera: AVCaptureDevice, resetZoom: Bool = true) {
        guard let connection = output.connection(with: .video) else { return }
        if output.supportedOutputSettingsKeys(for: connection).contains(AVVideoCodecKey),
           output.availableVideoCodecTypes.contains(.h264) {
            output.setOutputSettings([AVVideoCodecKey: AVVideoCodecType.h264], for: connection)
        }
        // Match the standalone recorder's portrait-locked interface even in a sideways grip.
        if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
        let supports30 = camera.activeFormat.videoSupportedFrameRateRanges.contains {
            $0.minFrameRate <= 30 && $0.maxFrameRate >= 30
        }
        guard (try? camera.lockForConfiguration()) != nil else { return }
        defer { camera.unlockForConfiguration() }
        if supports30 {
            let frame = CMTime(value: 1, timescale: 30)
            camera.activeVideoMinFrameDuration = frame
            camera.activeVideoMaxFrameDuration = frame
        }
        guard resetZoom else { return }
        // For example, the physical 1× lens on a triple camera can be absolute zoom factor 2.
        let range = Self.zoomRange(camera)
        let neutral = 1 / camera.displayVideoZoomFactorMultiplier
        camera.videoZoomFactor = min(max(neutral, range.lowerBound), range.upperBound)
    }

    private func configureVideo() -> Bool {
        guard let camera = backCamera ?? frontCamera,
              let video = try? AVCaptureDeviceInput(device: camera) else { return false }

        session.beginConfiguration()
        defer { session.commitConfiguration() }
        if session.canSetSessionPreset(.hd1920x1080) { session.sessionPreset = .hd1920x1080 }
        guard session.canAddInput(video) else { return false }
        session.addInput(video)
        guard session.canAddOutput(output) else {
            session.removeInput(video)
            return false
        }
        session.addOutput(output)
        // A recording interrupted by suspension may contain complete playable fragments.
        output.movieFragmentInterval = CMTime(seconds: 1, preferredTimescale: 600)
        return true
    }
}

@MainActor
private final class LockedRecorder: NSObject, ObservableObject, AVCaptureFileOutputRecordingDelegate {
    enum PressSource { case touch, hardware }

    let engine = MovieSession()
    private let session: LockedCameraCaptureSession
    @Published private(set) var recordingSince: Date?
    @Published private(set) var ready = false
    @Published private(set) var busy = false
    @Published private(set) var holding = false
    @Published private(set) var zoomFactor: CGFloat = 1
    private var dragBase: CGFloat = 1
    private var zoomRange: ClosedRange<CGFloat> = 1...1
    private(set) var displayZoomMultiplier: CGFloat = 1
    var displayZoomRange: ClosedRange<CGFloat> {
        (zoomRange.lowerBound * displayZoomMultiplier)...(zoomRange.upperBound * displayZoomMultiplier)
    }
    @Published private(set) var beats = [LockedBeat]()
    @Published private(set) var message: String?
    private var shouldRun = false
    private var lifecycle = LockedCameraLifecycle()
    private var activeMovie: URL?
    private var takeStarted = Date()
    private var takeStopped: Date?
    private var openAfterSave = false
    private var queuedTake = false
    private var press = HardwareShutterPress()
    private var pressSource: PressSource?
    private var holdOwnsTake = false

    init(session: LockedCameraCaptureSession) { self.session = session }

    func activate() {
        shouldRun = true
        guard !ready else { return }
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
            report(String(localized: "Open Pulse to allow camera access."))
            return
        }
        guard let generation = lifecycle.beginStart() else { return }
        let allowAudio = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        engine.start(allowAudio: allowAudio) { [weak self] state in
            guard let self, self.lifecycle.finishStart(generation) else { return }
            self.syncZoom()
            self.ready = state.running && allowAudio && state.hasAudio
            if !state.running {
                self.report(String(localized: "Camera unavailable. Open Pulse to continue."))
            } else if !allowAudio {
                self.report(String(localized: "Open Pulse to allow microphone access for recording."))
            } else if !state.hasAudio {
                self.report(String(localized: "Microphone unavailable. Open Pulse to continue."))
            } else {
                self.message = nil
            }
        }
    }

    func deactivate() {
        shouldRun = false
        interrupt()
        if activeMovie == nil { engine.stop() }
    }

    func interrupt() {
        lifecycle.invalidate()
        ready = false
        queuedTake = false
        if let source = pressSource { endPress(source, cancelled: true) }
        stopRecording()
        if shouldRun { report(String(localized: "Camera interrupted. Open Pulse to continue.")) }
    }

    func flipCamera() async {
        guard ready, activeMovie == nil, !busy, pressSource == nil else { return }
        ready = false
        busy = true
        let generation = lifecycle.generation
        let changed = await engine.flip()
        busy = false
        guard generation == lifecycle.generation else { return }
        syncZoom()
        ready = shouldRun && engine.session.isRunning && !engine.session.isInterrupted
        if !changed { report(String(localized: "Couldn’t switch cameras.")) }
    }

    private func syncZoom() {
        guard let camera = engine.videoDevice else {
            zoomRange = 1...1
            displayZoomMultiplier = 1
            zoomFactor = 1
            return
        }
        zoomRange = MovieSession.zoomRange(camera)
        displayZoomMultiplier = camera.displayVideoZoomFactorMultiplier
        zoomFactor = camera.videoZoomFactor
    }

    func dragZoom(_ translationY: CGFloat) {
        guard ready, holding, pressSource == .touch else { return }
        changeZoom(PulseRecorderStyle.dragZoom(base: dragBase, translationY: translationY,
                                              minimum: zoomRange.lowerBound, maximum: zoomRange.upperBound))
    }

    func stepZoom(inward: Bool) {
        guard ready, pressSource == nil else { return }
        let next = inward ? zoomFactor * 2 : zoomFactor / 2
        changeZoom(min(max(next, zoomRange.lowerBound), zoomRange.upperBound))
    }

    private func changeZoom(_ factor: CGFloat) {
        guard factor != zoomFactor, let camera = engine.videoDevice else { return }
        zoomFactor = factor
        engine.setZoom(factor, on: camera) { [weak self] applied in
            guard let self, camera === self.engine.videoDevice, self.zoomFactor == factor else { return }
            self.zoomFactor = applied
        }
    }

    func beginPress(_ source: PressSource) {
        guard ready, pressSource == nil else { return }
        let deadline = DispatchTime.now() + .milliseconds(Int(PulseRecorderStyle.holdMilliseconds))
        guard press.begin(deadline: deadline) else { return }
        pressSource = source
        DispatchQueue.main.asyncAfter(deadline: deadline) { [weak self] in
            guard let self, self.pressSource == source, self.ready, self.press.recognizeHold(deadline: deadline) else { return }
            self.holding = true
            if source == .touch { self.dragBase = self.zoomFactor }
            self.holdOwnsTake = self.recordingSince == nil && !self.queuedTake
            if self.holdOwnsTake {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                self.startRecording()
            }
        }
    }

    func endPress(_ source: PressSource, cancelled: Bool) {
        guard pressSource == source else { return }
        let action = press.finish(at: .now(), cancelled: cancelled || !ready)
        pressSource = nil
        holding = false
        switch action {
        case .tap: toggleRecording()
        case .holdEnd where holdOwnsTake:
            queuedTake = false
            stopRecording()
        default: break
        }
        holdOwnsTake = false
    }

    func toggleRecording() {
        guard ready, pressSource == nil else { return }
        if recordingSince != nil { stopRecording() }
        else if queuedTake { queuedTake = false }
        else { startRecording() }
    }

    private func startRecording() {
        guard ready else { return }
        if activeMovie != nil {
            // The last take is finalizing. A hold released before that finishes cancels the queued start.
            queuedTake = true
            return
        }
        guard !busy, engine.session.isRunning, !engine.session.isInterrupted,
              let video = engine.output.connection(with: .video), video.isActive else { return }
        let started = Date()
        let stamp = Int64(started.timeIntervalSince1970 * 1000)
        let directory = session.sessionContentURL.appendingPathComponent("Recording", isDirectory: true)
        let movie = directory.appendingPathComponent("\(stamp)-\(UUID()).mov")
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        } catch {
            report(String(localized: "Couldn’t create the recording. Open Pulse to try again."))
            return
        }
        message = nil
        activeMovie = movie
        takeStarted = started
        takeStopped = nil
        recordingSince = started
        engine.output.startRecording(to: movie, recordingDelegate: self)
    }

    private func stopRecording() {
        guard recordingSince != nil else { return }
        takeStopped = Date()
        recordingSince = nil
        busy = true
        if engine.output.isRecording { engine.output.stopRecording() }
    }

    nonisolated func fileOutput(_ output: AVCaptureFileOutput, didStartRecordingTo fileURL: URL,
                                from connections: [AVCaptureConnection]) {
        Task { @MainActor in
            // A release or interruption may have arrived before the writer started.
            if fileURL.lastPathComponent == activeMovie?.lastPathComponent, recordingSince == nil, engine.output.isRecording {
                engine.output.stopRecording()
            }
        }
    }

    nonisolated func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo fileURL: URL,
                                from connections: [AVCaptureConnection], error: Error?) {
        let playable = error == nil || (error as NSError?)?.userInfo[AVErrorRecordingSuccessfullyFinishedKey] as? Bool == true
        Task { @MainActor in finish(movie: fileURL, playable: playable) }
    }

    private func finish(movie: URL, playable: Bool) {
        guard movie.lastPathComponent == activeMovie?.lastPathComponent else { return }
        activeMovie = nil
        recordingSince = nil
        busy = false
        if !shouldRun { engine.stop() }
        do {
            guard playable else { throw CocoaError(.fileReadCorruptFile) }
            let saved = session.sessionContentURL.appendingPathComponent(movie.lastPathComponent)
            try FileManager.default.moveItem(at: movie, to: saved)
            beats.append(LockedBeat(id: saved, duration: (takeStopped ?? Date()).timeIntervalSince(takeStarted)))
            UIAccessibility.post(notification: .announcement, argument: String(localized: "Beat \(beats.count) saved"))
            Task { await loadThumbnail(for: saved) }
        } catch {
            // Pulse probes the original writer file after unlock for recoverable footage.
            queuedTake = false
            report(String(localized: "Recording interrupted. Open Pulse to recover available video."))
        }
        if openAfterSave {
            openAfterSave = false
            Task { await openPulse() }
        } else if queuedTake {
            queuedTake = false
            startRecording()
        }
    }

    private func loadThumbnail(for url: URL) async {
        let asset = AVURLAsset(url: url)
        let duration = try? await asset.load(.duration).seconds
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 160, height: 200)
        let frame = try? await generator.image(at: .zero)
        guard let index = beats.firstIndex(where: { $0.id == url }) else { return }
        if let duration, duration.isFinite, duration > 0 { beats[index].duration = duration }
        if let frame { beats[index].thumbnail = UIImage(cgImage: frame.image) }
    }

    func openPulse() async {
        guard !busy else { return }
        queuedTake = false
        if recordingSince != nil {
            openAfterSave = true
            stopRecording()
            return
        }
        if let source = pressSource { endPress(source, cancelled: true) }
        busy = true
        let wasReady = ready
        let generation = lifecycle.generation
        ready = false
        defer {
            busy = false
            if wasReady, generation == lifecycle.generation {
                ready = shouldRun && engine.session.isRunning && !engine.session.isInterrupted
            }
        }
        let activity = NSUserActivity(activityType: NSUserActivityTypeLockedCameraCapture)
        if beats.isEmpty { activity.userInfo = ["destination": "recorder"] }
        do {
            try await session.openApplication(for: activity)
        } catch {
            report(String(localized: "Unlock to open Pulse."))
        }
    }

    private func report(_ text: String) {
        message = text
        UIAccessibility.post(notification: .announcement, argument: text)
    }
}

private final class PreviewView: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    var preview: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
}

private struct CameraPreview: UIViewRepresentable {
    @ObservedObject var recorder: LockedRecorder

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.preview.videoGravity = .resizeAspectFill
        view.preview.session = recorder.engine.session
        // Install immediately, even during warm-up: iOS requires a capture interaction
        // to keep the locked capture scene alive. The recorder gates premature events.
        view.addInteraction(AVCaptureEventInteraction { [weak recorder] event in
            switch event.phase {
            case .began: recorder?.beginPress(.hardware)
            case .ended: recorder?.endPress(.hardware, cancelled: false)
            case .cancelled: recorder?.endPress(.hardware, cancelled: true)
            @unknown default: recorder?.endPress(.hardware, cancelled: true)
            }
        })
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {
        if let connection = view.preview.connection, connection.videoRotationAngle != 90,
           connection.isVideoRotationAngleSupported(90) {
            connection.videoRotationAngle = 90
        }
    }
}
