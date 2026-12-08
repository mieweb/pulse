import { ScrollView, StyleSheet, View } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import type { ScreenCapturePort } from '@/features/recorder/contract';
import { useSheetStopBar } from '@/features/recorder/sheet-stop-bar';
import { useTheme } from '@/hooks/use-theme';

export function TranscriptConfirmation({
  title,
  screenCapture,
  message,
  confirmLabel,
  icon,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  screenCapture?: ScreenCapturePort;
  message: string;
  confirmLabel: string;
  icon: 'trash' | 'scissors';
  busy: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const { insets, stopBar } = useSheetStopBar(screenCapture);
  return (
    <>
      <View
        onAccessibilityEscape={busy ? undefined : onCancel}
        style={[
          styles.sheet,
          {
            backgroundColor: theme.groupedBackground,
            paddingTop: insets.top,
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}>
        <ScrollView contentContainerStyle={styles.message}>
          <ThemedText type="title3" accessibilityRole="header">
            {title}
          </ThemedText>
          <ThemedText>{message}</ThemedText>
          {!!error && (
            <ThemedText accessibilityRole="alert" themeColor="warning">
              {error}
            </ThemedText>
          )}
        </ScrollView>
        <PrimaryButton
          label={confirmLabel}
          icon={icon}
          disabled={busy}
          busy={busy}
          onPress={onConfirm}
        />
        <PrimaryButton
          label="Cancel"
          icon="xmark"
          variant="card"
          disabled={busy}
          onPress={onCancel}
        />
      </View>
      {stopBar}
    </>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, paddingHorizontal: 16, gap: 8 },
  message: { flexGrow: 1, justifyContent: 'flex-end', gap: 8, paddingVertical: 12 },
});
