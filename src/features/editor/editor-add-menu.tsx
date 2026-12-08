import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import type { MenuAction } from '@/components/action-menu';
import { Icon, type IconName } from '@/components/icon';
import { ProgressRing } from '@/components/progress-ring';
import { Opacity } from '@/constants/theme';
import type { EditorView } from '@/db/settings';
import { BatchCount } from '@/features/recorder/batch-count';
import { PlusMenu } from '@/features/recorder/plus-menu';
import { useTheme } from '@/hooks/use-theme';
import { editorAddSections } from './editor-additions';

/** The "+" circle's diameter: the recorder's, and a full touch target. */
export const ADD_SIZE = 44;

/** A fixed 44 pt target beside its track, outside the timeline's scroll and trim gestures. */
export function TrackButton({
  centerY,
  icon,
  label,
  hint,
  testID,
  onPress,
  disabled,
  plus,
}: {
  centerY: number;
  icon: IconName;
  label: string;
  hint: string;
  testID: string;
  onPress: () => void;
  disabled: boolean;
  plus?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.trackTarget, { top: centerY - ADD_SIZE / 2 }]}>
      {({ pressed }) => (
        <View
          style={[
            styles.trackPill,
            {
              backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement,
              borderColor: theme.border,
            },
          ]}>
          <Icon
            name={icon}
            size={16}
            weight="semibold"
            tintColor={disabled ? theme.textSecondary : theme.text}
          />
          {plus && (
            <Icon
              name="plus"
              size={11}
              weight="bold"
              tintColor={disabled ? theme.textSecondary : theme.text}
            />
          )}
        </View>
      )}
    </Pressable>
  );
}

/**
 * The editor's sticky right-edge "+" adds at this view's playhead position, appending at the end.
 * Drawn like the recorder's "+" (a round 44 pt button with a plus), in the theme's inverted colours so it reads
 * over the clips and the background alike. While selected media is being added it shows a
 * spinner, or a ring once the conversion reports progress, and takes no taps.
 */
export function EditorAddMenu({
  videoActions,
  onAddCallout,
  onAddSpotlight,
  onOpenVoiceover,
  busy,
  progress,
  progressText,
  progressCount,
  view,
  onOpen,
}: {
  videoActions: MenuAction[];
  onAddCallout?: () => void;
  onAddSpotlight?: () => void;
  onOpenVoiceover: () => void;
  /** The "+" was pressed, before the menu opens. */
  onOpen?: () => void;
  busy: boolean;
  progress: number | null;
  /** What it's busy with, read with the progress ("Adding 2 of 5"). */
  progressText?: string;
  /** Shown beside the ring during a media import ("2/5"). */
  progressCount?: string;
  view: EditorView;
}) {
  const theme = useTheme();
  const ring = busy ? progress : null;
  const label = 'Insert at playhead';
  const hint =
    view === 'clips'
      ? 'Adds before the beat in its first half, or after it in its second half. At the midpoint, adds after. At the end, appends a new beat.'
      : 'Adds clips at the playhead, splitting the current clip if needed. At the end, appends a new beat.';
  return (
    <PlusMenu
      sections={editorAddSections(videoActions, onAddCallout, onOpenVoiceover, onAddSpotlight)}
      enabled={!busy}
      onOpen={onOpen}
      label={label}
      hint={hint}
      size={ADD_SIZE}
      renderButton={(onPress) => (
        <Pressable
          onPress={onPress}
          disabled={busy}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={hint}
          accessibilityState={{ busy, disabled: busy }}
          accessibilityValue={
            ring != null
              ? { min: 0, max: 100, now: Math.round(ring * 100), text: progressText }
              : undefined
          }
          testID="editor.addClips"
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: theme.text, borderColor: theme.background },
            pressed && styles.pressed,
          ]}>
          {ring != null ? (
            <ProgressRing progress={ring} color={theme.background} trackColor={theme.border} />
          ) : busy ? (
            <ActivityIndicator size="small" color={theme.background} />
          ) : (
            <Icon name="plus" size={24} weight="medium" tintColor={theme.background} />
          )}
          {busy && progressCount ? (
            <BatchCount text={progressCount} color={theme.text} background={theme.background} />
          ) : null}
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  trackTarget: {
    position: 'absolute',
    start: 12,
    width: ADD_SIZE,
    height: ADD_SIZE,
    justifyContent: 'center',
  },
  trackPill: {
    height: 28,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 2,
  },
  button: {
    width: ADD_SIZE,
    height: ADD_SIZE,
    borderRadius: ADD_SIZE / 2,
    // A ring of the background, so the circle stands off the clip under it.
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: Opacity.pressed },
});
