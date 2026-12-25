<div align="center">

<!-- logo: docs/assets/logo.svg (alt="pulse-editor logo", width="120") -->

# @mieweb/pulse-editor

**Native video editing for React Native and Expo: trim, join, crop, rotate and speed up clips, with a live preview that matches the export. No FFmpeg.**

![iOS 16.4+](https://img.shields.io/badge/iOS-16.4%2B-000000?logo=apple&logoColor=white)
![Android API 24+](https://img.shields.io/badge/Android-API%2024%2B-3DDC84?logo=android&logoColor=white)
![Nitro Modules 0.37](https://img.shields.io/badge/Nitro%20Modules-0.37-8A2BE2)
![AVFoundation](https://img.shields.io/badge/iOS-AVFoundation-147EFB)
![Media3 1.11.1](https://img.shields.io/badge/Android-Media3%201.11.1-4285F4)
![No FFmpeg](https://img.shields.io/badge/FFmpeg-none-brightgreen)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

[Methods](docs/methods.md) • [Benchmarks](docs/benchmarks.md) • [Differences](docs/differences.md) • [Timeline editor](docs/timeline-editor.md) • [Migration](docs/migration.md) • [Roadmap](docs/roadmap.md)

</div>

pulse-editor is a video editing engine for React Native and Expo apps, written as a [Nitro module](https://nitro.margelo.com/) in Swift and Kotlin. It edits on the phone with each platform's own media stack, AVFoundation on iOS and Media3 Transformer on Android, so there is no FFmpeg binary to ship. It joins clips into one MP4 with trims, rotate, flip, crop, speed and mute; converts imports (HDR included) into the recorder's format; turns photos and screenshots into clips; renders thumbnails; extracts audio for Whisper; and plays the edited draft in a native `<PulsePreview>` view that shows the frames the export will have. It is the engine behind [Pulse](https://github.com/mieweb/pulse), an Expo app for recording and editing short videos on the device.

<!-- demo: docs/assets/demo.gif (alt="A draft of several clips played in PulsePreview, trimmed and sped up, then exported with merge"; ≤ 5 MB, 320 px wide) -->

## Why pulse-editor

- 🚫 **No FFmpeg.** FFmpegKit (`ffmpeg-kit-react-native`) is retired and its repo archived; pulse-editor uses only the system frameworks: AVFoundation (Core Media, Core Video, VideoToolbox) on iOS, Media3 (Transformer, Effect, Inspector) on Android.
- 🎯 **The preview matches the export.** `<PulsePreview>` and `merge` take the same clips and options. A seek showed the export's frame 80 of 80 times on a Galaxy S24 Ultra and 77 of 80 on an iPhone 17 Pro Max (Release); every miss was in a 2× clip.
- 🔊 **In sync everywhere.** Audio − video within 0.1 ms on every merge path, read the way browsers (FFmpeg) and Apple players (AVFoundation) read it; a 2× clip is under a frame.
- ⚡ **Fast on the phone.** A 2-minute, 20-clip join takes 1.6 s on the iPhone (Debug) and 5.8 s on the S24 (release APK).
- 🧩 **Typed and cancellable.** Nitro specs with TypeScript types, progress that never goes backwards, and `AbortController` cancel that deletes partial output.

## Where the engine fits

[Pulse](../../README.md) and [PulseKit](../../embed/README.md) use this engine through
`@mieweb/pulse-editor`. The [timeline screen](../../src/features/editor/editor-screen.tsx)
owns the controls and displays `PulsePreview`. The [export adapter](../../src/features/export/editor-merge.ts)
passes the draft to `merge`. Both use the native code here.

Host apps that need recording and editing can use the [PulseKit integration guide](../../docs/embedding/README.md).

## Compared with the alternatives

Checked 2026-10-14 against each project's own README, docs and npm page.

| | pulse-editor | [react-native-video-trim](https://github.com/maitrungduc1410/react-native-video-trim) | [ffmpeg-kit-react-native](https://github.com/arthenica/ffmpeg-kit) |
|---|---|---|---|
| Media engine | AVFoundation (iOS), Media3 (Android) | depends on FFmpegKit (the `min` package by default, per its install guide) | FFmpeg |
| Status | 0.1.0, not on npm | 8.2.4 on npm (2026-10-05) | retired (binaries removed in 2025); repo archived 2026-07-02; npm package deprecated |
| Editor UI | [Pulse timeline](../../src/features/editor/editor-screen.tsx) | native trimmer screen with a thumbnail timeline | none |
| Join clips | `merge`, with per-clip trims and edits | `merge`, among its headless APIs | through FFmpeg commands |
| Live preview of the edited, multi-clip draft | `<PulsePreview>` | not listed in its README | none |
| Head-to-head numbers | against Pulse's fork of react-native-video-trim ([Benchmarks](docs/benchmarks.md), [Differences](docs/differences.md)) | — | — |

Other packages people find: [react-native-video-processing](https://github.com/shahen94/react-native-video-processing) (last npm release 2022-09-08), FFmpegKitNext (ffmpeg-kit's README names it a source-only continuation), and [react-native-compressor](https://github.com/numandev1/react-native-compressor) (compression, a different job). Where pulse-editor is slower than Pulse's react-native-video-trim fork, and why: [Differences](docs/differences.md).

## ✨ Features

| | |
|---|---|
| 🔎 **[`probe`](docs/methods.md#probe)**: a file's metadata without decoding it (codec, rotation, mirror, fps, bitrate, HDR transfer, the audio track Pulse reads) | 🎬 **[`merge`](docs/methods.md#merge)**: clips into one faststart MP4 with trims, rotate, flip, crop, speed (natural pitch) and mute; copies what it can, renders only what it must; cancellable |
| 🔄 **[`conform`](docs/methods.md#conform)**: one import into the recorder's format, HDR tone-mapped to SDR, mirrors fixed; a file whose sound can't be decoded is rejected, never imported silent | 🖼️ **[`thumbnail`](docs/methods.md#thumbnail)**: the exact frame at a time, with the clip's edit drawn by merge's own geometry |
| 🎙️ **[`extractAudio`](docs/methods.md#extractaudio)**: 16 kHz mono PCM for Whisper, decoded in memory, no file | ▶️ **[`<PulsePreview>`](docs/methods.md#pulsepreview)**: a native view that plays the draft as `merge` will export it; seeks and edits resolve when the frame is on screen |
| 📷 **[`imageClip`](docs/methods.md#imageclip)**: a photo or screenshot as a clip in the recorder's format (upright, letterboxed on a background colour, every frame at a constant rate, a silent AAC track) | |

## 📱 Platforms

| | iOS | Android |
|---|---|---|
| Minimum | iOS 16.4 | Android 7 (API 24). HDR video needs Android 10 (API 29), the lowest where Media3 reads HDR; below that an HDR clip is refused with a plain message. `imageClip` needs Android 9 (API 28) |
| Media stack | AVFoundation | Media3 1.11.1 |
| Native code | Swift | Kotlin |
| Run on | iPhone 17 Pro Max (iOS 26.5.1), iOS Simulator, macOS | Galaxy S24 Ultra (Android 16), Pixel 6a (Android 17 beta), Android 17 emulator |

## 📦 Install

Follow the [Pulse setup](../../README.md#getting-started) from the repository root.
Expo autolinks the engine from `modules/pulse-editor`. Metro and TypeScript resolve
`@mieweb/pulse-editor` to this directory's `src/index.tsx`. The generated Nitro bindings
are checked in, so building Pulse requires no separate editor install or build.

## 🚀 Quick start

```tsx
import { merge, PulsePreview, type MergeClip, type MergeOptions } from '@mieweb/pulse-editor';

const options: MergeOptions = {
  width: 1080, height: 1920, fps: 30,         // the canvas
  bitrate: 5_000_000,                         // bps for anything encoded
  audio: { sampleRate: 48000, channels: 1 },  // the recorder's layout
};
const clips: MergeClip[] = [
  { uri: 'file:///…/a.mp4', startMs: 0, endMs: 0, speed: 1, muted: false, rotation: 0, flipped: false }, // whole clip
  { uri: 'file:///…/b.mp4', startMs: 500, endMs: 4200, speed: 2, muted: false, rotation: 90, flipped: true },
];

// The preview shows exactly what the export will be. Keep `clips` stable (useMemo): a new array rebuilds.
<PulsePreview
  style={{ flex: 1 }}
  clips={clips}
  options={options}
  onStatus={({ durationMs, clipStartsMs, ready, error }) => {}}
  onTime={(timeMs, playing) => {}}
  onReady={(ref) => ref.play()}
/>;

// The export: the same clips and options.
const controller = new AbortController();
const { uri, durationMs, encoded } = await merge(clips, options, {
  onProgress: (p) => {},       // 0–1, never goes backwards
  signal: controller.signal,   // abort = cancel: deletes partial output, rejects "Merge cancelled"
});
```

## 🧩 API at a glance

| Call | What it does | Returns |
|---|---|---|
| `probe(uri)` | Reads metadata without decoding | `{ durationMs, video?, audio? }` |
| `merge(clips, options, { onProgress, signal })` | Joins clips in order, each with its edit | `{ uri, durationMs, encoded, bitrate }` |
| `conform(uri, options, { onProgress, signal })` | One import into the recorder's format (`copyVideo: true` converts only the audio) | `{ uri, durationMs, encoded, bitrate }` |
| `imageClip(uri, options, { onProgress, signal })` | A still image file (JPEG, PNG, HEIC, screenshot) as a clip in the recorder's format: `conform`'s `width`, `height`, `rotation`, `fps`, `bitrate`, `audio`, plus `durationMs` (default 3000, at least 2 frames, at most 60 000) and `background` (`#RRGGBB`, default `#000000`). The canvas must be even, at most 4096 a side; `audio` a whole sample rate with 1 or 2 channels | `{ uri, durationMs, encoded, bitrate }` |
| `thumbnail(uri, { timeMs?, maxWidth?, maxHeight?, quality?, rotation?, flipped?, crop? })` | A JPEG cover of the exact frame, edit applied (defaults: first frame, no size limit, quality 0.8) | `{ uri, width, height, timeMs }` |
| `extractAudio(uri, { sampleRate })` | 16-bit mono PCM in memory (`sampleRate` defaults to 16000), for whisper.rn's `transcribeData` | `{ data: ArrayBuffer, sampleRate, durationMs }` |
| `<PulsePreview clips options onStatus onTime onReady />` | Plays the draft with every edit, as merge would export it | a ref: `play()`, `pause()`, `seek(ms)` (resolves with the frame's time once it's on screen), `setScrubbing(bool)` |

Every type, path and test log: [Methods](docs/methods.md).

## 📊 Benchmarks

Headline numbers, Debug builds unless marked, from Pulse's on-device bench; RNVT is Pulse's react-native-video-trim fork. Full tables, methods and run IDs: [Benchmarks](docs/benchmarks.md); where RNVT is faster or the platforms differ, and why: [Differences](docs/differences.md).

| | iPhone 17 Pro Max | Galaxy S24 Ultra | Pixel 6a |
|---|---|---|---|
| Lip sync, worst audio − video (2× clip) | 0.0–0.1 ms (−25.0) · 10-13, 10-14 | 0.0 ms (−17.5) · 10-13 | 0.0 ms (−17.5) · 10-14 |
| 2-minute join, 20 clips (RNVT) | 1.6 s (1.2 s) · 10-13 | 8.6 s (23.2 s); release APK 5.8 s · 10-13 | — |
| Edited draft: trim, rotate + flip, crop, 2×, 0.5× muted (RNVT) | 3.2 s (2.9 s) · 10-13 | 4.2 s (8.2 s) · 10-13 | — |
| iOS exports read by FFmpeg (20 / 40 clips) | 53 → 0 / 107 → 0 decode errors (#14) · 10-14 | — | — |
| `conform`, 1080p re-encode | 5.0–7.1× realtime · 10-07 | 4.3–7.2× realtime · 10-07 | — |
| `thumbnail`, per cover | 22–50 ms · 10-07 | median 15 ms; a file's first 144–516 ms · 10-13 | — |
| `extractAudio`, 2-minute draft | 690 ms (Release 391 ms) · 10-13 | 1.0 s · 10-13 | — |
| `probe`, median first read | 8 ms · 10-13 | 24 ms · 10-13 | — |
| Preview seeks on the export's frame | 77 of 80, Release · 10-13; misses only in the 2× clip · 10-14 | 80 of 80 · 10-13 | 20 of 20 per draft, 20 clips 30 of 30, 40 clips 38 of 38 · 10-14 |
| Preview seek p90 (target p95 ≤ 100 ms) | 56–64 ms, Release · 10-13 | 202–281 ms, accepted · 10-13 | — |
| Preview while dragging (≥ 20/s) | 54–62 pictures/s, Release · 10-13 | ~31 seeks landed/s (drag layer) · 10-13 | — |
| Preview playback (≥ 29 fps) | 30.1–30.2 fps · 10-13 | 28.7–29.2 fps · 10-13 | ~22 fps (24–27 with #13, a draft) · 10-13/14 |

Dates are 2026. The S24 hasn't run the 2026-10-14 changes (#12, #14) yet.

## Migration history

Pulse [completed the migration](https://github.com/mieweb/pulse/pull/240) from
`react-native-video-trim`. The [migration notes](docs/migration.md) record the original
device results and the [timeline plan](docs/timeline-editor.md) describes the design.

The import preserved the original editor commits, including those used by earlier Pulse
releases. To follow a file through the directory move, run this from the Pulse root.

```sh
git log --follow -- modules/pulse-editor/ios/HybridPulsePreview.swift
```

## ❓ FAQ

**How do I trim and merge videos in React Native without FFmpeg?**
Pass the clips, each with its trim and edit, to `merge`: it uses AVFoundation on iOS and Media3 Transformer on Android, copies what it can and re-encodes only what it must.

**Is the engine published separately?**
The engine is internal to Pulse. Its package name is a local import used by both the app and PulseKit.

**Does it work with Expo?**
Yes, in a development build: Pulse uses it on Expo SDK 57 through Expo's autolinking. It doesn't run in Expo Go, and bare React Native isn't tested.

**Does the preview really match the export?**
It's tested screenshot by screenshot against the export of the same draft on the same device: 80 of 80 seeks on the S24, 77 of 80 on the iPhone (Release), every miss in a 2× clip.

**Is there an editor UI?**
Not yet. pulse-editor is the engine; a timeline editor built on `<PulsePreview>` is next ([plan](docs/timeline-editor.md)).

## 🔬 How it's tested

- **On the phones:** a bench screen in Pulse's debug build (kept out of the repo) runs the same drafts through pulse-editor and RNVT, with recorder-shaped clips that carry each frame's number and flash/click sync clips; outputs are pulled to a Mac and checked for lip sync, duration, faststart and FFmpeg decode errors ([how it's measured](docs/benchmarks.md)).
- **The preview** is compared screenshot by screenshot with the export of the same draft on the same device ([`<PulsePreview>` tests](docs/methods.md#tested-4)).
- **Off the phones:** the iOS code on macOS against FFmpeg references, the Android code on the Android 17 emulator, the iOS Simulator ([Methods](docs/methods.md)).

## 🛠️ Development

Edit the engine here and commit it with the Pulse code that uses it. See
[Contributing](CONTRIBUTING.md) for the editor's Yarn workspace, binding generation,
native tests and example app.

- **Minimum OS versions:** iOS 16.4 (Expo SDK 57's floor) and Android 7 / API 24 (React Native's). HDR video needs Android 10 / API 29, the lowest where Media3 reads HDR: below that, conform and merge refuse an HDR clip ("This video is HDR, which needs Android 10 or newer to edit.") and SDR clips work as usual. `imageClip` needs Android 9 / API 28 (ImageDecoder) and rejects below it ("Making a clip from an image needs Android 9 or later."). Newer APIs are used behind per-method version checks.

## 🤝 Contributing

Open [issues](https://github.com/mieweb/pulse/issues) and pull requests in Pulse.
Include the device, OS and steps when reporting a media issue.

## 📄 License

MIT
