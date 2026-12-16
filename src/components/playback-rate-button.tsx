import { useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import {
  parsePlaybackRate,
  PLAYBACK_RATES,
  playbackRateLabel,
  playbackRateNumber,
} from '@/core/media/playback-rate';
import { useTheme } from '@/hooks/use-theme';

export const RATE_BUTTON_WIDTH = 60;

/** A compact menu keeps all nine choices within reach, including with the keyboard open for Custom. */
export function PlaybackRateButton({
  rate,
  onChange,
  tintColor,
  disabled,
  holding = false,
  testID,
}: {
  rate: number;
  onChange: (rate: number) => void;
  tintColor: string;
  disabled: boolean;
  holding?: boolean;
  testID: string;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const trigger = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState<string | null>(null);
  const parsed = custom === null ? null : parsePlaybackRate(custom);
  const label = playbackRateLabel(holding ? 2 : rate);
  const customSelected = !PLAYBACK_RATES.some((value) => value === rate);
  const close = () => setOpen(false);
  const apply = (value: number) => {
    onChange(value);
    close();
  };

  return (
    <>
      <Pressable
        ref={trigger}
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel="Playback speed"
        accessibilityValue={{ text: label }}
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={() => {
          setCustom(null);
          setOpen(true);
        }}
        style={({ pressed }) => [styles.trigger, (pressed || disabled) && styles.dim]}>
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.3}
          style={[styles.triggerLabel, { color: tintColor }, holding && styles.holding]}>
          {label}
        </Text>
        {!holding && <Icon name="chevron.down" size={11} weight="semibold" tintColor={tintColor} />}
      </Pressable>
      {open && (
        <Modal
          visible
          transparent
          statusBarTranslucent
          navigationBarTranslucent
          animationType="fade"
          onRequestClose={close}
          onDismiss={() => {
            if (trigger.current) AccessibilityInfo.sendAccessibilityEvent(trigger.current, 'focus');
          }}>
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.modal}
            accessibilityViewIsModal
            onAccessibilityEscape={close}>
            <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
            <View
              style={[
                styles.menu,
                { backgroundColor: theme.cardRaised, marginBottom: Math.max(10, insets.bottom) },
              ]}>
              <ThemedText type="headline" accessibilityRole="header" style={styles.heading}>
                {custom === null ? 'Playback speed' : 'Custom speed'}
              </ThemedText>
              {custom === null ? (
                <View style={styles.grid}>
                  {PLAYBACK_RATES.map((value) => {
                    const selected = rate === value;
                    return (
                      <Pressable
                        key={value}
                        testID={`playbackRate.${value}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => apply(value)}
                        style={({ pressed }) => [
                          styles.option,
                          { backgroundColor: selected ? theme.text : theme.backgroundElement },
                          pressed && styles.dim,
                        ]}>
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={1.5}
                          adjustsFontSizeToFit
                          style={[
                            styles.speed,
                            { color: selected ? theme.background : theme.text },
                          ]}>
                          {playbackRateLabel(value)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : (
                <>
                  <TextInput
                    autoFocus
                    selectTextOnFocus
                    keyboardType="decimal-pad"
                    returnKeyType="done"
                    testID="playbackRate.input"
                    accessibilityLabel="Custom playback speed"
                    value={custom}
                    onChangeText={setCustom}
                    onSubmitEditing={() => {
                      if (parsed !== null) apply(parsed);
                    }}
                    maxFontSizeMultiplier={1.5}
                    style={[
                      styles.input,
                      { color: theme.text, backgroundColor: theme.backgroundElement },
                    ]}
                  />
                  <ThemedText
                    type="footnote"
                    accessibilityLiveRegion="polite"
                    style={[styles.hint, { color: theme.textSecondary }]}>
                    Use {playbackRateLabel(0.5)} to {playbackRateLabel(3)}, up to two decimal
                    places.
                  </ThemedText>
                </>
              )}
              <View style={styles.row}>
                <Pressable
                  testID="playbackRate.cancel"
                  accessibilityRole="button"
                  onPress={close}
                  style={({ pressed }) => [styles.action, pressed && styles.dim]}>
                  <ThemedText maxFontSizeMultiplier={1.5}>Cancel</ThemedText>
                </Pressable>
                {custom === null ? (
                  <Pressable
                    testID="playbackRate.custom"
                    accessibilityRole="button"
                    accessibilityLabel="Custom speed"
                    accessibilityState={{ selected: customSelected }}
                    accessibilityValue={
                      customSelected ? { text: playbackRateLabel(rate) } : undefined
                    }
                    onPress={() => setCustom(playbackRateNumber(rate))}
                    style={({ pressed }) => [styles.action, pressed && styles.dim]}>
                    <ThemedText
                      type="headline"
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      maxFontSizeMultiplier={1.5}>
                      {customSelected ? `Custom · ${playbackRateLabel(rate)}` : 'Custom…'}
                    </ThemedText>
                  </Pressable>
                ) : (
                  <Pressable
                    testID="playbackRate.apply"
                    accessibilityRole="button"
                    disabled={parsed === null}
                    accessibilityState={{ disabled: parsed === null }}
                    onPress={() => parsed !== null && apply(parsed)}
                    style={({ pressed }) => [
                      styles.action,
                      (pressed || parsed === null) && styles.dim,
                    ]}>
                    <ThemedText type="headline" maxFontSizeMultiplier={1.5}>
                      Apply
                    </ThemedText>
                  </Pressable>
                )}
              </View>
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    width: RATE_BUTTON_WIDTH,
    height: 44,
    flexDirection: 'row',
    gap: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  triggerLabel: { flexShrink: 1, fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
  holding: {
    color: '#000',
    backgroundColor: '#fff',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 12,
    overflow: 'hidden',
  },
  dim: { opacity: 0.42 },
  modal: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.32)',
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  menu: {
    width: '100%',
    maxWidth: 390,
    borderRadius: 24,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 6,
    gap: 10,
  },
  heading: { textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: {
    flexBasis: '30%',
    flexGrow: 1,
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 13,
    paddingHorizontal: 4,
  },
  speed: { fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'] },
  input: { minHeight: 48, borderRadius: 12, textAlign: 'center', fontSize: 20, fontWeight: '600' },
  hint: { textAlign: 'center' },
  row: { flexDirection: 'row', gap: 8 },
  action: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
});
