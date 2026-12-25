# Submit a Pulse update for App Review

Start with an iOS build you've tested in TestFlight. The
[build workflow](../.github/workflows/build-ios-from-expo.yml) uploads the binary once.
[Submit to App Store](../.github/workflows/submit-to-app-store.yml) uses that same binary.

1. Open [Actions → Submit to App Store](https://github.com/mieweb/pulse/actions/workflows/submit-to-app-store.yml)
   and choose **Run workflow** on `main`.
2. Enter the **version** and **build** shown together in TestFlight. Leave **What's New** blank
   for merged PR titles or enter the exact English (US) release notes, up to 4,000 characters.
   Workflow inputs and summaries are visible to people who can read the repository.
3. Choose **submit** to send the update for review. The default **preview** only reads data
   and shows the proposed notes in the run summary. You can go straight to **submit**.
   Each run regenerates automatic notes, so supply the text if you want to freeze the wording.
4. Follow the link in the summary to check Apple's response. After approval, open
   [Pulse in App Store Connect](https://appstoreconnect.apple.com/apps/6748621024/distribution)
   and select **Release This Version** when you're ready to publish.

## What changes

The action creates or resumes the iOS version for `com.mieweb.pulse`, attaches the exact eligible
build and selects **manual release**. [Apple carries forward the listing](https://developer.apple.com/help/app-store-connect/update-your-app/create-a-new-version/).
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

If Apple reports a missing field, a competing draft or an unclear result after a timeout,
inspect App Store Connect before rerunning. Writes can leave a partial draft. The workflow can
resume an editable version and a matching single-item review draft. It stops on a different
attached build or unrelated review items. To replace saved notes in an editable version, enter
the replacement explicitly. A ready review draft must already match the notes, build and manual
release setting. A repeat run for the same build already in review makes no changes. It flags
automatic or unconfirmed release settings so you can check them before Apple approves the build.

## Local checks

Use Node 24.3 or later. Run `node --test scripts/app-store/*.test.mjs` offline without keys.
For a read-only preview, use a full checkout with tags and an authenticated GitHub CLI.
Provide the three Apple credentials through your secret manager, then run this from the repo root
with the intended version and build in place of the examples.

```sh
PULSE_VERSION=2.10.3 PULSE_BUILD=84 PULSE_MODE=preview node scripts/app-store/submit.mjs
```

Only `PULSE_MODE=submit` enables writes. Set `PULSE_WHATS_NEW` to supply custom notes.
