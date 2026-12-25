import { AccessibilityInfo, ScrollView, StyleSheet, View } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { CHOOSE_DESTINATION_LINE } from '@/features/export/primary-action';

import { publishServerBase } from '@/features/upload/core/publish-reservation';

import type { PublishOption } from './upload-choice';

/** A full-width button reaches every choice without scrolling through a rail of servers. */
export function DestinationSelector({
  options,
  selected,
  canPostReply,
  onSelect,
  disabled,
  error,
}: {
  options: PublishOption[];
  selected: PublishOption | null;
  canPostReply: boolean;
  onSelect: (option: PublishOption) => void;
  disabled: boolean;
  error: string | null;
}) {
  const index = options.findIndex((option) => option.id === selected?.id);
  const next = options[(index + 1) % options.length];
  const address = selected && publishServerBase(selected.server);
  return (
    <>
      <ScrollView bounces={false} contentContainerStyle={styles.stack}>
        <ThemedText type="headline" accessibilityRole="header">
          Publish to a Vault
        </ThemedText>
        <View accessible accessibilityLiveRegion="polite" style={styles.stack}>
          {selected ? (
            <>
              <ThemedText type="headline">{selected.name}</ThemedText>
              {canPostReply && (
                <ThemedText type="footnote">
                  Anyone with the original video’s link can watch a posted reply. Publish separately
                  to keep it out of the thread.
                </ThemedText>
              )}
              {address && <ThemedText type="footnote">{address}</ThemedText>}
              <ThemedText type="footnote" themeColor="textSecondary">
                {selected.detail}
              </ThemedText>
            </>
          ) : (
            <ThemedText>{CHOOSE_DESTINATION_LINE}</ThemedText>
          )}
        </View>
        {error && (
          <ThemedText type="footnote" accessibilityRole="alert">
            {error}
          </ThemedText>
        )}
      </ScrollView>
      {next && (options.length > 1 || !selected) && (
        <PrimaryButton
          variant="card"
          label={
            selected
              ? `Next destination (${index + 1} of ${options.length})`
              : 'Choose a destination'
          }
          disabled={disabled}
          onPress={() => {
            onSelect(next);
            AccessibilityInfo.announceForAccessibility(
              [next.name, publishServerBase(next.server), next.detail].filter(Boolean).join('. '),
            );
          }}
          testID="export.nextDestination"
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({ stack: { gap: Spacing.two } });
