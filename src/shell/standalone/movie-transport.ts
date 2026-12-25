import type { VideoPlayer } from 'expo-video';

/** Adapt a single streaming MP4 to the editor's scrubber, jump and hold gestures. */
export function movieTransport(
  player: Pick<VideoPlayer, 'pause' | 'play' | 'playing' | 'currentTime' | 'duration'>,
  timeMs: { get(): number; set(ms: number): void },
  setHolding: (holding: boolean) => void,
) {
  let scrub: 'paused' | 'playing' | null = null;
  let hold: 'paused' | 'playing' | null = null;
  let pausedTarget: number | null = null;
  const endHold = () => {
    if (!hold) return;
    if (hold === 'paused') player.pause();
    hold = null;
    setHolding(false);
  };
  const seek = (ms: number) => {
    if (!Number.isFinite(ms) || !(player.duration > 0)) return false;
    const target = Math.min(Math.max(ms / 1000, 0), player.duration);
    if (target >= player.duration) player.pause();
    pausedTarget = player.playing ? null : target * 1000;
    player.currentTime = target;
    timeMs.set(target * 1000);
    return true;
  };
  return {
    playbackStarted() {
      pausedTarget = null;
    },
    update(seconds: number) {
      if (!scrub && pausedTarget === null && Number.isFinite(seconds)) timeMs.set(seconds * 1000);
    },
    // A paused seek can still be in flight. Otherwise use the native clock, which is
    // more precise than the last periodic update sent to the scrubber.
    replyTimeMs: () => pausedTarget ?? player.currentTime * 1000,
    getPlayheadMs: () => timeMs.get(),
    jumpPreviewTo: (ms: number) => !hold && !scrub && seek(ms),
    beginPreviewScrub() {
      endHold();
      scrub = player.playing ? 'playing' : 'paused';
      player.pause();
    },
    endPreviewScrub(ms: number) {
      // On route exit the scrubber can unmount after Expo has released its player.
      if (!scrub) return;
      const resume = scrub === 'playing';
      scrub = null;
      if (seek(ms) && resume && ms < player.duration * 1000) player.play();
    },
    startHold() {
      if (hold || scrub) return;
      hold = player.playing ? 'playing' : 'paused';
      setHolding(true);
      if (hold === 'paused') player.play();
    },
    endHold,
    pause() {
      endHold();
      scrub = null;
      player.pause();
    },
  };
}
