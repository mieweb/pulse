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
import { Accent } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { CommandButton } from './editor-controls';
import type { useVoiceover } from './use-voiceover';

export const VOICEOVER_CONTROLS_HEIGHT = 184;

/** Keep touch release events separate from the standard Start/Stop activation. */
export function voiceoverRecordingActions() {
  let held = false;
  return {
    resetHold: () => {
      held = false;
    },
    forVoiceover: (
      voiceover: Pick<ReturnType<typeof useVoiceover>, 'phase' | 'undoBusy' | 'press' | 'release'>,
    ) => {
      const { phase, undoBusy, press, release } = voiceover;
      const recording = phase === 'starting' || phase === 'recording';
      const waiting = phase === 'preparing' || phase === 'saving';
      const disabled = !recording && (phase !== 'ready' || undoBusy);
      const releaseHold = () => {
        if (!held) return;
        held = false;
        release();
      };
      return {
        hold: {
          onPressIn: () => {
            if (phase !== 'ready' || undoBusy) return;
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
            if (recording) {
              held = false;
              release();
            } else {
              held = false;
              press();
            }
          },
          disabled,
          accessibilityRole: 'button' as const,
          accessibilityLabel: recording ? 'Stop recording voiceover' : 'Start recording voiceover',
          accessibilityHint: recording
            ? 'Saves this take and pauses the video.'
            : 'Starts narration while the video plays. Activate Stop to save this take and pause.',
          accessibilityState: { busy: waiting, disabled },
          testID: 'voiceover.toggle',
        },
      };
    },
  };
}

type RecordingPhase = ReturnType<typeof useVoiceover>['phase'];

/** Start and Stop on a still share a full-width tap target. Canceling startup closes the panel
 * and discards the pending microphone, so it cannot save a nearly empty take. */
export function stillRecordingAction(phase: RecordingPhase) {
  switch (phase) {
    case 'ready':
      return { text: 'Start', label: 'Start recording voiceover', action: 'start' } as const;
    case 'starting':
      return {
        text: 'Starting… Cancel',
        label: 'Cancel microphone startup',
        action: 'cancel',
      } as const;
    case 'recording':
      return {
        text: 'Recording · Stop',
        label: 'Stop recording voiceover',
        action: 'stop',
      } as const;
    case 'saving':
      return { text: 'Saving take…', label: 'Saving take', action: null } as const;
    default:
      return {
        text: 'Preparing microphone…',
        label: 'Preparing microphone',
        action: null,
      } as const;
  }
}

function StillRecordButton({
  voiceover,
  onCancel,
}: {
  voiceover: ReturnType<typeof useVoiceover>;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const { text, label, action } = stillRecordingAction(voiceover.phase);
  const live = action === 'stop';
  const disabled = !action || voiceover.undoBusy;
  return (
    <Pressable
      testID="voiceover.toggle"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={
        action === 'start'
          ? 'Wait for Recording, then speak. Tap Stop to save the take.'
          : undefined
      }
      accessibilityState={{ disabled, busy: !action || action === 'cancel' }}
      disabled={disabled}
      onPress={action === 'cancel' ? onCancel : live ? voiceover.release : voiceover.press}
      style={[
        styles.record,
        styles.stillRecord,
        { backgroundColor: live ? Accent : theme.backgroundElement },
      ]}>
      <Text style={[styles.recordText, { color: live ? '#fff' : theme.text }]}>{text}</Text>
    </Pressable>
  );
}

export function VoiceoverControls({
  voiceover,
  onDone,
  onTranscript,
}: {
  voiceover: ReturnType<typeof useVoiceover>;
  onDone: () => void;
  onTranscript: () => void;
}) {
  const theme = useTheme();
  const { phase, busy, error, takes } = voiceover;
  const recording = phase === 'starting' || phase === 'recording';
  const [recordingActions] = useState(voiceoverRecordingActions);
  useEffect(() => {
    // An interrupted hold may unmount before its touch-cancel event is delivered.
    if (phase === 'preparing' || phase === 'saving' || phase === 'failed')
      recordingActions.resetHold();
  }, [phase, recordingActions]);
  const actions = recordingActions.forVoiceover(voiceover);
  const still = !!voiceover.stillId;
  const stillControl = still && <StillRecordButton voiceover={voiceover} onCancel={onDone} />;
  const { fontScale, width } = useWindowDimensions();
  const large = width / fontScale < 290;
  const [toolIndex, setToolIndex] = useState(0);
  const historyActions = [
    {
      label: 'Undo',
      accessibilityLabel: 'Undo voiceover take',
      icon: 'arrow.uturn.backward' as const,
      id: 'voiceover.undo',
      run: voiceover.undo,
      disabled: !voiceover.canUndo,
    },
    ...(voiceover.hasRedo
      ? [
          {
            label: 'Redo',
            accessibilityLabel: 'Redo voiceover take',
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
  useEffect(() => {
    if (Platform.OS === 'ios' && voiceover.notice)
      AccessibilityInfo.announceForAccessibility(voiceover.notice);
  }, [voiceover.notice]);
  if (large) {
    // Give one tool the full center slot at accessibility sizes. Paging remains possible
    // with a single tap while Start/Stop and Done are always in the same lower row.
    const tools = [
      ...(!still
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
      {
        label: 'Undo take',
        id: 'voiceover.undo',
        run: voiceover.undo,
        disabled: !voiceover.canUndo,
      },
      {
        label: 'Video audio',
        value: !voiceover.sourceMuted,
        id: 'voiceover.mute.source',
        run: () => voiceover.toggleMute('source'),
      },
      {
        label: 'Narration audio',
        value: !voiceover.voiceoverMuted,
        id: 'voiceover.mute.voiceover',
        run: () => voiceover.toggleMute('voiceover'),
      },
    ];
    const tool = tools[toolIndex % tools.length];
    const enabled = tool.disabled === undefined ? !busy : !tool.disabled;
    const message = error || voiceover.notice || (still ? 'Narrate this still' : null);
    return (
      <View style={styles.root}>
        {!!message && (
          <ScrollView style={{ maxHeight: 78, flexGrow: 0 }}>
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.hint, { color: theme.textSecondary }]}>
              {message}
            </Text>
          </ScrollView>
        )}
        <View style={styles.centerRow}>
          <CommandButton
            label="Previous voiceover tool"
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
              <Text style={[styles.largeLabel, { color: theme.text }]}>
                {tool.label}
                {tool.value === undefined ? '' : tool.value ? ' · On' : ' · Off'}
              </Text>
            </Pressable>
          )}
          <CommandButton
            label="Next voiceover tool"
            icon={I18nManager.isRTL ? 'chevron.left' : 'chevron.right'}
            onPress={() => setToolIndex((toolIndex + 1) % tools.length)}
          />
        </View>
        <View style={styles.centerRow}>
          {phase === 'failed' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Retry voiceover"
              onPress={voiceover.retry}
              style={styles.action}>
              <Text style={[styles.largeLabel, { color: theme.text }]}>Retry</Text>
            </Pressable>
          ) : still ? (
            <View style={styles.stillSlot}>{stillControl}</View>
          ) : (
            <>
              <Pressable {...actions.hold} style={styles.action}>
                <Icon name="mic.fill" size={26} tintColor={theme.text} />
              </Pressable>
              <Pressable
                {...actions.toggle}
                style={[styles.record, { backgroundColor: theme.backgroundElement }]}>
                {phase === 'preparing' || phase === 'saving' ? (
                  <ActivityIndicator
                    accessibilityLabel={phase === 'saving' ? 'Saving take' : 'Preparing microphone'}
                  />
                ) : (
                  <Text style={[styles.largeLabel, { color: theme.text }]}>
                    {recording ? 'Stop' : 'Start'}
                  </Text>
                )}
              </Pressable>
            </>
          )}
          <CommandButton
            testID="voiceover.done"
            icon="checkmark"
            label="Done recording voiceover"
            disabled={busy}
            onPress={onDone}
          />
        </View>
      </View>
    );
  }
  // Each control is an equal cell whose label spans the cell and wraps between words, so a
  // label drawn wider than React Native measured it (Android's Bold text draws regular-weight
  // text bolder than it is measured) still fits instead of losing its last letters (#375).
  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <Text style={[styles.title, { color: theme.text }]}>
          {still ? 'Narrate this still' : 'Voiceover'}
        </Text>
        <Pressable
          onPress={onDone}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Done recording voiceover"
          testID="voiceover.done"
          style={styles.done}>
          <Icon name="checkmark" size={22} tintColor={theme.text} />
        </Pressable>
      </View>
      <View style={styles.cells}>
        {historyButtons}
        {(['source', 'voiceover'] as const).map((track) => {
          const muted = track === 'source' ? voiceover.sourceMuted : voiceover.voiceoverMuted;
          const label = track === 'source' ? 'Video audio' : 'Narration';
          return (
            <PanelCell
              key={track}
              icon={muted ? 'speaker.slash.fill' : 'speaker.wave.2.fill'}
              label={label}
              onPress={() => voiceover.toggleMute(track)}
              disabled={busy}
              accessibilityLabel={`${muted ? 'Unmute' : 'Mute'} ${label.toLowerCase()}`}
              selected={muted}
              testID={`voiceover.mute.${track}`}
            />
          );
        })}
      </View>
      <View style={styles.cells}>
        {!still && (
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
        <PanelCell
          label="Transcript"
          onPress={onTranscript}
          disabled={busy}
          testID="voiceover.transcript"
        />
      </View>
      {phase === 'failed' ? (
        <Pressable
          onPress={voiceover.retry}
          accessibilityRole="button"
          accessibilityLabel="Retry voiceover"
          style={[styles.record, { backgroundColor: theme.backgroundElement }]}>
          <Text style={[styles.small, styles.retryText, { color: theme.text }]}>{error} Retry</Text>
        </Pressable>
      ) : still ? (
        stillControl
      ) : (
        <View style={styles.recordingRow}>
          <Pressable
            {...actions.hold}
            style={[
              styles.record,
              styles.shortcut,
              { backgroundColor: recording ? Accent : theme.text },
            ]}>
            {phase === 'preparing' || phase === 'saving' ? (
              <ActivityIndicator size="small" color={theme.background} />
            ) : (
              <Icon name="mic.fill" size={20} tintColor={recording ? '#fff' : theme.background} />
            )}
            <Text style={[styles.recordText, { color: recording ? '#fff' : theme.background }]}>
              {phase === 'preparing'
                ? 'Preparing microphone…'
                : phase === 'saving'
                  ? 'Saving take…'
                  : phase === 'starting'
                    ? 'Starting…'
                    : recording
                      ? 'Recording…'
                      : 'Hold to record'}
            </Text>
          </Pressable>
          <Pressable
            {...actions.toggle}
            style={[
              styles.record,
              styles.toggle,
              { backgroundColor: recording ? Accent : theme.backgroundElement },
              actions.toggle.disabled && styles.dim,
            ]}>
            <Text style={[styles.recordText, { color: recording ? '#fff' : theme.text }]}>
              {recording ? 'Stop' : 'Start'}
            </Text>
          </Pressable>
        </View>
      )}
      <Text accessibilityLiveRegion="polite" style={[styles.hint, { color: theme.textSecondary }]}>
        {error && phase !== 'failed'
          ? error
          : (voiceover.notice ??
            (still
              ? 'The still lasts as long as your take. Record again to replace it.'
              : `${takes.length} ${takes.length === 1 ? 'take' : 'takes'} · Record inside a take to replace its ending`))}
      </Text>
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
  selected,
  checked,
  testID,
}: {
  icon?: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accessibilityRole?: 'button' | 'switch';
  accessibilityLabel?: string;
  selected?: boolean;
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
      accessibilityState={{ disabled: !!disabled, selected, checked }}
      testID={testID}
      style={({ pressed }) => [styles.cell, (disabled || pressed) && styles.dim]}>
      {icon && <Icon name={icon} size={17} tintColor={theme.text} style={styles.cellIcon} />}
      <Text style={[styles.cellLabel, { color: theme.text }]}>{label}</Text>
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
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 28,
  },
  title: { fontSize: 16, fontWeight: '600', flex: 1 },
  done: { width: TARGET, height: TARGET, alignItems: 'center', justifyContent: 'center' },
  cells: { flexDirection: 'row', alignItems: 'stretch' },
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
  action: {
    minHeight: 30,
    paddingHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  small: { fontSize: 12 },
  // Across the button, so the message wraps between words instead of losing letters.
  retryText: { flex: 1, textAlign: 'center' },
  recordingRow: { flexDirection: 'row', gap: 8 },
  shortcut: { flex: 1 },
  stillSlot: { flex: 1 },
  stillRecord: { minHeight: TARGET },
  toggle: { minWidth: 80 },
  record: {
    minHeight: 44,
    borderRadius: 22,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  recordText: { fontSize: 15, fontWeight: '600' },
  hint: { fontSize: 11, textAlign: 'center' },
  dim: { opacity: 0.35 },
});
