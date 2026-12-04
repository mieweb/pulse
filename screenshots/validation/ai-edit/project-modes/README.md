# AI edit on iPhone

The [previous developer build](https://github.com/mieweb/pulse/blob/6b56083a1f30373613e00d749497e830ee9adb72/screenshots/validation/ai-edit/project-modes/cue-10-100.png) saved each result as a new project. The current [edit screen](../../../../src/features/ai-edit/ai-edit-screen.tsx) offers **Apply to this project** as the primary action and **Create edited copy** as a secondary action. See the [AI edit guide](../../../../docs/ai-editing.md) for the selection and Undo rules.

## Simulator checks

Native accessibility controls exercised a synthetic 16-second project on an iPhone 17 Pro simulator running iOS 26.0. The simulator ran the 2.10.0 JavaScript bundle and configuration in a previously built 2.9.2 (1) Release native shell. The [recorded results](apply-report.json) include the source ranges and the state after Undo and Redo.

| Flow                                      | What to look for                                                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Project edit](apply.png)                 | Narration only keeps the 1.50 seconds from 3.00 to 4.50. Apply returns to Timeline. Undo immediately restores the 16-second project and Redo reapplies the cut.                                  |
| [Spoken cue](cue-settings.png)            | The word and both timing fields are editable. The defaults create two 110 ms clips. The same [settings at Accessibility Extra Large](cue-settings-large.png) retain the mode and action buttons. |
| [Undo retention limit](history-limit.png) | An oversized edit leaves the source intact. **Create edited copy** remains available from the error screen and opens the result as a separate project.                                           |

The simulator checks covered Large and Accessibility Extra Large text. Physical thumb reach in each hand, spoken VoiceOver feedback and playback on a physical iPhone remain unverified for this revision.
