# Title cards in Pulse Camera

[Watch the offline lesson](lesson.mp4) · [Watch the captioned walkthrough](walkthrough.mp4) · [Download the published MP4](upload-recovery.mp4) · [See the iOS link preview](preview.jpg)

The seven-second example asks whether an upload can survive losing Wi-Fi. The card shows the answer at 5.01 seconds. The progress graphics and spoken question are original test footage. The Wi-Fi interruption is illustrated. The publication to a local PulseVault used the real app upload path.

## Choose a title card

Open **About → Pulse Tutor → Choose a title card** or **Editor → Title card → Watch lesson**. The 20-second example plays offline. You can pause, step between four beats, replay it or return to your selection with **Back to title card**. The [screen recording](lesson.mp4) includes opening and closing the lesson. It has on-screen text and no narration.

| The upload stalls                                   | Pick the proof                              | Choose a photo instead                        | Check the link                                         |
| --------------------------------------------------- | ------------------------------------------- | --------------------------------------------- | ------------------------------------------------------ |
| ![Will the upload resume at 62%?](lesson-start.jpg) | ![Choose the frame showing 79%](lesson.jpg) | ![Choose photo and confirm](lesson-photo.jpg) | ![The link shows 79% before playback](lesson-link.jpg) |

| Editor before                                                          | Editor after                                              |
| ---------------------------------------------------------------------- | --------------------------------------------------------- |
| [![Editor toolbar without Title card](toolbar-before.jpg)](before.jpg) | [![Title card beside Hook](toolbar-after.jpg)](after.jpg) |

| Pulse Tutor before                 | Pulse Tutor after                                                 | Picker                                              |
| ---------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| ![Ten lessons](library-before.jpg) | ![Choose a title card follows the hook lesson](library-after.jpg) | ![Watch lesson below the unsaved frame](picker.jpg) |

The before screens use the Pulse Tutor base at `60668fab`. Both versions used the same isolated iPhone 17 simulator and draft. We opened the lesson from About and the picker, stepped forward and back, and let all four beats play through to Replay. At default text size and Accessibility Extra Large, we returned to the same paused frame at 5.00 seconds, then saved it and checked the source position. See the larger [picker](large.jpg) and [lesson](lesson-large.jpg).

## File and link checks

The original publishing run used an isolated iPhone 17 simulator on iOS 27.3 with a seeded draft, a compatible Pulse simulator shell and the app bundle pointed at an HTTPS loopback Vault. The walkthrough predates the Watch lesson button. The [baseline](before.jpg) and [updated](after.jpg) editor both showed a black timeline preview with this fixture. The finished render played in the [picker](picker.jpg), Export and Safari. The [large text check](large.jpg) used Accessibility Extra Large. The walkthrough combines simulator recordings and stills, crops the editor to the controls, hides the link address and syncs the original MP4 audio to the two playback sections.

- We played, paused, stepped by seconds and frames, selected a frame, relaunched and recovered the selection. We replaced it with a simulator photo, cleared a card, cancelled changes and exercised Undo and Redo.
- The Photos original and the file handed to the iOS share sheet each contained the same JPEG as the downloaded MP4. FFmpeg and macOS AVFoundation independently extracted the same 55,780 bytes from Photos and the download. The encoded video and audio streams matched between these files.
- One TUS video upload produced a 1,016,414-byte download identical to the Vault’s stored original. The copied URL matched the preview path and playback fragment. A request without cookies or a playback token returned the initial Open Graph HTML and a 720 × 1280 JPEG. The authorized poster matched it. The video returned HTTP 401 without a token.
- The iOS share sheet fetched the image and displayed the selected frame. **Open in Safari** showed it before playback. Pressing Play returned to the opening question. No message was sent and no public upload was made.

The check does not establish what third-party apps preserve after transcoding or how a particular chat service crops or caches its preview. Android, physical reach, spoken accessibility, RTL and small-screen coverage remain open.

## Extract the picture independently

Run this in the directory containing the example with a recent FFmpeg build.

```sh
ffmpeg -i upload-recovery.mp4 -map 0:v:disp:attached_pic -frames:v 1 -c copy card.jpg
```

For Apple platforms, load the asset’s iTunes metadata, filter for `.iTunesMetadataCoverArt` and read the single item’s data value. The [format guide](../../../pages/mp4-format.html#title-card) also has a small example with timed captions and chapters.
