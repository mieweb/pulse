import { useEvent, useEventListener } from 'expo';
import { useIsFocused } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState, type ReactNode } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useExportPlayback } from '@/features/export/use-export-playback';
import { CloseButton } from '@/features/recorder/close-button';
import { useTheme } from '@/hooks/use-theme';
import { activeBeat, type ExampleBeat } from '@/shell/standalone/example-beats';
import { closeToHome } from '@/shell/standalone/navigation';
import { formatDuration } from '@/utils/format';

export function PlayerScreen({
  title,
  closeLabel,
  children,
}: {
  title: string;
  closeLabel: string;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  return (
    <View
      onAccessibilityEscape={closeToHome}
      style={[
        styles.screen,
        {
          backgroundColor: theme.groupedBackground,
          paddingTop: insets.top + Spacing.two,
          paddingBottom: insets.bottom + Spacing.two,
        },
      ]}>
      <ThemedText accessibilityRole="header" type="headline">
        {title}
      </ThemedText>
      {children}
      <CloseButton onClose={closeToHome} label={closeLabel} />
    </View>
  );
}

export function PlayerMessage({
  message,
  retry,
  children,
}: {
  message: string;
  retry?: () => void;
  children?: ReactNode;
}) {
  return (
    <View style={styles.message}>
      <ThemedText accessibilityRole="alert">{message}</ThemedText>
      {retry && <PrimaryButton label="Try again" onPress={retry} />}
      {children}
    </View>
  );
}

export function BeatPlayer({
  uri,
  beats,
  onError,
}: {
  uri: string;
  beats: ExampleBeat[];
  onError: () => void;
}) {
  const theme = useTheme();
  const focused = useIsFocused();
  const player = useVideoPlayer({ uri, contentType: 'progressive' }, (p) => {
    p.timeUpdateEventInterval = 0.2;
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [rate, setRate] = useState(1);
  const { isPlaying, togglePlay, seekTo } = useExportPlayback(player, !focused, rate, setRate);
  // The current beat also changes when chapters arrive after playback has started.
  const [seconds, setSeconds] = useState(0);
  const current = activeBeat(beats, seconds);
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    setSeconds(currentTime);
  });
  useEffect(() => {
    if (status === 'error') onError();
  }, [status, onError]);
  const ready = status === 'readyToPlay';

  return (
    <View style={styles.player}>
      <VideoView
        player={player}
        contentFit="contain"
        style={styles.video}
        surfaceType="textureView"
        fullscreenOptions={{ enable: false }}
      />
      {beats.length > 0 && (
        <FlatList
          style={[styles.list, { backgroundColor: theme.card }]}
          data={beats}
          keyExtractor={({ startMs }) => String(startMs)}
          renderItem={({ item: { title, startMs }, index }) => {
            const selected = current === index;
            const time = formatDuration(startMs);
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Beat ${index + 1}, ${title}, ${time}`}
                accessibilityState={{ selected, disabled: !ready }}
                disabled={!ready}
                onPress={() => {
                  seekTo(startMs / 1000);
                  setSeconds(startMs / 1000);
                }}
                style={({ pressed }) => [
                  styles.beat,
                  (pressed || selected) && { backgroundColor: theme.backgroundSelected },
                ]}>
                <ThemedText type="subheadline" style={styles.time}>
                  {time}
                </ThemedText>
                <ThemedText
                  type={selected ? 'subheadlineEmphasized' : 'subheadline'}
                  style={styles.name}>
                  {title}
                </ThemedText>
                {selected && (
                  <Icon name="checkmark.circle.fill" size={21} tintColor={theme.accent} />
                )}
              </Pressable>
            );
          }}
        />
      )}
      <PrimaryButton
        disabled={!ready}
        busy={!ready}
        icon={isPlaying ? 'pause.fill' : 'play.fill'}
        label={isPlaying ? 'Pause' : 'Play'}
        onPress={togglePlay}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', gap: Spacing.three, paddingHorizontal: Spacing.three },
  message: { flex: 1, justifyContent: 'flex-end', gap: Spacing.three },
  player: { flex: 1, width: '100%', maxWidth: 520, gap: Spacing.three },
  video: { flex: 1, borderRadius: Radius.card, overflow: 'hidden', backgroundColor: '#000' },
  list: { flexGrow: 0, maxHeight: '40%', borderRadius: Radius.card, overflow: 'hidden' },
  beat: {
    minHeight: 48,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    gap: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
  },
  time: { fontVariant: ['tabular-nums'] },
  name: { flex: 1 },
});
