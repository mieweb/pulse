# Project edit controls on iPhone

## Spoken cue in build 3483

**Spoken cue** opens with the word **beep**, **10 ms before** and **100 ms after** each saved word’s midpoint. The [build 3483 screenshot](cue-10-100.png) shows the fields on an iPhone 17 Pro simulator. The [project planner](../../../../src/features/ai-edit/project-plan.ts) defines the defaults used by both the [edit form](../../../../src/features/ai-edit/ai-edit-screen.tsx) and the [cut calculation](../../../../src/features/ai-edit/project-plan.test.ts).

On the synthetic timeline, the new defaults produced two 110 ms clips. Setting the fields to 50 and 250 ms produced two 300 ms clips. A previously saved cut retained its two one-second clips. [Recorded source ranges and durations](simulator-report-3483.json)

## Earlier project mode checks

A developer Release build ran on an iPhone 17 Pro simulator with iOS 26.0. Native accessibility selectors opened a synthetic project from Drafts, tapped **AI edit**, and exercised the [edit form](../../../../src/features/ai-edit/ai-edit-screen.tsx). The [project edit guide](../../../../docs/ai-editing.md) describes the controls and their inputs.

| View                                                                      | Evidence                                                                                        |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Previous developer flow opened the speech prompt directly                 | [Before](../editable-prompt/default.png)                                                        |
| New entry opens with **Narration only** selected                          | [Narration](narration.png)                                                                      |
| **Spoken cue** offers a cue word and before/after padding in milliseconds | [Cue settings](cue.png)                                                                         |
| Accessibility Extra Large text with the same bottom controls              | [Cue mode](cue-large.png) · [Cue fields after tapping Spoken cue again](cue-large-settings.png) |

The [simulator report](simulator-report.json) records the error messages for a project with no narration or captions and the results of creating editable copies. The secondary **Speech highlights…** button opened the saved prompt, and **Back to project edits** restored the previously selected cue mode. The software keyboard had a reachable **Done** action.

On the 16-second test timeline, a synthetic voiceover played from 3.0 to 4.5 seconds. Saved caption word centers were at 2.2 and 9.2 seconds. The checks opened each generated draft in the editor and queried its persisted beat count, source trim ranges, total edited picture duration, source mute setting and voiceover count. The 1.50-second narration copy kept one voiceover. Default cue padding made two 1-second clips. Changing the before padding from 400 to 100 ms shortened them to 0.70 seconds each. Entering the word “other” displayed a no-match message. See the [planner](../../../../src/features/ai-edit/project-plan.ts) for cut boundaries and the [draft writer](../../../../src/db/project-cut.ts) for the saved result.

These checks covered iOS Dynamic Type at the default Large and Accessibility Extra Large settings. VoiceOver speech, actual left- and right-handed thumb reach, and playback or export on a physical iPhone remain unverified by this simulator session.
