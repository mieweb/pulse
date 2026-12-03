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
        ZStack(alignment: .bottom) {
            CameraPreview(recorder: recorder)
                .ignoresSafeArea()
                .accessibilityHidden(true)
            VStack(spacing: 8) {
                if let message = recorder.message {
                    Text(message).font(.callout).multilineTextAlignment(.center)
                }
                if let started = recorder.recordingSince {
                    Text(started, style: .timer)
                        .font(.headline.monospacedDigit())
                        .accessibilityLabel("Recording time")
                }
                if recorder.ready || recorder.recordingSince != nil {
                    Button(action: recorder.toggleRecording) {
                        Label(
                            recorder.recordingSince == nil ? "Record video" : "Stop recording",
                            systemImage: recorder.recordingSince == nil ? "record.circle" : "stop.fill"
                        )
                        .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.red)
                    .disabled(!recorder.canCapture)
                }
                Button {
                    Task { await recorder.openPulse() }
                } label: {
                    Label("Open Pulse", systemImage: "lock.open")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(recorder.busy)
            }
            .padding(.horizontal)
            .padding(.vertical, 8)
            .background(.black.opacity(0.78))
        }
        .background(.black)
        .preferredColorScheme(.dark)
        .task { await recorder.activate() }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active: Task { await recorder.activate() }
            case .inactive: recorder.stopRecording()
            case .background: recorder.deactivate()
            @unknown default: break
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVCaptureSession.wasInterruptedNotification,
                                                         object: recorder.engine.session)) { _ in
            recorder.interrupt()
        }
        .onReceive(NotificationCenter.default.publisher(for: AVCaptureSession.interruptionEndedNotification,
                                                         object: recorder.engine.session)) { _ in
            if scenePhase == .active { Task { await recorder.activate() } }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVCaptureSession.runtimeErrorNotification,
                                                         object: recorder.engine.session)) { notification in
            recorder.interrupt()
            let error = notification.userInfo?[AVCaptureSessionErrorKey] as? AVError
            if scenePhase == .active, error?.code == .mediaServicesWereReset {
                Task { await recorder.activate() }
            }
        }
        .onDisappear { recorder.deactivate() }
    }
}

// Serialize all blocking session configuration and start/stop calls off the UI thread.
// Record controls are available only after configuration has committed and the session is running.
private final class MovieSession: @unchecked Sendable {
    let session = AVCaptureSession()
    let output = AVCaptureMovieFileOutput()
    let camera = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
    private let queue = DispatchQueue(label: "Pulse.LockedCamera.session")

    func start() async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                if session.inputs.isEmpty {
                    guard configure() else {
                        continuation.resume(returning: false)
                        return
                    }
                    applyRecorderFormat()
                }
                if !session.isRunning { session.startRunning() }
                continuation.resume(returning: session.isRunning && !session.isInterrupted)
            }
        }
    }

    func stop() {
        queue.async { [self] in
            if session.isRunning { session.stopRunning() }
        }
    }

    private func applyRecorderFormat() {
        guard let camera, let connection = output.connection(with: .video) else { return }
        if output.supportedOutputSettingsKeys(for: connection).contains(AVVideoCodecKey),
           output.availableVideoCodecTypes.contains(.h264) {
            output.setOutputSettings([AVVideoCodecKey: AVVideoCodecType.h264], for: connection)
        }
        // Match the standalone recorder's portrait-locked interface even in a sideways grip.
        if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
        let supports30 = camera.activeFormat.videoSupportedFrameRateRanges.contains {
            $0.minFrameRate <= 30 && $0.maxFrameRate >= 30
        }
        if supports30, (try? camera.lockForConfiguration()) != nil {
            let frame = CMTime(value: 1, timescale: 30)
            camera.activeVideoMinFrameDuration = frame
            camera.activeVideoMaxFrameDuration = frame
            camera.unlockForConfiguration()
        }
    }

    private func configure() -> Bool {
        guard let camera, let microphone = AVCaptureDevice.default(for: .audio),
              let video = try? AVCaptureDeviceInput(device: camera),
              let audio = try? AVCaptureDeviceInput(device: microphone) else { return false }

        session.beginConfiguration()
        defer { session.commitConfiguration() }
        if session.canSetSessionPreset(.hd1920x1080) { session.sessionPreset = .hd1920x1080 }
        guard session.canAddInput(video) else { return false }
        session.addInput(video)
        guard session.canAddInput(audio) else {
            session.removeInput(video)
            return false
        }
        session.addInput(audio)
        guard session.canAddOutput(output) else {
            session.removeInput(audio)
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
    let engine = MovieSession()
    let session: LockedCameraCaptureSession
    @Published private(set) var recordingSince: Date?
    @Published private(set) var ready = false
    @Published private(set) var busy = false
    @Published private(set) var message: String?
    private var shouldRun = false
    private var preparing = false
    private var offeredPermissionHandoff = false
    private var activeMovie: URL?
    private var openAfterSave = false

    var canCapture: Bool { ready && !busy }

    init(session: LockedCameraCaptureSession) { self.session = session }

    func activate() async {
        shouldRun = true
        guard !preparing, !ready else { return }
        guard engine.camera != nil else {
            message = String(localized: "Video capture is unavailable on this device.")
            return
        }
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized,
              AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            message = String(localized: "Open Pulse to allow camera and microphone access.")
            // Permission prompts belong to the authenticated app.
            if !offeredPermissionHandoff {
                offeredPermissionHandoff = true
                await openPulse()
            }
            return
        }
        preparing = true
        let running = await engine.start()
        preparing = false
        guard shouldRun else {
            engine.stop()
            return
        }
        ready = running
        if running {
            if activeMovie == nil { message = nil }
        } else {
            announce(String(localized: "Camera unavailable. Open Pulse to try again."))
        }
    }

    func deactivate() {
        shouldRun = false
        ready = false
        stopRecording()
        if activeMovie == nil { engine.stop() }
    }

    func interrupt() {
        ready = false
        stopRecording()
        if activeMovie == nil { announce(String(localized: "Camera interrupted. Open Pulse to continue.")) }
    }

    func toggleRecording() {
        guard canCapture else { return }
        if recordingSince != nil {
            stopRecording()
            return
        }
        guard engine.session.isRunning, !engine.session.isInterrupted,
              let connection = engine.output.connection(with: .video), connection.isActive else {
            interrupt()
            return
        }
        let started = Date()
        let stamp = Int64(started.timeIntervalSince1970 * 1000)
        let directory = session.sessionContentURL.appendingPathComponent("Recording", isDirectory: true)
        let movie = directory.appendingPathComponent("\(stamp)-\(UUID()).mov")
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        } catch {
            announce(String(localized: "Couldn’t create the recording. Open Pulse to try again."))
            return
        }
        activeMovie = movie
        recordingSince = started
        engine.output.startRecording(to: movie, recordingDelegate: self)
        announce(String(localized: "Recording"))
    }

    func stopRecording() {
        guard recordingSince != nil else { return }
        recordingSince = nil
        busy = true
        announce(String(localized: "Saving clip…"))
        if engine.output.isRecording { engine.output.stopRecording() }
    }

    nonisolated func fileOutput(_ output: AVCaptureFileOutput, didStartRecordingTo fileURL: URL,
                                from connections: [AVCaptureConnection]) {
        Task { @MainActor in
            // A stop or interruption can arrive before AVFoundation starts writing.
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
            try FileManager.default.moveItem(at: movie, to: session.sessionContentURL.appendingPathComponent(movie.lastPathComponent))
            announce(String(localized: "Clip saved"))
        } catch {
            // The original stays in the session. Pulse checks it for usable video after unlock.
            announce(String(localized: "Recording interrupted. Open Pulse to recover available video."))
        }
        if openAfterSave {
            openAfterSave = false
            Task { await openPulse() }
        }
    }

    func openPulse() async {
        guard !busy else { return }
        if recordingSince != nil {
            openAfterSave = true
            stopRecording()
            return
        }
        busy = true
        defer { busy = false }
        do {
            try await session.openApplication(for: NSUserActivity(activityType: NSUserActivityTypeLockedCameraCapture))
        } catch {
            announce(String(localized: "Unlock to open Pulse."))
        }
    }

    private func announce(_ text: String) {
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
        view.addInteraction(AVCaptureEventInteraction { [weak recorder] event in
            if event.phase == .ended { recorder?.toggleRecording() }
        })
        return view
    }

    func updateUIView(_ view: PreviewView, context: Context) {
        if recorder.ready, let connection = view.preview.connection, connection.isVideoRotationAngleSupported(90) {
            connection.videoRotationAngle = 90
        }
        for case let interaction as AVCaptureEventInteraction in view.interactions {
            interaction.isEnabled = recorder.canCapture
        }
    }
}
