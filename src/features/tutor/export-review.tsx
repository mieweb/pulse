import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { evaluateCut, tutorFormat } from '@/core/tutor';
import { editorDraftQuery, segmentsForDraft } from '@/db/drafts';
import { useTheme } from '@/hooks/use-theme';

import { HookReview } from './hook-review';
import { useTutorEnabled } from './use-tutor';

/** Standalone only. Never mount the merger for a cut still waiting for an opening. */
export function ExportReview({
  draftId,
  showingTransfer,
  focused,
  onRecord,
  onClose,
  onEdit,
  onSaved,
  children,
}: {
  draftId: string;
  showingTransfer: boolean;
  focused: boolean;
  onRecord: (firstId: string) => void;
  onClose: () => void;
  onEdit: (id: string) => void;
  onSaved: () => void;
  children: ReactNode;
}) {
  const enabled = useTutorEnabled();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [previous, setPrevious] = useState<Set<string>>();
  const { data, updatedAt, error } = useLiveQuery(segmentsForDraft(draftId), [draftId]);
  const { data: projects } = useLiveQuery(editorDraftQuery(draftId), [draftId]);
  if (!enabled || showingTransfer || (!error && updatedAt && !evaluateCut(data).needsHook))
    return children;
  const recorded = previous && data.find((s) => !previous.has(s.id));
  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: theme.background,
          paddingTop: insets.top + Spacing.three,
          paddingBottom: insets.bottom + Spacing.two,
        },
      ]}>
      {error || !updatedAt ? (
        <>
          {error ? (
            <ThemedText accessibilityRole="alert">
              Couldn’t check the latest cut. Reopen Export to try again.
            </ThemedText>
          ) : (
            <ActivityIndicator accessibilityLabel="Checking the opening" />
          )}
          <PrimaryButton label="Cancel" variant="card" onPress={onClose} />
        </>
      ) : (
        focused && (
          <HookReview
            key={recorded?.id ?? 'review'}
            initialId={recorded?.id}
            segments={data}
            format={tutorFormat(projects[0]?.tutorFormat)}
            enabled
            onClose={onClose}
            onEdit={onEdit}
            onSaved={onSaved}
            onRecord={() => {
              setPrevious(new Set(data.map((s) => s.id)));
              onRecord(data[0].id);
            }}
          />
        )
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    justifyContent: 'flex-end',
    paddingHorizontal: Spacing.three,
    gap: Spacing.two,
  },
});
