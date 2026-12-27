# Diagnosing Android editor playback

## Capture one reproduction

1. Note the app build, playback speed and timeline time. Describe which part jumps or stops — picture, playhead, sound, or recording.
2. Start several seconds earlier, play through the problem without touching the timeline, then pause. This closes a playback summary. Repeat from a scrub into the problem area. Compare with an earlier section of the same draft.
3. For narration, note the time of the press, the exact message, and whether failure was immediate or occurred while speaking. Use a test draft for any new recording.
4. Open **About → Share logs** soon afterward. Look for `[preview]`, `[record voiceover]` and `[voiceover]` entries together. Review the report before sharing. The preview events contain timing, counts, flags and numeric error codes. They include no video, audio, project name, file path or raw exception text. The rest of the report still contains normal app diagnostics.

## Interpret the evidence

Times ending in `Us` are microseconds and `Ms` are milliseconds. A missing sample is `-1`. Source times are in the input file. Timeline times include trim and clip speed. `playerMs` is Media3 time before conversion for the selected viewing rate.

| Event                                                                                              | What to check                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `playback`                                                                                         | One uninterrupted play period. Compare `elapsedMs` and timeline advance at `ratePercent`. Check `gapAtMs` and `maxDrawGapMs`, including startup and the held tail. `maxPtsGapUs` measures timeline spacing between released frames. `maxReleaseGapMs` measures spacing on Media3’s release clock. The maxima can come from different parts of the run.                                        |
| `sampleWindow`                                                                                     | Compare `sourceBeforeUs` and `sourceAfterUs` with the requested `sourceUs`. A large gap between adjacent samples indicates a hold in the file. The corresponding edited times are `beforeUs` and `afterUs`. `sourceEndUs` is a duration reported at end of track, never a new sample. Missing evidence cannot establish why a gap occurred.                                                   |
| `sampleSeek`, `seekTimeout`                                                                        | A confirmed seek matched a fresh frame to the file’s next sample or the last real picture in a verified end hold. A timeout means the preview could not confirm the picture within three seconds. Check `fresh`, `playing`, `dragging` and `positionMs`. A cached picture or resumed playback can make `shownUs` misleading. A timeout alone cannot establish a three-second playback freeze. |
| `droppedFrames`, `buffering`, `audioUnderrun`, `videoCodecError`, `audioCodecError`, `playerError` | Media3 can report a group of drops at pause or end. Its report time cannot locate each dropped frame. Look for buffering or codec errors near the affected section.                                                                                                                                                                                                                           |
| `voiceoverFirstFrame`, `voiceoverFirstFrameTimeout`, `voiceoverNoAnchor`                           | The first event gives the first moving frame and press delay. A timeout or missing anchor means there was no usable release in time. Compare the press and player times with the next sample after the paused picture.                                                                                                                                                                        |
| `voiceoverSettleTimeout`, `voiceoverSettleDrift`, `voiceoverDrift`, `voiceoverReleaseDrift`        | Check frame age, last frame time, confirmed hold end, elapsed recording time and player state. Preserve sync safeguards when a hold is unconfirmed.                                                                                                                                                                                                                                           |
| `voiceoverHoldClockStalled`                                                                        | A measured gap explains the picture staying still, but the player clock fell behind. Compare `positionMs` with `frameUs` divided by 1,000 plus `frameAgeMs`. This can happen even in the ready state.                                                                                                                                                                                         |

When actual sample timestamps are closely spaced but releases are far apart, inspect the media pipeline and buffering. Regular releases with long draw gaps point further downstream, toward effects, view updates or the UI thread. `skipped` counts earlier queued releases bypassed by an exact texture match. `byOrder` counts fallback matches and `unmatched` counts texture updates without metadata. These are separate from Media3’s dropped frames. Never sum them. `maxSkewUs` compares the player clock with the latest released timestamp on periodic ticks. A long hold can increase it even while playback progresses normally.

For a local development session, filter Android Logcat to the verified test app process and the `PulseEditor` and `CompositionPlayer` tags. The actual initialized codec can appear in `videoDecoderInitialized`. A selector candidate only describes what the renderer may try. Share logs collects the app’s own events and does not read system Logcat.

## Compare the same clip in two projects

Play the full edit and a single-clip copy at the same viewing speed. Compare the source timestamps, not just the timeline positions. For example, a gap from source 1.102666 s to 2.132277 s in a clip starting at 20.828 s appears at 21.930666–22.960277 s in the full edit. An unchanged picture during a gap can look entirely natural. A moving playhead that jumps backward, a stuck seek or a canceled recording during that hold is a separate app behavior.

An exact seek inside the example gap can display the 2.132277 s sample immediately. If the following sample starts at 2.479455 s, recording at timeline 21.976 s may have to wait 1.331 s for its first new frame. Look for `voiceoverFirstFrame` or `voiceoverFirstFrameTimeout` and compare the delay with this interval. See the [Android recording limits](../../modules/pulse-editor/docs/voiceover.md#android-recording).

## Isolate a jump at Play

On both the emulator and phone, use the same release build and a six-second 1080p, 30 fps H.264 test pattern. Keep a silent AAC track for one run, mute that clip in the editor for another and remove the audio track without re-encoding the video for a third. In each case compare initial Play, Play 350 ms after a confirmed seek, and resume after a short pause with no intervening seek. Repeat each seek and resume several times. Record the decoder name and whether the emulator has host graphics and audio enabled. Compare the behavior across devices before comparing the times.

Measure three intervals separately.

1. **Finger up to seek completion.** Include the JS queue and the final precise seek. Try both the drag overlay and the composition fallback. In the fallback, a paused seek still pending at finger up starts its sample check when scrubbing stops. The final precise seek may be queued behind it. Match `sampleWindow` and `sampleSeek` to each request by `targetUs`.
2. **Native Play to first different picture.** A `playback` summary with `gapAtMs` at `startMs` is a clue. For an exact measurement, record the paused picture timestamp and the first matched texture update with a later timestamp. Compare its delay with the interval from the player position to that sample. For a long source hold, much of that wait can be required by the file.
3. **Native Play to clock advance.** Compare the first playing notification, first positive position change and first two periodic position reports with the actual playhead values on the UI thread. A playing notification can precede clock movement. Even an initial advance of a few milliseconds can be followed by a stationary clock. Extrapolating immediately and then anchoring to the same position again can move the strip backwards. Count backward steps during uninterrupted playback separately from deliberate seeks, pauses and loops.

The ordinary report summarizes playback and sample checks. Exact startup intervals and UI-thread steps require a timing build. Record only numeric timing and counts, and avoid per-frame logging during the run. A clean codec error log alone cannot establish smooth playback.

## Compare Cards and Tracks at a cut

Use a multi-clip draft with an interior picture cut. Record the package and build, view, zoom, clip lengths, snap setting and whether the edge is a picture cut or only a narration boundary. Repeat with thumbnails and waveforms already loaded. A single-clip preview without either strip cannot test this difference.

- Start from the exact cut, one frame before, 300 ms on either side and well inside a clip. Compare direct seeks with a swipe that stops near the cut and another that crosses it. Repeat with snapping on and off. Record the intended time, release time on the timeline, actual native seek target and paused picture timestamp. Landing slightly before the cut can force playback to change decoders or media items immediately.
- Keep Play requested for several seconds after crossing the cut. A few pictures can arrive before buffering interrupts playback. If a `playback` summary ends with `state=2` (buffering), record the last moving position, whether Play was still requested and whether a new playing interval began before the next pause or seek. A later seek can end the buffering interval. Its duration alone does not establish a recovery time.
- Play through the cut, seek back to the last outgoing picture on the same player and press Play again. Compare this with the first visit. If the clock stops in buffering despite seconds of buffered media, check [the Galaxy reproduction](../../modules/pulse-editor/docs/benchmarks.md#returning-to-the-frame-before-a-cut-on-android). In an instrumented Media3 build, record the input and output period IDs at audio configuration, the output offset, the first packet's mapped time and the bytes accepted by the mixer for that source. A stationary clock in `state=3` (ready) needs separate investigation. Ordinary app logs cannot prove a period mismatch.
- Compare equal **timeline** movement, then equal **screen** movement. Cards assigns 68 dp to each beat. At 48 dp/s, Tracks assigns 288 dp to a six-second beat. The same 70 ms correction moves those views by about 0.8 and 3.4 dp respectively before rounding. Zoom Tracks to approximately 11.33 dp/s for an equal-scale control with six-second beats.
- Record the largest backward step in both milliseconds and scroll dp, UI frame callback intervals, the first different video picture and release-to-settlement time. Track changes in the active beat and Split availability during startup. A clock correction near an edge can cross the same threshold more than once. Count filmstrip requests and time spent drawing if Tracks is still slower at matched scale.

Compare submitted frame durations with their individual deadlines. A scroll view that moves only when its offset changes may submit fewer frames than a continuously redrawn canvas. Frame counts alone cannot establish a stall.

For each swipe, count distinct matched drag-preview targets between gesture start and release. Divide by active drag time and compare with UI callback intervals. The UI can run regularly while the preview updates less often. Record seek-to-release and seek-to-texture times separately from the final seek after finger up. Deduplicate repeated notifications for the same target on a one-way swipe.

In a test build, repeat the same Tracks swipes with only `TimelineCanvas` removed. Keep the zoom, gestures, target range, thumbnail loading, preview and snap setting fixed. Run both orders to check for warmup. If the preview speeds up, compare drawing the filmstrip and waveforms separately and translating a previously drawn section. Verify that the artwork still lines up with the selected time. Keep these controls out of the user-facing editor.

When testing a moving strip, record a slow forward and reverse sweep across several redraws. Step through the recording and compare the ruler, clip boundaries and controls against the fixed playhead. Moving the view and replacing its picture on different frames can cause a one-frame jump that settled screenshots miss. Collect the performance timings separately, before screen recording starts.

## Release a scrub inside a gap

Generate a six-second clip with no pictures between 1.100 and 2.133 s. Keep the original timestamps when dropping frames.

```sh
ffmpeg -f lavfi -i testsrc2=size=640x360:rate=30:duration=6 \
  -f lavfi -i anullsrc=r=48000:cl=stereo:d=6 \
  -vf "select='not(between(n,34,63))'" -fps_mode vfr -c:v libx264 -bf 0 -c:a aac scrub-gap.mp4
```

1. Use just this clip in a draft. Add a 250 ms last-frame hold (`holdEndMs`) to force composition scrubbing. Turn off snapping.
2. While paused, drag the full-screen scrubber from about 1.53 s to 1.71 s and release. Check that the outstanding drag seek and the queued final seek each confirm the 2.133 s picture without a `seekTimeout`. A `sampleSeek` only for the final target after a three-second wait is a failure.
3. Repeat with an immediate tap elsewhere and verify that the latest target wins. Remove the hold and repeat with the drag overlay.

## Regression checks

- On a clip averaging 1 fps with pictures at 0 and 1.8 s, seek to 1 s while paused. Compare the [old 1.8 s landing](../../screenshots/validation/android-preview/low-fps-before.png) with the [correct 1.0 s playhead](../../screenshots/validation/android-preview/low-fps-after.png) on the Android 16 emulator. Both show the same 1.8 s picture. A picture more than 50 ms late needs sample confirmation even if it lies within one average frame interval. Repeat at the same target to check reuse.
- In the same clip, seek between grid points at 1.5 s. Check that `sampleWindow` reports the player near 1,500 ms and `sampleSeek` confirms the 1.8 s picture. Start narration and check `voiceoverFirstFrame` for the same start time. Seek to 1.8 s and check that the player moves even though the picture can stay the same.
- Trim the first second from that clip. Seek to 0.5 s in the edit. The source samples at 0 and 1.8 s bracket the trim, so the first retained picture at 0.8 s should confirm the seek. Expect `sourceBeforeUs=0`, `beforeUs=-1` and `afterUs=800000`. A missing source predecessor or a successor outside the clip cannot confirm it.
- Compare a constant-rate clip with a variable-rate clip containing a known long gap. Check play, pause, resume and the end at normal speed and a different viewing speed. The playhead should advance during a hold, and the picture can legitimately stay unchanged.
- Seek inside a gap, exactly on a sample, across a cut and near an edited clip’s last frame. A stale picture, a frame in a different clip, or an inconclusive probe must never qualify for the measured-sample shortcut.
- On a test project, try narration over the gap and separately interrupt playback. Confirm sync on replay. Check that genuine stalls and missing first frames still cancel safely.
- Run the editor’s Android JVM checks and the app’s log export tests. On a device, check the exported report after pausing, including one run with no errors.
