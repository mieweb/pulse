# Compare the Android preview with the Media3 audio fix

The [1.11.1 backport](https://github.com/horner/media/commit/51fd68f88078e0a705dda377cd0f850b2a1515fd) keeps the period ID with the stream offset as pending codec output drains across a cut. This addresses one way a preview can enter persistent buffering. A missing source picture, a missed gesture or a late first frame needs separate evidence.

Standard Pulse builds still use Google's Media3 1.11.1. [AndroidX PR #3678](https://github.com/androidx/media/pull/3678) proposes the correction on Media3 main. The [standalone reproducer and traces](https://github.com/horner/media/tree/4c66bc5aeb1ed85a0e2211f150d8d5a328080287) use generated media. On the Galaxy S26 Ultra and the Android 16 ARM64 emulator, each device stalled on four of four returns with stock 1.11.1 and zero of four with the backport. See the [interleaved comparison](../../modules/pulse-editor/docs/benchmarks.md#returning-to-the-frame-before-a-cut-on-android) for the audio timing evidence and separate scrubbing measurements.

In the Pulse editor on an Android 16 emulator, the same generated edit was [still at 4.1 seconds on stock](../../screenshots/validation/android-preview/cut-stock.png) and [approaching eight seconds on the backport](../../screenshots/validation/android-preview/cut-backport.png) about four seconds after restarting playback. Both test builds used the same JavaScript and preview clock.

## Build a local test

Use Android SDK 36, a JDK 21 shell for Media3 and the normal Pulse Android toolchain for the app. From the Pulse root, choose a fresh directory under the ignored `tmp/` directory. Keep this repository separate from `~/.m2` and Google's downloaded artifacts.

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
```

Media3 configures the effects NDK project even when publishing only ExoPlayer. Its default NDK is 28.2.13676358. With NDK 27.1.12297006 already installed, the local test used a Gradle initialization script to set `android.ndkVersion` on `:lib-effect-ndk` to that version. No native effects library from the fork is packaged.

In a prebuilt Pulse Android checkout, use the app's normal JDK and add the two options below to the existing Gradle invocation. Keep the same target package, signing identity and architecture for both builds.

```sh
(cd android && NODE_ENV=production ./gradlew :app:assembleRelease \
  -PreactNativeArchitectures=arm64-v8a \
  -I ../scripts/android/media3-fork.gradle -PpulseMedia3Repo="$study/repo")
```

Only `androidx.media3:media3-exoplayer` resolves from the local repository. All its consumers in the APK share it, including any export paths that use ExoPlayer. The composition model, other Media3 libraries and export implementation stay unchanged. To return to Google’s build, omit both options and rebuild. For a minified APK, confirm that the matching `app/build/outputs/mapping/release/mapping.txt` contains `getOutputMediaPeriodId` in the patched build. Both libraries report version 1.11.1.

## Compare behavior

1. Use generated media or a duplicate draft. Trim a six-second clip to 0.5–4.5 seconds, the second to 1–2.4 seconds, and append a third six-second clip. With snapping off, seek to 3.966 seconds, play across the four-second cut, seek to 3.5 seconds, play across it again, then return to 3.966 seconds and play. Keep the same preview open throughout.
2. Check the paused picture and the playback position through the cut. Look for sustained buffering near 4.1 seconds with Play still requested. Compare first visits, returns and ordinary transitions separately.
3. Also check narration during a long gap between source pictures, preview the saved take, and verify a local export. Test a first pass through Tracks separately from subsequent passes. Do not infer smooth scrolling from a successful playback check.
