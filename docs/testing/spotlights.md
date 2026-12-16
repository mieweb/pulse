# Follow target verification

The [three-second recording](../../assets/callouts/spotlight.mp4) shows a star button scrolling up in a list. A bookmark with a similar outline appears at 0.80 s. At 1.12 s the screen changes while the star remains visible. At 2.16 s the star disappears and the bookmark stays. The [labels](../../modules/pulse-callout-detector/tests/spotlight-labels.json) specify the expected upright source position and visibility at each of the 21 H.264 presentation timestamps. On lost frames the labelled coordinates are the last visible star position.

[View the four-frame storyboard](../../screenshots/validation/spotlights/spotlight-storyboard.png) or [play the three-second iOS export with captions](../../screenshots/validation/spotlights/spotlight-example.mp4). The storyboard includes the editor timeline at the first lost source frame, 2.16 s into the three-second clip. The first 30 fps output frame without the circle is at 2.17 s.

## Reproduce

1. Import the recording and pause on its first frame. Choose **+ → Add Spotlight** and tap the star. The arrow should appear immediately and the resulting Spotlight bar should run from 0.00 to 2.16 s. Scrub through the scroll and screen change. At 2.16 s the arrow should disappear while the caption stays visible. **Review loss** should take you to that frame even though the bar has ended.
2. For a mark that stays at one screen position, choose **Stay fixed** before tapping. A new fixed mark starts at the playhead and lasts to the beat end. To follow an existing fixed mark, select its timeline bar and press **Follow target**. The saved mark on its first visible frame supplies the target. For a static end picked by departure detection, Pulse scans to the beat end and saves the last locked picture’s out-point. An end set with **End here** stays where you set it.
3. With **Follow target** selected, tap the empty blue header to the right of “Collections”. Choose **Keep here** to save a fixed arrow, or **Tap again** and select the star. Cancel should leave the project and Undo history untouched.
4. To reproduce a held reference frame, select the spotlight, scrub to 1.53 s, choose **Retarget** and tap the star. The source picture from 1.28 s is still displayed. Scrub back before the reference and forward to the next source picture at 1.92 s.
5. To check a timing extension, shorten the spotlight, play past its end, and choose **End here**. Scrub the added interval to check its motion and confidence. Undo should restore the prior end and path together. **Start here** works the same way when extending the other end.
6. Burn in a caption across the transition. Inspect the finished movie at 1.0 s during the scroll, 1.6 s during the source hold and 2.6 s after loss. Check that the caption remains visible and the arrow agrees with the preview. Reopen the project and check the saved trajectory.

On a beat extended by narration, place a spotlight on the frozen ending. The reference and confidence come from the last source picture before the cut. Scrub or export the hold to check its position. A target lost before the cut stays hidden throughout a terminal loss. **Review loss** can still reach that interval.

On macOS with Xcode, run the production tracker and decoder against the labelled recording with `bash modules/pulse-callout-detector/tests/check-spotlight.sh`. In a generated Android project with an emulator, run `./gradlew :pulse-callout-detector:connectedDebugAndroidTest`.

## Tracking the labelled recording

The native checks request the frame at 1,530 ms. Both decoders returned the frame presented at 1,280 ms, estimated positions before and after that reference, and matched visibility on all 21 source frames. The iOS maximum center error was 0.23 source pixels. From the first lost frame at 2,160 ms through the end at 3,000 ms, the tracker retained the last reliable coordinates (121, 106) for review. The spotlight is hidden throughout that interval.

| Source PTS (ms) | Recording event                            | Rounded center (source pixels) | iOS confidence / lock |
| --------------: | ------------------------------------------ | ------------------------------ | --------------------- |
|               0 | Star in list                               | 106, 160                       | 100%, locked          |
|             800 | Bookmark appears during scrolling          | 106, 130                       | 100%, locked          |
|           1,120 | Details view replaces the list             | 109, 106                       | 100%, locked          |
|           1,280 | Reference picture held until 1,920 ms      | 115, 106                       | 100%, locked          |
|           1,920 | First picture after the long hold          | 118, 106                       | 100%, locked          |
|           2,080 | Last visible star                          | 121, 106                       | 100%, locked          |
|   2,160 / 2,960 | First / last picture with the star missing | 121, 106 (hidden)                | 0%, lost              |

| Runtime                           | First result | Total analysis |
| --------------------------------- | -----------: | -------------: |
| iPhone 17 Pro simulator, iOS 26.0 |      43.6 ms |        58.3 ms |
| Android API 36 arm64 emulator     |       154 ms |         187 ms |

First result measures the first native sample. The editor receives the complete path when analysis finishes. These elapsed times cover decoding and tracking this three-second recording. The Apple check accepts a booted simulator UDID as its optional argument.

The six-second [Bookmarks recording](../../assets/callouts/bookmarks.mp4) also reproduces the Wave 1 transition. In the macOS native check the star lost lock on frame 90 at exactly 3.00 s and reported loss through frame 179. The stationary menu stayed locked on all 180 frames.

## How the matcher decides

iOS uses AVAssetReader and Android uses MediaCodec to feed each presented luminance plane into the same C++ matcher at up to 320 pixels on its longest side. At the reference size it compares high-contrast edges near the tap, first in the last reliable neighborhood and then, if needed, across the frame. The decoder keeps the final picture at each source presentation timestamp, including the picture already on screen at the start of a scan.

Tracked spotlights and stabilization share a second, recent reference at the original scale. A confident match refreshes the sampled edge intensities. If the original match weakens, the tracker searches up to eight analysis pixels around the last position for a distinct recent match that still resembles the original tap. A loss clears the recent reference.

When the local appearance match weakens, the shared tracker estimates motion from
small textured patches around the previous point. It checks each patch forward
and backward between the two pictures and requires at least eight consistent
displacements. It also checks a recent picture to limit accumulated drift.
Before the selected reference time, patches from the reference picture can
verify an initial candidate. After an actual loss the original appearance and
the consecutive-picture return checks still govern reacquisition. Stabilization
records this tracking change as algorithm version 5.

Starting with algorithm version 9, a motion estimate must also match the detail
in an 11 × 11 patch at its final position before it can refresh the recent
reference. When recovering at the original scale, the tracker checks that patch
against the original tap. The native regression removes a narrow mark from
a textured background for six frames. Tracking stays lost until the mark
returns and a second picture confirms it.

For camera zooms, the tracker compares the marked detail and its surroundings against sparse copies of the original reference at sizes from 0.25× to 2×. It searches for a scale change near the last reliable position. After loss, the tracker searches across the frame for the original detail and its surroundings. It compares the strongest candidates, checks for a lookalike that was already present when the target left, and requires consistent matches at two successive source presentation timestamps. Once confirmed, each picture gets its own measured position and confidence, starting at the first sighting. A single sighting at the end of a clip stays lost.

Each source frame stores confidence and lock state. During a temporary loss, preview and export hold the last reliable position for one second of edited playback, then hide the spotlight until the first reacquired picture. Select **Keep loss** on a tracked spotlight to show it throughout the gap. Toggling it updates the preview immediately and can be undone. An automatic spotlight ends at the first lost frame when the loss lasts through the analyzed interval. The picture, beat and captions continue on their own timelines. **Review loss** and confidence remain available in both cases.

The [labelled zoom clip](../../modules/pulse-callout-detector/tests/spotlight-zoom.mp4) shrinks a sign to 30% of its original size. It disappears for two frames while its surroundings and a similar sign remain, then returns. The [11 expected frames](../../modules/pulse-callout-detector/tests/spotlight-zoom-labels.json) cover position, loss and reacquisition. Warm macOS tests including decode took a median of 114 ms for the three-second scrolling fixture and 155 ms for the six-second Bookmarks departure, compared with 117 ms and 152 ms before adding scale matching.

The [rotated re-entry recording](../../modules/pulse-callout-detector/tests/spotlight-jump.mp4) shows a target leave one edge and return across the frame. The [19 frame labels](../../modules/pulse-callout-detector/tests/spotlight-jump-labels.json) distinguish the stationary lookalike, the one-picture impostor at 2.00 s, the confirmed return at 2.40 s and the unconfirmed final sighting at 3.60 s. Stopping the scan between 2.40 and 2.60 s leaves the first sighting unconfirmed. Two recordings have different pictures at 1.00 s, one with [keyframes](../../modules/pulse-callout-detector/tests/spotlight-duplicate-pts.mp4) and one with [B-frames](../../modules/pulse-callout-detector/tests/spotlight-duplicate-pts-bframes.mp4). The Apple decoder tests use the last source packet in decode order at that timestamp, including when the user taps during its hold at 1.10 s. A [stationary return at a smaller size](../../modules/pulse-callout-detector/tests/spotlight-held-zoom.mp4) exercises the scale search when consecutive source pictures look identical. Saved drafts retain their original analysis until an editor runs tracking again. To regenerate the re-entry recordings and their labels, run `python3 modules/pulse-callout-detector/tests/generate-spotlight-recovery.py` with FFmpeg installed.

A separate 321-picture, 1080 × 1920 camera recording was timed on an Apple M4 Pro. Median native decode and analysis took 0.52 s across five runs. While searching for the returning target, the matcher averaged 1.84 ms per picture. After the return, its mean distance from 15 independently labelled positions was 3.74 source pixels (maximum 7.22).

## Editor on iOS

In the six-second test recording, the star disappears at 1.40 s and returns at 4.00 s. At 3.00 s, selecting **Keep loss** in the spotlight inspector makes its outline visible at the last reliable position. Both settings report the same 0% confidence. In the 30 fps exports the default hid the circle on frame 72 (2.40 s), and both modes reacquired it on frame 120 (4.00 s). Both ended it on frame 156 (5.20 s). [Default at 3.00 s](../../screenshots/validation/spotlights/keep-loss-default-ios.png) · [Keep loss checked](../../screenshots/validation/spotlights/keep-loss-enabled-ios.png) · [Previous build](../../screenshots/validation/spotlights/keep-loss-before-ios.png)

On an iPhone 17 Pro simulator, **+ → Add Spotlight** and one tap on the star started tracking at 0.00 s. It showed 100% confidence on the star. The new callout saved a 2,160 ms end and a 3,000 ms analysis window. Its yellow bar stopped at 2.16 s. Undo removed the arrow and Redo restored the exact saved timing and path. A draft created on the previous build showed the same shortened bar immediately on reopening. Retargeting the surviving bookmark at 2.60 s, after the bar ended, extended it to 3.00 s. Undo restored the star’s original timing and path. In a second recording, selecting **Follow target** on a static mark at 7.44 s replaced its automatic 8.13 s cutoff with the 10.33 s beat end. Undo restored the static mark and its original end.

[Add spotlight in the editor](../../screenshots/validation/spotlights/add-spotlight-ios.png) · [Arrow and confidence after one tap](../../screenshots/validation/spotlights/one-tap-spotlight-ios.png) · [Keep here or Tap again on iOS](../../screenshots/validation/spotlights/spotlight-placement-failure-ios.png)

Importing a legacy `.pulse` through the iOS Files picker restored its fixed circle at the original coordinates and 0–1,800 ms interval. Tapping a blank area in **Follow target** offered placement choices without adding an Undo step. **Keep here** saved one fixed mark and **Tap again** followed the star on the next tap. Sharing the legacy circle from iOS wrote the new field and `spotlight` history receipts. Importing this copy through Files restored the same circle and both edits. Long-pressing Undo on a new placement showed “Next undo · Add spotlight” and the beat location. [History on iOS](../../screenshots/validation/spotlights/spotlight-history-ios.png) New project exports use the `spotlights` field for both modes. [Project document format](../persistence.md)

In the placement controls, **Aim with buttons** exposed four labelled directional controls and **Cancel** returned to the editor. **Review loss** jumped to the first lost interval. The confidence text and playback controls were checked at default and extra-extra-extra-large system text sizes. The timeline chip and lower follow, review and done controls could be activated by their accessibility labels. On a six-minute, 10,800-frame clip, **Cancel tracking** stopped an active analysis and left the original static callout in place. A subsequent analysis of the short recording completed and flagged the same loss interval. Physical thumb reach and spoken VoiceOver feedback were not measured.

| Static callout                                                                              | Following while scrolling                                                                                                | First lost frame                                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Static circle around the star](../../screenshots/validation/spotlights/editor-static.png) | ![Star and lookalike in the list, with confidence at 100%](../../screenshots/validation/spotlights/editor-following.png) | ![The bookmark and caption remain visible after loss, with the circle hidden and confidence at 0%](../../screenshots/validation/spotlights/editor-lost-lock.png) |

The iPhone 17 Pro simulator reopened the same project and automatically replaced its cached movie from the preceding build. In the new 1080 × 1920 export, the first 65 frames contained the circle, within 0.74 px of its expected center at a 270 × 480 decode. All 25 frames from 2.167 s to the end had zero circle pixels. Captions remained visible on all 90 frames. **Review loss** jumped to 2.16 s at the end of the yellow bar and showed “spotlight ended”. Scrubbing back restored the visible circle and 100% confidence.

In the zoom fixture, the iOS editor reported 0% and held the mark at 0.60 s and 0.70 s. Confidence recovered to 95% at 0.80 s. All six 30 fps output frames during the gap held the same arrow center. It moved again on frame 24 at 0.80 s. The caption remained visible on all 33 frames.

After relaunching Pulse, reopening the draft restored the spotlight and the same review interval. On a visible frame, **Stay fixed** changed it to a static callout. Undo restored the saved trajectory byte for byte, and Redo returned to static.

## Editor on Android

On Android 16, tapping a blank area opened **Keep here** and **Tap again**. Choosing **Keep here** saved the same point through the beat. Both mode choices and the three recovery actions were visible at 150% system font size. Undo removed only that mark and Redo restored its coordinates and timing. [Android placement choices](../../screenshots/validation/spotlights/android-keep-here.png)

On Android 16, **+ → Add Spotlight** and one tap on the synthetic star created an arrow with 100% confidence at the tap. It saved the first lost timestamp, 2,160 ms, as the callout end and kept 3,000 ms as the tracking end. Reopening the older star showed the shortened 2.16 s range. **Review loss** showed 0% at that endpoint. Retargeting to the surviving bookmark on this frame saved a new reference at 2,160 ms, regained 100% confidence and extended the callout to 3,000 ms. Undo removed the entire arrow, and Redo restored its saved path byte for byte.

On the Android 16 API 36 arm64 emulator (360 × 720 dp, default text size), selecting the star as the tracking reference at 0.72 s placed a point within 0.23 source pixels of its label. The outline stayed centered as the controls resized the preview. The editor showed 100% confidence on the star. **Review loss** selected the interval starting at 2.16 s and showed 0% confidence. After restarting the app, the spotlight and its review interval returned. **Stay fixed** restored a static callout and Undo restored the exact stored trajectory. At 140% system font size, the Retarget, Review loss and Done buttons remained visible and the review command selected the lost interval. Physical thumb reach and spoken TalkBack output were not tested.

| Static callout                                                                                            | Following the star                                                                                                 | Reviewing lost lock                                                                                                |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| ![Static circle with Follow target available](../../screenshots/validation/spotlights/android-static.png) | ![Circle centered on the star with 100% confidence](../../screenshots/validation/spotlights/android-following.png) | ![Spotlight hidden after loss with 0% confidence](../../screenshots/validation/spotlights/android-lost-lock.png) |

All 21 source positions in the reopened trajectory were within 0.33 source pixels of the labels and had the expected lock state. **Export** produced an upright 1080 × 1920 movie. Reopening Export on an existing draft replaced the cached movie. All four source pictures from the loss at 2.16 s through 2.96 s retained the caption and had zero circle pixels in the new movie. The preceding movie showed the circle on all four. The Android base merge extended the fixture’s final picture to 3.44 s. The caption ends at the project boundary at 3.00 s.

## Encoder checks on both platforms

These are frames of a movie rendered by the production iOS encoder on the iOS 26 simulator with the tracker’s measured positions and a burned caption. The last frame shows the caption after the star and its outline have disappeared. [View at full size](../../screenshots/validation/spotlights/encoded-motion-and-loss.png)

![The yellow outline follows the star through the scroll, then disappears with it](../../screenshots/validation/spotlights/encoded-motion-and-loss.png)

For the scrolling fixture, shared Skia preview and export rasters matched pixel for pixel at 20 sampled times covering 17 paint intervals. At 2.16 s the circle disappeared and the caption retained every painted pixel.

A separate Mac measurement used 30 s of continuous 60 Hz motion with captions at 1080 × 1920. Rasterization for the Apple 30 fps output created 900 intervals and occupied 54.2 MiB of temporary PNGs. The CanvasKit implementation of the shared Skia rasterizer took 45.4 s, followed by 8.5 s in the production AVFoundation encoder on macOS. Measured frame centers stayed within 1.05 pixels of their expected positions at a 270 × 480 decode size. Cancellation during rasterization removed the temporary files. Hardware performance on a physical phone remains unmeasured.

The Stabilize preview has a confidence timeline for the analyzed beat. Tap it to
pause at a time, or use the half-second buttons. Taller green bars indicate higher
confidence. A red column includes a tracking loss. Point mode shows the measured
point over the current picture. Scene mode shows the locked landmarks and averages
their confidence over all five landmarks, counting missing locks as zero. Fewer
than two locks marks the scene as lost. **Hide points** removes the markers for
comparison. Markers and the timeline appear only in the editor.

In a stabilization preview, **Compare references** pauses playback and shows two
equally magnified source-image crops. The original is centered at the tap on
the selected reference picture. **Tracked now** centers the other crop on the
measured location in the picture under the playhead. Playback updates it up to
five times per second. Pausing or stepping shows the selected picture. A lost
landmark displays **Tracking lost**. **Inspect matcher template** shows the
earlier region retained by the matcher, when available. In Scene mode, **Next**
selects another landmark.

Stabilization algorithm version 8 follows the original frame center through each
successive translation, rotation and scale change in Scene mode. A camera move
followed by its inverse returns to the same framing. A centered time window smooths the
camera path while preserving slower moves. Point mode rotates around the
chosen detail. The crop uses one zoom throughout the clip. Scene mode eases near its 1.5× limit. Point mode can crop up to 8× to hold the selected detail during large movements. A broader local patch with a reverse-match check helps bridge rapid turns.
To compare versions on a saved draft, generate a fresh preview from the source beat.

Version 10 looks up each crop on the same clock used to measure it. On iOS,
the offset is the video track's start time. On Android, it is the first video
frame's presentation timestamp. A delayed video track must keep its first crop
for the same number of pictures as one starting with the audio. In an Android
30 fps export with video delayed by 100 ms, the crop at 200 ms first appeared
on picture seven. The iOS encoder test checks both zero and 100 ms track starts.
Caption and spotlight intervals continue to use the movie clock.

For a split or trimmed beat, tracking uses the selected source interval, including
the picture held at its start. Preview and the confidence timeline use that same
interval. On macOS, the AVFoundation tracker rejected a full 37,000-picture scan
at its 36,000-picture limit. A two-second window starting at 1,200,010 ms returned
61 pictures, including the one that began at 1,200,000 ms.

Both sides of the [edited comparison](../../screenshots/validation/post-recording-stabilization/edited-comparison.png)
use the timeline player with the same trim, speed, rotation, flip, crop and frame
hold. Only the stabilized pane can play audio, and it honors the beat's mute
setting. The iPhone 16e simulator check used a muted 400–1,800 ms source window
at 2×, rotated, flipped and cropped. Both panes displayed the edited picture
when paused.

Reopening Tracking details uses the saved measurement window, reference and
rendered crop path. If the trim expands, gray bars mark unmeasured footage.
The preview hides the point there and reports **Not analyzed**.
If a trim or split removes the reference picture, **Restabilize** requires a
new point before previewing subject stabilization. The original reference
remains available in Tracking details. Older renders without a saved crop
path or original framing measurements still show confidence and reference
patches, with point markers hidden.
