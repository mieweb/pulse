import { Pressable, StyleSheet, Text } from 'react-native';

import { GlassPill } from '@/components/glass-pill';
import { Spacing } from '@/constants/theme';
import type { BeatWarning } from '@/core/tutor';

/** A stopped shutter can still be flushing the file, or be starting another take. */
export function queuedLessonAction({
  leaving,
  recording,
  saved,
  ready,
}: {
  leaving: boolean;
  recording: boolean;
  saved: boolean;
  ready: boolean;
}) {
  if (leaving) return 'cancel';
  if (recording) return 'wait';
  if (!saved) return 'cancel';
  return ready ? 'play' : 'wait';
}

export function RecordingWarning({
  warning,
  recording,
  queued,
  onPress,
}: {
  warning: NonNullable<BeatWarning>;
  recording: boolean;
  queued: boolean;
  onPress: () => void;
}) {
  const title = warning === 'long' ? 'Trim later' : 'Keep it short';
  const hint = queued
    ? 'Cancel the lesson and keep recording'
    : recording
      ? 'Play The shorter letter after recording stops'
      : 'Play The shorter letter';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        queued ? 'Lesson queued after recording. Cancel' : `${title}. Why shorter?`
      }
      accessibilityHint={hint}
      accessibilityState={{ selected: queued }}
      style={styles.target}
      onPress={onPress}>
      <GlassPill style={styles.pill} tintColor="rgba(15,15,15,0.85)">
        <Text style={styles.label} maxFontSizeMultiplier={1.3}>
          {queued ? (
            'Lesson after recording · Cancel'
          ) : (
            <>
              <Text style={warning === 'long' ? styles.long : styles.review}>{title}</Text>
              {'  ·  Why shorter?  ▶'}
            </>
          )}
        </Text>
      </GlassPill>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  target: { minHeight: 44, justifyContent: 'center', paddingHorizontal: Spacing.three },
  pill: { paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, borderRadius: 18 },
  label: { fontSize: 14, fontWeight: '600', textAlign: 'center', color: '#fff' },
  long: { color: '#ff7376' },
  review: { color: '#ffcf58' },
});
