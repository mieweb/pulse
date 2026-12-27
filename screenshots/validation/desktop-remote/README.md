# Mac and iPhone remote validation

## Record consecutive Mac clips

The iPhone 17 simulator on iOS 27.3 used a linked Mac test library and generated video.
Before this change, the first release returned to the editor. With the change, one visit
to **+ → Mac display** added two clips by holding and releasing, then a third with **Start
recording** and **Stop recording**. **Back to project** returned to the editor with five
clips, including the two already there. In a separate run, pausing access during a take,
resuming and retrying added the interrupted clip once and left the shutter ready.

Starting in a blank recorder, three holds produced separate two-, three- and one-second
clips in that order. The last hold used maximum text size. The dimmed frame during transfer
stays in place until the next preview arrives. The simulator has no live camera in the
recorder view. Live Mac capture, audio, spoken accessibility and physical reach remain
unverified for this flow.

| Before, first release                    | After, first clip                                  | After, third clip                                   |
| ---------------------------------------- | -------------------------------------------------- | --------------------------------------------------- |
| ![Returned to editor](repeat-before.png) | ![Ready to record a second clip](repeat-first.png) | ![Three clips on the same remote](repeat-ready.png) |

| During transfer                                           | Maximum text size                                                | Back in the recorder                                     |
| --------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------- |
| ![Disabled shutter and dimmed preview](repeat-saving.png) | ![Shutter and tap alternative at maximum text](repeat-large.png) | ![Three clips totaling six seconds](repeat-recorder.png) |

## Choose an audio input

On iPhone 16e Simulator with iOS 26.0, build 4420 showed the Mac mic, muted and system
audio states announced by the paired Mac test listener. Selecting **iPhone mic** changed
the checkmark and explained the video-only Mac copy. At Accessibility Large the inputs
stacked above the full-width shutter, Start and Back buttons. Both choices and all three
buttons remained accessible by label in the lower half of the screen.

| [Before, 4419](mac-editor-menu-preview.png)            | Mac microphone                                 | Mac system audio                              |
| ------------------------------------------------------ | ---------------------------------------------- | --------------------------------------------- |
| ![Previous switch button](mac-editor-menu-preview.png) | ![Mac mic selected](audio-project-preview.png) | ![Mac sound selected](audio-input-system.png) |

| Larger text                                                     | Video without an audio track                                |
| --------------------------------------------------------------- | ----------------------------------------------------------- |
| ![Phone mic selected and inputs stacked](audio-input-large.png) | ![Warning after a silent clip was added](audio-warning.png) |

The generated 880 Hz tone measured about −18.1 dBFS before transfer and −6.5 dBFS in
the imported microphone clip and its export. The same signal measured −18.1 dBFS when
reported as system audio. A video-only fixture still reached the editor with a warning.
Run `modules/pulse-desktop-remote/tests/clip-audio.sh` on macOS for separate synthetic
tests covering phone narration, gain limits, silence, video frame identity and sync.
Live physical inputs, speaker playback, VoiceOver and thumb reach in either hand remain
unverified.

## Add a Mac display from an open project

Build 4419 on iPhone 16e Simulator (iOS 26.0, dark appearance, standard text) offered
**Mac display** in the recorder and editor + menus after pairing. The tests used the native
accessibility controls and the real pinned Mac listener with synthetic video. Changing the
fixture JPEG changed the phone preview. Stopping a recording returned to the open editor with
two clips. Undo removed the inserted clip and Redo restored it. A blank recorder received its
first Mac clip in the same project.

| Unpaired                                                | Paired recorder                                       | Paired editor                                     |
| ------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------- |
| ![Recorder sources before pairing](mac-before-menu.png) | ![Mac display in the recorder](mac-recorder-menu.png) | ![Mac display in the editor](mac-editor-menu.png) |

| Preview                                                            | Recording                                                  | Back in the editor                                          |
| ------------------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------------------------------- |
| ![Preview of a generated Mac pattern](mac-editor-menu-preview.png) | ![Selected region during a take](mac-editor-recording.png) | ![Both clips at the insertion point](mac-editor-return.png) |

The separate Mac crop test restricted ScreenCaptureKit to a generated pattern window and
checked the preview before and during recording. The end-to-end exercise used generated
media. A live, physical Mac–iPhone recording, VoiceOver, larger type on this screen and
thumb reach with either hand still need verification.

## Project choices and scanner preview

On iPhone 16e Simulator (iOS 26.0), build 4417 squeezed three actions into a single row.
Build 4418 presents full-width choices above Cancel. The simulator opened Blank project,
returned from Summary with Back, dismissed the chooser with Cancel and opened Desktop remote
through the native accessibility tree. At Accessibility Large, each choice and Cancel remained
visible. Physical reach with either hand and VoiceOver are still unverified.

| Before | Dark | Light | Accessibility Large |
| ---------------------------------------------- | --------------------------------------------- |
| ![Crowded project choices](chooser-before.png) | ![New project in dark mode](chooser-dark.png) | ![New project in light mode](chooser-light.png) | ![New project with large text](chooser-large.png) |

The scanner previously sized its video layer while the nested view still had zero bounds.
The [native layout check](../../../modules/pulse-desktop-remote/tests/scanner-layout.sh)
loads the production controller in an isolated simulator without requesting camera access.
Run `bash modules/pulse-desktop-remote/tests/scanner-layout.sh` on a Mac with Xcode and an
iPhone simulator runtime. The first layout at 375 × 667 and a resize to 430 × 932 both
produced a visible preview frame and a hittable Cancel button. The test checks geometry.
On an iPhone, verify that the picture appears before touching Cancel, then scan the Mac code
and confirm that **Pair with Mac** appears.

## Remembering the Mac

The iPhone 16e Simulator (iOS 26.0) opened **New project → Desktop remote** in a Release build.
The earlier remote screen required a system link for initial pairing.
The new in-app scan control, Close and the remote shutter buttons were visible in the native
accessibility tree at standard and Accessibility Large text sizes. The camera-unavailable path
offered Open Settings, Scan Mac QR code and Close. The simulator About sheet included the
instructions for this build.

| First pairing                                   | Accessibility Large                                          | Camera unavailable                                           |
| ----------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| ![Scan the Mac code in Pulse Cam](scan-mac.png) | ![Scan and Close at Accessibility Large](scan-mac-large.png) | ![Camera access recovery controls](scan-mac-unavailable.png) |

The simulator has no physical camera. For the transport test it received the invitation encoded
by the Mac QR through the existing link entry. The test approved one phone, terminated Pulse Cam,
closed the Mac TLS listener and restarted the listener on a different TCP port. Opening Desktop
remote after relaunch rediscovered the Mac via Bonjour, verified the same certificate and resumed
without another invitation or approval. The phone imported a generated MP4. Canceling Forget Mac
preserved the pairing, then confirming it removed access and returned the scan controls.

The Mac fixture used the production TLS and capture-command handlers with an isolated in-memory
substitute for Keychain and generated media. It used no real display or microphone. The phone
used Simulator Keychain. The test did not verify a production Mac Keychain round trip, scanning
with two installed iPhone apps, actual thumb reach, VoiceOver or a move between physical networks.
The Mac app and iPhone IPA passed signature verification. The Mac app is for local testing.

## Earlier capture proof of concept

Tested the Mac desktop branch `desktop-mac-poc` (`f4220b7`) against the standalone Pulse iPhone app. The Mac was an Apple-silicon machine running macOS 27.2.1. The phone was an iPhone 16 Pro simulator running iOS 26.0.

## Mac workspace

The updated local Mac build (`31989e7`) uses the iPhone icon layers and a project sidebar. The updated views use an isolated library with generated test media. The phone UI did not change in this pass.

| Dark, 968 × 660                                                   | Light, 740 × 500                                                |
| ----------------------------------------------------------------- | --------------------------------------------------------------- |
| ![Mac project list, clip previews and shutter](mac-workspace.png) | ![Portrait frame settings in the minimum window](mac-small.png) |

- The packaged app opened in both appearances. The project picker, new-project sheet, microphone toggle, portrait frame selection, and QR controls were exercised through the macOS accessibility tree and pointer input. The running app reported the Pulse icon.
- In the isolated test launch, holding the Mac shutter over a synthetic pattern saved a muted 288 × 512 H.264 clip lasting 1.33 seconds. The clip list and project count updated. A test client decoded the QR, verified the TLS certificate, paired after desktop approval, sent a heartbeat and disconnected. The local shortcut returned after disconnection.
- `npm run tauri -- build --bundles app` and `cargo test --workspace --locked` succeeded. The latter passed 11 tests including a documentation test. The normally ignored synthetic LAN test also passed when run separately with its generated fixture and test client.
- The ordinary Finder launch on this Mac still requires Screen Recording permission. The test process had permission. No new device, microphone sound, Windows or VoiceOver interaction checks were performed for this layout update.

## Pair, record, edit

The packaged desktop app displayed its QR on a physical LAN interface. The simulator opened the link encoded in that QR, requested pairing, and the Mac approved it. The Mac microphone was turned off. An opaque synthetic red-and-green window covered the crop during both takes.

| Take | Phone operation              | Mac source               | Imported Pulse clip          |
| ---- | ---------------------------- | ------------------------ | ---------------------------- |
| 1    | Tap Start, then Stop         | 180 × 320 H.264, 1.852 s | 1080 × 1920 display, 1.852 s |
| 2    | Hold and release the shutter | 180 × 320 H.264, 2.055 s | 1080 × 1920 display, 2.055 s |

Decoded pixels in the two Mac files matched the pattern inside the selected rectangle. Pulse created two segment rows in one **Desktop capture** draft. Both MP4s used 1920 × 1080 coded frames with a portrait rotation. The editor showed both clips, a combined duration of 3.9 seconds, and an active Pause control during playback.

![Pulse editor playing the two remote takes](iphone-editor.png)

## Phone layout

The new-project menu adds an entry for returning to the paired Mac. The camera link opens the remote directly. At standard and Accessibility Large text sizes, the simulator accessibility tree exposed **Hold to record**, **Start recording** or **Stop recording**, and **Close** as reachable buttons. On the large-text test, all three were visible together in the safe area. A separate cold launch paired successfully, and stopping a take on the Mac caused the phone to fetch and import it on the next heartbeat.

| Previous new-project menu                                                                        | Updated menu                                 |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| ![Previous new-project menu](../../../docs/images/one-handed-navigation/summary-new-project.png) | ![Updated new-project menu](new-project.png) |

## Other checks

- The workspace lockfile supported a clean Mac release build and an immediate rebuild. `cargo test --workspace --locked` exercised the desktop workspace. The native regression in `crates/screen-capture/tests/macos-region.sh` decoded an off-center Retina crop and checked the duration of a static image.
- The real TLS listener with synthetic media exercised one-time invitations and approval, token authentication, duplicate commands, byte-for-byte transfer and automatic stop after lost heartbeats. The iPhone transport accepted the expected certificate, rejected a different certificate and refused redirects.
- `bash modules/pulse-desktop-remote/tests/narration-mix.sh` assembled a narrated MP4 from synthetic speech-frequency audio and a changing screen pattern. Decoding confirmed audible samples near both ends and the correct picture during startup, motion and the final hold.
- TypeScript and ESLint passed. Jest passed 2,507 tests with eight skipped in one suite. Protocol generation, both embed TypeScript projects, and both embed bundle checks passed. The signed iPhone Release build passed code-signature verification. The simulator About sheet displayed the proof-of-concept release notes.
- Physical iPhone camera scanning, thumb reach in either hand, VoiceOver interaction, microphone acoustics, and two-minute A/V drift still require a hands-on check. The Mac build is for local testing. Windows, Bluetooth, model processing, MCP editing and multi-writer project collaboration are future work.
