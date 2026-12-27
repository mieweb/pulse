import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  I18nManager,
  ScrollView,
  useWindowDimensions,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Icon, type IconName } from '@/components/icon';
import { Accent, MaxTextScale } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { CommandButton } from './editor-controls';
import type { useVoiceover } from './use-voiceover';

export const VOICEOVER_CONTROLS_HEIGHT = 160;
const PREVIEW_MUTED = 'Preview audio temporarily muted';

/** Keep touch release events separate from the standard Start/Stop activation. */
export function voiceoverRecordingActions() {
  let held = false;
  return {
    resetHold: () => {
      held = false;
    },
    forVoiceover: (
      voiceover: Pick<
        ReturnType<typeof useVoiceover>,
        'phase' | 'mixBusy' | 'press' | 'release' | 'stillId'
      >,
      extendBeat = !!voiceover.stillId,
    ) => {
      const { phase, mixBusy, press, release } = voiceover;
      const recording = phase === 'starting' || phase === 'recording';
      const cancelStartup = extendBeat && phase === 'starting';
      const waiting = phase === 'preparing' || phase === 'saving';
      const disabled = !recording && (phase !== 'ready' || mixBusy);
      const toggleText = cancelStartup ? 'Cancel' : recording ? 'Stop' : 'Start';
      const releaseHold = () => {
        if (!held) return;
        held = false;
        release();
      };
      return {
        toggleText,
        hold: {
          onPressIn: () => {
            if (phase !== 'ready' || mixBusy) return;
            held = true;
            press();
          },
          // Use actual release only: Pressability's delayed onPressOut can outlive this take.
          onTouchEnd: releaseHold,
          onTouchCancel: releaseHold,
          disabled,
          // The adjacent Start/Stop button provides standard screen-reader and switch activation.
          accessible: false,
          accessibilityElementsHidden: true,
          importantForAccessibility: 'no-hide-descendants' as const,
          testID: 'voiceover.record',
        },
        toggle: {
          onPress: () => {
            if (disabled) return;
            held = false;
            if (recording) release(cancelStartup);
            else press();
          },
          disabled,
          accessibilityRole: 'button' as const,
          accessibilityLabel: cancelStartup
            ? 'Cancel microphone startup'
            : recording
              ? 'Stop recording narration'
              : 'Start recording narration',
          accessibilityValue: phase === 'recording' ? { text: PREVIEW_MUTED } : undefined,
          accessibilityHint: extendBeat
            ? cancelStartup
              ? 'Discards this attempt and keeps the beat ready for narration.'
              : recording
                ? 'Saves this take and updates the beat’s length.'
                : 'Wait for Recording, then speak. Activate Stop to save the take.'
            : recording
              ? 'Saves this take and pauses the video.'
              : 'Starts narration while the video plays. Activate Stop to save this take and pause.',
          accessibilityState: { busy: waiting || cancelStartup, disabled },
          testID: 'voiceover.toggle',
        },
      };
    },
  };
}

export function VoiceoverControls({
  voiceover,
  extendBeat,
  onToggleExtendBeat,
  onMuteTake,
  onDone,
  onTranscript,
}: {
  voiceover: ReturnType<typeof useVoiceover>;
  extendBeat: boolean;
  onToggleExtendBeat: () => void;
  onMuteTake?: (takeId: string) => void;
  onDone: () => void;
  onTranscript: () => void;
}) {
  const theme = useTheme();
  const { phase, busy, error, takes } = voiceover;
  const [recordingActions] = useState(voiceoverRecordingActions);
  useEffect(() => {
    // An interrupted hold may unmount before its touch-cancel event is delivered.
    if (phase === 'preparing' || phase === 'saving' || phase === 'failed')
      recordingActions.resetHold();
  }, [phase, recordingActions]);
  const actions = recordingActions.forVoiceover(voiceover, extendBeat);
  const still = !!voiceover.stillId;
  const recording = phase === 'recording';
  const starting = phase === 'starting';
  const highlightRecording = recording || (!extendBeat && starting);
  const { fontScale, width } = useWindowDimensions();
  const large = width / fontScale < 290;
  const [toolIndex, setToolIndex] = useState(0);
  const historyActions = [
    {
      label: 'Undo',
      accessibilityLabel: 'Undo narration take',
      icon: 'arrow.uturn.backward' as const,
      id: 'voiceover.undo',
      run: voiceover.undo,
      disabled: !voiceover.canUndo,
    },
    ...(voiceover.hasRedo
      ? [
          {
            label: 'Redo',
            accessibilityLabel: 'Redo narration take',
            icon: 'arrow.uturn.forward' as const,
            id: 'voiceover.redo',
            run: voiceover.redo,
            disabled: !voiceover.canRedo,
          },
        ]
      : []),
  ];
  const historyButtons = historyActions.map(
    ({ label, accessibilityLabel, icon, id, run, disabled }) =>
      large ? (
        <CommandButton
          key={id}
          label={accessibilityLabel}
          icon={icon}
          testID={id}
          onPress={run}
          disabled={disabled}
        />
      ) : (
        <PanelCell
          key={id}
          icon={icon}
          label={voiceover.hasRedo ? label : 'Undo take'}
          onPress={run}
          disabled={disabled}
          accessibilityLabel={accessibilityLabel}
          testID={id}
        />
      ),
  );
  const announcement = error || voiceover.notice;
  useEffect(() => {
    if (Platform.OS === 'ios' && announcement)
      AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]);
  const timingChoice = (thisBeat: boolean) => {
    const selected = thisBeat === extendBeat;
    const label = thisBeat ? 'This beat' : 'Across beats';
    return (
      <Pressable
        testID={thisBeat ? 'voiceover.thisBeat' : 'voiceover.acrossBeats'}
        accessibilityRole="radio"
        accessibilityLabel={label}
        accessibilityHint={
          thisBeat
            ? 'Matches a whole photo to your take or holds the last video frame while you speak.'
            : 'Records from the playhead across cuts without changing beat lengths.'
        }
        accessibilityState={{ checked: selected, disabled: busy }}
        disabled={busy}
        onPress={() => {
          if (!selected) onToggleExtendBeat();
        }}
        style={({ pressed }) => [
          styles.cell,
          styles.choice,
          selected && { backgroundColor: theme.text },
          (busy || pressed) && styles.dim,
        ]}>
        <Text
          maxFontSizeMultiplier={MaxTextScale}
          numberOfLines={2}
          adjustsFontSizeToFit
          style={[
            styles.cellLabel,
            styles.choiceLabel,
            { color: selected ? theme.background : theme.text },
          ]}>
          {label}
        </Text>
      </Pressable>
    );
  };
  // A labeled alternative for short or overlapping takes, when the speaker is hard to reach.
  const selected = takes.find((take) => take.id === voiceover.selectedTakeId);
  const muteTool = {
    value: undefined,
    id: 'voiceover.selectedMute',
    label: selected?.muted ? 'Unmute take' : 'Mute take',
    disabled: !selected || !onMuteTake || busy,
    run: () => selected && onMuteTake?.(selected.id),
  };
  // Page the secondary tools at large text sizes. The recording choice and the
  // Start/Stop and Done buttons stay in place when tools change.
  const tools = [
    ...(!extendBeat
      ? [
          {
            label: 'Fit to beat',
            value: voiceover.fitEnabled,
            id: 'voiceover.fit',
            run: () => voiceover.setFitEnabled(!voiceover.fitEnabled),
          },
        ]
      : []),
    { label: 'Transcript', id: 'voiceover.transcript', run: onTranscript },
    ...(takes.length ? [muteTool] : []),
    {
      label: 'Undo take',
      id: 'voiceover.undo',
      run: voiceover.undo,
      disabled: !voiceover.canUndo,
    },
  ];
  const tool = tools[toolIndex % tools.length];
  const enabled = tool.disabled === undefined ? !busy : !tool.disabled;
  const liveMessage = recording
    ? large
      ? `Recording… · ${PREVIEW_MUTED}`
      : PREVIEW_MUTED
    : large && extendBeat && starting && 'Starting microphone…';
  const takeHint = still
    ? 'The still lasts as long as your take. Record again to replace it.'
    : extendBeat
      ? 'Keep speaking past the end to hold the final frame.'
      : `${takes.length} ${takes.length === 1 ? 'take' : 'takes'} · Record inside a take to replace its ending`;
  const message = error || liveMessage || voiceover.notice || (!large && takeHint);
  const holdText = large
    ? 'Hold'
    : phase === 'preparing'
      ? 'Preparing…'
      : phase === 'saving'
        ? 'Saving…'
        : starting
          ? 'Starting…'
          : recording
            ? 'Recording…'
            : 'Hold to record';
  return (
    <View style={styles.root}>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Narration timing"
        style={[styles.timing, { backgroundColor: theme.backgroundElement }]}>
        {timingChoice(true)}
        {timingChoice(false)}
      </View>
      {large ? (
        <View style={styles.centerRow}>
          <CommandButton
            label="Previous narration tool"
            icon={I18nManager.isRTL ? 'chevron.right' : 'chevron.left'}
            onPress={() => setToolIndex((toolIndex + tools.length - 1) % tools.length)}
          />
          {tool.id === 'voiceover.undo' && voiceover.hasRedo ? (
            historyButtons
          ) : (
            <Pressable
              testID={tool.id}
              accessibilityRole={tool.value === undefined ? 'button' : 'switch'}
              accessibilityLabel={tool.label}
              accessibilityState={{ disabled: !enabled, checked: tool.value }}
              disabled={!enabled}
              onPress={tool.run}
              style={[styles.largeTool, !enabled && styles.dim]}>
              <Text
                maxFontSizeMultiplier={MaxTextScale}
                style={[styles.largeLabel, { color: theme.text }]}>
                {tool.label}
                {tool.value === undefined ? '' : tool.value ? ' · On' : ' · Off'}
              </Text>
            </Pressable>
          )}
          <CommandButton
            label="Next narration tool"
            icon={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
            onPress={() => setToolIndex((toolIndex + 1) % tools.length)}
          />
        </View>
      ) : (
        <View style={styles.cells}>
          {historyButtons}
          {!extendBeat && (
            <PanelCell
              label={`Fit to beat · ${voiceover.fitEnabled ? 'On' : 'Off'}`}
              onPress={() => voiceover.setFitEnabled(!voiceover.fitEnabled)}
              disabled={busy}
              accessibilityRole="switch"
              accessibilityLabel="Fit narration to end of starting beat"
              checked={voiceover.fitEnabled}
              testID="voiceover.fit"
            />
          )}
          {takes.length > 0 && (
            <PanelCell
              label={muteTool.label}
              onPress={muteTool.run}
              disabled={muteTool.disabled}
              testID={muteTool.id}
            />
          )}
          <PanelCell
            label="Transcript"
            onPress={onTranscript}
            disabled={busy}
            testID="voiceover.transcript"
          />
        </View>
      )}
      <View style={styles.recordingRow}>
        {phase === 'failed' ? (
          <Pressable
            testID="voiceover.retry"
            onPress={voiceover.retry}
            accessibilityRole="button"
            accessibilityLabel="Retry narration"
            accessibilityHint={error ?? undefined}
            style={[styles.record, styles.shortcut, { backgroundColor: theme.backgroundElement }]}>
            <Text
              maxFontSizeMultiplier={MaxTextScale}
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.recordText, { color: theme.text }]}>
              Retry
            </Text>
          </Pressable>
        ) : (
          <>
            <Pressable
              {...actions.hold}
              style={[
                styles.record,
                large ? styles.command : styles.shortcut,
                { backgroundColor: highlightRecording ? Accent : theme.text },
              ]}>
              {!large &&
                (phase === 'preparing' || phase === 'saving' ? (
                  <ActivityIndicator size="small" color={theme.background} />
                ) : (
                  <Icon
                    name="mic.fill"
                    size={20}
                    tintColor={highlightRecording ? '#fff' : theme.background}
                  />
                ))}
              <Text
                maxFontSizeMultiplier={MaxTextScale}
                numberOfLines={1}
                adjustsFontSizeToFit
                style={[
                  styles.recordText,
                  { color: highlightRecording ? '#fff' : theme.background },
                ]}>
                {holdText}
              </Text>
            </Pressable>
            <Pressable
              {...actions.toggle}
              style={[
                styles.record,
                styles.command,
                { backgroundColor: highlightRecording ? Accent : theme.backgroundElement },
                actions.toggle.disabled && styles.dim,
              ]}>
              {large && (phase === 'preparing' || phase === 'saving') ? (
                <ActivityIndicator
                  accessibilityLabel={phase === 'saving' ? 'Saving take' : 'Preparing microphone'}
                />
              ) : (
                <Text
                  maxFontSizeMultiplier={MaxTextScale}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={[styles.recordText, { color: highlightRecording ? '#fff' : theme.text }]}>
                  {actions.toggleText}
                </Text>
              )}
            </Pressable>
          </>
        )}
        <Pressable
          testID="voiceover.done"
          accessibilityRole="button"
          accessibilityLabel="Done recording narration"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          onPress={onDone}
          style={[
            styles.record,
            styles.command,
            { backgroundColor: theme.backgroundElement },
            busy && styles.dim,
          ]}>
          <Text
            maxFontSizeMultiplier={MaxTextScale}
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.recordText, { color: theme.text }]}>
            Done
          </Text>
        </Pressable>
      </View>
      {!!message && (
        <ScrollView style={styles.message}>
          <Text
            maxFontSizeMultiplier={MaxTextScale}
            accessibilityLiveRegion="polite"
            style={[
              styles.hint,
              !!error && styles.error,
              { color: recording || error ? theme.text : theme.textSecondary },
            ]}>
            {message}
          </Text>
        </ScrollView>
      )}
    </View>
  );
}

/** Android's minimum touch target is 48 dp; iOS's is 44 pt. */
const TARGET = Platform.OS === 'android' ? 48 : 44;

/** One of the panel's equal cells: an optional icon above a label that spans the cell. */
function PanelCell({
  icon,
  label,
  onPress,
  disabled,
  accessibilityRole = 'button',
  accessibilityLabel,
  checked,
  testID,
}: {
  icon?: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityRole?: 'button' | 'switch';
  accessibilityLabel?: string;
  checked?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled, checked }}
      testID={testID}
      style={({ pressed }) => [styles.cell, (disabled || pressed) && styles.dim]}>
      {icon && <Icon name={icon} size={17} tintColor={theme.text} style={styles.cellIcon} />}
      <Text
        maxFontSizeMultiplier={MaxTextScale}
        numberOfLines={2}
        adjustsFontSizeToFit
        style={[styles.cellLabel, { color: theme.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  centerRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  largeTool: { flexShrink: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  largeLabel: { fontSize: 15, textAlign: 'center', fontWeight: '600' },
  root: { paddingHorizontal: 16, gap: 4 },
  cells: { flexDirection: 'row', alignItems: 'stretch' },
  timing: { flexDirection: 'row', borderRadius: 16 },
  choice: { borderRadius: 16 },
  choiceLabel: { fontWeight: '600' },
  cell: {
    flex: 1,
    minHeight: TARGET,
    paddingHorizontal: 4,
    alignItems: 'stretch',
    justifyContent: 'center',
    gap: 2,
  },
  cellIcon: { alignSelf: 'center' },
  // Stretched across the cell (wider than the text it holds) and centred in it.
  cellLabel: { fontSize: 13, textAlign: 'center' },
  recordingRow: { flexDirection: 'row', alignItems: 'stretch', justifyContent: 'center', gap: 6 },
  shortcut: { flex: 1.7 },
  command: { flex: 1 },
  record: {
    minHeight: TARGET,
    borderRadius: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
  recordText: { fontSize: 15, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  message: { maxHeight: 78, flexGrow: 0 },
  hint: { fontSize: 11, textAlign: 'center' },
  error: { fontSize: 13, fontWeight: '500' },
  dim: { opacity: 0.35 },
});
