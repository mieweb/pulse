# Android ExoPlayer backport

The [1.11.1 backport](https://github.com/horner/media/commit/51fd68f88078e0a705dda377cd0f850b2a1515fd) keeps the period ID with the stream offset as pending codec output drains across a cut. This addresses one way a preview can enter persistent buffering. A missing source picture, a missed gesture or a late first frame needs separate evidence.

**Standalone Android builds use the backport by default.** The [Expo plugin](../../plugins/with-media3-backport.js) applies the [repository rule](../../scripts/android/media3-fork.gradle) to the generated app. Gradle checks the bundled AAR’s SHA-256 and resolves only `androidx.media3:media3-exoplayer` from the [local Maven repository](../../third-party/media3/maven/androidx/media3/media3-exoplayer/1.11.1). Other Media3 libraries still come from Google. All ExoPlayer consumers in the APK share this version, including any export paths that use it. The composition model and export implementation are unchanged. PulseKit and other editor hosts keep their own dependency selection.

## Build, verify and roll back

Use the normal Pulse toolchain. No separate Media3 checkout, credentials or custom CI step is needed. If you already have a generated Android project, rerun prebuild once to install the plugin. Run the following from the repository root with the Android SDK and JDK 17 configured.

```sh
npx expo prebuild --platform android --no-install
cd android
export NODE_ENV=production
./gradlew -I ../scripts/android/check-media3.gradle :app:checkMedia3
./gradlew :app:assembleRelease
```

Both variants report version 1.11.1. The check hashes the actual AARs on the debug and release runtime classpaths. A minified build’s `app/build/outputs/mapping/release/mapping.txt` also contains `getOutputMediaPeriodId` when the patched method survives optimization.

To compare with Google’s build, run these commands from the same Android directory. Omit the property on the next build to restore the backport.

```sh
./gradlew -I ../scripts/android/check-media3.gradle :app:checkMedia3 -PpulseUseStockMedia3=true
./gradlew :app:assembleRelease -PpulseUseStockMedia3=true
```

When adopting an upstream release with the fix, rerun the cut and narration checks below. Remove the plugin and its `app.json` entry, both Gradle scripts and `third-party/media3` together, then regenerate Android from a fresh checkout. The exclusive repository prevents a newer ExoPlayer version from silently replacing the reviewed binary.

## Evidence

[AndroidX PR #3678](https://github.com/androidx/media/pull/3678) proposes the correction on Media3 main. The [standalone reproducer and traces](https://github.com/horner/media/tree/4c66bc5aeb1ed85a0e2211f150d8d5a328080287) use generated media. On the Galaxy S26 Ultra and the Android 16 ARM64 emulator, each device stalled on four of four returns with stock 1.11.1 and zero of four with the backport. See the [interleaved comparison](../../modules/pulse-editor/docs/benchmarks.md#returning-to-the-frame-before-a-cut-on-android) for the audio timing evidence and separate scrubbing measurements.

In the Pulse editor on an Android 16 emulator, the same generated edit was [still at 4.1 seconds on stock](../../screenshots/validation/android-preview/cut-stock.png) and [approaching eight seconds on the backport](../../screenshots/validation/android-preview/cut-backport.png) about four seconds after restarting playback. Both test builds used the same JavaScript and preview clock.

## Reproduce the bundled library from source

The bundled Maven files are the release AAR, source JAR, POM and Gradle module metadata from the pinned fork. The APK includes the [Apache 2.0 license and modification notice](../../third-party/media3/notices/media3-exoplayer-LICENSE.txt). The fork changes how the audio sink selects a period during stream replacement. See the [source diff and regression test](https://github.com/horner/media/commit/51fd68f88078e0a705dda377cd0f850b2a1515fd).

Use Android SDK 36 and JDK 21 for Media3. From the Pulse root, choose a fresh directory under the ignored `tmp/` directory. Keep this repository separate from `~/.m2` and Google's downloaded artifacts.

```sh
mkdir -p tmp
study=$(mktemp -d "$PWD/tmp/media3-test.XXXXXXXX")
git clone --depth 1 --filter=blob:none --sparse --branch fix/audio-output-period-1.11.1 \
  https://github.com/horner/media.git "$study/media"
(
  set -eu
  cd "$study/media"
  test "$(git rev-parse HEAD)" = 51fd68f88078e0a705dda377cd0f850b2a1515fd
  git sparse-checkout set --no-cone '/*' '!/libraries/test_data/src/test/assets/'
  ./gradlew --configure-on-demand -PmavenRepo="$study/repo" \
    :lib-exoplayer:publishReleasePublicationToMavenRepository \
    :lib-exoplayer:testDebugUnitTest \
    --tests 'androidx.media3.exoplayer.audio.MediaCodecAudioRendererTest.render_replaceStreamWithPendingOutput_configuresSinkForOutputPeriod'
)
artifact=androidx/media3/media3-exoplayer/1.11.1/media3-exoplayer-1.11.1.aar
cmp "$study/repo/$artifact" "third-party/media3/maven/$artifact"
```

Media3 configures the effects NDK project even when publishing only ExoPlayer. Its default NDK is 28.2.13676358. With NDK 27.1.12297006 already installed, the local test used a Gradle initialization script to set `android.ndkVersion` on `:lib-effect-ndk` to that version. No native effects library from the fork is packaged.

## Compare behavior

1. Use generated media or a duplicate draft. Trim a six-second clip to 0.5–4.5 seconds, the second to 1–2.4 seconds, and append a third six-second clip. With snapping off, seek to 3.966 seconds, play across the four-second cut, seek to 3.5 seconds, play across it again, then return to 3.966 seconds and play. Keep the same preview open throughout.
2. Check the paused picture and the playback position through the cut. Look for sustained buffering near 4.1 seconds with Play still requested. Compare first visits, returns and ordinary transitions separately.
3. Also check narration during a long gap between source pictures, preview the saved take, and verify a local export. Test a first pass through Tracks separately from subsequent passes. Do not infer smooth scrolling from a successful playback check.
