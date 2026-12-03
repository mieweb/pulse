import { router, useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import { StateMessage } from '@/components/state-message';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { getActiveCaptureProject } from '@/features/screen-capture/active-project';
import { useTheme } from '@/hooks/use-theme';
import { closeToHome } from '@/shell/standalone/navigation';

/** Resolve a system launch only after PulseCore has opened and migrated the library. */
export default function CaptureBeatRoute() {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const focused = useIsFocused();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!focused) return;
    let cancelled = false;
    getActiveCaptureProject().then(
      (draftId) => {
        if (!cancelled)
          router.replace(
            draftId
              ? { pathname: '/recorder', params: { draftId, returnTo: 'editor' } }
              : '/recorder',
          );
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, focused]);

  return (
    <ThemedView style={[styles.page, { paddingBottom: insets.bottom + Spacing.two }]}>
      <View style={styles.center}>
        {failed ? (
          <StateMessage
            icon="exclamationmark.circle.fill"
            title="Couldn’t open your project"
            message="Try again to open the recorder."
          />
        ) : (
          <ActivityIndicator accessibilityLabel="Opening recorder" color={theme.accent} />
        )}
      </View>
      {failed && (
        <PrimaryButton
          label="Try again"
          onPress={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        />
      )}
      <PrimaryButton label="Close" variant="card" onPress={closeToHome} />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: Spacing.two, paddingHorizontal: Spacing.three },
  center: { flex: 1, justifyContent: 'center' },
});
