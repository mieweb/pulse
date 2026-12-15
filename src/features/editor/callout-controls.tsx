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

export const POINT_DIRECTIONS = [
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
  accessibilityHint,
  checkRole = 'radio',
  checked,
  destructive,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  id?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  checkRole?: 'radio' | 'checkbox';
  checked?: boolean;
  destructive?: boolean;
}) {
  const theme = useTheme();
  const color = checked ? theme.background : destructive ? theme.accent : theme.text;
  return (
    <Pressable
      accessibilityRole={checked === undefined ? 'button' : checkRole}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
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

/** Both modes draw the same spotlight. Only its position over time changes. */
function SpotlightMode({
  follow,
  canTrack,
  onChange,
}: {
  follow: boolean;
  canTrack: boolean;
  onChange: (follow: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={styles.modeGroup}
      accessibilityRole="radiogroup"
      accessibilityLabel="Spotlight movement">
      {(
        [
          { value: true, label: 'Follow target', icon: 'scope' },
          { value: false, label: 'Stay fixed', icon: 'pause.fill' },
        ] as const
      ).map(({ value, label, icon }) => {
        const checked = follow === value;
        const disabled = value && !canTrack;
        const color = checked ? theme.background : theme.text;
        return (
          <Pressable
            key={label}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityHint={disabled ? 'Tracking is unavailable on this device.' : undefined}
            accessibilityState={{ checked, disabled }}
            disabled={disabled}
            testID={value ? 'spotlight.mode.follow' : 'spotlight.mode.fixed'}
            onPress={() => {
              if (!checked) onChange(value);
            }}
            style={({ pressed }) => [
              styles.modeButton,
              { backgroundColor: checked ? theme.text : theme.backgroundElement },
              (pressed || disabled) && styles.pressed,
            ]}>
            <Icon name={icon} size={16} tintColor={color} />
            <Text maxFontSizeMultiplier={MaxTextScale} style={[styles.modeLabel, { color }]}>
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function PlacementRecovery({
  message,
  onKeep,
  onRetry,
  onCancel,
}: {
  message: string;
  onKeep: () => void;
  onRetry: () => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.panel} testID="spotlight.recovery" onAccessibilityEscape={onCancel}>
      <Text
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.status, { color: theme.text }]}>
        Couldn’t follow this target
      </Text>
      <Text
        maxFontSizeMultiplier={MaxTextScale}
        style={[styles.status, { color: theme.textSecondary }]}>
        {message}
      </Text>
      <View style={styles.row}>
        <Command label="Cancel placement" onPress={onCancel} id="callout.placement.cancel" />
        <Tool label="Keep here" icon="pause.fill" onPress={onKeep} id="spotlight.keepHere" />
        <Tool label="Tap again" icon="scope" onPress={onRetry} id="spotlight.tapAgain" />
      </View>
    </View>
  );
}

export function PlacementControls({
  follow,
  canTrack,
  onModeChange,
  aim,
  setAim,
  onPlace,
  onCancel,
}: {
  follow: boolean;
  canTrack: boolean;
  onModeChange?: (follow: boolean) => void;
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
      {onModeChange && (
        <SpotlightMode follow={follow} canTrack={canTrack} onChange={onModeChange} />
      )}
      {aim && (
        <View style={styles.row}>
          {POINT_DIRECTIONS.map(({ label, icon, dx, dy }) => (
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
            label={follow ? 'Follow this target' : 'Place fixed spotlight'}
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
  const { samples, motion, startMs, endMs, terminalLossMs } = arrow;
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
      if (!sample.visible) return `Lost target · ${score} · outside crop`;
      const painted = motion && sampleAt(motion, ms)?.visible;
      return `Lost target · ${score} · ${painted ? 'holding position' : 'spotlight hidden'}`;
    },
    (next, prev) => {
      if (next !== prev) scheduleOnRN(setLabel, next);
    },
    [samples, motion, startMs, endMs, reviewEndMs, terminalLossMs, timeMs],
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
  onKeepLoss,
  onReview,
  onCancelTracking,
  canTrack,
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
  onKeepLoss: (keep: boolean) => void;
  onReview: () => void;
  onCancelTracking: () => void;
  canTrack: boolean;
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
          accessibilityLabel="Spotlight shape">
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
        Spotlight · {spotlightTime(arrow.startMs)} – {spotlightTime(arrow.endMs)}
      </Text>
      {arrow.samples && <FollowStatus arrow={arrow} timeMs={timeMs} />}
      <SpotlightMode
        follow={!!arrow.samples}
        canTrack={canTrack}
        onChange={(follow) => (follow ? onFollow() : onFreeze())}
      />
      <View style={styles.row}>
        <Tool
          label="Start here"
          icon="arrow.left.to.line"
          accessibilityLabel="Start spotlight at playhead"
          onPress={() => onTrim('startMs')}
        />
        <Tool
          label="End here"
          icon="arrow.right.to.line"
          accessibilityLabel="End spotlight at playhead"
          onPress={() => onTrim('endMs')}
        />
        {arrow.samples && (
          <Tool
            label="Keep loss"
            icon={arrow.keepLoss ? 'checkmark.square.fill' : 'square'}
            id="callout.follow.keepLoss"
            checkRole="checkbox"
            checked={arrow.keepLoss === true}
            accessibilityHint="Keep the spotlight visible when its target is temporarily lost for longer than one second."
            onPress={() => onKeepLoss(!arrow.keepLoss)}
          />
        )}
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
          canTrack && <Tool label="Retarget" icon="scope" id="callout.follow" onPress={onFollow} />
        ) : (
          <Tool label="Move" icon="arrow.up.and.down.and.arrow.left.and.right" onPress={onMove} />
        )}
        <Command done label="Done editing spotlight" onPress={onDone} id="callout.done" />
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
  modeGroup: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 4 },
  modeButton: {
    minHeight: 44,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    gap: 6,
  },
  modeLabel: { fontSize: 13, fontWeight: '600' },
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
