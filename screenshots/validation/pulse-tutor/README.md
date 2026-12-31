# Pulse Tutor on iOS

[Issue #476](https://github.com/mieweb/pulse/issues/476) · [Product decisions and walkthrough](../../../docs/pulse-tutor.md) · [Recording storyboard](../../../docs/pulse-tutor-storyboard.md)

Tested on 2026-12-29 in a dedicated iPhone 17 Simulator running iOS 27.3. Used synthetic projects, silent clips from the repository’s development media and an isolated SQLite database. The same Release native shell ran JavaScript and assets from base `8e698dcb` and this change. Built with Expo prebuild, CocoaPods and Xcode for Simulator, then bundled with `expo export:embed --platform ios --dev false`, compiled with Hermes and signed locally. Installed over the baseline and retained the existing drafts through migration 0038.

## Before and after

| Operation         | Before                              | With tutoring                                                                          |
| ----------------- | ----------------------------------- | -------------------------------------------------------------------------------------- |
| Start a project   | [New project](before-new.jpg)       | [Keep Blank project available](after-new.jpg) or [choose a format](formats.jpg)        |
| Find a long beat  | [Cards](before-editor.jpg)          | [Warnings in Cards](editor.jpg) and [Tracks](tracks.jpg)                               |
| Export 23 seconds | [Direct preview](before-export.jpg) | [Choose a hook first](gate.jpg) and [review the remaining long beat](after-export.jpg) |
| Export 20 seconds | Same direct path                    | [Ship it](quick-export.jpg)                                                            |

The main editor’s paused picture was black at the initial playhead in both builds on this simulator. The hook preview, stand-up preview and exported file showed the footage. The recorder has no live camera image here.

Opened Blank project, tapped [Does this need to move?](capture.jpg), stepped into the [capture lesson](capture-lesson.jpg) and returned without creating a draft.

## Tap a Tutor warning

Checked on 2026-12-30 in an isolated iPhone 17 Simulator running iOS 27.3. Compared the previous Tutor build with the updated iOS bundle in the same Release simulator shell.

| Operation | Previous Tutor                     | Tappable warning                                                                            |
| --------- | ---------------------------------- | ------------------------------------------------------------------------------------------- |
| Cards     | [Number and warning](editor.jpg)   | [Tap the red or amber badge](alert-cards.jpg) to open [The shorter letter](alert-amber.jpg) |
| Tracks    | [Colored title](tracks.jpg)        | [Tap the badge beside the title](alert-tracks.jpg)                                          |
| Export    | [Link below the example](gate.jpg) | [Tap anywhere in the hook example](alert-hookgate.jpg)                                      |

- Selected **Proof** at 12 seconds, tapped **Backstory**’s warning, closed the lesson, then switched to Tracks and opened **Proof**’s warning. Both returned to [the same selection and time](alert-selection-return-tracks.jpg). The unflagged four-second beat had no lesson button. Reducing a seven-second opening to 6.5 seconds, tapping the advice and closing the lesson kept the new length. The export example opened **What’s a hook?** and returned to the same prompt.
- Used a simulator-only recording fixture to drive the actual recorder screen through a running timer and delayed save. Tapped [Trim later](alert-long-warning.jpg), [cancelled the queued lesson](alert-queued.jpg), queued it again and stopped the take. The simulated timer kept advancing with Stop in place. The lesson opened after the simulated save. A second run opened the [post-save warning](alert-saved-warning.jpg) directly. This checks the controls and timing. Real camera and microphone continuity still require a phone.
- Used native button labels at default Large and Accessibility Extra Large for Cards, Tracks, the export example, the recorder reminder and Close lesson. VoiceOver speech, focus restoration and physical thumb reach remain open.

## Choose a hook

| [Pick a moment](choose.jpg)                       | [Preview a beat](picker.jpg)                   | [Choose an excerpt](excerpt.jpg)                         |
| ------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------- |
| ![Three beat choices with thumbnails](choose.jpg) | ![Preview of the four-second hook](picker.jpg) | ![Five seconds from the middle of one take](excerpt.jpg) |

- Opened a 23-second draft with a 12-second backstory, seven seconds of proof and a four-second result. Opened the hook lesson, returned, previewed the result and [moved it to the front](promoted.jpg). Checked Undo, Redo, a later reopening and cancellation. The editor reported the designation to accessibility and the exported cut was still 23 seconds.
- Chose seconds 5–10 from a single 24-second clip. SQLite stored 5–10, 0–5 and 10–24 in that order. FFprobe measured a 24.000-second video. Compared 90 × 160 grayscale frames from the actual MP4 at seconds 1, 3, 6, 8, 12 and 22 with source seconds 6, 8, 1, 3, 12 and 22. Mean absolute pixel differences were all below 0.24 on a 0–255 scale. For the first four samples, comparing against the old order instead gave differences above 45.
- Opened [Record a new hook](record-hook.jpg) with the cursor before the first beat. Tapped the prompt for the [hook lesson](hook-teaching.jpg) and returned to the same recorder. Imported a five-second clip through the iOS Photos picker, closed the recorder, [confirmed the new opening](new-hook.jpg) and [exported 28 seconds](new-hook-export.jpg). This tests insertion and confirmation with supplied media. A camera take is still outstanding.
- Removed the designation with Undo. Triggered [the same prompt from More → Export in the recorder](recorder-gate.jpg) and explicitly designated the existing five-second opening. Export still showed four clips and 28 seconds.

## Learn and graduate

Opened the [offline library](library.jpg) and stepped through the [introduction](intro.jpg). Cancelled the first confirmation, entered both confirmations and tried a [wrong answer](question.jpg). The [matching lesson](miss.jpg) returned to the same question. Passed all four and confirmed the [30-day pause](paused.jpg) in SQLite. After reinstalling and relaunching, the voluntary Hook tool remained available and an unmarked [23-second draft went directly to Export](paused-export.jpg). Shortened the test database’s expiry to 32 seconds with the app terminated. Relaunched, opened Export and watched the hook prompt return without another tap when the clock reached the saved expiry.

## Reuse hooks

Selected 4, 6 and 5 seconds from three separate projects, [checked the 15-second total](stand-selected.jpg), moved the middle hook up and back, and [previewed a selection](stand-preview.jpg). Imported five seconds of fixture video for the blocker through Photos. The [rendered stand-up](stand-rendered.jpg) contained four beats and lasted 20 seconds. [Original](stand-detail.jpg) opened the matching title for each of the three copied beats. The stored source pairs were `upload/upload0`, `search/search0` and `offline/offline0`. These clips exercise the workflow. The scripted demonstrations still need recording.

## Coverage and remaining checks

- Used native accessibility identifiers, labels, values and roles with WebDriverAgent. Verified hook, long-beat and review labels, checkbox state and lesson controls. Checked the [export prompt](gate-large.jpg) and [selection list](choose-large.jpg) at Accessibility Extra Large as well as default Large. The prompt scrolls with the three action buttons fixed below it. See the [one-handed audit](../../../docs/one-handed-navigation.md#pulse-tutor).
- Passed `npx tsc --noEmit`, `npm run lint`, `node scripts/gen-protocol-types.mjs --check`, both embed TypeScript projects and `npm run check:embed -- --platform ios`. The default `npm test -- --runInBand` run passed 4,380 tests across 296 suites. Built the pinned PulseVault submodule locally and ran the two skipped suites separately with `PULSE_INTEGRATION=1 npx jest --runInBand pv-integration history-size`. All 12 passed.
- Focused tests cover [timing boundaries](../../../src/core/tutor.test.ts), [lesson timing and graduation](../../../src/features/tutor/graduation.test.ts), [Undo and durable hook edits](../../../src/features/editor/persistent-editor-history.test.ts), [migration](../../../src/db/migrations.test.ts), [offline and shared documents](../../../src/features/collab/working-documents.test.ts) and [stand-up selection, mute, narration, links and independent copies](../../../src/db/summaries.test.ts).
- No physical devices or Android testing. Live camera and microphone capture, real thumb reach with each hand, VoiceOver speech and focus, small screens, RTL, actual creator footage, and a live end-to-end publish remain unverified. No media was published.
