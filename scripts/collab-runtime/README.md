# Check the Pulse replica in Hermes and JavaScriptCore

On a Mac, use Node 24.3 or later in the Node 24 series, Xcode command-line tools and the
Hermes CocoaPod for the React Native version in this checkout. Run from the repository root.

```sh
npm ci
npm test -- --runInBand src/features/collab
node scripts/collab-runtime/run.mjs
```

The runner checks the Hermes release against React Native's `sdks/.hermesv1version`. It looks in
`ios/Pods/hermes-engine/destroot` and the local CocoaPods cache. Set `HERMES_ROOT` to another
matching `destroot` if needed. It must include the headers, compiler and macOS
`hermesvm.framework`. The runner builds a temporary JSI host because the npm compiler alone
cannot execute JavaScript. It also uses the system JavaScriptCore shell.

The [suite](suite.mjs) runs the same synchronous replica and concurrent Undo cases in both
engines. A separate handoff sends a project with a trim from Hermes to JavaScriptCore, adds a
Unicode caption, then reopens the YAML and update bytes in Hermes. Node checks the SHA-256 of
each transferred update. A failed assertion, missing runtime or empty suite fails the command.

Bare shells get fresh random bytes from the test host. In the native app, [Metro](../../metro.config.js)
resolves the random number provider used by Yjs to Expo Crypto. To check iOS resolution separately,
run the following command with the repository's pinned submodules available.

```sh
out=$(mktemp -d)
npx expo export:embed --platform ios --entry-file src/features/collab/replica.ts \
  --dev false --minify false --bundle-output "$out/model.js" \
  --sourcemap-output "$out/model.map" --assets-dest "$out/assets"
```

Check that the source map includes Expo Crypto, Yjs and the portable lib0 SHA-256 implementation.
These are host engine and bundler checks. Native app integration, platform permission handling,
physical device behavior, WebView integration and crash durability need separate verification.

## Reproduce the yorm 0.1.0 persistence gap

The [diagnostic](yorm-persistence.mjs) uses the published WebSocket handlers, Yjs sync frames,
two in-memory socket callbacks and a store that can fail an append or snapshot. Run from the
repository root with Node 24. The temporary install keeps the relay packages out of the app.

```sh
(
  set -e
  out=$(mktemp -d)
  trap 'rm -rf "$out"' EXIT
  cp scripts/collab-runtime/yorm-persistence.mjs "$out/"
  npm install --prefix "$out" --no-save --package-lock=false --ignore-scripts --no-audit --no-fund \
    @yorm/core@0.1.0 @yorm/yjs@0.1.0 @yorm/server@0.1.0 \
    yjs@13.6.33 y-protocols@1.0.6 lib0@0.2.121 isomorphic.js@0.2.5
  node "$out/yorm-persistence.mjs"
)
```

A successful run **reproduces the failure**. In all three cases the peer sees “Arrival” before
the append starts, the sender gets no receipt and `whenPersisted()` resolves. A fresh runtime
over the same store reads “Arrival” in the control and `null` after either failure. The failed
snapshot leaves one appended update that restart never reads. These are injected store failures
and a runtime restart. No live server, actual disk failure or network interruption is involved.
