import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useState } from 'react';
import { I18nManager, Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { SectionHeader } from '@/components/section-header';
import { ThemedText } from '@/components/themed-text';
import { CardShadow, Opacity, Radius, Spacing } from '@/constants/theme';
import { iosSetupReminderQuery } from '@/db/settings';
import { quickCaptureTipProgress } from '@/features/ios-setup/reminder';
import { useQuickCaptureConfigured } from '@/features/ios-setup/use-quick-capture-configured';
import { useNow } from '@/hooks/use-now';
import { useTheme } from '@/hooks/use-theme';

type AboutTip = {
  id: string;
  label: string;
  completed: boolean;
  expandByDefault: boolean;
  open: () => void;
};

export function AboutTips({
  focused,
  openCaptureGuide,
}: {
  focused: boolean;
  openCaptureGuide: () => void;
}) {
  const { data, updatedAt, error } = useLiveQuery(iosSetupReminderQuery);
  const configured = useQuickCaptureConfigured(focused);
  const now = useNow(60 * 60 * 1000);
  const saved = data[0]?.value;
  if ((!updatedAt && !error) || (configured === undefined && saved !== 'complete')) return null;

  const tips: AboutTip[] = [
    {
      id: 'quickCapture',
      label: 'Quick capture',
      open: openCaptureGuide,
      ...quickCaptureTipProgress(saved, configured, now),
    },
  ];
  const initiallyExpanded = tips.some((tip) => tip.expandByDefault);
  const allCompleted = tips.every((tip) => tip.completed);
  // Snoozed tips also start collapsed. Completing the last one resets a manual expansion.
  return (
    <TipList
      key={`${initiallyExpanded}:${allCompleted}`}
      tips={tips}
      initiallyExpanded={initiallyExpanded}
    />
  );
}

function TipList({ tips, initiallyExpanded }: { tips: AboutTip[]; initiallyExpanded: boolean }) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const forward = I18nManager.isRTL ? 'chevron.left' : 'chevron.right';
  return (
    <View>
      <Pressable
        testID="about.tips"
        accessibilityRole="button"
        accessibilityLabel="Tips"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((open) => !open)}
        style={({ pressed }) => pressed && styles.pressed}>
        <SectionHeader
          title="Tips"
          style={styles.heading}
          action={
            <Icon
              name={expanded ? 'chevron.down' : forward}
              size={14}
              tintColor={theme.textSecondary}
            />
          }
        />
      </Pressable>
      {expanded && (
        <View style={[styles.list, { backgroundColor: theme.card }]}>
          {tips.map((tip, index) => (
            <Pressable
              key={tip.id}
              testID={`about.tip.${tip.id}`}
              accessibilityRole="link"
              accessibilityLabel={`${tip.label}, ${tip.completed ? 'completed' : 'unfinished'}`}
              accessibilityHint="Opens the guide"
              onPress={tip.open}
              style={({ pressed }) => [
                styles.row,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderColor: theme.border,
                },
                pressed && styles.pressed,
              ]}>
              <ThemedText themeColor="textSecondary" accessible={false}>
                {tip.completed ? '☑︎' : '💡'}
              </ThemedText>
              <ThemedText style={styles.label}>{tip.label}</ThemedText>
              <Icon name={forward} size={14} tintColor={theme.textSecondary} />
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { minHeight: 44 },
  list: { borderRadius: Radius.card, borderCurve: 'continuous', ...CardShadow },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 44,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
  },
  label: { flex: 1 },
  pressed: { opacity: Opacity.pressedGlyph },
});
