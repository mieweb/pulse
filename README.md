<div align="center">

<img src="assets/images/pulse-mark-master.png" alt="Pulse app icon" width="120" />

# Pulse

**Short-form institutional video — record and edit on-device, upload to your own server.**

[![React Native](https://img.shields.io/badge/React%20Native-0.86-61DAFB?logo=react&logoColor=white)](https://reactnative.dev)
[![Expo](https://img.shields.io/badge/Expo-57-000020?logo=expo&logoColor=white)](https://expo.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Whisper](https://img.shields.io/badge/Whisper-on--device-4B8BBE)](https://github.com/mybigday/whisper.rn)
[![VisionCamera](https://img.shields.io/badge/VisionCamera-v5-FF6B6B)](https://react-native-vision-camera.com)

_Capture knowledge before it walks out the door — training walkthroughs, process demos, handoffs — without sending a single frame to a third-party cloud._

</div>

---

Pulse is a React Native (Expo) app for capturing institutional knowledge as short-form video. Everything happens on the device: segmented recording, trimming, merging, and even speech-to-text captioning run locally. When you're ready to publish, Pulse uploads to a [**PulseVault**](#pulsevault--self-hosted-uploads) server _you_ run — your organization keeps the content on its own infrastructure and owns auth, retention, and quota decisions. No central Pulse service exists.

## What’s new in Pulse

You’ll find these notes in **About → Release notes**. Follow a change’s numbered link to its GitHub pull request for more details and any screenshots.

<!-- release-notes:start -->

### 3.2.0

- Pick up a draft on another phone or tablet. From Home, tap + → Browse devices and choose a draft. Only drafts you open start syncing. [#468](https://github.com/mieweb/pulse/pull/468)
- Link only devices you trust. Each can browse and open your eligible drafts, including new ones. For older links, choose Connect my devices when prompted to let all your devices connect directly. [#465](https://github.com/mieweb/pulse/pull/465) [#468](https://github.com/mieweb/pulse/pull/468)
- Bring back a deleted beat without losing later edits. Tap the clock between Undo and Redo, then Restore beside the beat. When you share a draft’s history, other editors can restore beats too. [#467](https://github.com/mieweb/pulse/pull/467)
- See where someone else is editing in Tracks or Cards. Tap their initials, then choose “Go to” to pause at the same frame. [#464](https://github.com/mieweb/pulse/pull/464)
- Watch is now Player. See elapsed and total time together, then tap × at the lower left to close. Closing a reply takes you back to the spot you left in the original video. [#463](https://github.com/mieweb/pulse/pull/463)

<details>
<summary>Earlier releases</summary>

### 3.1.0

- On supported Vaults, choose Export → Publish → Post reply to share a video with everyone who has the original link. Tap a reply’s timestamp to revisit that moment, or choose Publish separately to keep your video out of the thread. [#458](https://github.com/mieweb/pulse/pull/458)
- On Android, use AI edit offline, invite someone to edit a draft together or pair with Pulse Desktop to record your Mac screen. [#459](https://github.com/mieweb/pulse/pull/459)
- Nearby now transfers original recordings directly between devices. It tries local Wi-Fi first, then a direct connection where supported. Keep Android and Apple devices on the same network. [#461](https://github.com/mieweb/pulse/pull/461)
- Browse library moved from Home to About. Open it there to inspect your projects, beats and files. [#460](https://github.com/mieweb/pulse/pull/460)

### 3.0.0

- On iPhone or iPad, choose … → Collaborate to invite another editor nearby or by private link. Keep working in the usual editor, even offline. Changes sync when you reconnect to a host. A linked Mac can host while your phone is away. [#445](https://github.com/mieweb/pulse/pull/445)
- Pair your iPhone with Pulse Desktop in New project → Desktop remote. Choose + → Mac display to preview and record your Mac screen right where you want it in the timeline. [#446](https://github.com/mieweb/pulse/pull/446)
- Tap the shutter for a photo, hold for video or choose More → Record video for hands-free recording. Review a photo and add narration with Record voice. Mic and Flip now sit beside the lens selector. [#449](https://github.com/mieweb/pulse/pull/449) [#451](https://github.com/mieweb/pulse/pull/451)
- In Tracks, tap a speaker to mute one video beat or narration recording. Muting a recording affects all its pieces, even across cuts. [#448](https://github.com/mieweb/pulse/pull/448)
- Undo puts a deleted clip back between its neighbors. Redo removes it again. Both work after you reopen the draft. [#454](https://github.com/mieweb/pulse/pull/454)
- On iPhone and iPad, Videos and photos can download selected originals from iCloud. If an import fails, Pulse explains what to try next. [#455](https://github.com/mieweb/pulse/pull/455)
- Choose Export → Publish to send a finished video to a Vault and share a read-only playback link. Pause the video and tap Reply to start a new draft from that frame. [#435](https://github.com/mieweb/pulse/pull/435)
- Try the MP4 guide’s sample video in Pulse Camera or a browser. Tap a beat to jump to it without adding a draft to your library. [#452](https://github.com/mieweb/pulse/pull/452)

### 2.10.3

- Review a draft full screen, zoom in up to 4× and jump between beats. Change playback speed from 0.5× to 3× without changing the edit. [#440](https://github.com/mieweb/pulse/pull/440)
- On supported iPhones and iPads, keep watching in Picture in Picture when you leave Pulse. [#440](https://github.com/mieweb/pulse/pull/440)
- Open Camera, Screen or Photos directly from Tracks or Cards. Use the microphone to narrate one beat or record across several. [#442](https://github.com/mieweb/pulse/pull/442)
- Copy an edited beat, move the playhead and choose + → Paste. You can edit the two copies independently or paste a photo or video from the clipboard. [#439](https://github.com/mieweb/pulse/pull/439)
- To steady a recorded beat, choose Stabilize and tap a detail to track. Compare the result with the original, adjust it or undo the change. [#441](https://github.com/mieweb/pulse/pull/441)
- Rear-camera stabilization now defaults to High on iOS and On on Android. If you previously chose Off, select it again to keep it off. [#438](https://github.com/mieweb/pulse/pull/438)
- On compatible PulseVault servers, publish one MP4 with named beat chapters, your title and description, and selectable captions when available. [#433](https://github.com/mieweb/pulse/pull/433)
- Fixed a problem that could block draft exports on devices that had run an earlier preview build. [#443](https://github.com/mieweb/pulse/pull/443)

### 2.10.2

- Use Add Spotlight to follow a moving detail or keep a mark in one place. [#421](https://github.com/mieweb/pulse/pull/421)
- Take a series of stills and narrate them now or later. Extend beat holds a photo or the last frame of a video until you finish speaking. [#425](https://github.com/mieweb/pulse/pull/425)
- Narration stays aligned with the picture when you change the speed of a beat, even when a sentence spans several beats. [#425](https://github.com/mieweb/pulse/pull/425)
- Correct or hide caption words and remove mistaken transcripts without cutting the recording. Switch to Cut video to review how much footage you’ll remove before confirming. [#423](https://github.com/mieweb/pulse/pull/423)
- Tap the clock between Undo and Redo to preview your edits. Tap an entry to jump to its location without changing the timeline. [#429](https://github.com/mieweb/pulse/pull/429)
- Edit the project title, description and beat titles together by tapping the heading above the preview. [#431](https://github.com/mieweb/pulse/pull/431)
- Use the shortcuts in Tracks to add a spotlight, insert photos and videos or start a voiceover at the playhead. The + menu groups these tools by track. [#430](https://github.com/mieweb/pulse/pull/430)
- On iOS, find the Quick capture guide under About → Tips. You can now scroll all the way to Share logs and Report an issue. [#427](https://github.com/mieweb/pulse/pull/427)

### 2.10.1

- Select up to 20 videos and photos together. They appear in the order you chose, and one Undo removes the whole group. [#417](https://github.com/mieweb/pulse/pull/417)
- On iPhone, use AI edit to keep the parts you narrated or cut around a spoken cue. Undo the cut in one step or save an edited copy. [#393](https://github.com/mieweb/pulse/pull/393) [#408](https://github.com/mieweb/pulse/pull/408)
- Pulse can draft a project description using your own words from narration or video. Edit it or leave it blank, and Pulse remembers your choice. [#391](https://github.com/mieweb/pulse/pull/391)
- Add timed arrows, circles, rectangles and text bubbles to highlight details in your video. Callouts keep their placement and timing when you reopen, copy or export a project. [#418](https://github.com/mieweb/pulse/pull/418) [#419](https://github.com/mieweb/pulse/pull/419)
- Choose Burn captions into video to make captions visible in the finished MP4. Imported narration keeps its captions even if you use a different speech model. [#418](https://github.com/mieweb/pulse/pull/418) [#398](https://github.com/mieweb/pulse/pull/398)
- In apps that use PulseKit, copied and imported drafts remember when you turned captions off. Changing caption text or placement returns a queued Send to drafts so it won’t upload outdated captions. [#400](https://github.com/mieweb/pulse/pull/400) [#399](https://github.com/mieweb/pulse/pull/399)
- Export now tells you when there’s nothing to export. Recorder messages stay clear of the timer. [#394](https://github.com/mieweb/pulse/pull/394) [#395](https://github.com/mieweb/pulse/pull/395)
- Pair with a local HTTP server on iOS or Android and see a warning when the connection is unencrypted. Pulse reports an error if it detects an upload redirect. [#404](https://github.com/mieweb/pulse/pull/404) [#405](https://github.com/mieweb/pulse/pull/405)
- On Android, tap the screen-recording notification to return to Pulse. Changing the display size or language keeps you on the same screen, and text fields stay above the keyboard. [#397](https://github.com/mieweb/pulse/pull/397) [#403](https://github.com/mieweb/pulse/pull/403) [#413](https://github.com/mieweb/pulse/pull/413)
- Fixed Android crashes when quickly undoing the first take or recording again after an audio error. Voiceovers are less likely to end early, and the preview no longer flashes white when you return from Export. [#401](https://github.com/mieweb/pulse/pull/401) [#402](https://github.com/mieweb/pulse/pull/402) [#416](https://github.com/mieweb/pulse/pull/416)

</details>

<!-- release-notes:end -->

## Published MP4 format

Pulse can send one downloadable MP4 with named beat chapters, Pulse and beat UUIDs, and selectable WebVTT captions. PulseVault hosts opt in with `singleFileMp4: true`. Existing hosts continue to receive the video and its companion files. The public proposal also describes how replies and borrowed beats can credit their source. [Read the format proposal](https://mieweb.github.io/pulse/mp4-format.html) · [Get the example MP4](pages/examples/pulse-beats/example.mp4).

## Anatomy of a Pulse

Two words show up throughout Pulse — here's what they mean.

### What is a Pulse?

A **Pulse** is a single short-form video, assembled on-device from an ordered set of clips. Record a few, import a few, reorder them — on export they merge (losslessly where formats match) into one `.mp4`. Publishing sends the finished video. A destination that advertises single-file support receives the chapters and timed captions inside that MP4. Other destinations receive the existing **beat manifest**, captions and thumbnail alongside the video when available. On-device each Pulse is a _draft_ in your library; drafts move between devices as `.pulse` bundles.

```mermaid
flowchart LR
    subgraph pulse["🫀 One Pulse — an ordered set of clips"]
        direction LR
        c0["Clip 0"] --> c1["Clip 1"] --> c2["Clip 2"]
    end
    pulse ==>|"merge on export"| merged["Merged .mp4"]
    merged -->|singleFileMp4| published["One MP4 with chapters, XMP and optional WebVTT"]
    merged -->|legacy| files["Video + beat manifest, optional WebVTT and thumbnail"]
```

### What is a Beat?

A **Beat** is a timestamp range inside the Pulse's one video: where one recorded clip starts and ends — `{ segmentId, order, startMs, endMs }`. The **beat manifest** records every clip's start/end so any moment in the video can be traced back to the segment it came from (and later deep-linked — e.g. HLS chapter jumps). Beats are **contiguous** — each beat's `endMs` equals the next beat's `startMs` — and sum **exactly** to the Pulse's true duration.

```mermaid
flowchart TB
    subgraph clips["Recorded clips, in order"]
        direction LR
        s0["Clip 0"] --> s1["Clip 1"] --> s2["Clip 2"]
    end
    subgraph tl["One video · 0 → durationMs"]
        direction LR
        b0["Beat 0<br/>0 – 4200 ms"] --- b1["Beat 1<br/>4200 – 9100 ms"] --- b2["Beat 2<br/>9100 – 15000 ms"]
    end
    s0 -.-> b0
    s1 -.-> b1
    s2 -.-> b2
```

## Highlights

- 🎬 **Segmented recording** — build a walkthrough from multiple clips, reorder them, re-record the ones you fumbled
- ✂️ **Non-compounding edits** — trims, crops, rotations and speed are stored as settings over the pristine original and rendered once at export, so re-editing never stacks generation loss
- 🗣️ **On-device captions** — Whisper (whisper.cpp) transcription with word-level timing, no audio ever leaves the phone
- 📡 **Resumable uploads** — TUS v1 protocol; a two-minute capture survives signal drops, app kills, and relaunches
- 🔐 **Self-hosted by design** — pair with your server via QR / deep link; capability tokens live in the device keychain
- 📦 **Local-first drafts** — SQLite-backed library that works fully offline, shareable device-to-device as `.pulse` bundles

## Features

### Pulse Tutor

- Open **About → Pulse Tutor** for short offline lessons on hooks, showing the result and cutting extra explanation. Start with **+ → Blank project** or choose a tutor for a pull request, feature announcement, how-to or stand-up.
- Tap **Hook** to move the whole beat at the playhead to the front and mark it as the opening. **Undo** restores the previous order and hook. With coaching on, Export asks you to choose a hook only for cuts over 20 seconds without a marked opening. [Make a short Pulse and reuse hooks in a stand-up](docs/pulse-tutor.md)

### Recording & camera

- Tap the shutter to take a photo. Choose **Retake** to discard it, **Done** to keep it, or **Record voice** to keep it and open [narration](docs/voiceover.md#narrating-a-camera-still). Tap **Start** when you’re ready to speak.
- Hold the shutter to record video and release to finish. For hands-free recording, tap **More → Record video**, then tap the shutter to stop.
- The beat strip below the shutter shows the project duration. Tap **Play** to preview the project. The lens selector sits at the bottom between **Close** and **More**.
- Open **About → Tips → Quick capture** for illustrated instructions for the shortcuts on your device. Expand **Tips** to revisit a completed guide. Open the project you’re working on and collect small beats throughout the day. Choose the Action button on a supported iPhone, or add Pulse to your Lock Screen or Control Center. The guide also shows how to send a screen recording from another app into your project. [iOS setup and capture destinations](docs/one-handed-navigation.md#ios-quick-capture-setup)
- On iOS 18 or later, add **Pulse Camera** in Control Center’s **Add a Control** gallery or choose it for a bottom Lock Screen control while customizing your wallpaper. When the iPhone is locked, this opens Pulse’s capture extension. Hold the round shutter to record, slide up or down to zoom, and release to add a beat to the bottom strip. Unlock and open Pulse to find the session’s beats in one new project.
- To switch from Apple Camera to Pulse, add **Pulse Camera** to Control Center. With Apple Camera open, open Control Center and tap **Pulse Camera**. [iPhone Control Center guide](https://support.apple.com/guide/iphone/use-and-customize-control-center-iph59095ec58/27/ios/27)
- To place the circular **Pulse Camera** widget beneath the Lock Screen clock, touch and hold the Lock Screen, tap **Customize**, then tap **Add Widgets** or the existing widget row. Choose **Pulse**, tap its widget, close the picker and tap **Done**. Tap the widget and unlock if prompted to open the standard recorder.
- On an iPhone with an Action button, go to **Settings → Action Button**, swipe to **Controls**, tap **Choose a Control**, and select **Pulse Camera**. The first hold opens the recorder. Release the button and wait for the live camera preview before starting a take.
- On iPhones with a physical Camera Control, open **Settings → Camera → Camera Control** and select **Pulse**. Click the Camera Control using your configured single or double click to open the recorder. [Apple’s setup guide](https://support.apple.com/guide/iphone/iph3940f00d2/ios)
- In the unlocked recorder, record at least one clip, then lightly press the lower-right Camera Control and slide to choose where the next take goes. The cursor in the clip strip follows your finger. You can also tap a gap in the strip. [Camera Control setup and gestures](docs/one-handed-navigation.md#ios-system-camera-controls)
- With the camera live, hold the hardware shutter to record and release to finish. A quick click starts a hands-free take and a second click stops it.
- Multi-clip segmented recording with [VisionCamera](https://react-native-vision-camera.com) v5 — segments append to one draft with a live segment bar and drag-to-reorder
- Front/back flip, torch, mic mute, tap-to-focus, pinch-to-zoom, and lens selection
- In the Pulse recorder, rear-camera stabilization defaults to **High** on iOS and **On** on Android for future takes on supported cameras. A previous **Off** uses the new default after updating. Before recording, open **More → Tools** and tap the globe to change the level. Pulse remembers that choice.
- **High** requests iOS cinematic stabilization, which can crop the frame more and add capture latency. **Auto** lets the camera system choose a mode for the device and recording format.
- Call-aware capture: a custom native module (audio-interruption detection on iOS, audio-mode detection on Android) gates the microphone when the audio session is interrupted so recordings don't silently freeze
- In the recorder or editor, tap **+ → Videos and photos**. Select up to 20 videos and photos in the order you want them to play, then confirm once with **Add** (the checkmark on iPhone). Each video becomes a clip, and each photo becomes a three-second clip.
- Tap **Undo** beside the shutter to take back a recording, import, or clip reorder. **Redo** appears beside Undo, even when undoing empties the clip strip. Tap **More → Edit** to continue at the insert cursor. The recorder and editor share the draft’s history.

### Editing & export

- [Link a Mac in My Devices](docs/persistence.md#record-a-linked-mac-display) to use **+ → Mac display** in a project. The clip goes at the insertion point. **New project → Desktop remote** also supports [QR pairing](modules/pulse-desktop-remote/README.md).
- Open a project and tap **AI edit → AI edit guide** for a walkthrough. Choose **Narration only** or **Spoken cue**, apply the cut, and use **Undo** to restore the timeline. [Illustrated guide](docs/ai-editing.md)
- Existing library cards and **View last summary** open the editor. Home’s **+** opens **New
  project**. Choose **Blank project** to open the camera. After your first video or saved photo,
  tap **✕** at the lower left to start editing. If the project is empty, **✕** takes you back
  to the library. A new **Summary** opens its collected beats in the recorder.
  Use the editor’s Add menu to record more into the same draft.
  An empty existing draft stays in Edit so you can add media or restore clips retained for Redo.
- Tap the project title or its pencil above the preview to open **Project details**. The lower
  toolbar’s **Description** button opens the same sheet with the description ready to edit.
  Each beat title field is labeled with its number, such as **Beat 2**. The fields appear in project order.
  Tap **Save** to apply the edits together, or **Cancel** to discard them.
  With a speech model selected in **Captions**, Pulse can fill an empty description from a
  short passage of narration, falling back to speech in the video clips. The generated wording
  follows audio edits until you save your own version or choose **Keep this wording when the audio changes**.
  Clearing the text and saving keeps it blank.
- To name an individual beat, tap its thumbnail, choose **Beat title** in the lower toolbar,
  enter a name, and tap **Save**. For example, **Beat 2** can be **Bridge crossing**. The number
  and title stay with the beat when you move it. Clear the field and save to use just the number.
- In the playback ribbon, tap the divided rectangle for **Cards** or the waveform for **Tracks**.
  Tap the magnet to turn snapping to transitions on or off. Touch and hold any of these three
  icons to read its explanation. Tap **×** to close it. Pulse remembers the last view.
  In **Cards**, each beat has a numbered badge and its title underneath when named. In **Tracks**, the video
  tiles and the preview at the playhead show the title when present, or the beat number when untitled.
  The preview follows the playhead as you scrub or play. Single-file uploads use beat titles as chapter names. They do not burn those titles into the picture.
- Tap the four corners beside **Cards** and **Tracks** to watch the editor preview full screen.
  Tap or drag the playback bar to seek. A playing video resumes there and a paused video stays paused.
  White ticks mark the breaks between beats while you scrub, even with Snap off.
  Tap the inward corners to return to editing with the same zoom and Snap setting.
- In full screen, tap the left or right third to jump back or forward **10 seconds**.
  Tap the center to play or pause. The first jump reveals arrows on both sides. Tap one
  chevron for **5 seconds**, two for **10 seconds** or three for the **previous or next beat**.
  Quick taps add up. The total and arrows fade a second after the last tap.
- On a supported iPhone or iPad, start playback in the editor, full screen or the Export
  preview and go Home to keep watching in **Picture in Picture**. The editor's floating
  window shows the edited video at its original framing. Preview zoom, captions and
  callouts drawn over the editor stay in the app. Export shows the finished file.
  If needed, enable **Settings → General → Picture in Picture → Start PiP Automatically**.
- Tap the speed beside **Play** to choose **0.5×**, **0.75×**, **1×**, **1.25×**, **1.5×**,
  **1.75×**, **2×**, **2.5×** or **3×**. Choose **Custom** to enter a speed from 0.5× to 3×
  with up to two decimal places. The editor, full-screen player and Export preview share
  your choice across projects and app restarts. The initial speed is 1×.
- Hold the full-screen picture for a temporary **2×**. Lift your finger to resume at the
  selected speed or return to pause. Narration records at 1×. Preview speed leaves clip speed
  edits and the exported video unchanged.
- Pinch the preview to zoom in up to 4× while playing or paused. Drag an empty part of the picture to look around.
  For one-handed use, tap the magnifying glass beside Play for zoom buttons, direction arrows and **Fit**.
  Zoom affects only the preview. Your crop, timeline scale and exported video stay the same.
- Editor Close, contextual tools (including Split), Undo/Redo and compact Export share one lower toolbar.
  The recorder keeps **Close** and **More → Export** at the bottom. Export also has a lower **Close** button. See the
  [one-handed navigation audit](docs/one-handed-navigation.md) for scope, remaining gesture/sheet
  work and validation requirements.
- Long-press **Undo** or **Redo** in the editor, or tap the history button between them, to see upcoming steps in order. Tap an entry with a beat and time to move the playhead there. Then tap **Undo** or **Redo** when you’re ready to apply the first step in that list.
- Per-clip trim and transforms are saved as settings over the untouched source and rendered at export
- In **Tracks** and **Cards**, tap **Camera** on the left to take photos or record video. On the right, the picture button opens **Videos and photos**. Tap **Screen** above it to record another app. On iPhone, confirm **Start Broadcast** in the iOS sheet and return to Pulse to stop recording.
- In **Tracks**, **Add Spotlight** sits above Camera and **Narrate** below it. The microphone opens [narration controls](docs/voiceover.md). Choose **This beat** to hold the picture as you speak or **Across beats** to keep cuts in place.
- In **Tracks**, tap the speaker on a waveform or narration bar to [mute that beat or recording](docs/voiceover.md#controlling-audio). A crossed-out speaker means muted. A dash means there’s no audio.
- The **+** below the picture button opens the full menu in either view, including **Other Pulse** and **Paste** when available. Shortcuts and menu items use the same insertion point. **Cards** inserts at the nearest clip boundary, with a midpoint tie going after the clip. **Tracks** inserts at the exact playhead. At the end, either view appends a new beat.
- In Tracks, adding X inside A produces **A-left → X → A-right**, with both halves sharing the source video. One Undo restores A and removes X; Redo restores the insertion. Canceling or failing before the first new clip commits leaves A unsplit.
- Each split half keeps its own source bounds: trim handles and Reset cannot reveal the sibling's footage. Reset clears that half's transforms and speed without rejoining the clip.
- To split without adding media, move the playhead inside a clip and tap **Split** on the main toolbar; opening Edit or selecting a clip is unnecessary. Split is also available in the clip toolbar. It works in Cards and Tracks views, preserves the clip's edits and captions, and supports one-step Undo/Redo. Split is disabled at clip boundaries and the end.
- One Undo removes the clips from one picker selection. The first clip starts the history step and later clips join it in selection order. Edits remain available; Undo/Redo waits until the batch finishes or is canceled. A canceled partial batch keeps its committed clips in that step.
- Undoing an addition can remove the last remaining clips. The editor stays open for Redo, which restores those clips with their edits; export stays disabled while the draft is empty.
- Undo/Redo survives reopening and app restarts, and travels with its retained media in `.pulse` files, including an empty draft with clips available for Redo. History has bounded step, media and JSON retention; see [persistence](docs/persistence.md#editor-operations-and-undo) for limits and interruption recovery.
- Smart merge on export: clips with matching formats are concatenated losslessly (passthrough); mixed resolution/fps/codec/orientation drafts conform only the outlier clips, with a full re-encode fallback
- Save to Photos or Files, share anywhere, or upload — with a live progress ring

### Spotlights

Tap **+ → Add Spotlight**, then tap the detail you want to follow. The arrow starts at the playhead. A temporary loss holds its last position. If the target never returns, the spotlight ends at the first frame where it was lost. Choose **Stay fixed** to mark a screen position through the beat. If the tapped area has too little detail to track, **Keep here** saves a fixed mark and **Tap again** lets you pick a new target.

Select the spotlight above the video track to switch modes, change its timing, or preview the arrow, circle, rectangle and text bubble shapes. The finished MP4 includes the spotlights. Existing `.pulse` projects with callouts reopen with their saved placement and timing. [Spotlight editor and movie checks](docs/testing/spotlights.md)

### Captions & transcription

- Fully on-device speech-to-text with [whisper.rn](https://github.com/mybigday/whisper.rn) — Parakeet for English, or a multilingual Whisper (Large Turbo on iOS, Small on Android), downloaded from the editor's Captions tool
- Each clip is transcribed once, in the background; the draft's captions are composed from the clips through their trims, speed, mutes and order, so an edit never re-runs the model
- Silero VAD pre-gate skips silent clips and suppresses Whisper's hallucinated filler on empty audio
- Word-level timestamps reflowed into broadcast-style cues (line-length, duration, and sentence-boundary aware; Chinese, Japanese and Thai keep their per-character timing), never across a cut
- Captions live in the editor: shown over the preview and on a lane under the clips; tap a word to edit or delete it, split or merge sentences at the playhead, drag the caption to move them all — edits are kept per clip and undoable
- **Burn captions into video** in Captions or Export includes them permanently in the finished movie. New projects start with this off.
- Captions upload as WebVTT with word-level cue timestamps and their position, embedded for single-file destinations and as a companion file for legacy destinations

### Drafts & library

- Home’s appearance control opens **System (device)**, **Always light**, and **Always dark**, with the current choice checked. System is the default and mirrors device changes immediately; either locked mode stays fixed until changed. The choice survives app restarts.
- Local-first draft library on Drizzle ORM + SQLite — create, rename, delete, with live-updating thumbnails
- Home’s **+** opens **New project**: start a blank recording or create a **Summary** from checked projects, a calendar date range, or beats added since the last summary. The previous summary stays one tap away; collected beats become independent, editable copies. See [summary collection and timestamps](docs/persistence.md#summary-projects).
- [Sync a draft across your devices, collaborate or reply to a video](docs/persistence.md#edit-a-pulse-together)
- Device-to-device draft sharing as `.pulse` bundles (zip + manifest, with unpack safety limits)
- First-run onboarding tour

### Choose a title card

In **Cards** or **Tracks**, play or scrub to the picture you want. Tap **Title card** once to pause and save that frame. Tap it at another frame to replace the card, or tap **Undo** to restore the previous choice.

Home shows the saved frame or photo as the project thumbnail. Open **Card options** to inspect it at a larger size. For a separate image, tap **Card options → Choose photo**, review the picture and tap **Use this photo**. If you cut out the selected frame, choose another one or tap **Card options → Clear card** before exporting. **Card options → Watch lesson** opens the same [20-second example](screenshots/validation/title-cards/README.md) as **About → Pulse Tutor → Choose a title card**.

Save, Share and Publish embed the JPEG in the MP4. The video still starts at the beginning. On a Vault that offers link previews, anyone with the preview address can see the picture. A chat service may keep a cached copy. [See the editor and Home previews](screenshots/validation/title-cards/README.md#saved-card-previews) or [extract the JPEG from an example](pages/mp4-format.html#title-card).

### Publish & pairing

On **Export**, the summary above the preview shows the clip count, duration and size of the rendered MP4. Tap **Publish**, confirm the Vault address, then tap **Publish** again. **Share link** opens the system share sheet with the read-only playback link. The editable project stays on your phone.

- On a fresh install the picker offers the [public PulseVault](https://pulse.os.mieweb.org). It allows two upload starts per source IP address in a rolling 24 hours and 10 MiB per Pulse including its related files. It supports anonymous publishing directly from the app.
- If a chosen private Vault is unavailable, retry there or explicitly choose another destination. Each Vault controls its own sign-in policy and allowance.
- Pair with a server by scanning a QR / opening a `pulsecam://` deep link — trust-on-first-use confirmation, capability negotiation against the server's `/capabilities` endpoint
- A link's server uses `https`, or plain `http` to a local address only: `localhost`, `127.0.0.1`, and the private (10/8, 172.16/12, 192.168/16), carrier-grade NAT (100.64/10) and link-local (169.254/16) ranges. The rule is the same in every build, store builds included, so a store build can be tested against a PulseVault on a laptop over Wi-Fi. Plain `http` to any other address is refused when the link is opened. The pairing sheet marks an `http` server "Local network · not encrypted": anyone on that network can read the video and the link's token. iOS allows these connections through Expo's default App Transport Security (`NSAllowsLocalNetworking`). Android can't limit plain `http` to address ranges, so its store build allows it for every address (`usesCleartextTraffic` in `app.json`) and Pulse's own check ([`allowed-url.ts`](src/features/upload/pairing/allowed-url.ts)) refuses the rest. Embedded Pulse (PulseKit) follows the host app's own setting
- The TUS transport resumes from the server’s byte offset. **Retry upload** continues a paused publish under its existing reservation. From the library, tap a project marked **Upload paused** to see the reason and retry. **Cancel upload** releases the draft. [Publishing and recovery](docs/persistence.md#standalone-publishing)
- A link can say which place in the host app its upload is for — a ticket, a team's update (protocol 2.7). Pulse then opens the recorder on the draft already started for that place, or on a new one named by the link, preselects the place when you upload, and offers the way back to the host once the video is in. The recorder opens once the server has answered (a toast says it is being asked, a few seconds at most), so a first link needs a connection; a link the place already holds opens its recorder at once. Until a draft uses it, a place has one link on the device: a newer one the server accepted replaces it, an expired one is refused. If a transfer is cancelled or its link expires, a new link for the same place reopens that draft. A project without its own place can use a plain paired link, a registered Vault or the public Vault. Choosing a different project’s ticket requires explicit selection.
- Which place a link is for is read from its token, which Pulse can't verify: only a link the server has accepted replaces the one a place already has. What a link calls the place, the recording and the host app is unsigned text: shown as one clean line, never deciding where a video goes, and always beside the server's host. A web return opens only from the explicit browser action
- A TimeHuddle project can register its originating app and workflow. After delivery, **Back to TimeHuddle** reopens the release or branch build that started the recording. [Native pairing contract and supported routes](docs/native-return.md)
- A place link can supply an optional URL-encoded `description` for a new project, for example
  `&description=Inspect%20the%20bridge%20deck`. Pulse accepts up to 500 Unicode code points
  of plain text. Reopening a project from a link preserves its existing description.
- Before publishing, Pulse checks the selected Vault’s capabilities. It sends one `kind=video` artifact marked `pulseFormat=mp4-v1` when the Vault advertises `singleFileMp4: true`. Otherwise it sends the video with related artifacts. If discovery fails, the picker keeps the destination available for retry. If the Vault later rejects the saved format (HTTP 415), Pulse unlocks the draft so you can publish elsewhere.
- Choose **Player** on Export or in the draft’s ⋯ menu on Home to open the published video full screen. Tap the beat name above the scrubber to jump between beats. Videos without chapters still play. Drag the timeline to seek. The timer shows elapsed time / total length. Tap the **×** at the lower left to return to the previous screen. On Android, **Back** also closes the player, even with the replies open.
- Tap **Reply** beside the speed control to open the current frame in a new draft. Add a **Spotlight**, use **Narrate** or insert more media. Closing the editor returns to the paused original. The draft stays on your device until you choose to share it.
- With a public video open in the player, choose **Export → Publish → Post reply** to share your finished video with everyone who has the original link. **Publish separately** keeps it out of the thread. If the server has replies turned off, you can still publish a separate video. Each posted reply uses a normal upload allowance.
- Tap the beat name or count above the scrubber to open the thread. Play a reply, respond to it or tap its timestamp to revisit that moment in the original. Use **Refresh replies** to check for new posts. [See the phone flow](docs/one-handed-navigation.md#shared-video-replies)
- When the public player page is available, **Share link** and the clipboard offer a link that opens in Pulse Camera on supported devices or plays in a browser without an account. Private Vaults keep their own playback URLs. [How playback links work](docs/persistence.md#published-playback-links)
- Bearer tokens stored in the secure keychain, never in the database

## Platform support

The standalone **iOS and Android** apps share recording, editing, export, on-device captions, `.pulse` sharing, pairing and resumable uploads. To continue your own draft, use [**+ → Browse devices**](docs/persistence.md#browse-a-linked-device) after linking. New personal devices connect directly to your other trusted devices. To invite a guest to [edit one Pulse](src/features/collab/README.md), open **… → Collaborate** on a project, then choose **+ → Collaborate** on the receiving phone. Keep Wi-Fi on. Use a shared local network with Android. On iPhone and iPad, Pulse also tries a direct connection if no shared network is available. Android uses network service discovery and the same encrypted protocol as the Apple apps. Rebuild the native app to pick up the transport.

Platform notes:

- **High (cinematic) stabilization** is iOS-only (VisionCamera exposes it via AVFoundation); Android offers off / on / auto
- **Whisper transcription** uses Metal GPU acceleration on iOS; Android runs on CPU, so larger models are noticeably slower — Base (en) is the recommended starting point
- **Call-aware capture** uses AVAudioSession interruptions on iOS (no CallKit — it must stay out of the binary for China App Store distribution) and an audio-mode heuristic on Android (no extra permissions), so both platforms pause the mic when the session is interrupted
- On Android, merged exports save through MediaStore into `DCIM/`, and uploads run as a `dataSync` foreground service with a progress notification

## How it works

```
┌─────────────────────────── on device ───────────────────────────┐
│                                                                  │
│  Record (VisionCamera) ─▶ Trim/Merge (FFmpeg) ─▶ Draft (SQLite)  │
│                                │                                 │
│                    Whisper + VAD ─▶ captions (VTT)               │
│                                                                  │
└──────────────────────────────┬───────────────────────────────────┘
                               │  reserve on the phone or open a pairing link
                               ▼
                 TUS v1 resumable upload (published MP4 or video + related files)
                               │
                               ▼
                ┌──────────────────────────────┐
                │   PulseVault (self-hosted)   │
                │  your auth · your storage    │
                └──────────────────────────────┘
```

### PulseVault — self-hosted uploads

The server side lives in [`pulsevault-mieweb/`](pulsevault-mieweb/): a Fastify plugin (with a framework-agnostic core for Express, Meteor, or plain Node `http`) that receives Pulse uploads into filesystem-first storage, with `authorize` / `validatePayload` / `onUploadComplete` hooks for wiring in your SSO, audit trail, transcoding, or AI pipeline. The wire contract is documented in [PROTOCOL.md](pulsevault-mieweb/PROTOCOL.md) — an implementation-independent spec (capability discovery, artifact kinds, tokens, TUS) so anyone can build a compatible server.

## Getting started

> **Git LFS required.** The dev-seed video fixtures in `assets/dev/*.mp4` are stored in [Git LFS](https://git-lfs.com). Install it before cloning (or pull after), otherwise those files arrive as tiny pointer stubs and the dev `+ seed` button breaks:
>
> ```bash
> brew install git-lfs && git lfs install   # one-time
> git lfs pull                              # if you cloned before installing
> ```
>
> The ~400 MB fixture-regen master (`fixtures/bbb_master.mov`) is intentionally excluded from normal clones (see `.lfsconfig`); fetch it only when regenerating fixtures: `git lfs pull --include "fixtures/*.mov"`.

Requires **Node.js ≥ 24.3.0** (the `engines` field in `package.json`; CI uses Node 24).

```bash
# 1. Clone with the PulseVault submodule. Pulse includes the native editor source.
git clone --recurse-submodules https://github.com/mieweb/pulse.git && cd pulse

# 2. Install dependencies
npm install

# 3. Run a development build (native modules — Expo Go won't work)
npm run ios       # or: npm run android
```

Pulse uses native modules (VisionCamera, Whisper, FFmpeg), so it needs a **dev build**, not Expo Go.

**Upgrading an existing checkout** — If you initialized the old `modules/pulse-editor`
submodule, deinitialize it **before pulling** the change that brings the
[editor source](modules/pulse-editor/) into Pulse. Deinitializing removes the editor's
working directory, including ignored files.

1. Inspect `git -C modules/pulse-editor status --short --ignored`. Back up any uncommitted,
   untracked or ignored files you need outside the checkout. Preserve local commits,
   including any on a detached HEAD, by pushing them to a branch or saving a Git bundle
   outside the checkout.
2. Once the editor is clean, run `git submodule deinit -- modules/pulse-editor` from the
   Pulse root. If Git refuses, check for remaining work before continuing.
3. Pull the Pulse changes and run `git submodule update --init pulsevault-mieweb`.
   Edit and commit the editor files directly in Pulse from now on.

Preview speed and iOS Picture in Picture use the native `PulsePreview` bindings.
For an existing iOS project run `npx expo prebuild --platform ios` to pick up the audio
background mode, then rebuild with `npm run ios`. On Android rebuild with `npm run android`.

For Xcode 27 builds, `plugins/with-ios-scene-lifecycle.js` enables Expo's existing scene
delegate during prebuild. iOS 27 requires this lifecycle for apps built with its SDK;
the plugin preserves the startup fix when regenerating `ios/` with a clean prebuild.

Standalone iOS prebuild embeds the WidgetKit control and the locked capture extension from
`plugins/ios-camera/`. The release workflow needs a separate App Store provisioning profile
for each bundle ID, `com.mieweb.pulse.PulseCameraControl` and `com.mieweb.pulse.PulseLockedCamera`.
Regenerate the native project with `npx expo prebuild --clean --platform ios` after updating the target wiring.
The standard recorder and the locked shutter take their drag-to-zoom curve from
[`scripts/gen-recorder-zoom.js`](scripts/gen-recorder-zoom.js). Run `node scripts/gen-recorder-zoom.js`
after changing the curve to update the React Native worklet. Prebuild generates its Swift counterpart.

The [iOS release workflow](.github/workflows/build-ios-from-expo.yml) uses GitHub's
`xcode-27` runner and selects `/Applications/Xcode_27.2.app`. Before prebuild,
`node scripts/check-ios-sdk.mjs` verifies that the selected Xcode and iPhoneOS SDK
are both version 27 or later; an older fallback stops the build. This addresses
Apple's ITMS-90725 SDK warning and the April 2027 upload requirement. Run the workflow
with `upload_to_testflight=false` to validate an archive, then enable upload on `main`
for the next TestFlight build. Signing continues to use the existing read-only match profiles.

After testing, use [Submit to App Store](.github/workflows/submit-to-app-store.yml) on `main`
to send the selected TestFlight build to Apple for review. The [release guide](docs/app-store.md)
covers previewing What's New and choosing automatic or manual release after approval.

The [`pulsevault-mieweb/`](pulsevault-mieweb/) submodule pins the server this app is built against. It holds the protocol JSON Schemas that `src/features/upload/core/protocol.gen.ts` is generated from, and it is the server used by the integration suite (see [Testing](#testing)).

**No camera? No problem.** In a dev build, the Home screen has `+ seed` / `clear` buttons that create a "Dev sample" draft from the bundled `assets/dev/` clips — including deliberately mismatched resolution/fps/codec/orientation clips that exercise the export-normalization path — so the full editor is drivable on a simulator. See [assets/dev/README.md](assets/dev/README.md).

### Updating release notes

Edit [What’s new in Pulse](#whats-new-in-pulse) between the release notes markers above.
Use a `### X.Y.Z` heading, then one plain-text bullet per change. End each bullet with one or
more numbered links like `[#468](https://github.com/mieweb/pulse/pull/468)`. Explain what people
can do and where to find it. Keep the previous five releases under **Earlier releases**.

At build time, [the generator](scripts/release-notes.ts) reads this README at the build commit
and checks the linked PRs against the Git history between `app-v<version>` tags. It uses Git
titles for versions without highlights and for newer changes after the last covered PR.
About and Release history work offline. Opening a PR uses your device’s browser or GitHub app.
A shallow checkout or source archive can’t verify release boundaries, so notes are unavailable there.

For local phone handoffs with uncommitted changes, use the explicit [test-build notes](docs/testing/README.md)
so **About → Release notes** includes what to try in that build and the expected results.

## Pulse inside another app

PulseKit is Pulse packaged for other apps: a Capacitor or Cordova app opens Pulse full screen to
record, edit or export one video, and gets one result back. Pulse then uploads the video to the
app's own server through PulseVault, carrying on after Pulse closes and with the phone locked, or
hands the app the finished MP4 instead. The app's own screens list each signed-in person's drafts
and their upload states without opening Pulse. Both plugins support iPhone with iOS 16.4 or later
and Android phones with Android 10 or later ([Android setup](docs/embedding/android.md)).
For Cordova, use the [source packages](docs/embedding/cordova.md) until the next release.
The 0.1.0 plugin has an Android stub and a CocoaPods loading error.

| Package                                                        | Used by     | What it is                                                         |
| -------------------------------------------------------------- | ----------- | ------------------------------------------------------------------ |
| [`@mieweb/pulse-embed`](embed/packages/pulse-embed/)           | Every host  | The client your page calls, its types, React hooks and a test fake |
| [`@mieweb/capacitor-pulse`](embed/packages/capacitor-pulse/)   | Capacitor 8 | The native plugin: Swift Package Manager on iOS, Maven on Android  |
| [`cordova-plugin-pulse`](embed/packages/cordova-plugin-pulse/) | Cordova     | The native plugin through CocoaPods on iOS and Maven on Android    |

Keep the client and plugin at the same version. Until npm publication, install from the
[GitHub Release](docs/embedding/README.md#versions). For Capacitor 8 with PulseKit 0.1.0:

```sh
BASE=https://github.com/mieweb/pulse/releases/download/pulsekit-v0.1.0
npm install --save-exact "$BASE/mieweb-pulse-embed-0.1.0.tgz" "$BASE/mieweb-capacitor-pulse-0.1.0.tgz"
npx cap sync ios
```

```ts
import { contextKey, getPulse } from '@mieweb/pulse-embed';

const pulse = getPulse();
await pulse.configure({ hostName: 'TimeHuddle' }); // Pulse uploads (uploadMode 'pulse')
await pulse.setAccount({ serverOrigin: 'https://timehuddle.mieweb.org', userId: 'u_8Kq2fd' });
pulse.setHostServices(hostServices); // yours: asks your server for an upload target and token

const id = 'TH-482'; // check pulse.isAvailable() before showing a Pulse button
const context = { key: contextKey('ticket', id), kind: 'ticket', id, label: 'Fix login' };
const result = await pulse.record(context); // 'completed' once Send queued the upload
await pulse.acknowledge(result.requestId);

const unsent = await pulse.listDrafts({ contextKey: context.key }); // drafts and their upload states
```

That is the shape, not a complete integration: your app also needs the `Info.plist` purpose
strings, an `AppDelegate` that forwards background upload events, and has to read
`pendingResults()` on every page load, because a reload drops the `record()` promise.
[docs/embedding/](docs/embedding/README.md) has the full step-by-step path for Capacitor and
Cordova, Pulse uploads, the drafts API and accounts, with a checklist to verify each. The reference
hosts are in [`embed/hosts/`](embed/hosts/). How the Pulse app and PulseKit share one codebase is
in [docs/architecture.md](docs/architecture.md), and how PulseKit keeps each account's library, its
upload outbox and receipts in [docs/persistence.md](docs/persistence.md).

## Development

Standalone Android builds use a [pinned ExoPlayer backport](docs/testing/android-media3-fork.md)
to prevent buffering when replaying a cut. Run `npx expo prebuild --platform android --no-install`
once if your generated Android project predates this change.

### Commands

| Command                                   | What it does                                                                                                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm start`                               | Start the Metro dev server                                                                                                                            |
| `npm run ios` / `npm run android`         | Build & run the dev client                                                                                                                            |
| `npm test`                                | Run the Jest unit-test suite (the app's and `embed/`'s)                                                                                               |
| `npm run lint`                            | ESLint via `expo lint src embed/src`, including the rules that keep shared code out of either shell                                                   |
| `npx tsc --noEmit`                        | Typecheck (also covers `embed/`; `npx tsc --noEmit -p embed` checks it with the embed's own path map)                                                 |
| `npm run format` / `npm run format:check` | Prettier (write / check only)                                                                                                                         |
| `node scripts/gen-protocol-types.mjs`     | Regenerate `src/features/upload/core/protocol.gen.ts` from the submodule's schemas and `package.json` `pulseProtocol` (`--check` fails if it's stale) |
| `npm run check:embed`                     | Check what ships in PulseKit: dependency classification, no SQLite in native code, and PulseKit's iOS and Android JS bundles (no native build)        |
| `npm run embed:package:ios`               | Package an `expo-brownfield` iOS build in `embed/artifacts` into PulseKit release assets (`--help` for options)                                       |
| `npm run embed:package:android`           | Check the fused Android AAR in `embed/artifacts/android-maven` (ABIs, 16 KB pages, permissions, dependencies) and zip it as a release asset           |

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs the typecheck, lint, `gen-protocol-types.mjs --check`, and unit tests on every PR, the embed check (`npm run check:embed`), the Android core's vectors on a JVM (`jvm-vectors`), plus the integration suite against both the pinned PulseVault and the latest npm release. PulseKit releases run from [`release-embed.yml`](.github/workflows/release-embed.yml) on `pulsekit-v*` tags ([releasing](docs/embedding/releasing.md)).

### Project structure

```
src/
├── app/            # the Pulse app shell: thin expo-router routes over the feature screens
├── shell/          # standalone/: navigation helpers only the Pulse app uses
├── features/       # recorder, editor, export, drafts, transcription, upload (core, pairing), onboarding, …
├── core/           # PulseCore provider, focus and status-bar ports, recovery
├── db/             # Drizzle ORM schema + queries (expo-sqlite)
├── utils/          # storage roots, files, media helpers
├── components/     # shared themed UI
├── test-support/   # Node stand-ins for native modules, and the lint-zone tests
└── dev/            # __DEV__-only seed tooling (dead-code-eliminated in release)
embed/              # PulseKit: the embed shell, native facades, release scripts (see embed/README.md)
├── native/ios/     # the Swift facade and its shared vectors
├── native/android/ # the Kotlin facade, PulseActivity, the upload service, and jvm-tests/ (vectors on a JVM)
└── packages/       # what host apps install: @mieweb/pulse-embed and the Capacitor/Cordova plugins
modules/            # native modules, including expo-call-detector and pulse-editor
plugins/            # Expo config plugins
pulsevault-mieweb/  # self-hosted upload server + protocol spec
fixtures/           # fixture-regen sources (Big Buck Bunny, CC-BY)
docs/               # persistence, architecture, embedding guide and research notes
```

The layers and the rules between them are in [docs/architecture.md](docs/architecture.md).

### Testing

Unit tests are co-located with the code and scoped to pure logic — cue reflow, upload/TUS state machines, deep-link parsing, edit history, autosave gating, the embed flow reducer, the upload outbox and its kill-at-every-request matrix, the host client and its contract — so they run in a plain Node environment with no native rendering. The host contract suite runs against both the test fake and Pulse's own embedded JavaScript, so the fake answers as Pulse does wherever the suite can tell. Jest collects `*.test.ts` under both `src/` and `embed/` (not the test hosts or generated native folders). PulseVault ships its own suite covering the HTTP adapters, capability tokens, and checksum handling.

```bash
npm test
```

A heavier suite is opt-in and skips itself in a plain `npm test`:

```bash
# Cross-repo integration: the app's real pairing + upload code against a real PulseVault
# server built from the submodule (set PV_CORE=<path to core.js> to test another build)
(cd pulsevault-mieweb && npm ci && npm run build)
PULSE_INTEGRATION=1 npx jest pv-integration --forceExit
```

PulseKit's facade rules also run on a Mac without an iOS build, as shared vectors: the envelope ([embed/native/ios/vectors/README.md](embed/native/ios/vectors/README.md)), catalog reads ([src/features/drafts/\_\_vectors\_\_/catalog.json](src/features/drafts/__vectors__/catalog.json)) and account namespaces ([embed/native/ios/namespace-vectors.json](embed/native/ios/namespace-vectors.json)). The Android facade's Kotlin core runs the same vectors on a JVM, with no Android build (JDK 17 or 21):

```bash
gradle --offline -q -p embed/native/android/jvm-tests run --args="$PWD"
```

[embed/native/android/README.md](embed/native/android/README.md) has the details, including the upload service's own rules.

## License

See [LICENSE](LICENSE).

---

<div align="center">

Made with ❤️ at [MIE](https://www.mieweb.com) — built on React Native, Expo, whisper.cpp, and FFmpeg.

</div>
