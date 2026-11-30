# Voiceover corrections and captions on iOS

The recording and correction checks ran on an iPhone SE (3rd generation) simulator running iOS 26.0. The simulator used a fresh app container, a ten-second video with no audio track, an 8.785-second synthetic English narration CAF, and the production Parakeet and voice activity models. Pulse generated the word timings from the audio. The [report](simulator-report.json) records the installed bundle hashes, native source revision and measured values.

- **Correct and Undo.** The narration sheet showed all 23 recognized words. We changed “are” to “testing” with the keyboard, selected **Retake from word**, and activated **Start** and **Stop**. Pulse shortened the first take to 560 ms and placed the new take at that word. **Undo** restored the 8,785 ms source window and kept the text edit. A second replacement at 400 ms survived an app restart. Undo after reopening restored the whole original take and its edit.
- **Fit to beat.** We enabled Fit to beat, recorded from zero, and kept recording after the last video frame. The 11,136.92 ms take played at 1.11369× and ended at 10,000.00 ms. **Restore original speed** set the saved rate to 1×. A 12,886.52 ms take retained its full source and stayed at 1×. The [speech comparison](speech-comparison.md) includes original and fitted audio for listening.
- **Timing.** For the 560 ms correction point, the simulator measured 66.97 ms from native Record to the first observed moving frame, 0.006 ms to the first retained input sample, and −0.028 ms stop alignment. Each measured value uses the native command and sample clocks. Physical microphone-to-picture latency, one-minute hardware drift, actual thumb reach and spoken screen-reader interaction require device evidence.

On an iPhone 17 Pro simulator, an uninterrupted take crossed the 10-second beat boundary with Fit off. The saved 48 kHz recording lasted 62.756 seconds and remained at 1×. The difference between the recorded sample duration and the paused picture interval was −0.607 ms. Reopening the draft restored the same audio bytes, take placement, and Undo action. [One-minute test results](minute-simulator-report.json)

The recording panel previously offered recording, Undo and mute controls. The [earlier panel](../voiceover/review-start-ready.png) shows the baseline before these changes.

The final UI checks used app revision `93cf0e6` on the same simulator. The [recording panel](default-ready.png) opened the [narration transcript](default-words.png). With the [keyboard open](default-edit.png), we canceled an edit, typed a word, saved it and verified it in the draft database. Starting without a selected model, we opened the on-device model picker from the transcript and used **Back to transcript**. We opened it again and selected Parakeet. Pulse persisted the model ID and [returned to the same take](model-return.png). The [export preview](export-captions.png) rendered the edited narration over video with no source audio.

At the largest iOS text size, the [voiceover tool pager](large-ready.png) reached Fit to beat, Transcript, Undo, video audio and narration audio. We cycled past the last tool and used Previous to return to Fit to beat. Start and Done stayed available on their own row. The [largest-text word editor](large-edit.png) kept the input and both actions visible with the keyboard open. At default text size with forced right-to-left layout, the [recording panel](defaultRTL-ready.png) mirrored Start and Done, and the [word editor](defaultRTL-edit.png) mirrored Save and Cancel. We activated both editor actions at each size and direction tested. The [speech model picker](model-picker.png) includes a bottom return action.

## Undo and Redo a take

The iPhone SE (3rd generation) simulator ran build 3454 on iOS 26.0 at default and maximum Dynamic Type. After two Undos, the first Redo restored a correction, reapplied the earlier take’s trim and selected take 2 at its audio start of 3.0 seconds. The second Redo selected take 3 at 7.0 seconds. Opening Transcript after each Redo showed the restored take’s words. Redo disappeared when both takes were restored. At default text size, recording a new take after Undo also cleared Redo. The maximum text size kept Undo and Redo on the same tool page. The existing total-duration readout was clipped at that size on the SE. Physical thumb reach and spoken screen-reader behavior remain unverified. [Simulator measurements](redo-simulator-report.json)

| Before Redo was added                        | Redo beside Undo                                            | Restored take selected                                                      | Maximum text size                                                            |
| -------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ![Earlier panel after Undo](redo-before.png) | ![Undo and Redo after removing take 3](redo-after-undo.png) | ![The playhead at the start of the outlined take 2](redo-selected-take.png) | ![Adjacent Undo and Redo controls at maximum text size](redo-large-text.png) |

## Undo at the playhead and Redo to the end

Build 3455 was tested with three saved takes on an iPhone SE (3rd generation) simulator running iOS 26.0. Take 2 corrected the end of take 1. During playback we paused inside take 2 and pressed **Undo**. Build 3454 had removed take 3 in this scenario. Build 3455 removed take 2, preserved take 3, restored the original length of take 1 and selected it at the correction’s 2.8-second recording position. Opening **Transcript** showed the words from take 1.

**Redo** restored take 2, shortened take 1 back to its corrected length, and selected take 2 at **4.6 seconds**. Its two-second source window plays for 1.6 seconds at 1.25× from a 3.0-second start. The timeline marked take 2 as selected for accessibility and **Transcript** displayed its saved word, “Correction.”

At maximum Dynamic Type, take 3 started exactly where take 2 ended. Redo selected take 2 at that shared boundary, and the next Undo removed take 2. After moving to an empty part of the timeline at 7.4 seconds, Undo removed the newest remaining take. Both buttons stayed together on the lower tool row. [Simulator measurements](playhead-simulator-report.json)

| Build 3454 after Redo                                                                                  | Build 3455 after Undo                                                                                                 | Build 3455 after Redo                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| ![The previous build restored the latest take and parked at its 7.0-second start](playhead-before.png) | ![Original take outlined at the 2.8-second recording position after undoing the correction](playhead-undo-target.png) | ![Restored take 2 outlined with the playhead at its 4.6-second end and take 3 still on the timeline](playhead-redo-end.png) |

## Take names and Undo to the visible start

On the iPhone SE simulator, build 3455 returned to the 2.8-second recording press when we removed Take 2 and relabeled the surviving Take 3 as Take 2. With the same three takes, build 3456 returned to the start of Take 2’s timeline bar at 3.0 seconds. Take 3 kept its original number in both the timeline and Transcript.

In **Transcript**, tapping the pencil beside **Take 2** opened a field containing its current name. We saved **Pickup**, then undid and redid the recording. The restored bar showed **Pickup** and stayed selected at its 4.6-second end. The name also appeared after quitting and reopening the app. Clearing the field and saving restored **Take 2**. [Named take in Transcript](names-transcript.png)

| Build 3455 after Undo                                                               | Build 3456 after Undo                                                                    |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ![Playhead at 2.8 seconds and the later take labeled Take 2](names-before-undo.png) | ![Playhead at 3.0 seconds and the later take still labeled Take 3](names-after-undo.png) |

| Rename in Transcript                                                                                | Named take after Redo                                                                         |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| ![Rename take with Take 2 filled in, and Save name and Cancel above the keyboard](names-rename.png) | ![Pickup outlined at its fitted end of 4.6 seconds, followed by Take 3](names-after-redo.png) |

At maximum Dynamic Type, the name field, **Cancel** and **Save name** all fit above the onscreen keyboard. The help text was partly offscreen with the field focused. Returning to the take picker after editing required scrolling up within Transcript. [Maximum text size](names-large-text.png)

The default-size test updated an existing build 3455 simulator library in place. After reopening the draft, the selected Parakeet model, its model file and the voice activity model file all matched their pre-update state. Physical thumb reach and spoken screen-reader announcements remain unverified. [Simulator measurements](take-names-simulator-report.json)

## Narration after cutting earlier picture

The test draft has two 30 fps beats lasting 4 and 8 seconds. “Arrive” begins on frame 30 of Beat 2, at 5.0 seconds in the original draft. Each frame has its source number burned into the image. Selecting **Retake from word** on “Arrive” shows which picture actually plays under the narration.

On build 3456, cutting one second from Beat 1 left the take at 5.0 seconds, now over frame 60 of Beat 2. Build 3457 moved the same take to 4.0 seconds and kept it over frame 30. Editor Undo and Redo returned to 5.0 and 4.0 seconds respectively, with frame 30 and the “Arrive” caption visible each time.

| Original recording                                                                         | Build 3456 after the one-second cut                                                                   |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| ![The selected narration begins on frame 30 of Beat 2 at 5.0 seconds](ripple-original.png) | ![The caption remains at 5.0 seconds but the preview has advanced to frame 60](ripple-before-cut.png) |

| Build 3457 after the one-second cut                                               | Build 3457 after deleting the four-second beat                                                                        |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| ![The playhead selects the take on frame 30 at 4.0 seconds](ripple-after-cut.png) | ![With only Beat 2 remaining, the selected take and caption land on frame 30 at 1.0 seconds](ripple-after-delete.png) |

Dragging the leading trim handle to remove 0.7 seconds moved the take to 4.3 seconds, still at Beat 2 frame 30. Undo restored it to 5.0 seconds. The handle lacked an accessibility label and required a coordinate drag. The existing editor accessibility follow-up tracks a reachable precision control. [One-handed navigation audit](../../../docs/one-handed-navigation.md)

A second take crossed the removed video range. After the cut, Transcript showed “Before” and “After.” “After” stayed on Beat 1 frame 66 as it moved from 2.2 to 1.2 seconds. Undo restored the word “Middle” and joined the two audio bars. Redo removed “Middle” again. In the exported MP4, the surviving portions of the CAF began at 0.5 and 1.0 seconds. [Selected take after a cut through its middle](ripple-crossing-cut.png)

The iPhone SE (3rd generation) simulator ran iOS 26.0 with default text size. We installed build 3457 over an initialized 3456 library. The original CAF remained byte-identical, and the existing take attached to Beat 2. After deleting Beat 1, we matched the source waveform against the exported MP4 and measured the narration at **1,000 ms**. [Simulator measurements](ripple-simulator-report.json)

## Tap the picture to edit a clip

On the iPhone SE (3rd generation) simulator, we selected the caption word “Remove,” then tapped frame 43 within the same beat. Build 3457 opened the clip tools but kept the playhead at frame 30. Build 3458 brought the tapped frame into the preview and selected the video clip. [Simulator measurements](picture-tap-simulator-report.json)

| After the same filmstrip tap in 3457                                                                        | After the same filmstrip tap in 3458                                                               |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| ![Clip controls are open but the preview remains on Beat 1 frame 30 at 1.0 seconds](picture-tap-before.png) | ![Selected Beat 1 at the tapped frame 43, with 1.4 seconds on the playhead](picture-tap-after.png) |

With Voiceover idle, we tapped Beat 1 at 1.5 seconds. Both builds showed frame 45. Build 3458 switched from the microphone controls to the red outline and Edit tools for that beat. After **Retake from word** on Beat 2, tapping Beat 1 also selected the picture and opened its tools. The source and narration transcript sheets each covered the filmstrip on this phone. [Voiceover before](picture-tap-voiceover-before.png) · [Clip tools after](picture-tap-voiceover-after.png)

At maximum Dynamic Type, tapping the picture during playback paused on the tapped frame and opened clip editing. A caption-lane tap selected the word, a narration-lane tap opened Voiceover, a ruler tap left Voiceover open, and dragging the strip moved the playhead without leaving Voiceover. The existing total-duration readout clipped at this size on the SE.

The check used coordinates for individual frames on the canvas and native accessibility labels for the resulting controls. Physical thumb reach and spoken VoiceOver were not measured. [Editor interaction follow-up](../../../docs/one-handed-navigation.md)

## Snap the playhead to a cut or narration edge

The iPhone SE simulator replayed three filmstrip drags from the beginning of the same draft. Build 3458 stopped just before each edge. Build 3459 produced the same result with **Snap** off. With **Snap** on, those gestures landed on the transition or narration boundary.

| Edge              | Build 3458 and Snap off in 3459 | Snap on in 3459        |
| ----------------- | ------------------------------- | ---------------------- |
| Cut between beats | 3.8 s, Beat 1 frame 115         | 4.0 s, Beat 2 frame 0  |
| Start of Take 1   | 4.8 s, Beat 2 frame 25          | 5.0 s, Beat 2 frame 30 |
| End of Take 1     | 6.4 s, Beat 2 frame 73          | 6.6 s, Beat 2 frame 78 |

| Build 3458                                                         | Build 3459 with Snap off                                                            | Build 3459 with Snap on                                                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| ![Beat 1 frame 115 at 3.8 seconds before the cut](snap-before.png) | ![The same frame at 3.8 seconds with the Snap switch off beside Play](snap-off.png) | ![Beat 2 frame 0 at the cut, with Snap checked and the playhead at 4.0 seconds](snap-on.png) |

The fixture has two 30 fps clips. In the preview, each frame shows its source number. Holding the finger near the end of the take showed frame 78. Continuing the same drag past the take moved the playhead to 7.6 s. [Take end at 6.6 seconds](snap-take-end.png)

The accessibility tree identified **Snap to transitions** as a switch and reported its checked state. It started on. Toggling it kept the current playhead position, and both settings survived quitting and reopening the app. The Timeline and Clips views shared the setting, and switching to a second draft kept Snap off. In Clips, the same 78-point drag stopped at 3.9 s (Beat 1 frame 119) with Snap off and at 4.0 s (Beat 2 frame 0) with it on.

At maximum Dynamic Type, pinching widened the take from 43 to 70 points without moving the playhead. At that scale, the same 186-point drag reached 3.8 s with Snap off and 4.0 s with Snap on. We verified the zoomed result using the transport and the take bar’s position. The simulator preview was black in this run.

In idle Voiceover at maximum text, Snap was above the lower half of the 667-point screen (y 239–303). Tapping **Done** at the bottom returned to the editor, where Snap’s center was at y 347. [Reach measurements and fallback](../../../docs/one-handed-navigation.md)

The captures use iOS 26.0. Physical thumb reach and spoken VoiceOver were not measured. [Simulator measurements](snap-simulator-report.json)
