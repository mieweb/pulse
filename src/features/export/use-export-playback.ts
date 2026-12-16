import { useEventListener } from 'expo';
import type { VideoPlayer } from 'expo-video';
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
 * Export only plays by choice. A new player, a sheet, leaving the screen or leaving the app
 * pauses it; returning never resumes it. The caller remounts the preview when its URI changes,
 * so a regenerated source gets a new paused player. Native playback controls obey the same
 * restrictions as the visible Play button. Natural completion still parks at the start.
 */
export function useExportPlayback(
  player: VideoPlayer,
  blocked: boolean,
  rate: number,
  chooseRate: (rate: number) => void,
) {
  const focused = useScreenFocused();
  const { isPlaying, togglePlay } = useParkedPlayback(player);
  const lastWrite = useRef<number | null>(null);

  // expo-video releases its shared player in a passive cleanup. Pause in layout cleanup while
  // that native handle is still live, before the source is replaced or the preview unmounts.
  useLayoutEffect(() => {
    lastWrite.current = null;
    player.pause();
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') player.pause();
    });
    return () => {
      sub.remove();
      player.pause();
    };
  }, [player]);

  useEffect(() => {
    if (!focused || blocked) player.pause();
  }, [player, focused, blocked]);

  useEffect(() => {
    if (focused && !blocked && AppState.currentState === 'active' && isPlaying && player.playing)
      applyRate(player, rate, lastWrite);
  }, [focused, blocked, isPlaying, player, rate]);

  useEventListener(player, 'playingChange', ({ isPlaying: playing }) => {
    if (playing && (!focused || blocked || AppState.currentState !== 'active')) player.pause();
  });

  useEventListener(player, 'playbackRateChange', ({ playbackRate, oldPlaybackRate }) => {
    if (!focused || blocked || AppState.currentState !== 'active') return;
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
