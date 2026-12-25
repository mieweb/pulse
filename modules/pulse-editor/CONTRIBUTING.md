# Working on Pulse Editor

Make editor and app changes together in [Pulse](../../README.md). Follow the
[repository instructions](../../AGENTS.md) and the [code of conduct](CODE_OF_CONDUCT.md).
The app uses npm from the repository root. Only the engine development tools and
[example app](example/) use the Yarn workspace in this folder.

## Editor checks

Use Node 24. From the Pulse root, enter the editor workspace before running Yarn.
The workspace pins Yarn through `.yarnrc.yml` and includes its own lockfile.

```sh
cd modules/pulse-editor
yarn install --immutable
yarn lint
yarn typecheck
yarn prepare
```

The library build runs [Nitrogen](https://nitro.margelo.com/docs/nitrogen). When
changing `src/*.nitro.ts`, run `yarn nitrogen` to regenerate the native bridge,
review `git diff -- nitrogen/generated`, and commit the bindings with the spec.
A normal Pulse checkout already includes them.

Run the Android voiceover and preview timing tests with Gradle 8.14 and JDK 21
from this directory.

```sh
gradle -p android/jvm-tests run
```

Run the Swift voiceover checks on macOS with Xcode.

```sh
bash scripts/check-voiceover-samples.sh
bash scripts/check-voiceover-file-ownership.sh
```

## Testing in an app

Rebuild Pulse after a native change. Check the affected feature in both the
[standalone app](../../README.md#getting-started) and [PulseKit](../../docs/embedding/dev-loop.md)
when both use it. The [voiceover guide](../../docs/voiceover.md#reproducing-checks)
covers the native mix harness.

For isolated development, `yarn example start` runs Metro for the example app.
Use `yarn example android` or `yarn example ios` in a second terminal from this
directory. Its native projects live under `example/android` and `example/ios`.
