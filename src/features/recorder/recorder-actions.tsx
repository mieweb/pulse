import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { GlassPill } from '@/components/glass-pill';
import { Icon, type IconName } from '@/components/icon';
import { Accent, Opacity, Spacing } from '@/constants/theme';
import { useTextSizeKey } from '@/hooks/use-text-size-key';

import { RecordingTimer } from './recording-timer';
import { formatCount, formatDuration } from '@/utils/format';
import { photoContents } from './photo-beat';
import type { PhotoVoice, usePhotoNarration } from './use-photo-narration';

type Action = {
  title: string;
  label?: string;
  icon?: IconName;
  onPress?: () => void;
  testID: string;
  primary?: boolean;
  hint?: string;
};

function ActionButton({ title, label, icon, onPress, testID, primary, hint }: Action) {
  const textSize = useTextSizeKey();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !onPress }}
      testID={testID}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        primary && styles.primary,
        !onPress ? styles.disabled : pressed && styles.pressed,
      ]}>
      {icon && (
        <Icon
          name={icon}
          size={18}
          tintColor={primary || icon === 'video.fill' ? Accent : '#fff'}
        />
      )}
      {!!title && (
        <Text
          key={textSize}
          style={[styles.title, primary && styles.dark]}
          maxFontSizeMultiplier={1.3}>
          {title}
        </Text>
      )}
      {hint && (
        <Text style={styles.hint} maxFontSizeMultiplier={1.3}>
          {hint}
        </Text>
      )}
    </Pressable>
  );
}

/** Replaces the idle shutter row. The lens, Close and the button that dismisses it stay put. */
export function RecorderMenu({
  onRecord,
  onEdit,
  onTools,
  onExport,
}: {
  onRecord?: () => void;
  onEdit?: () => void;
  onTools: () => void;
  onExport?: () => void;
}) {
  return (
    <GlassPill style={styles.panel} tintColor="rgba(15,15,15,0.8)">
      <ActionButton
        title="Record video"
        icon="video.fill"
        hint="Tap to start and stop"
        onPress={onRecord}
        testID="recorder.startVideo"
      />
      <View style={styles.divider} />
      <View style={styles.row}>
        <ActionButton
          title="Edit"
          label="Edit clips"
          icon="scissors"
          onPress={onEdit}
          testID="recorder.edit"
        />
        <ActionButton
          title="Tools"
          label="Camera tools"
          icon="slider.horizontal.3"
          onPress={onTools}
          testID="recorder.tools"
        />
        <ActionButton
          title="Export"
          icon="square.and.arrow.up"
          onPress={onExport}
          testID="recorder.export"
        />
      </View>
    </GlassPill>
  );
}

export function StillShortcuts({
  onCapture,
  onNarrate,
}: {
  onCapture?: () => void;
  onNarrate?: () => void;
}) {
  return (
    <View style={[styles.review, styles.shortcuts]}>
      <GlassPill style={styles.pill}>
        <ActionButton
          title="Capture still"
          icon="camera.fill"
          onPress={onCapture}
          testID="recorder.tools.captureStill"
        />
      </GlassPill>
      <GlassPill style={styles.pill}>
        <ActionButton
          title="Capture & narrate"
          label="Capture still and narrate"
          icon="mic.fill"
          onPress={onNarrate}
          testID="recorder.tools.narrateStill"
        />
      </GlassPill>
    </View>
  );
}

type Narration = Omit<ReturnType<typeof usePhotoNarration>, 'voice'>;

export function PhotoVoiceControls({
  voice,
  narration,
  onPhoto,
  onRetake,
  onClose,
}: {
  voice: PhotoVoice;
  narration: Narration;
  onPhoto?: () => void;
  onRetake?: () => void;
  onClose: () => void;
}) {
  const textSize = useTextSizeKey();
  const { phase, history, input, replacing, startedAt } = voice;
  const { thoughts } = photoContents(history);
  const ready = phase === 'ready';
  const live = phase === 'starting' || phase === 'recording';
  const tap = live && input === 'tap';
  const held = live && input === 'hold';
  const retry = ready && thoughts.length > 0;
  const duration = thoughts.reduce((sum, take) => sum + take.durationMs, 0);
  const status = () => {
    if (voice.error) return voice.error;
    if (phase === 'saving') return onRetake ? 'Saving previous photo…' : 'Saving photo…';
    if (phase === 'starting') return 'Starting microphone…';
    if (phase === 'stopping') return 'Finishing thought…';
    if (phase === 'recording') return replacing ? 'Replacing last thought' : 'Recording…';
    if (replacing) return 'Hold to replace the last thought';
    if (!thoughts.length) return null;
    return (
      formatCount(thoughts.length, 'thought', 'thoughts') +
      '  ·  ' +
      formatDuration(duration, { pad: true })
    );
  };
  const message = status();
  const release = () => void narration.release('hold');
  return (
    <View style={styles.voice}>
      {message && (
        <View style={styles.feedback}>
          {phase === 'saving' && <ActivityIndicator color="#fff" />}
          {phase === 'recording' && <View style={styles.recordLight} />}
          <Text
            key={textSize}
            style={[styles.title, styles.status]}
            accessibilityLiveRegion="polite"
            maxFontSizeMultiplier={1.3}>
            {message}
          </Text>
          {phase === 'recording' && (
            <RecordingTimer
              segments={[]}
              startedAt={startedAt}
              stoppedAt={null}
              style={styles.timer}
            />
          )}
        </View>
      )}
      {phase === 'saving' ? (
        <View style={styles.review}>
          {onPhoto && (
            <ActionButton
              title="Take a photo"
              icon="camera.fill"
              primary
              onPress={onPhoto}
              testID="recorder.voice.photo"
            />
          )}
          <GlassPill style={styles.pill}>
            {onRetake ? (
              <ActionButton title="Retake" onPress={onRetake} testID="recorder.voice.retake" />
            ) : (
              <ActionButton
                title="Close"
                label="Close recorder"
                onPress={onClose}
                testID="recorder.voice.close"
              />
            )}
          </GlassPill>
        </View>
      ) : phase === 'failed' ? (
        <View style={styles.review}>
          <ActionButton
            title="Retry save"
            primary
            onPress={() => void narration.done()}
            testID="recorder.voice.retrySave"
          />
          <GlassPill style={styles.pill}>
            <ActionButton
              title={voice.saved ? 'Keep photo only' : 'Back'}
              onPress={narration.leaveFailure}
              testID="recorder.voice.back"
            />
          </GlassPill>
        </View>
      ) : voice.confirmRetake ? (
        <View style={styles.voicePanel}>
          <Text style={styles.title} maxFontSizeMultiplier={1.3}>
            Discard this photo and its edits?
          </Text>
          <View style={styles.review}>
            <ActionButton
              title="Cancel"
              onPress={narration.cancelRetake}
              testID="recorder.voice.cancelRetake"
            />
            <ActionButton
              title="Discard photo"
              primary
              onPress={narration.retake}
              testID="recorder.voice.discard"
            />
          </View>
        </View>
      ) : (
        <View style={styles.voicePanel}>
          <View style={styles.toolRow}>
            <ActionButton
              title="Retake"
              label="Retake photo"
              onPress={ready ? narration.retake : undefined}
              testID="recorder.retake"
            />
            <ActionButton
              title=""
              icon="arrow.uturn.backward"
              label="Undo on this photo"
              onPress={ready && history.cursor > 0 ? narration.undo : undefined}
              testID="recorder.voice.undo"
            />
            <ActionButton
              title=""
              icon="arrow.uturn.forward"
              label="Redo on this photo"
              onPress={ready && history.cursor < history.edits.length ? narration.redo : undefined}
              testID="recorder.voice.redo"
            />
            <ActionButton
              title={replacing && ready ? 'Keep' : 'Retry'}
              label={
                live
                  ? 'Discard current thought'
                  : replacing
                    ? 'Keep last thought'
                    : 'Retry last thought'
              }
              onPress={live || retry ? narration.retry : undefined}
              testID="recorder.voice.retry"
            />
            <ActionButton
              title="Draw"
              icon="pencil"
              label="Draw on photo"
              onPress={ready ? narration.draw : undefined}
              testID="recorder.voice.draw"
            />
          </View>
          <View style={styles.talkRow}>
            <ActionButton
              title={tap ? 'Stop' : 'Start'}
              label={tap ? 'Stop recording thought' : 'Start recording thought'}
              onPress={
                tap
                  ? () => void narration.release('tap')
                  : ready
                    ? () => narration.press('tap')
                    : undefined
              }
              testID="recorder.voice.toggle"
            />
            {/* A real release ends only the touch that began this take. The adjacent Start
                button gives switch and screen reader users the same operation without a hold. */}
            <Pressable
              testID="recorder.voice.hold"
              accessible={false}
              importantForAccessibility="no-hide-descendants"
              accessibilityElementsHidden
              disabled={!ready && !held}
              onPressIn={() => narration.press('hold')}
              onTouchEnd={release}
              onTouchCancel={release}
              style={[styles.talk, held && styles.talking, !ready && !held && styles.disabled]}>
              <Icon name="mic.fill" size={19} tintColor={held ? '#fff' : Accent} />
              <Text
                key={textSize}
                style={[styles.title, !held && styles.dark]}
                maxFontSizeMultiplier={1.2}>
                {held ? 'Release' : 'Hold to talk'}
              </Text>
            </Pressable>
            <ActionButton
              title="Done"
              label="Save photo and return to camera"
              onPress={ready ? () => void narration.done() : undefined}
              testID="recorder.keepPhoto"
            />
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { width: '92%', maxWidth: 350, borderRadius: 22, padding: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-evenly' },
  shortcuts: { marginTop: Spacing.two },
  voice: { alignItems: 'center', gap: Spacing.two, width: '100%' },
  feedback: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: Spacing.two,
    paddingHorizontal: 14,
    minHeight: 38,
    paddingVertical: 7,
    borderRadius: 22,
    backgroundColor: 'rgba(15,15,15,0.84)',
  },
  voicePanel: {
    alignItems: 'center',
    width: '100%',
    maxWidth: 368,
    borderRadius: 28,
    padding: 8,
    backgroundColor: 'rgba(15,15,15,0.88)',
  },
  toolRow: {
    width: '100%',
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-evenly',
    alignItems: 'center',
  },
  talkRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    flexWrap: 'wrap',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: '#ffffff40',
    paddingTop: 6,
  },
  talk: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    minWidth: 150,
    minHeight: 52,
    borderRadius: 26,
    gap: 5,
    backgroundColor: '#fff',
  },
  talking: { backgroundColor: Accent },
  recordLight: { width: 10, height: 10, borderRadius: 5, backgroundColor: Accent },
  status: { flexShrink: 1, textAlign: 'center' },
  timer: { color: '#fff', fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
  review: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  pill: { borderRadius: 22 },
  action: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.one,
  },
  primary: { minHeight: 50, paddingHorizontal: 14, borderRadius: 25, backgroundColor: '#fff' },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: Spacing.two,
    backgroundColor: '#ffffff55',
  },
  title: { color: '#fff', fontSize: 14, fontWeight: '600' },
  dark: { color: '#111' },
  hint: { color: '#fff', flexShrink: 1, textAlign: 'right', marginStart: 'auto', fontSize: 12 },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
