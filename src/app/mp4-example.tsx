import { useEvent, useEventListener } from 'expo';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { useIsFocused } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useExportPlayback } from '@/features/export/use-export-playback';
import { CloseButton } from '@/features/recorder/close-button';
import { useTheme } from '@/hooks/use-theme';
import { activeBeat, exampleBeats, type ExampleBeat } from '@/shell/standalone/example-beats';
import { closeToHome } from '@/shell/standalone/navigation';
import { formatDuration } from '@/utils/format';

type Example = { uri: string; beats: ExampleBeat[] };

// The link can only play the small, public example shipped with this build.
async function loadExample(): Promise<Example> {
  const [asset] = await Asset.loadAsync(require('../../pages/examples/pulse-beats/example.mp4'));
  if (!asset.localUri) throw new Error('Missing bundled example.');
  const bytes = await new File(asset.localUri).bytes();
  return { uri: asset.localUri, beats: exampleBeats(bytes) };
}

export default function ExampleRoute() {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const [example, setExample] = useState<Example | 'error'>();
  useEffect(() => {
    if (!example) void loadExample().then(setExample, () => setExample('error'));
  }, [example]);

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
        Pulse MP4 example
      </ThemedText>
      {example === 'error' ? (
        <View style={styles.message}>
          <ThemedText accessibilityRole="alert">Couldn’t open the example.</ThemedText>
          <PrimaryButton label="Try again" onPress={() => setExample(undefined)} />
        </View>
      ) : example ? (
        <Player {...example} onError={() => setExample('error')} />
      ) : (
        <ActivityIndicator style={styles.message} accessibilityLabel="Loading example" />
      )}
      <CloseButton onClose={closeToHome} label="Close example" />
    </View>
  );
}

function Player({ uri, beats, onError }: Example & { onError: () => void }) {
  const theme = useTheme();
  const focused = useIsFocused();
  const player = useVideoPlayer(uri, (p) => {
    p.timeUpdateEventInterval = 0.2;
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [rate, setRate] = useState(1);
  const { isPlaying, togglePlay, seekTo } = useExportPlayback(player, !focused, rate, setRate);
  const [current, setCurrent] = useState(0);
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    setCurrent(activeBeat(beats, currentTime));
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
      <View style={[styles.list, { backgroundColor: theme.card }]}>
        {beats.map(({ title, startMs }, index) => {
          const selected = current === index;
          const time = formatDuration(startMs);
          return (
            <Pressable
              key={startMs}
              accessibilityRole="button"
              accessibilityLabel={`Beat ${index + 1}, ${title}, ${time}`}
              accessibilityState={{ selected, disabled: !ready }}
              disabled={!ready}
              onPress={() => {
                seekTo(startMs / 1000);
                setCurrent(index);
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
              {selected && <Icon name="checkmark.circle.fill" size={21} tintColor={theme.accent} />}
            </Pressable>
          );
        })}
      </View>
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
  list: { borderRadius: Radius.card, overflow: 'hidden' },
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
