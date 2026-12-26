import { useEventListener } from 'expo';
import type { VideoPlayer, VideoView } from 'expo-video';
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

import { normalizePlaybackRate } from '@/core/media/playback-rate';
import { useScreenFocused } from '@/core/navigation/focus';
import { useParkedPlayback } from '@/hooks/use-parked-playback';

// Expo's iOS setter also starts AVPlayer. Only call this on Play or while already playing.
function applyRate(player: VideoPlayer, rate: number, lastWrite: RefObject<number | null>) {
  if (normalizePlaybackRate(player.playbackRate) === rate) return false;
  lastWrite.current = rate;
  player.playbackRate = rate;
  return true;
}

/**
 * Export only plays by choice. A new player, sheet or route blur pauses it. Standalone iOS
 * can hand a playing preview to Picture in Picture when backgrounded. Natural completion
 * parks at the start, and returning to a paused player leaves it paused.
 */
export function useExportPlayback(
  player: VideoPlayer,
  blocked: boolean,
  rate: number,
  chooseRate: (rate: number) => void,
  automaticPictureInPicture = false,
  canControl?: () => boolean,
) {
  const focused = useScreenFocused();
  const { isPlaying, togglePlay, seekTo } = useParkedPlayback(player, canControl);
  const lastWrite = useRef<number | null>(null);
  const pipAllowed = automaticPictureInPicture && focused && !blocked;
  const pipPlayer = useRef<VideoPlayer | null>(null);
  const view = useRef<VideoView | null>(null);

  // expo-video releases its shared player in a passive cleanup. Pause in layout cleanup while
  // that native handle is still live, before the source is replaced or the preview unmounts.
  useLayoutEffect(() => {
    lastWrite.current = null;
    player.pause();
    return () => {
      pipPlayer.current = null;
      player.pause();
    };
  }, [player]);

  useLayoutEffect(() => {
    if (!focused || blocked || (!pipAllowed && AppState.currentState !== 'active')) player.pause();
    // Reopening the app directly can leave the video floating over its own preview.
    const restore = () => {
      if (pipPlayer.current === player) void view.current?.stopPictureInPicture().catch(() => {});
    };
    if (!pipAllowed) restore();
    // With PiP enabled, let AVKit start during inactive. At didEnterBackground Expo's native
    // VideoManager checks the actual PiP controller and pauses if the handoff didn't succeed.
    // Leave the player's staysActiveInBackground at its default false for that check.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') restore();
      else if (!pipAllowed) player.pause();
    });
    return () => sub.remove();
  }, [player, focused, blocked, pipAllowed]);

  useEffect(() => {
    if (
      focused &&
      !blocked &&
      (AppState.currentState === 'active' || pipPlayer.current === player) &&
      isPlaying &&
      player.playing
    )
      applyRate(player, rate, lastWrite);
  }, [focused, blocked, isPlaying, player, rate]);

  useEventListener(player, 'playingChange', ({ isPlaying: playing }) => {
    const state = AppState.currentState;
    const handingOffOrInPiP = pipAllowed && (state === 'inactive' || pipPlayer.current === player);
    if (playing && (!focused || blocked || (state !== 'active' && !handingOffOrInPiP)))
      player.pause();
  });

  useEventListener(player, 'playbackRateChange', ({ playbackRate, oldPlaybackRate }) => {
    if (!focused || blocked || (AppState.currentState !== 'active' && pipPlayer.current !== player))
      return;
    // Ignore initialization and events superseded by a newer native rate.
    if (
      oldPlaybackRate == null ||
      oldPlaybackRate === playbackRate ||
      player.playbackRate !== playbackRate
    )
      return;
    const selected = normalizePlaybackRate(playbackRate);
    if (selected == null) {
      if (player.playing) applyRate(player, rate, lastWrite);
    } else if (selected === lastWrite.current) {
      lastWrite.current = null;
    } else if (selected !== rate) {
      chooseRate(selected);
    }
  });

  return {
    isPlaying,
    seekTo,
    pictureInPicture: {
      ref: view,
      allowsPictureInPicture: pipAllowed,
      startsPictureInPictureAutomatically: pipAllowed && isPlaying,
      onPictureInPictureStart: () => {
        if (pipAllowed) pipPlayer.current = player;
      },
      onPictureInPictureStop: () => {
        if (pipPlayer.current !== player) return;
        pipPlayer.current = null;
        if (AppState.currentState === 'background') player.pause();
      },
    },
    togglePlay: () => {
      if (!focused || blocked || AppState.currentState !== 'active') return;
      if (!player.playing) {
        // Starting AVPlayer twice at different speeds can stall its picture on resume.
        const changed = applyRate(player, rate, lastWrite);
        if (changed && Platform.OS === 'ios') return;
      }
      togglePlay();
    },
  };
}
