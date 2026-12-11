# AI edit on iPhone

Open the [illustrated AI editing guide](../../../../docs/ai-editing.md) for the steps to follow on a project. The [form](../../../../src/features/ai-edit/ai-edit-screen.tsx) offers **Apply to this project** and **Create edited copy**. The [earlier copy-only form](https://github.com/mieweb/pulse/blob/6b56083a1f30373613e00d749497e830ee9adb72/screenshots/validation/ai-edit/project-modes/cue-10-100.png) shows the behavior before Apply was added.

## Illustrated walkthrough

| Screenshot                                                                   | What it shows                                                                                        |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [AI edit form](form-with-guide.png)                                          | Entry to the offline **AI edit guide** beside the editing controls.                                  |
| [Guide in Pulse](guide.png)                                                  | An illustrated page of the [in-app walkthrough](../../../../src/features/ai-edit/ai-edit-guide.tsx). |
| [Original timeline](editor-before.png) · [Edited timeline](editor-after.png) | A 16-second example shortened to the 1.50 seconds where its narration plays.                         |

At [Accessibility Extra Large](guide-large.png), **Read more** revealed the final review tip and **Scroll up** moved back using only the footer buttons. **Back to AI edit** preserved the custom cue and timing fields. The [guide verification report](guide-report.json) records the simulator, test settings and interactions for these captures. The [main guide](../../../../docs/ai-editing.md#apply-and-review-the-cut) displays the before and after screenshots together.

## Edit and Undo checks

Native accessibility controls exercised a synthetic 16-second project on an iPhone 17 Pro simulator running iOS 26.0. The simulator ran the 2.10.0 JavaScript bundle and configuration in a previously built 2.9.2 (1) Release native shell. The [recorded results](apply-report.json) include the source ranges and the state after Undo and Redo.

| Flow                                      | What to look for                                                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Project edit](apply.png)                 | Narration only keeps the 1.50 seconds from 3.00 to 4.50. Apply returns to Timeline. Undo immediately restores the 16-second project and Redo reapplies the cut.                                  |
| [Spoken cue](cue-settings.png)            | The word and both timing fields are editable. The defaults create two 110 ms clips. The same [settings at Accessibility Extra Large](cue-settings-large.png) retain the mode and action buttons. |
| [Undo retention limit](history-limit.png) | An oversized edit leaves the source intact. **Create edited copy** remains available from the error screen and opens the result as a separate project.                                           |

The edit checks covered Large and Accessibility Extra Large text. Physical thumb reach in each hand, spoken VoiceOver feedback and playback on a physical iPhone remain unverified for this revision. [Coverage and remaining checks](apply-report.json)
