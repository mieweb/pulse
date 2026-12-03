import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { IOS_SETUP_REMINDER_KEY, iosSetupReminderQuery, setSetting } from '@/db/settings';
import { useNow } from '@/hooks/use-now';
import { useTheme } from '@/hooks/use-theme';

const MONTH = 30 * 24 * 60 * 60 * 1000;

export function markIOSSetupViewed() {
  void setSetting(IOS_SETUP_REMINDER_KEY, 'viewed').catch((error: unknown) =>
    console.warn('[ios-setup] Could not save guide visit', error),
  );
}

/** An in-app reminder with a reachable link. Opening the guide retires it permanently. */
export function useIOSSetupTip(eligible: boolean) {
  const theme = useTheme();
  const { data, updatedAt } = useLiveQuery(iosSetupReminderQuery);
  const now = useNow(60 * 60 * 1000);
  const reminder = data[0]?.value;
  if (!eligible || !updatedAt || reminder === 'viewed' || Number(reminder) > now) return null;

  const remindLater = () => {
    void setSetting(IOS_SETUP_REMINDER_KEY, String(Date.now() + MONTH)).catch((error: unknown) =>
      console.warn('[ios-setup] Could not snooze reminder', error),
    );
  };
  return (
    <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border }]}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel="Set up quick capture"
        accessibilityHint="Opens the iOS guide from About"
        onPress={() => router.push('/ios-setup')}
        style={styles.open}>
        <Icon name="info.circle.fill" size={22} tintColor={theme.accent} />
        <ThemedText type="subheadlineEmphasized" style={styles.label}>
          Set up quick capture
        </ThemedText>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Remind me in 30 days"
        onPress={remindLater}
        style={styles.later}>
        <ThemedText type="subheadline" themeColor="accent">
          Later
        </ThemedText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: Spacing.three,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: Radius.row,
    flexDirection: 'row',
    alignItems: 'center',
  },
  open: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  label: { flexShrink: 1 },
  later: { minHeight: 48, paddingHorizontal: Spacing.three, justifyContent: 'center' },
});
