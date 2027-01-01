# Narration

Pulse records narration on the draft timeline. A take can span video clips. You can
correct a take from the playhead, edit its transcript, or fit a short overrun to a beat.
Narration records, plays in the editor and exports on iOS and Android (see [Android](#android)).
See [#224](https://github.com/mieweb/pulse/issues/224) and [#345](https://github.com/mieweb/pulse/issues/345).

## Narrating a camera still

Tap the shutter. Press **Hold to talk**, speak when **Recording…** appears, and release
to pause. Keep the same photo on screen while you think. Hold again to add another
thought. Pulse joins your thoughts in order and leaves out the time between presses.
You can also tap **Start** and **Stop** for each thought. Both **+ → Capture still and narrate**
and **More → Tools → Capture & narrate** open these controls.

- **Retry** while paused lets you replace the last thought. Hold and speak again, or tap
  **Keep** to leave it alone. The original survives until you finish a replacement.
  During a recording, **Retry** discards the unfinished attempt.
- **Undo** and **Redo** step through speech, replacements and drawings on this photo only.
  **Retake** discards the whole photo after you confirm any edits.
- **Done** saves this beat and brings the camera back. You can take the next photo while
  the previous one saves. If a save fails, **Retry save** uses the recording you already made.
  A photo without speech lasts three seconds.

### Drawing on a photo

Tap **Draw** before or between thoughts. Pick a color and use the pen, translucent
highlighter, circle, arrow or text tool. Drag to draw, tap to place a shape, or tap
the photo with the text tool selected and type a label. Labels wrap and shrink to fit
and have a light or dark shadow for contrast. The target button lets you position
marks with arrow buttons instead of dragging.

**Done** in Draw returns to the recording controls. **Cancel** removes the changes
from this visit to Draw. The photo’s **Done** saves the marks as part of the picture.
They appear for the whole beat in the editor and exported video. Individual marks
and thoughts are editable until you save the photo.

## Narrating in the editor

Move the playhead to the shot and choose **+ → Narrate** in **Cards** or **Tracks**.
The microphone in **Tracks** opens the same controls. Tap **Start** or press **Hold to record**.
Wait for **Recording…** before you speak. Tap **Stop** or release to save the take.

Choose how the picture should follow your voice. Pulse starts with **This beat** and remembers
your choice.

- **This beat** keeps the take on the starting beat. A whole camera still or newly imported
  photo starts narration at the beginning of the shot and resizes to the take, even when the
  playhead is at the end of a project that ends in a photo. A video starts at the playhead
  and holds its last frame if you keep speaking past the cut. For example,
  a five-second take over a three-second video adds a two-second hold. A shorter retake can
  remove a previous hold.
- **Across beats** starts at the playhead and keeps the cuts in place. For example, you can
  narrate a video and the two stills that follow it in one take. Leave **Fit to beat** off
  to keep your recorded pace.

The video's original motion and source audio play at their edited speed. Only narration plays
during the hold. Earlier photos stored as video, photos stabilized in a previous build,
and trimmed or split shots follow the video behavior.
A photo with a narrated final-frame hold also follows the video behavior after you reset its
speed. Replacing or undoing the take that needs the hold removes the extra time when no other
take uses it. A whole photo can then resize to its next narration again.
If you choose **Across beats** and speak over an existing freeze, later changes to that hold
keep the picture through the last word still audible on the frozen frame, including corrections.

When applying a project cut or creating an edited copy, a range that keeps part of a video hold
must also include the end of its moving picture. Pulse asks you to adjust a range that starts
and ends entirely inside the hold.

The microphone stays ready when you switch timing between takes. Later beats and their anchored
narration move with the cut. Timed callouts appear in preview and export.

## Using it

Open a draft in the editor and tap the microphone in **Tracks** or choose **+ → Narrate** in
either view. Narration opens at the playhead. Scrub to change position.
To return to saved narration, tap a take in the narration lane. The controls reopen
and the playhead moves to the tapped position. Screen-reader activation opens at the take's start.
In the timeline, tap a video thumbnail to leave **Captions** or an idle narration panel.
The editor pauses on the tapped picture and shows that clip’s tools. This also works after
**Retake from word**. To move along the timeline while keeping the narration controls open, drag the strip.

The **Snap** magnet in the playback ribbon places the playhead on a nearby video cut or the start or end of a
narration take as you drag. Drag farther to leave that edge. A take split by a picture edit
has an edge at each surviving piece. Tap the magnet to turn snapping off and scrub freely. Snapping starts on in both
**Tracks** and **Cards**, and Pulse remembers your choice the next time you open the editor.

After the microphone is ready, hold **Hold to record** to narrate while the picture plays.
Release to pause the picture and save one take. With **This beat**, a still stays selected
so you can record again to replace its take.
With **Across beats**, the playhead stays at the end of the take. Repeat for several short
takes, or hold for a continuous narration spanning clip boundaries.
Alternatively, tap **Start**, then **Stop** to save the take. This standard
button activation is also available to screen readers and Switch Control, without a sustained
touch. Both controls use the same recording and save workflow.

### When Retry appears

Read the message below **Retry** and **Done**. If the preview hasn’t reached the playhead,
play from just before the point you want, pause there, then tap **Retry**. Wait for
**Start** or **Hold to record** before starting a new take. If Pulse says it couldn’t
save the take, stay in Narrate and tap **Retry** to save the same recording. Leaving
the panel discards an unsaved take.

For a recurring problem, note the playhead time and open **About → Share logs**.
The `[record voiceover]` entries include the failed step, the playhead position in
milliseconds and the original error. A failure during start, stop or save also logs
the intended recording position, which can differ from the current playhead.

### Undo, redo and corrections

**Undo take** removes the take at the playhead. To undo an earlier recording, tap its
timeline bar or scrub into it first. In a gap, Undo removes the most recently added take.
The playhead returns to the left edge of the removed take’s timeline bar. If another
take covers that position, the timeline selects it. You can tap Undo as you release
a recording, while Pulse is still saving it.

After Undo, **Redo** appears beside it in the lower narration panel. Redo restores the same
audio, timing, speed and transcript, including any cut the recording made to an earlier take.
The playhead moves to the end of the restored audio on the timeline, accounting for trims
and **Fit to beat**. The restored take stays selected even if the next take starts there.
**Transcript** opens its words, and pressing Undo again removes that same take.

Repeated Redo restores recordings in the reverse order you undid them. Closing and reopening
the narration panel keeps Redo available. Saving a new recording or leaving the draft editor
clears it.

Take numbers follow recording order and stay with each recording. Removing **Take 2**
leaves **Take 3** labeled **Take 3**. To give a recording your own name, open
**Narrate → Transcript**, choose the take, and tap its name beside the pencil. The field starts
with the current name. Enter a name and tap **Save name** to use it on the timeline and in the transcript, or clear
the field and save to restore the original number. You can name a take before its words
are transcribed.

To correct a mistake, scrub into the take and record again. Recording at 0:50 in a one-minute
take keeps the first fifty seconds and replaces its ending. **Undo take** removes the new
recording and restores the complete previous take, including its transcript. A recording in a
gap adds a take. When existing takes overlap, the newest take at the playhead is selected.
Other takes keep their placement. If a save fails, Retry uses the original correction point.

The main editor’s **Transcript** shows words from the video clips. For narration, open
**+ → Narrate → Transcript**. Choose a word and use **Retake from word** to place the
playhead and target that take, then press Record. **Edit word** changes its caption
text. If a sound produced words nobody said, tap **Delete transcript** and confirm to clear
all words for that take. If the save fails, the confirmation shows the error and you can tap
**Delete transcript** again or **Cancel**. The recording keeps its place and duration.
After a successful deletion, the editor’s **Undo** restores the words. Previous/Next take
and word buttons give an alternative to tapping directly on words.
Muted takes remain available here for editing. Speech recognition uses the same on-device model
as video captions. The transcript can open the model picker and returns to the selected take
after choosing a model or going back. When the download finishes, the editor queues saved takes
automatically. During simultaneous speech the newest audible narration cue takes priority,
with source-video captions in the gaps. If a newer take interrupts a phrase in an older one,
the source captions return wherever the remaining narration cues leave room. Source-video captions
and their trim handles stop at the end of the moving picture. Narration captions can continue
over the frozen ending. Preview and Send use these same timings.

When you edit narration words in the editor’s **Captions** toolbar, **Undo** restores the previous
wording and **Redo** reapplies the edit. For example, if you mute a video clip and then delete a
narration word, the first Undo restores the word. The second Undo restores the clip’s audio.
In **Narrate**, **Undo take** still operates on entire recordings.

With **Across beats** selected, **Fit to beat** targets the end of the beat containing the playhead when recording starts.
Leave the switch off for a continuous take across beats. With fit on, Pulse divides the
recorded duration by the time from the audio start to the beat end. An eleven-second take
with ten seconds available plays at 1.10×. Fit preserves pitch and applies when the overrun
is at most two seconds and the required speed is at most 1.25×. Shorter takes play at 1×.
At the final beat, the picture can hold on its last frame while the microphone continues until release or Stop. If a take exceeds either limit, its full source is saved at original speed.
Playback and export end with the video. Open **Transcript → Restore original speed** to
remove the take’s fit. The narration still follows the speed of the underlying picture.

**Editing picture with narration.** If a take starts one second into Beat 2, it stays one second
into Beat 2 when you trim or delete Beat 1. Removing one second before the take moves the
narration and its captions one second earlier. A cut through a take omits the matching audio
and words from preview and export. Both surviving pieces keep the same take number, name,
and original recording. Removing all the picture under a take hides it. Undoing a transcript
cut restores the picture, audio and words together.

When you change a video beat’s speed, the words recorded over that footage change pace with
it and keep their pitch. For example, if a take spans three beats recorded at 1×, setting
the middle beat to 2× plays all its words in half the time. The words on the first and last
beats keep their original pace. A take recorded over a video already playing at 2× plays
at normal voice speed until that picture’s speed changes. A frozen ending keeps the pace
it had when you narrated it. Preview, transcript word positions and export use these same timings.

Older beats can play an edited video file with its own timeline. Splitting or copying one keeps
its narration aligned. Resetting that beat to the original video hides the narration recorded
over the edited file. Pulse keeps the microphone recording and its transcript.

When upgrading an existing project, Pulse attaches its saved recordings to the picture at their
current positions. Earlier edits whose original alignment was never saved cannot be reconstructed
from a take’s timestamp alone.

## Controlling audio

In **Tracks**, tap the speaker on a video waveform to mute just that beat. Tap the speaker
on a narration bar to mute just that recording. Tap again to restore the sound. A take can
span several beats or appear in several pieces after a cut. Its speakers all control the
same recording. In a new edited copy, muting either side of a cut changes both pieces
in that copy. The original project keeps its own mix. To mute just part of the video,
split the beat first.

A crossed-out speaker marks a mute. The waveform dims for video and the bar turns gray for
narration. A dash means the beat has no audio stream, as with a photo. Wider beats also say
**No audio**. Dragging across a speaker still scrubs.

For a small target, move the playhead to the item. In **Tracks** or **Cards**, tap **Edit**
and use **Mute** or **Unmute** for the selected beat. In **Tracks**, open **Narrate** and
use **Mute take** or **Unmute take** for the selected recording. With large text, use the
arrows to step through the narration tools.

Preview, export and the composed captions follow these choices. When you open a project
saved with a whole track muted, its existing clips or takes stay muted individually. New
imports and new recordings start unmuted.

Opening **Narrate** leaves the mix alone. While you record, **Preview audio temporarily
muted** explains why playback goes quiet. Stopping or canceling restores the previous mix.
Video sound normally continues beneath narration and in gaps. The separate
[Narration only edit](ai-editing.md) mutes the retained video clips individually.

## Storage and rendering

Migration `0023` adds draft track mutes and `voiceover_takes`. Each take stores its own relative
audio path, draft timeline start, source duration and source trim interval, plus its recording
sequence. The original draft position and source trims remain available for correction history.
Migration `0024` adds a nullable `recordStartMs` per take. New recordings preserve the visible
playhead at Record separately from the sample-aligned audio start; failed-save Retry, reopening,
duplication and transfer retain it. Correction cuts use this press position when available. Undo seeks
to the first surviving audio on the current timeline.

The file is copied into `drafts/<draftId>/voiceovers/` before its row commits. A failed commit
keeps the original capture available for Retry, and leaves earlier takes unchanged. Undo removes the chosen recording and updates the affected
correction trims in one transaction. The original
file stays available even when a whole take is replaced. Full-draft duplication, `.pulse` transfer,
backup and recovery include narration and mute settings. Copying selected video clips, including
the Summary workflow, does not copy this separate draft-level narration.

Migration `0025` stores the playback rate, source-time transcript and edits, and the previous
trim needed for correction Undo. Legacy takes play at 1×. Migration `0026` adds an optional
take name. An unnamed take displays its existing recording sequence.

Migration `0027` records the source windows of the beats a take covered. Split and cut pieces
retain their original beat identity. Pulse intersects those saved windows with the current
picture and maps the surviving intervals back to the immutable narration file. Each interval
plays at the saved fit rate multiplied by the ratio between its current and recorded picture
speeds. An edited project copy keeps a continuous recording as one take, including when a word
crosses a speed change or the transition to a frozen frame. The take's anchor stores the picture
time and ratio at each change, so its captions and transcript seek points follow the whole word
after reopening or editing the picture again. Removing an interval of picture or microphone audio
creates separate takes in the copy. Their names, trims and speeds can be edited separately,
but pieces of one recording share a mute. Copies made before Pulse saved recording IDs
keep their existing take settings because the original grouping cannot be recovered reliably.
The editor saves the current picture’s measured frame boundaries so export and captions can use the same timing after reopening. Opening the
editor, exporting, sending, copying a draft and restoring a backup use the same mapping.

`core/media/voiceover.ts` maps saved takes into the same native options for editor preview,
Export and Send. The export cache signature includes each clip’s mute setting and the
placement, source trims and playback rate of audible take portions. Muted recordings keep
their timing and transcripts for editing. See [how recording mutes are stored](persistence.md#voiceover-takes).
AVFoundation inserts narration after video speed retiming, mixes independent audio tracks,
and encodes one continuous audio stream while preserving the existing video merge paths.
On Android, Media3 mixes the same takes in the preview and the export, including CAF takes
recorded on an iPhone.

## Android

Android plays and exports narration with no setting, so a draft made on an iPhone keeps its
narration when it is opened, sent or exported on Android. The engine's rules are in
pulse-editor's [voiceover notes](../modules/pulse-editor/docs/voiceover.md).

The Android editor records WAV files (**+ → Narrate**, or tap a take). The
microphone permission dialog doesn't cancel preparation. Device results and the timing rules
are in [pulse-editor#31](https://github.com/morepriyam/pulse-editor/pull/31); a measured
display-latency constant is still open
([pulse-editor#26](https://github.com/morepriyam/pulse-editor/issues/26)).

During playback the Android playhead follows the player clock, so it keeps moving when a
video frame stays on screen. After a scrub, if the normal frame check takes longer than
180 ms, Pulse can read nearby timestamps from the local video. A fresh picture matching
the next actual sample in the same clip can confirm the seek while the requested timeline
position stays in place. At a confirmed end hold, only a fresh match to the last real sample
can do this. A timed-out seek removes the temporary scrub picture on release.

**About → Share logs** includes Android preview timing, seek, recording and player diagnostics.
See [Diagnosing Android editor playback](testing/android-preview.md) for the reproduction
steps, field meanings and limits of those measurements.

## Capture and synchronization

The camera records each press as mono AAC. A single thought keeps its M4A file.
For multiple thoughts, Pulse decodes each file in order and writes a single mono
44.1 kHz WAV. Its sample count determines the duration. The take starts on the exact
saved photo, even when inserted between clips. See [captured still beats](persistence.md#captured-still-beats).

In the editor, the native microphone is prepared before enabling the hold control and stays warm between takes.
The native player and timestamped input samples share the host clock. A press starts playback
and selects input samples; release pauses playback and closes the sample interval. The saved
audio start comes from the first included input sample, and the end is bounded by the picture or the final-beat allowance and available samples. File I/O runs off the main thread. A new take waits for the saved
mix's composition swap and playhead seek before becoming recordable again.

Backgrounding, audio interruptions, lost routes, playback stalls and unexpected seeks cancel
unfinished recording and preserve earlier takes. Capture rejects incomplete input and timestamp
gaps rather than saving a take with a missing tail or compressed timing. Retry re-prepares the
microphone. A failed durable save can retry the original capture after any in-flight save
finishes; repeated interruptions and Retry cannot save the same capture concurrently. Leaving
the workflow discards that unsaved capture.
Once native capture delivers a completed file, Pulse owns its lifetime. A later recording or
preview closure cannot delete that file while a save or retry is using it.

Each take saved in the editor logs `[voiceover] capture timing` with timeline bounds and these native metrics:

| Field | Meaning |
| --- | --- |
| `pressToPlaybackMs` | Native start anchor to the first observed moving video frame; `-1` if none |
| `pressToCaptureMs` | Native start anchor to the first included input sample's host timestamp |
| `stopAlignmentMs` | Captured sample duration minus the paused timeline interval |
| `audioVideoOffsetMs` | Input sample-clock offset from the scheduled video clock |

For simulator measurements, native render checks and audible fitted examples, see the
[correction and beat-fit validation](../screenshots/validation/voiceover-corrections/README.md).

These measure native command and sample timing. They do not measure touch delivery through
React Native, acoustic input latency, or lip sync. Those measurements and a real one-minute
microphone drift review remain prototype acceptance work; host sample/mix tests cannot establish
them. A phone test build was installed for user testing; user feedback identified the missing
way to reopen controls by tapping a saved take. Controlled physical timing measurements have
not been recorded.

## Reproducing checks

Use Node 24. The standard source checks and embed checks are in [AGENTS.md](../AGENTS.md).
Focused regressions include `src/db/voiceovers.test.ts`, the persistence/migration suites,
`src/features/editor/voiceover-session.test.ts`, and the export/signature/mapping suites.

The editor lives in [`modules/pulse-editor`](../modules/pulse-editor/). Commit native changes
and regenerated Nitro bindings with the app changes that use them. Run these checks from the
editor directory using its own Yarn lockfile.

```sh
yarn install --immutable
yarn nitrogen
yarn typecheck
sh scripts/check-voiceover-samples.sh
sh scripts/check-voiceover-file-ownership.sh
tests/voiceover-mix/run.sh /tmp/pulse-voiceover-mix
```

The sample test exercises the shipping CAF writer with timestamped synthetic PCM at 44.1 and
48 kHz, a full minute, five successive takes and a seek/retake. The mix harness compares preview
composition audio against the exported MP4 for a one-minute take, five trimmed takes crossing
video boundaries, gaps, track mutes and a sped-up video clip. See its
[README](../modules/pulse-editor/tests/voiceover-mix/README.md) for the evidence limits.

Rebuild the native app after these changes; a JS refresh cannot add microphone methods:

```sh
npx expo prebuild --platform ios --no-install
cd ios && pod install
```

Then build the `Pulse` scheme in Xcode for an iOS simulator or follow the shared iOS testing skill
for a physical test. Physical handoffs also require app-visible notes for that exact build.
