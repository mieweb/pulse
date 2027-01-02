# Title cards in Pulse Camera

[Download the published MP4](upload-recovery.mp4) · [See the iOS link preview](preview.jpg)

## Choose a title card

In Cards or Tracks, play or scrub to the picture you want. In this seven-second example, the upload stalls at 62%. Tap **Title card** once at 79% to pause and save the frame that shows it recovered. The opening question still plays first. Tap **Title card** at another frame to replace the card or use **Undo**.

Tap **Card options → Choose photo** to review a separate picture, then tap **Use this photo** or **Cancel**. Use **Card options → Clear card** to remove the card.

### Pulse Tutor

Tap **Card options → Watch lesson** or open **About → Pulse Tutor → Choose a title card**. The 20-second lesson plays offline. **Back to title card** returns to the sheet over the paused video.

## One-tap editor checks

| Tap        | Before                                        | After                                                          |
| ---------- | --------------------------------------------- | -------------------------------------------------------------- |
| Title card | ![Frame confirmation sheet](before-frame.png) | ![The frame saved at 9.3 seconds in Tracks](one-tap-frame.png) |
| Hook       | ![The beat chooser opened](before-hook.png)   | ![Recovery moved to the front with a star](one-tap-hook.png)   |

On an iPhone 15 Pro simulator running iOS 17.5, we used a 28-second test draft with three beats made from the example above.

- In Tracks at default text size, we scrolled to 9.33 seconds and tapped **Title card**. The saved position was 2.33 seconds into the second beat, Recovery. Tapping **Hook** moved all 14 seconds of Recovery to the front. The card stayed with that beat. Export opened directly.
- Undo and Redo restored the order, hook and card. With coaching on, undoing the hook brought the chooser back on Export.
- In Cards at default and Accessibility Extra Large text sizes, we scrolled to the end, replaced the card, opened [Card options](card-options-large.png), cancelled, tapped **Hook** and reached Export directly.
- In a separate Tracks check with Recovery already first, we selected 9.33 seconds, tapped **Hook** again and saved to the simulator’s Photos library. The 28-second MP4 contained one 720 × 1280 cover JPEG. Both the extracted cover and the video frame at the chosen time showed the offline message at 62%.

The editor preview was black with this fixture before and after the change. We checked the filmstrip, playhead and saved source times. Visual matching during playback, physical reach with either hand, smaller screens, RTL, spoken VoiceOver and TalkBack remain unverified.

## Saved card previews

Home uses the saved title card. Open **Card options** in the editor to inspect the full picture and see the frame time or photo label.

| Screen       | Before                                  | After                                                   |
| ------------ | --------------------------------------- | ------------------------------------------------------- |
| Home         | ![First beat at 62%](home-before.png)   | ![The saved photo at 79%](home-photo.png)               |
| Card options | ![Photo label only](options-before.png) | ![The saved photo above the actions](options-photo.png) |

On an iPhone 15 Pro simulator running iOS 17.5 at default text size, we reopened a [saved frame at 9.33 seconds](options-frame.png), cleared it, left the editor and used Undo after reopening. We then imported the 79% picture, confirmed it, inspected it on Home and in Card options, and used Undo to restore the 62% frame. The saved previews appeared even with the black editor video in this fixture. At [Accessibility Extra Large](options-frame-large.png), we checked that the preview, stacked actions, Clear card and Cancel fit, then repeated Clear and Undo.

To check a fractional timestamp, we seeded two frame selections in the isolated simulator draft. Home and Card options showed 78% at 4,999.8 ms and 79% at 5,000 ms. We saved each video to the simulator’s Photos library. The [first extracted JPEG](ios-4999-8.jpg) matched the 78% frame starting at 4,966.667 ms and the [second JPEG](ios-5000.jpg) matched the 79% frame starting at 5,000 ms.

The preview shows the selected source frame with its current crop, rotation and flip. Save, Share and Publish take that moment from the final video, which also includes any callouts and burned captions.

## Earlier confirmation flow

The [captioned walkthrough](walkthrough.mp4), [lesson recording](lesson.mp4) and checks below predate one-tap saving. The earlier editor asked for confirmation after tapping **Title card**.

| Pause in the editor                    | Open Title card                                    | Use this frame                               |
| -------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| ![The editor paused at 79%](after.jpg) | ![The action sheet over the same frame](sheet.jpg) | ![Title card saved in the editor](saved.jpg) |

The earlier sheet also showed a [photo preview](photo.jpg) and [replacement and clearing controls](replace.jpg). The Android lesson recording includes opening the lesson, all four beats, Replay and the return to the sheet. It uses on-screen text without narration.

| Find the moment                                     | Show the answer                                              | Choose a photo                                | Check the link                                 |
| --------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------- | ---------------------------------------------- |
| ![Will the upload resume at 62%?](lesson-start.jpg) | ![Pause at 79% in the editor and use this frame](lesson.jpg) | ![Choose photo and confirm](lesson-photo.jpg) | ![The link preview shows 79%](lesson-link.jpg) |

### Before and after

| Editor before                                                          | Editor after                                 |
| ---------------------------------------------------------------------- | -------------------------------------------- |
| [![Editor toolbar without Title card](toolbar-before.jpg)](before.jpg) | ![Title card beside Hook](toolbar-after.jpg) |

| Pulse Tutor before                 | Pulse Tutor after                                                 |
| ---------------------------------- | ----------------------------------------------------------------- |
| ![Ten lessons](library-before.jpg) | ![Choose a title card follows the hook lesson](library-after.jpg) |

The matching toolbar and library comparisons use the same iPhone 17 simulator on iOS 27.3. The baseline was the Pulse Tutor branch at `60668fab`. The toolbar and lesson entry stayed the same when the separate player was removed.

### Phone checks

- On an Android 16 ARM64 emulator, we played the draft in the editor, paused, saved the frame and reopened the sheet. We checked photo preview, Cancel, Clear card and Undo. We returned from the lesson at default and [150% text size](android-large.jpg). We extracted the JPEG from two saved MP4s. The [paused 78% frame](paused-78.jpg) at 4,966.666 ms matches the [first cover](cover-78.jpg). The [next frame at 79%](after.jpg) at 5,000 ms matches the [second cover](cover-79.jpg). The video runs for 7,000 ms and the audio for 7,021 ms. The extra audio leaves the frame time unchanged.
- On an iPhone 15 Pro simulator running iOS 17.5, we used a compatible simulator build with the updated JavaScript and a seeded draft. We opened the lesson from both places, stepped in both directions, played through to Replay, saved and reopened a frame selection, imported a photo, cleared the card and checked Undo and Redo. See the [sheet](large.jpg) and [lesson](lesson-large.jpg) at Accessibility Extra Large. The editor preview was black with this clip on the iOS simulators, including the [baseline](before.jpg). We could verify saved selections there, but could not compare a moving frame visually.
- The system owns the photo picker, share sheet and browser. Physical thumb reach with each hand, small screens, RTL, spoken VoiceOver and TalkBack remain unverified.

## File and link checks

The [walkthrough](walkthrough.mp4) starts with the earlier Android editor and sheet. Its second half shows the earlier iOS publishing check against a local HTTPS PulseVault. The progress graphics, question and audio are original test material. The interruption is illustrated. The upload used the app’s real publishing path. The recording hides the preview address.

The earlier check used an isolated iPhone 17 simulator running iOS 27.3. The [published example](upload-recovery.mp4) and [share preview](preview.jpg) come from that run.

- The Photos original and the file handed to the iOS share sheet each contained the same JPEG as the downloaded MP4. FFmpeg and macOS AVFoundation independently extracted the same 55,780 bytes from Photos and the download. The encoded video and audio streams matched between these files.
- One TUS video upload produced a 1,016,414-byte download identical to the Vault’s stored original. The copied URL matched the preview path and playback fragment. A request without cookies or a playback token returned the initial Open Graph HTML and a 720 × 1280 JPEG. The authorized poster matched it. The video returned HTTP 401 without a token.
- The iOS share sheet fetched the image and displayed the selected frame. **Open in Safari** showed it before playback. Pressing Play returned to the opening question. No message was sent and no public upload was made.

The check does not establish what third-party apps preserve after transcoding or how a particular chat service crops or caches its preview.

## Extract the picture independently

Run this in the directory containing the example with a recent FFmpeg build.

```sh
ffmpeg -i upload-recovery.mp4 -map 0:v:disp:attached_pic -frames:v 1 -c copy card.jpg
```

For Apple platforms, load the asset’s iTunes metadata, filter for `.iTunesMetadataCoverArt` and read the single item’s data value. The [format guide](../../../pages/mp4-format.html#title-card) also has a small example with timed captions and chapters.
