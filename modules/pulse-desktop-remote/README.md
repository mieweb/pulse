# Pulse Desktop Remote

The [shared session](../../src/features/desktop-remote/session.ts) uses the same native
`PulseDesktopRemote` and `PulsePhoneNarration` interfaces on iOS and Android. Pairing
and recording require a native Pulse build and [Pulse Desktop on a Mac](../../remote%20plan.md).
Both devices need access to one another over a private IPv4 LAN.

## Use a linked Mac

[My Devices](../../docs/persistence.md#record-a-linked-mac-display) makes **+ → Mac display**
available after six-digit linking or a trusted introduction. The mobile client requests a
fresh endpoint for the selected Mac over that device link. It uses the same native preview,
recording, narration and transfer commands as the QR flow. **Discard transfer** leaves the
personal link in place. A separately approved QR pairing keeps its own credentials.

## Pair an Android phone by QR

1. In Pulse Desktop, select a portrait capture region. In **Pair iPhone**, choose the
   Wi-Fi or Ethernet interface and **Show QR code**. The Mac uses the same pairing
   controls for Android.
2. In Pulse, choose **New project → Desktop remote → Scan Mac QR code**. Allow the
   camera, scan inside Pulse, tap **Pair with Mac** and approve on the Mac.
3. Select **Phone mic** for local narration, or select the Mac audio source. Tap
   **Start recording** and **Stop recording**, or hold and release the shutter.
   Reopen **Desktop remote** to reconnect. In an existing project, **+ → Mac display**
   records at the current insertion point.
4. For an interrupted transfer, use **Retry transfer**. **Forget Mac** removes local
   pairing and any pending phone narration. The Mac retains its original video.

## Android implementation

- CameraX supplies frames to ZXing in memory. Only desktop links go to the shared
  [invitation validator](../../src/features/desktop-remote/invitation.ts). Scanning
  ends on a match, Cancel, system Back, camera error or backgrounding. The scanner
  releases its own camera use cases without unbinding the recorder.
- The native client validates the command, credential and literal private IPv4
  endpoint again. It binds sockets to a directly connected Wi-Fi or Ethernet
  network on the Mac’s subnet, even when Android uses cellular or a VPN by default.
  It verifies the exact SHA-256 fingerprint of the leaf certificate and refuses
  redirects. Each request has its own TLS context. Android Network Service Discovery
  looks for the saved service name across eligible LANs. On Android 13, a single
  lookup covers multiple interfaces and Pulse checks the responding network.
  On Android 10–13, Pulse serializes lookups and retries a busy resolver within
  the three-second discovery window. It saves a new endpoint after an authenticated reply.
- Expo SecureStore keeps pairing and pending-take metadata on the phone. Preview
  JPEGs stay in memory. Completed MP4 downloads reach the shared import path through
  app-private temporary files. Downloads can run longer than a minute while data
  keeps arriving. An idle read times out after 60 seconds. Control requests retain
  their individual deadlines. The shared controller records the commit in SQLite
  before acknowledging a take so a retry cannot import a second copy.
- [Phone narration](android/src/main/java/expo/modules/pulsedesktopremote/PulsePhoneNarrationModule.kt)
  stops on backgrounding and retains completed samples for [Retry](../../docs/persistence.md#paired-mac-recordings-on-ios-and-android).
  The [audio processor](android/src/main/java/expo/modules/pulsedesktopremote/DesktopAudio.kt)
  uses the phone microphone’s clock. It holds the first frame through startup and
  trims or extends the last frame. It copies compressed frames unless a trim would
  remove a reference picture needed by earlier B-frames. In that case it
  [decodes and trims in display order](android/src/main/java/expo/modules/pulsedesktopremote/DesktopPictures.kt)
  and encodes the visible frames as H.264. Quiet microphone speech gets a separate
  boosted copy. Mac system audio keeps its original level.
  When the editor converts an Android import, it passes the source picture duration
  to the MP4 writer so the last frame stays on screen through the end of the take.

## Verification

After the Android prebuild, run from the repository root.

```sh
npm test -- --runInBand src/features/desktop-remote
(cd android && ./gradlew :pulse-desktop-remote:testReleaseUnitTest)
```

For Android media checks, build the test APK and target a running test emulator by
its verified serial in `ANDROID_SERIAL`. These tests use synthetic PCM and two short
videos. They check timing, silence detection, the duration of a boosted copy and
the editor’s conversion of a recording whose narration outlasts the screen video.
The grayscale fixture starts with pictures at 0, 300, 100 and 200 ms in decode
order. For a 250 ms cut the test checks the times and brightness of all three
visible frames, both with and without a lead for phone narration.

```sh
(cd android && ./gradlew :pulse-desktop-remote:assembleDebugAndroidTest)
adb -s "$ANDROID_SERIAL" install -r modules/pulse-desktop-remote/android/build/outputs/apk/androidTest/debug/pulse-desktop-remote-debug-androidTest.apk
adb -s "$ANDROID_SERIAL" shell am instrument -w expo.modules.pulsedesktopremote.test/androidx.test.runner.AndroidJUnitRunner
```

The JVM tests use generated QR frames and a loopback-only HTTPS fixture with a
self-signed leaf. They do not contact a phone or Mac. On-device checks should also
cover camera permission denial, camera release after cancellation, pairing approval,
reconnection after a LAN address change, live preview, audio sync, an interrupted
transfer and Retry after relaunch. Check large text, screen reader announcements
and reachability of Cancel and the shutter with either hand.
