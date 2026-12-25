# Notes for a local test build

For phone handoffs with local or uncommitted changes, set `PULSE_TEST_NOTES_FILE`
to a JSON file containing this app's version, a `YYYY-MM-DD` date and a nonempty
`notes` array. Use concrete app paths, actions, expected results and relevant
limitations so the user can test from **About → Release notes**.

For example, prepare the Summary build with:

```sh
PULSE_TEST_NOTES_FILE=docs/testing/summary-test-notes.json npx expo config --type public --json
PULSE_TEST_NOTES_FILE=docs/testing/summary-test-notes.json npx expo export:embed --platform ios --dev false --entry-file node_modules/expo-router/entry.js --bundle-output /path/to/Pulse.app/main.jsbundle --assets-dest /path/to/Pulse.app
```

Use the same setting when generating the app bundle and the Expo config copied
into a reused native shell. Inspect that final app's `EXConstants.bundle/app.config`
and check the notes in the simulator before signing and installing it.

The explicit file replaces only the current build's notes; earlier release
history is retained. Missing, malformed or wrong-version input fails configuration
instead of silently shipping stale notes. Without the setting, notes continue to
come from Git. CI ignores the local override and uses the normal release notes.

For the one-handed navigation handoff, use `docs/testing/thumb-navigation-test-notes.json` with
the same `PULSE_TEST_NOTES_FILE` setting for the simulator and signed phone build. It covers
the combined toolbar, existing-project entry, Summary and persistent Undo/Redo on the current main.

## Side-by-side iPhone build for nearby editing

**Pulse Nearby** uses `com.mieweb.pulse.nearby.ios` and a separate iOS sandbox and Keychain
access group. It starts with an empty library. The regular Pulse keeps its recording app group,
camera and broadcast extensions, universal links and `pulsecam` scheme. Pulse Nearby registers
`pulsenearby` and its own bundle ID. Open a private `pulsenearby://` invitation in the test app, or paste the
link into [**Browse library**](../persistence.md#browse-the-library) **→ Shared Pulses → Join**.
Update both participants before testing live edits.

Use a fresh checkout with the native submodules available and no generated `ios/` directory.
Expo uses the generated project for subsequent builds, so changing environment variables alone
will not switch an existing native target. From the repository root, use Node 24 and run the
following in the same shell.

```sh
npm ci
export PULSE_NEARBY_IOS=1
export PULSE_TEST_NOTES_FILE=docs/testing/nearby-ios-test-notes.json
npx expo prebuild --platform ios
npx expo run:ios --scheme PulseNearbyTest --configuration Release
```

The app scheme is **PulseNearbyTest**. The similarly named **PulseNearby** scheme builds just
the native networking module. For a phone handoff, use a development profile that covers the
new bundle ID and test device. Verify the display name, app ID, URL schemes, absence of embedded
extensions and shared groups, and the exact release notes in the signed bundle. Refresh the notes
for each handoff. With both variables unset, a fresh prebuild uses the regular app identity.

Start with **+ → Blank project** and a short recording. Share it once. Close both apps, reopen
them and confirm the same Home drafts reconnect. Change a title on one device while the other
shows the timeline. Check that camera → Edit returns to that same project. See
[Edit a Pulse together](../persistence.md#edit-a-pulse-together) for pairing and offline editing.

During the original identity check on an iPhone 17 Pro simulator with iOS 27.3 at default text size, both apps launched with
[separate Home Screen labels](../images/nearby/side-by-side.png). Installing Pulse Nearby left
the regular app's data container unchanged. The [regular About screen](../images/nearby/baseline-about.png)
and [updated test build's About screen](../images/nearby/nearby-notes.png) both use the Pulse header and
icon. On an iPhone 17 simulator, all five updated test notes matched the bundle and the accessibility tree. Physical verification covered
installation and launch only. Spoken VoiceOver, physical reach
and collaboration over a real local network remain unverified for this build.
