import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import type { MenuAction } from '@/components/action-menu';
import { Icon, type IconName } from '@/components/icon';
import { ProgressRing } from '@/components/progress-ring';
import type { EditorView } from '@/db/settings';
import { BatchCount } from '@/features/recorder/batch-count';
import { PlusMenu } from '@/features/recorder/plus-menu';
import { useTheme } from '@/hooks/use-theme';
import { editorAddSections } from './editor-additions';

/** The full touch target around each compact timeline button. */
export const ADD_SIZE = 44;
export const ADD_INSET = 12;

function TrackPill({ pressed, children }: { pressed: boolean; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.trackPill,
        {
          backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement,
          borderColor: theme.border,
        },
      ]}>
      {children}
    </View>
  );
}

/** A fixed 44 pt target beside its track, outside the timeline's scroll and trim gestures. */
export function TrackButton({
  centerY,
  edge = 'start',
  tip,
  icon,
  label,
  hint,
  testID,
  onPress,
  disabled,
  plus,
}: {
  centerY: number;
  edge?: 'start' | 'end';
  tip?: ReactNode;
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
      style={[
        styles.target,
        { position: 'absolute', [edge]: ADD_INSET, top: centerY - ADD_SIZE / 2 },
      ]}>
      {({ pressed }) => (
        <TrackPill pressed={pressed}>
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
          {tip}
        </TrackPill>
      )}
    </Pressable>
  );
}

/** The full Add menu shares the shortcut style and shows import progress while busy. */
export function EditorAddMenu({
  videoActions,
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
  onAddSpotlight?: () => void;
  onOpenVoiceover?: () => void;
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
      sections={editorAddSections(videoActions, onAddSpotlight, onOpenVoiceover)}
      enabled={!busy}
      onOpen={onOpen}
      label={label}
      hint={hint}
      size={ADD_SIZE}
      renderButton={(onPress) => (
        <Pressable
          onPress={onPress}
          disabled={busy}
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
          style={styles.target}>
          {({ pressed }) => (
            <>
              <TrackPill pressed={pressed}>
                {ring != null ? (
                  <ProgressRing
                    progress={ring}
                    size={20}
                    color={theme.text}
                    trackColor={theme.border}
                  />
                ) : busy ? (
                  <ActivityIndicator size="small" color={theme.text} />
                ) : (
                  <Icon name="plus" size={16} weight="semibold" tintColor={theme.text} />
                )}
              </TrackPill>
              {busy && progressCount ? (
                <BatchCount text={progressCount} color={theme.text} background={theme.background} />
              ) : null}
            </>
          )}
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  target: {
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
});
