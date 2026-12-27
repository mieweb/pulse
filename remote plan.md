# Pulse Desktop Remote

Put your phone beside the keyboard, frame a piece of the Mac desktop, then hold a button in Pulse Cam while demonstrating something on screen. Releasing the button adds one screen clip to the selected Pulse draft. The proof of concept supports optional phone narration or the Mac's audio setting. The Windows client is a later checkpoint.

## Try the Mac remote with iOS or Android

Follow the [Pulse Desktop setup instructions](https://github.com/mieweb/pulse-desktop#build-and-run-on-mac) for signing and prerequisites. For the unified Mac build, install dependencies in both checkouts and run `npm run build:mac -- ../pulse` from the desktop checkout. Use a native build of Pulse Cam on iOS or Android. See the [Android pairing and test instructions](modules/pulse-desktop-remote/README.md).

1. Open a project in Pulse Desktop. Move the main window to the desired display. Open **Full screen** and select **Portrait** to draw a 9:16 region. Use **Check screen recording access** in the same sheet if macOS needs permission. The red shutter and `Cmd+Shift+R` both record locally while the phone is disconnected.
2. [Link the Mac in My Devices](docs/persistence.md#record-a-linked-mac-display) and choose **Mac display**. Already linked? Open **New project → Desktop remote**. For an independent QR pairing, choose **Pair iPhone → Show QR code** on the Mac, **Scan Mac QR code → Pair with Mac** in Pulse and **Approve iPhone** on the Mac. Both devices must be on the same private IPv4 subnet.
3. On the phone, open **Capture settings** to select an existing project or create one on the first take. Choose an audio source beside the shutter. Keep Pulse Cam in the foreground, hold **Hold to record**, then release. The separate start and stop buttons support hands-free narration.
4. After **Clip added to project**, choose **Open project** to edit. The original video stays on the Mac. Close the remote and open **Desktop remote** again to reconnect automatically, including after restarting both apps. The Mac needs a selected 9:16 frame before the next take. Choose **Retry transfer** for a pending clip.
5. In **My Devices** on the Mac, turn off **Remote recording** to pause a linked device, or **Unlink** to remove its access. For an independent QR pairing, **Pause remote** stops the Mac listener until you choose **Resume remote**. **Forget iPhone** on the Mac or **Forget Mac** on the phone removes trust. If you forget while offline, clear the pairing on the other device too. An older, temporary pairing needs one fresh scan with the updated apps.

The packaged Apple-silicon Mac app and iPhone simulator recorded two takes into one project. Development-signed iPhone and local Mac builds are available for hands-on testing. [Test results and screenshots](screenshots/validation/desktop-remote/README.md)

**Pending take recovery.** If a connection drops, try **Retry transfer** first. A
[local receipt](docs/persistence.md#paired-mac-recordings-on-ios-and-android) lets the phone finish
acknowledgement without adding a clip back after Undo. If Start never
reached the Mac or a take ended before its first frame, there may be no file to retrieve.
Choose **Discard transfer** for a linked Mac or **Forget Mac** for a QR pairing.
Both discard pending narration. Only the QR option requires pairing again. Check the original on the Mac before you do this.

## Record into a project on iOS or Android

In the editor or recorder, choose **+ → Mac display** once. Hold the red shutter and
release to add a clip, or tap **Start recording** and **Stop recording**. While you see
**Saving clip…**, the preview dims and the shutter ignores presses. When **Hold to record**
returns, press again for another clip with the same Mac and audio choice.

Pulse inserts the clips in recording order at the editor's original playhead or beat
boundary, or at the recorder's insertion cursor. The project clip count updates after
each import. Choose **Back to project** when finished. Undo in the editor can remove the
insertion and rejoin a split.

The preview shows the selected 9:16 region on macOS 14 or later. Pulse Desktop needs Screen
Recording access. The phone requests a new frame roughly twice a second while the connected
shutter is visible. **Live on linked device** or **Live on iPhone** indicates sharing on the Mac.
Close the phone remote or pause the corresponding access on the Mac to end sharing. Recording still works with an older
paired Mac that lacks preview support.

The preview uses authenticated `GET /preview` on the existing pinned connection. Each response
contains a 270 × 480 JPEG of at most 256 KiB. Preview requests never extend the take watchdog.
The phone keeps frames in memory and imports only the completed MP4. The pending take stores
its project and insertion point until acknowledgement, so a retry cannot redirect it to the
project currently on screen. Earlier takes without an insertion point still append.

### Choose what to hear

The live picture is silent to prevent feedback. The checkmark above the shutter shows
which input will be recorded. Play the finished clip in the phone project to hear it.
Pulse remembers the last choice of phone or Mac for this pairing.

| Phone selection | What the saved clip contains                                                                                                                                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phone mic**   | The phone adds its microphone recording to the video locally. The original on the Mac is video only.                                                                                                                                                                      |
| **Mac mic**     | Pulse Desktop records its chosen microphone. Select the arrow next to **Mic on** to change it.                                                                                                                                                                            |
| **Mac sound**   | On macOS 13 or later, choose **Audio settings → Audio source → Mac system audio** on the Mac first. This records other apps across the Mac, even outside the selected frame, and leaves the microphone off. It resets to the default microphone when Pulse Desktop quits. |
| **Mac muted**   | Video only. Choose **Phone mic** or enable audio on the Mac to include sound.                                                                                                                                                                                             |

An older Mac that does not report the selected input appears as **Mac input**. New Macs
report the input category on the authenticated heartbeat and the actual source on Start.
Only the category travels over the pairing. A pending take keeps its source on retry.
Quiet mono microphone takes get up to 15 dB of gain during phone import. The original stays
unchanged. If little or no signal is detected, Pulse saves the video and warns you.
If playback is muted for the project, open **+ → Narrate → Video audio** to turn it on.

## What one take feels like

1. **Link.** Link a personal Mac in My Devices or approve one phone by QR. Reopen Desktop remote to connect with the saved Mac. Closing the remote leaves the pairing intact and returns the Mac shutter to local use after the phone’s presence timeout.
2. **Frame.** On the computer, choose a display and drag a rectangle over the material to show. Its proportions come from the phone's draft. Pulse currently uses a 9:16 portrait canvas displayed at 1080 × 1920, so a smaller 9:16 rectangle scales to fit. Move the frame as a unit or resize it from a corner. Keep the selection between takes. [Pulse’s media format](src/utils/import-normalization.ts)
3. **Record.** Arm the frame and return focus to the application being demonstrated. The selector closes, so clicks reach the foreground app. Hold **Hold to record** on the phone, speak, and use the computer normally. The phone shows when capture actually starts. Release to stop. Each new press makes a separate take. Reframe between takes with **Move or resize frame**. During a take, drag the frame border on the Mac to pan without resizing.
4. **Review.** The phone shows transfer progress, then the clip at the insertion point chosen when the take began. Play, trim, undo, or export it alongside camera clips. **Stop take** on the desktop can end a remote take. Either device can forget a saved pairing. A centered tap-to-start / tap-to-stop option on the phone supports either thumb and screen readers. [One-handed navigation](docs/one-handed-navigation.md)

## Build on the two existing apps

**Desktop.** Extend the existing Tauri/React/Rust app. It already has a local hold-to-record shortcut and a ratio-aware selection overlay. Route a paired phone's shutter through the same recording lifecycle. In remote mode, keyboard input stays with the foreground app. [Pulse Desktop](https://github.com/mieweb/pulse-desktop/tree/539cd29b039fcdc30b3174df8e70ee9fd399153a) · [Region overlay](https://github.com/mieweb/pulse-desktop/blob/539cd29b039fcdc30b3174df8e70ee9fd399153a/src/components/RegionOverlay.tsx)

**macOS capture.** The original native path selected the first display. The Mac proof of concept sends the selected display, rectangle origin, and size to ScreenCaptureKit, converts display points to pixels, and excludes Pulse’s own windows. It preserves the hold duration even when the desktop is static. [Current native capture](https://github.com/mieweb/pulse-desktop/blob/539cd29b039fcdc30b3174df8e70ee9fd399153a/crates/screen-capture/src/macos/SCRecorder.m) · [Apple’s source rectangle](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/sourcerect)

**Windows capture.** The current backend returns a placeholder duration. Budget a real capture and encoding path. Start with the Windows Graphics Capture display picker, map the selected frame to display pixels at the current DPI, crop in memory, and encode only those pixels to H.264. A playable file from an installed Windows build is a release gate. [Current Windows backend](https://github.com/mieweb/pulse-desktop/blob/539cd29b039fcdc30b3174df8e70ee9fd399153a/src-tauri/src/capture/windows.rs) · [Microsoft’s screen capture API](https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture)

**Pulse Cam.** Put remote pairing in the standalone shell. Give the desktop QR its own link purpose and dispatch it before the existing upload-link matcher on cold and warm launch. Keep remote sessions independent of PulseVault upload credentials. Import the finished clip through the existing external-clip path so the editor and export receive an ordinary draft segment. [Link entry](src/app/+native-intent.tsx) · [Pairing listener](src/features/upload/pairing/upload-deep-link-provider.tsx) · [Clip import](src/features/recorder/add-external-clip.ts)

## LAN pairing and recording

The Mac listens on one port bound to the selected physical Wi-Fi or Ethernet address. Only directly connected private IPv4 peers on its subnet can reach the service. The app excludes VPN and virtual interfaces and never uses port forwarding or a cloud relay. The listener closes on pause, quit or network change. Guest networks that isolate clients can prevent pairing.

**My Devices.** Opening the remote requests a fresh token, certificate pin and endpoint on
the authenticated personal link. Pulse Desktop prefers the network interface used by that
link. It keeps the pending clip in a separate Keychain record for each link. Losing access
ends that controller’s session. The phone requests credentials again over the same personal
link to retry a transfer. A guest project invitation cannot authorize a recording.

**QR pairing.** While enabled, this listener resumes on the saved interface when available.
Use **Resume remote** to change interfaces.

The QR carries the LAN address, port, TLS certificate fingerprint and a single-use, two-minute invitation. The in-app scanner passes only desktop invitations to the same validator as the system link. Mac approval issues a random bearer credential. Protocol version 1 returns it to this phone, which stores it and the pin in SecureStore on the phone. The Mac saves the certificate, private key, token verifier, network settings and pending transfer identity in its Keychain. It discards the invitation. An ordinary close or network loss keeps the pairing. Forgetting the phone removes the stored Mac identity and closes the listener.

When the saved endpoint fails, Pulse Cam resolves only the paired Mac’s `_pulsecam-ptt._tcp` Bonjour service. The service name includes a short prefix of the public certificate fingerprint. The client verifies the full saved pin and an authenticated heartbeat before saving a changed private address or port. Discovery cannot start a take. A lost heartbeat still stops an active recording. [Apple local-network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)

```mermaid
sequenceDiagram
    participant P as Pulse Cam on phone
    participant D as Paired desktop
    P->>D: Press to start take with a unique ID
    D-->>P: Recording started
    P->>D: Release to stop the same take
    D-->>P: Cropped clip ready
    P->>D: Fetch the MP4 over the pinned LAN connection
    P->>P: Import the clip into the selected draft
    P-->>D: Clip committed for this take ID
```

- **Phone narration.** The phone starts its microphone before sending Start. Its audio clock and the Mac's start acknowledgement align the captured frames. The phone holds the first or last frame as needed to preserve the spoken interval. Measure the residual network offset and clock drift on physical devices. A release target is audio within 100 ms of a visible cue at both ends of a two-minute take.
- **Interruptions.** Scope Start and Stop to a take ID. Duplicate commands return the known state. A release during startup closes that take even if its first frame arrives late. If the phone locks, the link goes silent, the display changes, or either user stops, end capture and show what was saved. Bound the lost-connection timeout and verify it on both platforms. Reconnecting requires a new press to record.
- **Delivery.** Keep phone audio and cropped desktop video under the take ID until the phone verifies the transfer, assembles the narrated MP4, and commits it at the saved draft anchor. Journal the pending import with a stable segment ID. On reconnect or relaunch, retry the unfinished step and recognize a prior commit if its acknowledgement was lost. Offer retry or discard for incomplete takes. A full recovery follow-up would let the originating phone reclaim pending media after a Mac restart. In the proof of concept, transfer retries use the active pairing session and the original file remains in the Mac project. [Existing screen-take recovery](src/features/screen-capture/screen-capture.ts) · [Draft persistence](docs/persistence.md)

## Bring the desktop and phone back into sync

The [My Devices plan](docs/my-devices-plan.md) covers linking, project sync and permissions.
A Mac can join as your own device in **My Devices** or as a guest on one project
in **Collaborate**. Windows support is planned. The connection you choose determines access. A guest has no library browsing,
device control or model access. Keep existing remote pairings and pending takes working.
Today, the phone imports the finished take and the Mac keeps the source recording. With project
sync enabled, both timelines should play the same narrated take exactly once, including after a
retry.

Use the shipping phone app as the reference for what a project means and how editing works. Keep the Mac sidebar, keyboard shortcuts, Finder access, and movable screen frame. The phone can keep its one-handed layout.

1. **Library and recorder.** The Mac proof of concept now uses Pulse artwork, project covers, clip counts and durations, the red hold shutter, and a separate pairing sheet. The current frame and recording state come from the recorder. [Compare the Mac layouts](screenshots/validation/desktop-remote/README.md#mac-workspace). Next, publish the icon sources, colors, typography, spacing, and shutter geometry from one versioned source. Check empty, populated, paired, recording, and error states on both platforms in light and dark appearances.
2. **Open the same project.** Bring the remote work forward to current mobile main before freezing an interchange format. Start with a copy of a phone project containing cuts, beat titles, separate narration, and callouts. Open it read-only on the Mac and verify the same preview, timing and media references. A local Mac project folder with `timeline.json` is still a separate file format. Preserve unrecognized data and verify a lossless round trip before allowing writes.
3. **Use the same edits.** Extract the mobile project's platform-independent operations and validation into a shared TypeScript package. Have the iPhone editor, Mac controls, and later Astra tools issue the same trim, split, reorder, label, narration, and undo operations. Run the same fixture projects and edit sequences against each client. Compare clip IDs, rendered frames, audio timing and export duration.
4. **Collaborate in stages.** Start with the phone owning the draft and the Mac proposing edits against a known revision. When two edits overlap, show both versions and let the user decide. Add concurrent writing after tests cover interruptions, replay, undo and recovery. The final wave below uses that same edit path for model-assisted work.

## Implementation checkpoints

1. **Prove the frame on both desktops.** Install a Mac build and a Windows build on clean machines. Capture a moving test pattern with distinct markers inside and outside a corner of a secondary display. Move and resize the frame between takes. Check the encoded pixels, overlay exclusion, mixed display scaling, permission denial, and display removal. A missing display must disarm capture.
2. **Prove the shutter on LAN.** Pair from the phone camera, record successive takes while typing in another app, and check that focus stays there. Test an expired QR, a second phone, an off-subnet connection, rapid press/release, and Wi-Fi loss while held. Measure press-to-first-frame and release-to-last-frame on each desktop.
3. **Prove the Pulse edit.** Record speech against a visible cue, mix the resulting clip with a camera take, then trim and export. Interrupt a transfer and restart each app before and after import. Expect one recoverable take and one draft segment. Verify that ordinary upload QR codes still work.
4. **Qualify the installers and phone controls.** Test signed distribution builds on macOS and Windows through first launch, permission prompts, pairing, capture, and quit. Exercise the standalone iOS and Android flows with both hands, large text, and VoiceOver or TalkBack. Record actual platform coverage and any remaining physical reach checks.

## Decisions for discussion

- **When should the phone supply narration?** Try the Mac microphone with the iPhone shutter first. Compare its sound and timing with speech recorded on the phone before choosing the default for release.
- **Should the frame move during a take?** Moving it between takes preserves predictable framing and leaves the foreground app usable. Live panning would need an explicit way to steer the frame while continuing to operate that app.
- **What should Bluetooth enable?** Ship the complete LAN workflow first. A later Bluetooth Low Energy trial could carry the same shutter commands and status while the devices keep media locally until LAN transfer is available. Test pairing, lost-release behavior, and desktop adapter support before promising a Wi-Fi-free recording session. [Microsoft’s Bluetooth guidance](https://learn.microsoft.com/en-us/windows/apps/develop/devices-sensors/bluetooth-dev-faq)

## Final wave — edit one Pulse project together and run models on the Mac

Link the Mac in **My Devices**, enable sync for a project and grant model access separately. For example, record a new take from the phone, ask Astra to shorten the preceding clip and generate a spoken introduction, preview the proposed changes on either device, and accept them into the same timeline. This wave depends on reliable authenticated media transfer and recovery in the capture workflow.

1. **Sync the shared project.** Use the [existing collaboration engine](src/features/collab/README.md) to keep the same project ID, offline edits and recoverable history on each authorized device. Other linked devices can sync directly while the Mac is offline. On reconnect, exchange missing edits and verify recordings by digest. For a stale proposal, show what changed and let the editor reapply or discard it. Save each revision atomically and retain the previous revision for recovery. A [`.pulse` import](docs/persistence.md#pulse-files) still creates an independent copy with new IDs. Preserve [existing restore behavior](docs/persistence.md#launch-and-recovery).
2. **Run model jobs beside the media.** The user selects and downloads a voice model on the Mac. Run Qwen3-TTS locally to generate a narration preview from selected text. Attach it to the timeline only after approval. Run the LLM locally on the Mac for transcript-based edit proposals. Record model, version, inputs, output format and source project revision. Give both clients progress, cancellation, and a way to retry. Benchmark memory, generation time, and playback on a named Mac before listing supported models. [Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) · [MLX LM](https://github.com/ml-explore/mlx-lm)
3. **Give Astra editing tools through MCP.** Expose the same project operations through a local MCP server started by the desktop user. An MCP-capable host running Astra can inspect the open timeline and transcript, propose a trim or reorder, and request a TTS preview. Return stable clip IDs, the base revision, a change summary, and a preview. Approval in Pulse commits one undoable transaction. Scope every tool to the explicitly opened project and verify the chosen Astra host can list and invoke the tools before declaring compatibility. [MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
4. **Prove round-trip collaboration.** Sync a test project between the Mac and iPhone, add a take, then preview and approve an Astra edit with Qwen narration. Make simultaneous edits to the same clip, disconnect either device mid-transfer, then reconnect and undo. Both timelines must converge on the same revision and playable media. Export a `.pulse` file from that revision, reopen it in a fresh library, and verify clip order, trims, narration, and intact original sources.
