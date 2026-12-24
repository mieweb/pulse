import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { GlassPill } from '@/components/glass-pill';
import { Icon, type IconName } from '@/components/icon';
import { Accent, Opacity, Spacing } from '@/constants/theme';
import { useTextSizeKey } from '@/hooks/use-text-size-key';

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
      <Text
        key={textSize}
        style={[styles.title, primary && styles.dark]}
        maxFontSizeMultiplier={1.3}>
        {title}
      </Text>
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

export function StillReview({
  onClose,
  onRetake,
  onNarrate,
  onDone,
  saving,
}: {
  onClose: () => void;
  onRetake: () => void;
  onNarrate: () => void;
  onDone: () => void;
  saving: boolean;
}) {
  return saving ? (
    <View style={styles.review}>
      <GlassPill
        style={[styles.pill, styles.action]}
        accessible
        accessibilityLabel="Saving photo"
        accessibilityState={{ busy: true }}>
        <ActivityIndicator color="#fff" />
        <Text style={styles.title} maxFontSizeMultiplier={1.3}>
          Saving photo
        </Text>
      </GlassPill>
      <GlassPill style={styles.pill}>
        <ActionButton
          title="Close"
          label="Close recorder"
          icon="xmark"
          onPress={onClose}
          testID="recorder.closeWhileSaving"
        />
      </GlassPill>
    </View>
  ) : (
    <View style={styles.review}>
      <GlassPill style={styles.pill}>
        <ActionButton title="Retake" onPress={onRetake} testID="recorder.retake" />
      </GlassPill>
      <ActionButton
        title="Record voice"
        icon="mic.fill"
        primary
        onPress={onNarrate}
        testID="recorder.recordVoice"
      />
      <GlassPill style={styles.pill}>
        <ActionButton title="Done" onPress={onDone} testID="recorder.keepPhoto" />
      </GlassPill>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { width: '92%', maxWidth: 350, borderRadius: 22, padding: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-evenly' },
  shortcuts: { marginTop: Spacing.two },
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
