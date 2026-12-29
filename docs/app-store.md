# Submit a Pulse update for App Review

Start with an iOS build you've tested in TestFlight. The
[build workflow](../.github/workflows/build-ios-from-expo.yml) uploads the binary once.
[Submit to App Store](../.github/workflows/submit-to-app-store.yml) uses that same binary.

1. Open [Actions → Submit to App Store](https://github.com/mieweb/pulse/actions/workflows/submit-to-app-store.yml)
   and choose **Run workflow** on `main`.
2. Enter the **version** and **build** shown together in TestFlight. For a release branch or
   local upload, supply the English (US) **What's New** text, up to 4,000 characters. For a
   `main` upload, you can leave it blank to generate notes from merged PR titles.
3. Choose **submit** and **automatic** to send the update for review and let Apple publish it
   upon approval in one run. To control the publication date yourself, keep **manual** (the
   default) and select **Release This Version** in
   [App Store Connect](https://appstoreconnect.apple.com/apps/6748621024/distribution) after approval.
4. Select **Run workflow**. The summary shows the release setting and links to Apple's result.

The default **preview** mode checks the build and shows the proposed notes and release setting
without writing to Apple. You can skip preview. Each run regenerates automatic notes, so supply
the text to freeze the wording. Workflow inputs and summaries are visible to repository readers.

## What changes

The action creates or resumes the iOS version for `com.mieweb.pulse`, attaches the exact eligible
build and applies your release setting. [Apple carries forward the listing](https://developer.apple.com/help/app-store-connect/update-your-app/create-a-new-version/).
The action writes only the English (US) What's New text on that listing. It leaves screenshots,
review instructions, privacy answers, pricing and TestFlight groups alone. Update those in
App Store Connect when a release requires changes. The action supports Pulse's single English (US)
localization and existing export compliance declaration.

Automatic notes use the successful `main` iOS upload with the selected build number. They cover
merged PRs since the live iOS build, including changes from versions that only reached TestFlight.
If the live upload cannot be matched to a run, the starting point is its `app-vX.Y.Z` tag.
That tag may predate the live build. Review the preview for duplicates and technical titles.
Use custom notes for a local upload, missing history, or edits to the generated text.

## Access and recovery

The workflow uses the existing `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID` and
`APPLE_API_KEY_P8_BASE64` repository secrets. The team key needs access to Pulse with the
[App Manager or Admin role](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-an-app/).
A successful TestFlight upload alone doesn't establish submission permissions.
GitHub's token only reads repository content, workflow runs and PRs. No signing profiles are needed.

The workflow uses the highest distributed iOS version as the baseline. It ignores replaced
versions and older distributed, rejected, invalid or removed releases. It stops if the baseline
is missing or ambiguous, another draft or review is active, or a version has an unknown state.
Check the reported versions and states in App Store Connect before retrying.

After an interruption, inspect the draft before rerunning. An editable version can pick up the
selected release setting. Supply explicit notes to replace saved text. A ready review draft must
already match the build, notes and release setting and contain only this version. A repeat run
for the same build in review makes no changes. If the release setting differs or cannot be
confirmed, check it in App Store Connect before approval.

## Local checks

Use Node 24.3 or later. Run `node --test scripts/app-store/*.test.mjs` offline without keys.
For a read-only preview, use a full checkout with tags and an authenticated GitHub CLI.
Provide the three Apple credentials through your secret manager, then run this from the repo root
with the intended version and build in place of the examples.

```sh
PULSE_VERSION=2.10.3 PULSE_BUILD=84 PULSE_MODE=preview PULSE_RELEASE=automatic node scripts/app-store/submit.mjs
```

Only `PULSE_MODE=submit` enables writes. `PULSE_RELEASE` accepts `manual` (default) or
`automatic`. Set `PULSE_WHATS_NEW` to supply custom notes.
