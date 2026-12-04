# AI timeline edits on iPhone

Open a project in the editor, tap **AI edit**, choose a mode, then tap **Apply to this project**. Pulse returns to the start of the edited timeline. One **Undo** restores the picture and audio for the entire edit. **Redo** reapplies the saved cut. To compare versions in the library, choose **Create edited copy**. [Editor controls](../src/features/ai-edit/ai-edit-screen.tsx) · [Apply or copy](../src/features/ai-edit/run-project-cut.ts) · [Timeline history](persistence.md#ai-timeline-edits)

## What each mode keeps

| Mode | Selection rule |
| --- | --- |
| **Narration only** | Keep the picture under each audible, separately recorded voiceover take, accounting for placement, trim and speed. Keep pauses inside a take. Use the narration as the soundtrack for the kept picture. [Take placement](../src/core/media/voiceover-placement.ts) · [Planner](../src/features/ai-edit/project-plan.ts) · [Audio mix](../src/db/project-cut.ts) |
| **Spoken cue** | Find exact occurrences of one word in the saved captions for audible clips and voiceovers. Ignore case and surrounding punctuation. Keep **10 ms before** and **100 ms after** each word’s midpoint by default. Both fields and the cue word (**beep**) are editable. [Cue matching and defaults](../src/features/ai-edit/project-plan.ts) · [Timing examples](../src/features/ai-edit/project-plan.test.ts) |

The cut planner runs offline and reads project timing data. Neither mode sends a prompt to a model, analyzes video frames, or calls a video API. The caption engine’s role in **Spoken cue** is to supply timed words ahead of editing. [Edit runner](../src/features/ai-edit/run-project-cut.ts) · [Caption engines](captions-engines.md)

Kept windows can cross beat boundaries. Pulse joins overlapping windows and clips them to the ends of the timeline. The timing evidence determines the length. Native playback and export snap trims to video frames. [Planning and boundaries](../src/features/ai-edit/project-plan.ts) · [Windows mapped to source clips](../src/db/project-cut.ts) · [Native trim calculation](https://github.com/morepriyam/pulse-editor/blob/9629f16488d1f144f944ce8c8164eaeade44f3ce/ios/Merge/Join.swift#L96-L129)

Spoken cue uses file-matched caption corrections and saved word timings. If Pulse requests missing captions, generate them for the audible clips or voiceovers before applying. Review the result against the picture when a spoken word marks a physical action. To try different padding against the original timeline, undo the first edit before applying the next one. [Transcript selection](../src/features/ai-edit/run-project-cut.ts) · [Corrected words](../src/features/transcription/compose.ts) · [Caption engines](captions-engines.md)

## Applying, undoing, and comparing

Applying keeps the project ID and uses its source media. Undo restores the original clips, captions and voiceover placement, including the mix that played before the cut. The undo record travels with the project when you export a full `.pulse` file. If Pulse cannot save a reversible edit within its history limits, you can choose **Create edited copy**. [History and retention](persistence.md#undo-retention) · [Apply, Undo and Redo tests](../src/features/ai-edit/apply-project-cut.test.ts) · [Project transfer](../src/db/project.ts)

Creating a copy writes a new draft with independent video and audio files. In either mode Pulse checks that the source still matches the project it analyzed before it commits the result. [Saving the result](../src/db/project-cut.ts) · [Cancellation and stale-source checks](../src/db/project-cut.test.ts)

## Developer access and verification

AI edit is enabled in iOS development sessions. For a local Release build, use `PULSE_DEVELOPER_BUILD=1`. Setting `PULSE_AI_EDIT=0` disables the feature. The editor entry and the job check the gate. [Build configuration](../app.config.ts) · [Runtime gate](../src/features/ai-edit/enabled.ts) · [Flag tests](../src/features/ai-edit/feature-flag.test.ts)

[Simulator evidence](../screenshots/validation/ai-edit/project-modes/README.md) · [Test-build notes](testing/ai-edit-test-notes.json) · [Project README](../README.md#editing--export)
