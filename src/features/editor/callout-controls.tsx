import { useState } from 'react';
import { useAnimatedReaction, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import {
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { MaxTextScale } from '@/constants/theme';
import { DEFAULT_CALLOUT_TEXT } from '@/core/media/callout';
import { useTheme } from '@/hooks/use-theme';
import { sampleAt } from '@/features/transcription/overlay-timing';
import type { TimelineCallout } from './callout-timing';
import { formatTime } from './timeline-geometry';

export type Aim = { x: number; y: number };
export type CalloutAppearance = Pick<TimelineCallout, 'type' | 'text'>;

const SHAPES = [
  { type: 'arrow', label: 'Arrow', icon: 'arrow.up.right' },
  { type: 'circle', label: 'Circle', icon: 'circle' },
  { type: 'rectangle', label: 'Rectangle', icon: 'rectangle' },
  { type: 'text', label: 'Text bubble', icon: 'text.bubble' },
] as const;

const DIRECTION = [
  { label: 'Left', dx: -1, dy: 0, icon: 'chevron.left' },
  { label: 'Up', dx: 0, dy: -1, icon: 'chevron.up' },
  { label: 'Down', dx: 0, dy: 1, icon: 'chevron.down' },
  { label: 'Right', dx: 1, dy: 0, icon: 'chevron.right' },
] as const;

/** Icon over label, as on the clip toolbar. Shape choices stay in the same slots when selected. */
function Tool({
  icon,
  label,
  onPress,
  id,
  accessibilityLabel,
  checked,
  destructive,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  id?: string;
  accessibilityLabel?: string;
  checked?: boolean;
  destructive?: boolean;
}) {
  const theme = useTheme();
  const color = checked ? theme.background : destructive ? theme.accent : theme.text;
  return (
    <Pressable
      accessibilityRole={checked === undefined ? 'button' : 'radio'}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={checked === undefined ? undefined : { checked }}
      testID={id}
      onPress={onPress}
      style={({ pressed }) => [
        styles.tool,
        checked && { backgroundColor: theme.text },
        pressed && styles.pressed,
      ]}>
      <Icon name={icon} size={20} weight={checked ? 'semibold' : 'medium'} tintColor={color} />
      <Text maxFontSizeMultiplier={MaxTextScale} style={[styles.toolLabel, { color }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** Mirrors the editor's round cancel and checkmark controls for caption entry. */
function Command({
  done,
  label,
  onPress,
  id,
}: {
  done?: boolean;
  label: string;
  onPress: () => void;
  id?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.command,
        { backgroundColor: done ? theme.text : theme.backgroundElement },
        pressed && styles.pressed,
      ]}>
      <Icon
        name={done ? 'checkmark' : 'xmark'}
        size={18}
        weight="semibold"
        tintColor={done ? theme.background : theme.text}
      />
    </Pressable>
  );
}

export function PlacementControls({
  follow,
  aim,
  setAim,
  onPlace,
  onCancel,
}: {
  follow: boolean;
  aim: Aim | null;
  setAim: (aim: Aim) => void;
  onPlace: (aim: Aim) => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.panel} onAccessibilityEscape={onCancel}>
      <Text
        accessibilityLiveRegion="polite"
        maxFontSizeMultiplier={MaxTextScale}
        style={[styles.status, { color: theme.text }]}>
        {follow
          ? 'Tap the target to follow from this frame.'
          : 'Tap the part of the video you want to highlight.'}
      </Text>
      {aim && (
        <View style={styles.row}>
          {DIRECTION.map(({ label, icon, dx, dy }) => (
            <Tool
              key={label}
              icon={icon}
              label={label}
              accessibilityLabel={'Move target ' + label.toLowerCase()}
              onPress={() =>
                setAim({
                  x: Math.max(0, Math.min(1, aim.x + dx * 0.05)),
                  y: Math.max(0, Math.min(1, aim.y + dy * 0.05)),
                })
              }
            />
          ))}
        </View>
      )}
      <View style={styles.commandRow}>
        <Command label="Cancel placement" onPress={onCancel} id="callout.placement.cancel" />
        {aim ? (
          <Command
            done
            label={follow ? 'Follow this target' : 'Place callout'}
            onPress={() => onPlace(aim)}
            id="callout.placement.done"
          />
        ) : (
          <Tool label="Aim with buttons" icon="scope" onPress={() => setAim({ x: 0.5, y: 0.5 })} />
        )}
      </View>
    </View>
  );
}

/** Update the status label only when the displayed confidence or tracking state changes. */
function FollowStatus({ arrow, timeMs }: { arrow: TimelineCallout; timeMs: SharedValue<number> }) {
  const theme = useTheme();
  const hint = 'Scrub inside the spotlight to inspect tracking';
  const [label, setLabel] = useState(hint);
  const { samples, startMs, endMs, terminalLossMs } = arrow;
  const reviewEndMs = arrow.reviewEndMs ?? endMs;
  useAnimatedReaction(
    () => {
      const ms = timeMs.get();
      const sample = samples && ms >= startMs && ms < reviewEndMs ? sampleAt(samples, ms) : null;
      if (!sample) return hint;
      const score = `${Math.round(sample.confidence * 100)}% confidence`;
      if (sample.locked) return `Following target · ${score}`;
      if (terminalLossMs !== undefined && ms >= terminalLossMs)
        return `Lost target · ${score} · ${ms >= endMs ? 'spotlight ended' : 'spotlight hidden'}`;
      return `Lost target · ${score} · ${sample.visible ? 'holding position' : 'outside crop'}`;
    },
    (next, prev) => {
      if (next !== prev) scheduleOnRN(setLabel, next);
    },
    [samples, startMs, endMs, reviewEndMs, terminalLossMs, timeMs],
  );
  return (
    <Text
      testID="callout.follow.confidence"
      maxFontSizeMultiplier={MaxTextScale}
      style={[styles.status, { color: theme.text }]}>
      {label}
    </Text>
  );
}

/** Show a tracked frame boundary to the nearest hundredth in the inspector. */
function spotlightTime(ms: number) {
  const hundredths = Math.round(ms / 10);
  return formatTime(hundredths * 10) + (hundredths % 10);
}

export function CalloutControls({
  arrow,
  timeMs,
  tracking,
  onFollow,
  onFreeze,
  onReview,
  onCancelTracking,
  analyzing,
  appearance,
  onPreviewAppearance,
  onFinishAppearance,
  onTrim,
  onRemove,
  onMove,
  onDone,
}: {
  arrow: TimelineCallout;
  timeMs: SharedValue<number>;
  tracking: boolean;
  onFollow: () => void;
  onFreeze: () => void;
  onReview: () => void;
  onCancelTracking: () => void;
  analyzing: boolean;
  appearance: CalloutAppearance | null;
  onPreviewAppearance: (next: CalloutAppearance) => void;
  onFinishAppearance: (save: boolean) => void;
  onTrim: (side: 'startMs' | 'endMs') => void;
  onRemove: () => void;
  onMove: () => void;
  onDone: () => void;
}) {
  const theme = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const wide = width / Math.min(fontScale, MaxTextScale) >= 280;
  if (appearance) {
    const finish = (save: boolean) => {
      Keyboard.dismiss();
      onFinishAppearance(save);
    };
    return (
      <View
        style={styles.panel}
        testID="callout.shape.panel"
        onAccessibilityEscape={() => finish(false)}>
        <View
          style={[styles.shapeGroup, { backgroundColor: theme.backgroundElement }]}
          accessibilityRole="radiogroup"
          accessibilityLabel="Callout shape">
          {SHAPES.map(({ type, label, icon }) => (
            <View key={type} style={wide ? styles.quarter : styles.half}>
              <Tool
                icon={icon}
                label={label}
                checked={appearance.type === type}
                id={'callout.shape.' + type}
                onPress={() => {
                  if (type !== 'text') Keyboard.dismiss();
                  onPreviewAppearance({ ...appearance, type });
                }}
              />
            </View>
          ))}
        </View>
        {appearance.type === 'text' && (
          <TextInput
            testID="callout.shape.textInput"
            accessibilityLabel="Bubble text"
            value={appearance.text ?? ''}
            onChangeText={(text) => onPreviewAppearance({ ...appearance, text })}
            placeholder={DEFAULT_CALLOUT_TEXT}
            placeholderTextColor={theme.textSecondary}
            maxLength={160}
            returnKeyType="done"
            onSubmitEditing={() => finish(true)}
            style={[styles.input, { backgroundColor: theme.backgroundElement, color: theme.text }]}
          />
        )}
        <View style={styles.commandRow}>
          <Command
            label="Cancel shape changes"
            id="callout.shape.cancel"
            onPress={() => finish(false)}
          />
          <Command
            done
            label="Done editing shape"
            id="callout.shape.done"
            onPress={() => finish(true)}
          />
        </View>
      </View>
    );
  }

  if (tracking)
    return (
      <View style={styles.panel} onAccessibilityEscape={onCancelTracking}>
        <Text accessibilityLiveRegion="polite" style={[styles.status, { color: theme.text }]}>
          Following target across frames…
        </Text>
        <Command label="Cancel tracking" id="callout.follow.cancel" onPress={onCancelTracking} />
      </View>
    );
  return (
    <View style={styles.panel} testID="callout.controls">
      <Text
        accessibilityLiveRegion="polite"
        maxFontSizeMultiplier={MaxTextScale}
        style={[styles.status, { color: theme.textSecondary }]}>
        {arrow.samples
          ? `Spotlight · ${spotlightTime(arrow.startMs)} – ${spotlightTime(arrow.endMs)}`
          : `${analyzing ? 'Finding the callout end…' : 'Callout'} · ${formatTime(arrow.startMs)} – ${formatTime(arrow.endMs)}`}
      </Text>
      {arrow.samples && <FollowStatus arrow={arrow} timeMs={timeMs} />}
      <View style={styles.row}>
        <Tool
          label="Start here"
          icon="arrow.left.to.line"
          accessibilityLabel="Start callout at playhead"
          onPress={() => onTrim('startMs')}
        />
        <Tool
          label="End here"
          icon="arrow.right.to.line"
          accessibilityLabel="End callout at playhead"
          onPress={() => onTrim('endMs')}
        />
        <Tool
          label={arrow.samples ? 'Retarget' : 'Follow target'}
          icon="scope"
          id="callout.follow"
          onPress={onFollow}
        />
        {!!arrow.review?.length && (
          <Tool
            label="Review loss"
            accessibilityLabel={`Review next lost target interval, ${arrow.review.length} to review`}
            icon="exclamationmark.triangle.fill"
            id="callout.follow.review"
            onPress={onReview}
          />
        )}
      </View>
      <View style={styles.row}>
        <Tool
          label="Shape"
          icon={SHAPES.find((s) => s.type === arrow.type)!.icon}
          id="callout.shape"
          onPress={() => onPreviewAppearance({ type: arrow.type, text: arrow.text })}
        />
        {arrow.samples ? (
          <Tool
            label="Stop follow"
            accessibilityLabel="Stop following and keep this position"
            icon="pause.fill"
            onPress={onFreeze}
          />
        ) : (
          <Tool label="Move" icon="arrow.up.and.down.and.arrow.left.and.right" onPress={onMove} />
        )}
        <Command done label="Done editing callout" onPress={onDone} id="callout.done" />
        <Tool label="Remove" icon="trash" destructive onPress={onRemove} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { width: '100%', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4 },
  status: { fontSize: 13, textAlign: 'center', fontVariant: ['tabular-nums'] },
  row: {
    width: '100%',
    maxWidth: 460,
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-evenly',
    alignItems: 'center',
    gap: 4,
  },
  tool: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 5,
    paddingVertical: 4,
    gap: 3,
  },
  toolLabel: { fontSize: 11, fontWeight: '500', textAlign: 'center' },
  commandRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  command: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
  shapeGroup: {
    width: '100%',
    maxWidth: 420,
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 3,
    borderRadius: 13,
  },
  quarter: { width: '25%' },
  half: { width: '50%' },
  input: {
    width: '100%',
    maxWidth: 420,
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    fontSize: 16,
  },
});
