# Android timeline motion

## Tracks after a flick

The native scroll view supplies offsets. Tracks draws from timeline time, which may snap to a nearby cut. A one-finger lift can finalize a failed pinch recognizer on Android. Only ending a pinch that activated starts the 400 ms zoom cooldown.

A second flick can produce a momentum-end callback while the native offset is still changing. Android Tracks gives the scroll view three UI ticks at the same offset before resuming playhead-driven scrolling. Otherwise a corrective `scrollTo` can abort the moving view. A changed **native** offset restarts the count even when the displayed time is snapped. A new drag cancels a pending end. Releases without momentum still settle immediately. Cards and iOS keep native momentum-end handling.

For a regression check, use a long draft at normal zoom and start well away from the edges.

1. Flick once in either direction. Look for continuous movement immediately after lifting the finger.
2. Flick again within about 150 ms, both in the same direction and in reverse. Repeat three times, then tap while the strip is moving. It should stop where touched and release the scrub once.
3. Repeat with snapping enabled and disabled, near both edges, and after a completed or canceled pinch. Verify trim, zoom and the final paused picture. Compare Cards and iOS.
4. When diagnosing a freeze, capture native scroll offset, timeline time, pinch activation, drag ownership, momentum end and corrective scroll commands on one time base. An advancing offset alongside stationary time indicates ignored movement. A correction immediately after an early end can stop native inertia.

On a Galaxy S26 Ultra, the original guard hid motion during the first 20–350 ms on all 24 single flicks across four configurations, including one without the timeline canvas or live preview seeks. Restricting the guard to active pinches eliminated the freeze in six trials with both features enabled. In a second test, immediate momentum completion led to a corrective scroll within 100 ms on four of six rapid pairs. Waiting for a stable offset prevented it on all six. These were controlled touches in the editor components with generated footage and snapping off.

## Playback clock

Android samples the Media3 player position at a target of 38 Hz, about every 26.3 ms. Each deadline is based on uptime and retains the fractional interval. A late read skips missed deadlines. Only a changed position sends a periodic update. Play and pause state changes remain immediate. The UI holds the latest reported timeline time while the player catches up after a seek. It does not advance independently between reports.

This rate is independent of the display refresh rate and encoded video frame rate. The same picture can stay on screen for a second while the player clock advances. During narration the existing recording clock advances independently and native corrections keep their 80 ms cadence. iOS retains its existing interpolation.

Check a held picture, pause and resume, speed changes, a seek immediately followed by Play, and starts just before and exactly at a cut. Log the actual seek result, player position, buffering, picture timestamps and audio progress separately. If both player position and audio stop at a cut, changing the playhead clock cannot restore playback.
