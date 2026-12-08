# Follow target verification

The [three-second recording](../../assets/callouts/spotlight.mp4) shows a star button scrolling up in a list. A bookmark with a similar outline appears at 0.80 s. At 1.12 s the screen changes while the star remains visible. At 2.16 s the star disappears and the bookmark stays. The [labels](../../modules/pulse-callout-detector/tests/spotlight-labels.json) specify the expected upright source position and visibility at each of the 21 H.264 presentation timestamps. On lost frames the labelled coordinates are the last visible star position.

[View the four-frame storyboard](../../screenshots/validation/spotlights/spotlight-storyboard.png) or [play the three-second iOS export with captions](../../screenshots/validation/spotlights/spotlight-example.mp4). The first lost source frame is at 2.16 s. The 30 fps export first shows the held circle at 2.17 s.

## Reproduce

1. Import the recording and pause on its first frame. Choose **+ → Add spotlight** and tap the star. The arrow should appear immediately and follow the star through the rest of the beat. Scrub through the scroll and screen change. At 2.16 s it should hold its last position. **Review loss** should take you to that frame.
2. To use an existing static callout, select its timeline bar and press **Follow target**. The saved mark on its first visible frame supplies the target. An end picked by static departure detection grows to the beat end. An end set with **End here** stays where you set it.
3. To reproduce a held reference frame, select the spotlight, scrub to 1.53 s, choose **Retarget** and tap the star. The source picture from 1.28 s is still displayed. Scrub back before the reference and forward to the next source picture at 1.92 s.
4. To check a timing extension, shorten the spotlight, play past its end, and choose **End here**. Scrub the added interval to check its motion and confidence. Undo should restore the prior end and path together. **Start here** works the same way when extending the other end.
5. Burn in a caption across the transition. Inspect the finished movie at 1.0 s during the scroll, 1.6 s during the source hold and 2.6 s after loss. Check that the caption remains visible and the arrow agrees with the preview. Reopen the project and check the saved trajectory.

On macOS with Xcode, run the production tracker and decoder against the labelled recording with `bash modules/pulse-callout-detector/tests/check-spotlight.sh`. In a generated Android project with an emulator, run `./gradlew :pulse-callout-detector:connectedDebugAndroidTest`.

## Tracking the labelled recording

The native checks request the frame at 1,530 ms. Both decoders returned the frame presented at 1,280 ms, estimated positions before and after that reference, and matched visibility on all 21 source frames. The iOS maximum center error was 0.23 source pixels. The spotlight held at source coordinates (121, 106) from the first lost frame at 2,160 ms through the end at 3,000 ms.

| Source PTS (ms) | Recording event                            | Rounded center (source pixels) | iOS confidence / lock |
| --------------: | ------------------------------------------ | ------------------------------ | --------------------- |
|               0 | Star in list                               | 106, 160                       | 100%, locked          |
|             800 | Bookmark appears during scrolling          | 106, 130                       | 100%, locked          |
|           1,120 | Details view replaces the list             | 109, 106                       | 100%, locked          |
|           1,280 | Reference picture held until 1,920 ms      | 115, 106                       | 100%, locked          |
|           1,920 | First picture after the long hold          | 118, 106                       | 100%, locked          |
|           2,080 | Last visible star                          | 121, 106                       | 100%, locked          |
|   2,160 / 2,960 | First / last picture with the star missing | 121, 106 (held)                | 0%, lost              |

| Runtime                           | First result | Total analysis |
| --------------------------------- | -----------: | -------------: |
| iPhone 17 Pro simulator, iOS 26.0 |      44.6 ms |        52.3 ms |
| Android API 36 arm64 emulator     |       143 ms |         174 ms |

First result measures the first native sample. The editor receives the complete path when analysis finishes. These elapsed times cover decoding and tracking this three-second recording. The Apple check accepts a booted simulator UDID as its optional argument.

The six-second [Bookmarks recording](../../assets/callouts/bookmarks.mp4) also reproduces the Wave 1 transition. In the macOS native check the star lost lock on frame 90 at exactly 3.00 s and held through frame 179. The stationary menu stayed locked on all 180 frames.

## How the matcher decides

iOS uses AVAssetReader and Android uses MediaCodec to feed each presented luminance plane into the same C++ matcher at up to 320 pixels on its longest side. At the reference size it compares high-contrast edges near the tap, first in the last reliable neighborhood and then, if needed, across the frame. An unchanged picture reuses its prior result.

For camera zooms, the tracker compares the marked detail and its surroundings against sparse copies of the original reference at sizes from 0.25× to 2×. It searches for a scale change near the last reliable position. The detail and its surroundings must both match, with a clear lead over competing positions. A distant candidate already present in the previous picture can be rejected. Each source frame stores confidence and lock state. An ambiguous or missing target holds its last position and can be reacquired on a later frame.

The [labelled zoom clip](../../modules/pulse-callout-detector/tests/spotlight-zoom.mp4) shrinks a sign to 30% of its original size. It disappears for two frames while its surroundings and a similar sign remain, then returns. The [11 expected frames](../../modules/pulse-callout-detector/tests/spotlight-zoom-labels.json) cover position, loss and reacquisition. Warm macOS tests including decode took a median of 114 ms for the three-second scrolling fixture and 155 ms for the six-second Bookmarks departure, compared with 117 ms and 152 ms before adding scale matching.

## Editor on iOS

On an iPhone 17 Pro simulator, **+ → Add spotlight** and one tap on the star created an arrow covering 0.00–3.00 s. It showed 100% confidence on the star. Undo removed the arrow and Redo restored the same stored path. In a second recording, selecting **Follow target** on a static mark at 7.44 s replaced its automatic 8.13 s cutoff with the 10.33 s beat end. Undo restored the static mark and its original end.

[Add spotlight in the editor](../../screenshots/validation/spotlights/add-spotlight-ios.png) · [Arrow and confidence after one tap](../../screenshots/validation/spotlights/one-tap-spotlight-ios.png)

In the placement controls, **Aim with buttons** exposed four labelled directional controls and **Cancel** returned to the editor. **Review loss** jumped to the first lost interval. The confidence text, circle and caption remained visible at the default and extra-extra-extra-large system text sizes. The timeline chip and lower follow, review and done controls could be activated by their accessibility labels. On a six-minute, 10,800-frame clip, **Cancel tracking** stopped an active analysis and left the original static callout in place. A subsequent analysis of the short recording completed and flagged the same loss interval. Physical thumb reach and spoken VoiceOver feedback were not measured.

| Static callout                                                                              | Following while scrolling                                                                                                | First lost frame                                                                                                                                    |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Static circle around the star](../../screenshots/validation/spotlights/editor-static.png) | ![Star and lookalike in the list, with confidence at 100%](../../screenshots/validation/spotlights/editor-following.png) | ![Circle holds on the details screen, with the bookmark visible and confidence at 0%](../../screenshots/validation/spotlights/editor-lost-lock.png) |

After terminating and relaunching Pulse, reopening the draft restored the spotlight and the same review interval. **Stop follow** changed it to a static callout. Undo restored the saved trajectory byte for byte, Redo returned to static, and another Undo restored tracking. The editor’s Export command produced a 1080 × 1920 movie with 90 decoded frames. All 90 contained the caption and circle. Measured at 270 × 480, the circle center was within 0.80 pixels of the saved trajectory on every frame. Compared directly with the two editor screenshots, the decoded circle center differed by 0.18 pixels while scrolling and 0.73 pixels on loss. The first lost frame and final frame had the same measured center.

## Editor on Android

On Android 16, **+ → Add spotlight** and one tap on the synthetic star created a 0.00–3.00 s arrow with 100% confidence at the tap. **Review loss** showed 0% at 2.16 s. Undo removed the entire arrow, and Redo restored its saved path byte for byte.

On the Android 16 API 36 arm64 emulator (360 × 720 dp, default text size), selecting the star as the tracking reference at 0.72 s placed a point within 0.23 source pixels of its label. The outline stayed centered as the controls resized the preview. The editor showed 100% confidence on the star. **Review loss** selected the interval starting at 2.16 s and showed 0% confidence with the last position held. After restarting the app, the spotlight and its review interval returned. **Stop follow** restored a static callout and Undo restored the exact stored trajectory. At 140% system font size, the Retarget, Review loss and Done buttons remained visible and the review command selected the lost interval. Physical thumb reach and spoken TalkBack output were not tested.

| Static callout                                                                                            | Following the star                                                                                                 | Reviewing lost lock                                                                                                |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| ![Static circle with Follow target available](../../screenshots/validation/spotlights/android-static.png) | ![Circle centered on the star with 100% confidence](../../screenshots/validation/spotlights/android-following.png) | ![Last position held after loss with 0% confidence](../../screenshots/validation/spotlights/android-lost-lock.png) |

All 21 source positions in the reopened trajectory were within 0.33 source pixels of the labels and had the expected lock state. **Export** produced an upright 1080 × 1920 movie. Decoding each frame by its presentation index at 270 × 480 showed the caption and circle on all 33 frames before the project end, including the one at exactly 0.72 s. The maximum distance between the circle center and its expected position was 1.04 pixels. The Android base merge extended the fixture’s final picture to 3.44 s. At 3.00 s both overlays ended, leaving the extra 0.44 s of unannotated video.

## Encoder checks on both platforms

These are frames of a movie rendered by the production iOS encoder on the iOS 26 simulator with the tracker’s measured positions and a burned caption. The last frame shows the outline over the now-empty target position. [View at full size](../../screenshots/validation/spotlights/encoded-motion-and-hold.png)

![The yellow outline follows the star during scrolling, then stays at the last known position after it disappears](../../screenshots/validation/spotlights/encoded-motion-and-hold.png)

For a 360 × 640 portrait composition of the fixture, the shared Skia draw function and its positioned raster crops produced identical painted pixels at 19 sampled times. The iOS simulator and Android API 36 emulator then encoded those actual raster intervals. At the three sampled times above, all opaque circle and caption pixels with at least 60 levels of source contrast were closer to the preview color than the original source. Mean absolute RGB channel errors were 10.5–10.7 for the circle and 5.4–7.8 for the caption on iOS, and 8.4–8.8 and 4.2–6.4 respectively on Android. Native encoding took 2.53 s on the simulator and 0.69 s on the emulator. This check used a known 9:16 picture as encoder input.

A separate Mac measurement used 30 s of continuous 60 Hz motion with captions at 1080 × 1920. Rasterization for the Apple 30 fps output created 900 intervals and occupied 54.2 MiB of temporary PNGs. The CanvasKit implementation of the shared Skia rasterizer took 45.4 s, followed by 8.5 s in the production AVFoundation encoder on macOS. Measured frame centers stayed within 1.05 pixels of their expected positions at a 270 × 480 decode size. Cancellation during rasterization removed the temporary files. Hardware performance on a physical phone remains unmeasured.
