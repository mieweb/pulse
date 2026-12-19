# AI timeline edits on iPhone

On iPhone, open a project in the editor and tap the **AI edit** sparkles in the bottom toolbar, beside Export. Choose **Narration only** for a narrated demo or **Spoken cue** for moments you marked by saying a word. Both edits run offline using timings saved in the project. The editing step reads those timings directly, without a text prompt, frame analysis or a video API. [Editor toolbar](../src/features/editor/editor-screen.tsx) · [Edit runner](../src/features/ai-edit/run-project-cut.ts)

## Choose what to keep

**Narration only.** Record narration in the editor with **+ → Narrate** and leave the takes you want unmuted. Pulse keeps the picture under each audible take and mutes each retained video clip so you hear the narration. Pauses *inside* a take stay in the edit. For a demo with silent typing between explanations, record a separate take for each explanation so the typing between takes drops out. [Recording narration](voiceover.md) · [Take placement and selection](../src/features/ai-edit/project-plan.ts) · [Audio mix](../src/db/project-cut.ts)

**Spoken cue.** Say a marker such as “beep” when you want to keep an action. Open **Captions** in the editor and let the audible beats and voiceovers finish transcribing, then select **AI edit → Spoken cue**. Pulse matches the whole word, ignoring case and surrounding punctuation, and uses file-matched caption corrections. Adjust **Cue word**, **Before cue (ms)** and **After cue (ms)**. With the defaults, “beep” centered at 2.200 seconds keeps 2.190 through 2.300 seconds. A chess-piece placement can happen slightly before or after the word, so review the picture when choosing your padding. [Editor caption controls](../src/features/editor/editor-screen.tsx) · [Caption engines](captions-engines.md) · [Corrected words](../src/features/transcription/compose.ts) · [Matching and defaults](../src/features/ai-edit/project-plan.ts) · [Recorded example](../screenshots/validation/ai-edit/project-modes/apply-report.json)

Tap **AI edit guide** on the form. Use **Next** and **Previous** to move between its three illustrated topics. When the text extends below the screen, **Read more** and **Scroll up** move within that topic. **Back to AI edit** returns to the same settings. [In-app guide](../src/features/ai-edit/ai-edit-guide.tsx) · [Form controls](../src/features/ai-edit/ai-edit-screen.tsx)

<a href="../screenshots/validation/ai-edit/project-modes/form-with-guide.png"><img src="../screenshots/validation/ai-edit/project-modes/form-with-guide.png" width="276" alt="Spoken cue settings show beep, 10 ms before and 100 ms after, with AI edit guide in the bottom toolbar" /></a>
<a href="../screenshots/validation/ai-edit/project-modes/guide.png"><img src="../screenshots/validation/ai-edit/project-modes/guide.png" width="276" alt="Narration only page of the AI edit guide, with the Apply illustration, Next and Back to AI edit" /></a>

## Apply and review the cut

1. Tap **Apply to this project**. Pulse opens the edited timeline at the start, reusing the source media. In the example below, the original starts with a mountain drawing. A voiceover take plays from 3.00 to 4.50 seconds while the sun is visible, so the edit opens on the sun and lasts 1.50 seconds. [Editor navigation](../src/app/ai-edit.tsx) · [Before and after check](../screenshots/validation/ai-edit/project-modes/guide-report.json)
2. Tap **Undo** (the curved-left arrow) once to restore all the original picture, captions and audio placement. **Redo** reapplies the same cut. To try a longer cue window against the original timeline, undo first, reopen **AI edit**, and increase the padding. The undo record survives closing the editor and travels with a full `.pulse` export. [Timeline history](persistence.md#ai-timeline-edits) · [Undo and Redo tests](../src/features/ai-edit/apply-project-cut.test.ts) · [Project transfer](../src/db/project.ts)

<a href="../screenshots/validation/ai-edit/project-modes/editor-before.png"><img src="../screenshots/validation/ai-edit/project-modes/editor-before.png" width="276" alt="Before the cut, the 16-second mountain drawing starts without the sun and Undo is dimmed" /></a>
<a href="../screenshots/validation/ai-edit/project-modes/editor-after.png"><img src="../screenshots/validation/ai-edit/project-modes/editor-after.png" width="276" alt="After the cut, the sun is visible, the timeline reads 1.5 seconds and Undo is available" /></a>

To keep two versions in the library, choose **Create edited copy** from the original project. It creates a separate draft with independent media. Pulse checks that the source still matches the project it analyzed before saving either result. If an in-place edit would exceed the Undo limits, the project stays intact and **Create edited copy** is available on the same form. [Copy behavior](../src/db/project-cut.ts) · [Undo limits](persistence.md#undo-retention) · [Retention example](../screenshots/validation/ai-edit/project-modes/history-limit.png)

## If the result differs from what you expect

- **No narration or cue matches.** Check that the narration take is audible. For a cue edit, check the word in the saved captions for the audible clips and takes. If an audible beat’s saved captions are missing or unreadable and it has no usable correction for the current file, open **Captions** to regenerate them, then try the cut again. A completed transcript with zero words counts as silence. [Reading saved captions](../src/db/clip-transcripts.ts) · [Spoken cue regression tests](../src/features/ai-edit/run-project-cut.test.ts) · [Planner messages](../src/features/ai-edit/project-plan.ts) · [Transcript selection](../src/features/ai-edit/run-project-cut.ts)
- **Fewer cuts or a different duration.** A cue can keep the end of one beat and the start of the next. Overlapping windows join, and the timeline ends limit how much can be kept around an edge cue. Picture trims and playback speed affect the cue’s timeline position. Native playback and export align trims to video frames. [Timing examples](../src/features/ai-edit/project-plan.test.ts) · [Mapping ranges to clips](../src/db/project-cut.ts) · [Native trim calculation](https://github.com/morepriyam/pulse-editor/blob/9629f16488d1f144f944ce8c8164eaeade44f3ce/ios/Merge/Join.swift#L96-L129)

## Build configuration

AI edit is enabled by default in the standalone iOS app, including Release builds. Set `PULSE_AI_EDIT=0` when building to disable it. [Release toolbar](../screenshots/validation/ai-edit/project-modes/release-toolbar.png) · [Build configuration](../app.config.ts) · [Runtime gate](../src/features/ai-edit/enabled.ts) · [Flag tests](../src/features/ai-edit/feature-flag.test.ts)

[Simulator screenshots and checks](../screenshots/validation/ai-edit/project-modes/README.md) · [Local test-build notes](testing/ai-edit-test-notes.json) · [Project README](../README.md#editing--export)
