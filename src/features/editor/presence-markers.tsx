import { useEffect, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '@/hooks/use-theme';
import {
  resolveEditorFocus,
  type EditorPeer,
  type EditorPresence,
  type PresenceTimeline,
} from './presence';
import { usePlayheadClip } from './use-playhead-clip';

/** Keep frequent focus updates outside the editor, toolbar and sync-status live region. */
export function EditorAvatars({
  presence,
  onPress,
  disabled,
}: {
  presence: EditorPresence;
  onPress: () => void;
  disabled: boolean;
}) {
  const peers = useSyncExternalStore(presence.subscribe, presence.getSnapshot);
  const theme = useTheme();
  if (!peers.length) return null;
  return (
    <Pressable
      testID="editor.here"
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      accessibilityLabel={`Here now, ${peers.map((peer) => peer.name).join(', ')}`}
      accessibilityHint="Opens Sharing"
      onPress={onPress}
      style={({ pressed }) => [styles.avatars, (pressed || disabled) && styles.dim]}>
      {peers.slice(0, 2).map((peer) => (
        <View
          key={peer.id}
          style={[styles.avatar, { backgroundColor: peer.color, borderColor: theme.background }]}>
          <Text numberOfLines={1} maxFontSizeMultiplier={1} style={styles.letter}>
            {peer.initial}
          </Text>
        </View>
      ))}
      {peers.length > 2 && (
        <View
          style={[
            styles.avatar,
            { backgroundColor: theme.backgroundElement, borderColor: theme.background },
          ]}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            style={[styles.letter, { color: theme.text }]}>
            +{(peers.length - 2).toLocaleString()}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

/** Reserve one line while others are here so scrubbing never shifts the touch targets. */
export function SameBeatHint({
  presence,
  timeline,
  playing,
  timeMs,
}: {
  presence: EditorPresence;
  timeline: PresenceTimeline;
  playing: boolean;
  timeMs: SharedValue<number>;
}) {
  const theme = useTheme();
  const peers = useSyncExternalStore(presence.subscribe, presence.getSnapshot);
  const index = usePlayheadClip(timeline.layout.starts, timeMs, !playing && peers.length > 0);
  if (!peers.length) return null;
  const clip = timeline.clips[index];
  const peer =
    clip &&
    peers.find(
      ({ focus }) =>
        focus.clipId === clip.id &&
        focus.sourceUri === clip.uri &&
        (focus.activity === 'trimming' || focus.activity === 'captions'),
    );
  const hint =
    peer &&
    (peer.focus.activity === 'trimming'
      ? `${peer.name} is trimming this beat`
      : `${peer.name} is editing captions on this beat`);
  return (
    <Text
      testID="editor.sameBeat"
      accessible={!!hint}
      numberOfLines={1}
      style={[styles.hint, { color: theme.textSecondary }]}>
      {hint || ' '}
    </Text>
  );
}

/** Subscribe to the colors on this card only. Scrubbing inside the beat leaves it alone. */
export function CardPresence({
  presence,
  clip,
}: {
  presence: EditorPresence;
  clip: { id: string; uri: string };
}) {
  const colors = useSyncExternalStore(presence.subscribe, () =>
    presence
      .getSnapshot()
      .filter(({ focus }) => focus.clipId === clip.id && focus.sourceUri === clip.uri)
      .slice(0, 2)
      .map((peer) => peer.color)
      .join('|'),
  );
  if (!colors) return null;
  return (
    <View pointerEvents="none" style={styles.dots}>
      {colors.split('|').map((color, i) => (
        <View key={i} style={[styles.dot, { backgroundColor: color }]} />
      ))}
    </View>
  );
}

type Ruler = { width: number; timeMs: SharedValue<number>; zoom: SharedValue<number> };

export function RulerPresence({
  presence,
  timeline,
  ...ruler
}: Ruler & { presence: EditorPresence; timeline: PresenceTimeline }) {
  const peers = useSyncExternalStore(presence.subscribe, presence.getSnapshot);
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}>
      {peers.map((peer) => {
        const ms = resolveEditorFocus(timeline, peer.focus);
        return ms == null ? null : (
          <RulerPin key={peer.id + ':' + peer.focus.clipId} {...ruler} peer={peer} ms={ms} />
        );
      })}
    </View>
  );
}

/** A peer follows the time ruler through pans and pinches. Only playback glides between samples. */
function RulerPin({ peer, ms, width, timeMs, zoom }: Ruler & { peer: EditorPeer; ms: number }) {
  const location = useSharedValue(ms);
  const playing = peer.focus.activity === 'playing';
  useEffect(() => {
    location.set(
      playing && Math.abs(location.get() - ms) < 1000
        ? withTiming(ms, { duration: 200, easing: Easing.linear })
        : ms,
    );
  }, [location, ms, playing]);
  const style = useAnimatedStyle(() => {
    const x = width / 2 + (location.get() - timeMs.get()) * zoom.get();
    return { transform: [{ translateX: x }] };
  });
  return (
    <Animated.View style={[styles.pin, style]}>
      <View style={[styles.cap, { backgroundColor: peer.color }]}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1} style={styles.pinLetter}>
          {peer.initial}
        </Text>
      </View>
      <View style={[styles.tick, { backgroundColor: peer.color }]} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  avatars: {
    flexDirection: 'row',
    minHeight: 44,
    minWidth: 44,
    marginEnd: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dim: { opacity: 0.55 },
  hint: { fontSize: 12, textAlign: 'center', paddingHorizontal: 12 },
  avatar: {
    height: 29,
    minWidth: 29,
    paddingHorizontal: 3,
    marginStart: -5,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    borderWidth: 2,
  },
  letter: { color: '#101217', fontSize: 12, fontWeight: '700' },
  dots: { position: 'absolute', top: 4, end: 0, flexDirection: 'row' },
  dot: {
    height: 9,
    width: 9,
    borderWidth: 1,
    borderColor: '#101217',
    borderRadius: 5,
    marginStart: -2,
  },
  pin: { position: 'absolute', top: 0, left: -8, width: 16, alignItems: 'center' },
  cap: { width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  pinLetter: {
    color: '#101217',
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '700',
    includeFontPadding: false,
  },
  tick: { width: 2, height: 10, borderBottomLeftRadius: 1, borderBottomRightRadius: 1 },
});
