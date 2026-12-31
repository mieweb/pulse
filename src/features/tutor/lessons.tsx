import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  AppState,
  I18nManager,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Opacity, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDuration } from '@/utils/format';

import { type LessonId, type Shot, lessonDuration, lessonFrame, lessons } from './lessons-data';

export type { LessonId } from './lessons-data';
type Props = { lesson: LessonId; onClose: () => void };

export function TutorLesson({ lesson, onClose }: Props) {
  return (
    <BottomActionSheet onClose={onClose}>
      <LessonPlayer key={lesson} lesson={lesson} onClose={onClose} />
    </BottomActionSheet>
  );
}

/** Use the same player inside an existing sheet, including when retrying a question. */
export function LessonPlayer({
  lesson,
  onClose,
  closeLabel = 'Close lesson',
}: Props & { closeLabel?: string }) {
  const theme = useTheme();
  const { title, shots } = lessons[lesson];
  const total = lessonDuration(lesson);
  const [elapsed, setElapsed] = useState(0);
  const [mode, setMode] = useState<'loading' | 'paused' | 'playing'>('loading');
  const ended = elapsed >= total;
  const playing = mode === 'playing' && !ended;

  useEffect(() => {
    // Let screen reader users step through each beat at their own pace.
    void AccessibilityInfo.isScreenReaderEnabled().then((on) =>
      setMode((current) => (current === 'loading' ? (on ? 'paused' : 'playing') : current)),
    );
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') setMode('paused');
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => setElapsed((time) => time + 1), 1000);
    return () => clearInterval(timer);
  }, [playing]);

  const { index, shot, previous, next } = lessonFrame(lesson, elapsed);
  const toggle = () => {
    if (ended) setElapsed(0);
    setMode(playing ? 'paused' : 'playing');
  };
  const step = (time: number | null) => {
    if (time === null) return;
    setMode('paused');
    setElapsed(time);
    const target = lessonFrame(lesson, time).shot;
    AccessibilityInfo.announceForAccessibility(`${target.headline}. ${target.caption}`);
  };

  return (
    <>
      <ScrollView key={index} style={styles.scroll} contentContainerStyle={styles.content}>
        <ThemedText type="title2" accessibilityRole="header">
          {title}
        </ThemedText>
        <Example shot={shot} />
      </ScrollView>
      <View
        style={styles.timeline}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Lesson playback"
        accessibilityValue={{
          min: 0,
          max: total,
          now: elapsed,
          text: `Beat ${index + 1} of ${shots.length}`,
        }}>
        <View style={[styles.rail, styles.grow, { backgroundColor: theme.backgroundSelected }]}>
          <View
            style={[
              styles.fill,
              { width: `${(100 * elapsed) / total}%`, backgroundColor: theme.accent },
            ]}
          />
        </View>
        <ThemedText type="footnote" themeColor="textSecondary" style={styles.clock}>
          {formatDuration(elapsed * 1000)} / {formatDuration(total * 1000)}
        </ThemedText>
      </View>
      <View style={styles.controls}>
        <StepButton previous disabled={previous === null} onPress={() => step(previous)} />
        <PrimaryButton
          style={styles.grow}
          label={ended ? 'Replay' : playing ? 'Pause' : 'Play'}
          icon={ended ? 'arrow.counterclockwise' : playing ? 'pause.fill' : 'play.fill'}
          onPress={toggle}
        />
        <StepButton disabled={next === null} onPress={() => step(next)} />
      </View>
      <PrimaryButton variant="card" label={closeLabel} onPress={onClose} />
    </>
  );
}

function StepButton({
  previous = false,
  disabled,
  onPress,
}: {
  previous?: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={previous ? 'Previous beat' : 'Next beat'}
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.step,
        { backgroundColor: theme.backgroundElement },
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}>
      <Icon
        name={previous !== I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
        size={20}
        tintColor={theme.text}
      />
    </Pressable>
  );
}

const images = {
  paused: require('./examples/upload-paused.jpg'),
  resumed: require('./examples/upload-resumed.jpg'),
  preview: require('./examples/upload-preview.jpg'),
};

function Example({ shot }: { shot: Shot }) {
  const theme = useTheme();
  const { uploadPercent, beats, image } = shot;
  return (
    <View
      style={[styles.example, { backgroundColor: theme.backgroundElement }]}
      accessible
      accessibilityLiveRegion="polite">
      {!image && <Icon name={shot.icon} size={36} tintColor={theme.accent} />}
      <ThemedText type="headline" style={styles.center}>
        {shot.headline}
      </ThemedText>
      {image && (
        <Image
          accessible={false}
          source={images[image]}
          resizeMode="contain"
          style={image === 'preview' ? styles.preview : styles.frame}
        />
      )}
      {uploadPercent != null && (
        <View style={styles.timeline}>
          <View
            style={[styles.rail, styles.upload, styles.grow, { backgroundColor: theme.border }]}>
            <View
              style={[styles.fill, { width: `${uploadPercent}%`, backgroundColor: theme.text }]}
            />
          </View>
          <ThemedText type="subheadlineEmphasized" style={styles.clock}>
            {uploadPercent}%
          </ThemedText>
        </View>
      )}
      {beats && (
        <View style={styles.strip}>
          {beats.map((beat, index) => (
            <View key={index} style={[styles.beat, { backgroundColor: theme.card }]}>
              <ThemedText type="footnote" style={styles.center}>
                {beat}
              </ThemedText>
            </View>
          ))}
        </View>
      )}
      <ThemedText style={styles.center}>{shot.caption}</ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { flexShrink: 1, flexGrow: 0 },
  content: { gap: Spacing.three },
  grow: { flex: 1 },
  center: { textAlign: 'center' },
  example: {
    gap: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 244,
    padding: Spacing.three,
    borderRadius: Radius.card,
  },
  frame: { width: '100%', height: 240, borderRadius: Radius.row },
  preview: { width: '100%', height: 88 },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one, justifyContent: 'center' },
  beat: {
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.three,
    borderRadius: Radius.row,
  },
  timeline: { flexDirection: 'row', gap: Spacing.two, alignItems: 'center', alignSelf: 'stretch' },
  rail: { height: 4, borderRadius: 5, overflow: 'hidden' },
  upload: { height: 10 },
  fill: { height: '100%', borderRadius: 5 },
  clock: { fontVariant: ['tabular-nums'] },
  controls: { flexDirection: 'row', gap: Spacing.two, justifyContent: 'center' },
  step: {
    minHeight: 48,
    minWidth: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.button,
  },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
