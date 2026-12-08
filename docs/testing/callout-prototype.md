# Wave 1 callouts

This page records the original Callout prototype. The current editor opens both fixed marks and target tracking from **Add Spotlight**. [Current editor and transfer checks](spotlights.md)

Use a screen recording with a transition. The [six-second Bookmarks fixture](../../assets/callouts/bookmarks.mp4) changes screens at three seconds. The star on the yellow Save button disappears, and the menu in the top right stays in place. The separate iOS test app (`com.mieweb.pulse.callouts`) seeds this recording in **Callout playground** with two editable captions. In a normal build, import the fixture or use your own recording with captions.

## Editor and movie checks

1. Move the playhead into a beat. Tap **+ → Add Callout** and tap the star. The preview pauses and an arrow points to the tapped position. In Timeline view, the selected callout sits above the video track. **Aim with buttons** also lets you place it. On iOS the star’s arrow ends at the three-second transition. Place another arrow on the menu and check that it stays through the beat. Android uses the beat end for static placement.
2. Select a callout on the video or timeline. Drag the shape or choose **Move** and use the directional buttons. Check that the shape’s position changes throughout its interval. Scrub the timeline, or use Play and Pause to stop at the moment you want. Choose **Start here** or **End here** to set that boundary. A manual edit takes precedence over pending detection.
3. Choose **Shape** and tap each icon. The chosen shape appears on the paused video. Choose **Text bubble** and type. Try another shape and return to the bubble to check the words. The X restores the original appearance. The checkmark keeps the final choice as one Undo step. Use **Undo**, **Redo**, and then reopen the project to check its state.
4. Open **Captions**, check **Burn captions into video**, and open **Export**. The switch reflects the same choice. Save one movie with it checked and another with it off. With captions disabled in the movie player, both should show the callouts and only the first should show the caption words during their cues. New projects start with burn-in off. A project’s model picker also lets you set the preference before transcription.
5. Duplicate a project or transfer a `.pulse` copy and verify the callouts, caption setting and history. Reopening the original should show its saved edits. [Project persistence](../persistence.md)
6. On Android, turn on TalkBack and focus **Edit callout** in the timeline. Double-tap. The playhead should move to that callout’s start and its editing controls should open. Select a second callout and verify that its start time and selected state change accordingly.

## Test-build evidence

Pulse Callouts 2.9.2 builds 1–5 were exercised on the iPhone 17 Pro simulator during development. The star’s arrow disappeared at frame 90 of a 30 fps export. A manual extension moved the end to frame 125. The menu arrow remained visible in the final frame. The caption-on export showed both example cues with a clear frame between them. These captures predate integration with main.

| Interaction | Evidence |
| --- | --- |
| One-tap placement and automatic end | [Before placement](../../screenshots/validation/callouts/before-placement.png) · [Star selected](../../screenshots/validation/callouts/star-callout.png) · [After transition](../../screenshots/validation/callouts/after-screen-change.png) |
| Shape selection and bubble editing | [Previous picker](../../screenshots/validation/callouts/shape-picker-before-live-preview.png) · [Live circle](../../screenshots/validation/callouts/shape-picker-live-circle.png) · [Typing on the video](../../screenshots/validation/callouts/shape-picker-live-text-keyboard.png) |
| Caption preference and decoded output | [Checkbox](../../screenshots/validation/callouts/captions-editor-checkbox-on.png) · [Burn-in off](../../screenshots/validation/callouts/movie-captions-off.png) · [Burn-in on](../../screenshots/validation/callouts/movie-captions-on.png) |

The integrated PR was also exercised against `main` at `cf332d15` on the same simulator, with its JavaScript, assets and migrations in the earlier test app’s native shell. The iOS detector, encoder and media-engine sources matched the shell. Opening the existing test library migrated both projects and preserved their callouts, caption choices and Undo histories. Cancel restored the rectangle, Done saved the previewed circle in one edit, and its position and interval stayed the same. Both 1080 × 1920 H.264 exports played. Their caption regions differed at 1 and 4 seconds, during the two cues, and matched at 0 and 3 seconds, in the gaps. [Integrated editor](../../screenshots/validation/callouts/integrated-editor.png)

The installer confirmed build 5 on the physical iPhone. Remote launch timed out. Actual thumb reach, spoken VoiceOver and playback on that phone remain unverified.

## Native regression fixtures

On a Mac with Xcode and FFmpeg, run:

```sh
bash modules/pulse-callout-detector/tests/check.sh
bash modules/pulse-overlay-export/tests/check.sh
```

The detector checks local target departure, scrolling, brief interruptions, indistinct targets and variable-frame-rate holds. The export fixtures check the native encoder independently of the app UI. The shared Skia compositor draws callouts and optional captions into transparent images. The native encoder applies them on the video timeline, including when a held frame outlasts an overlay boundary.

With the Android Gradle project generated and an API 28 or newer emulator running, run this from `android/`:

```sh
./gradlew :pulse-overlay-export:connectedDebugAndroidTest
```

The Android fixtures decode a half-transparent white overlay on black. They check timestamps and pixel brightness when a source picture arrives one microsecond before a boundary, and when a held picture spans the fractional 30 fps boundaries at one-thirtieth and one-third of a second.
