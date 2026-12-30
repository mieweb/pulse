import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';

import { BottomActionSheet } from '@/components/bottom-action-sheet';
import { Icon } from '@/components/icon';
import { PrimaryButton } from '@/components/primary-button';
import { ProjectThumbnail } from '@/components/project-thumbnail';
import { ThemedText } from '@/components/themed-text';
import { Opacity, Radius, Spacing } from '@/constants/theme';
import { segmentsForDraft } from '@/db/drafts';
import type { SummaryBeat } from '@/db/summaries';
import { BeatPreview } from '@/features/tutor/beat-preview';
import { useTheme } from '@/hooks/use-theme';
import { formatDuration } from '@/utils/format';

type Props = {
  hooks: readonly SummaryBeat[];
  names: ReadonlyMap<string, { name: string }>;
  covers: ReadonlyMap<
    string,
    {
      firstSegmentFilename: string | null;
      firstSegmentThumbnail: string | null;
      firstSegmentEditState: string | null;
    }
  >;
  selected: string[];
  onChange: (ids: string[]) => void;
  busy: boolean;
};

export function HookChoices({ hooks, names, covers, selected, onChange, busy }: Props) {
  const theme = useTheme();
  const [preview, setPreview] = useState<SummaryBeat | null>(null);
  const order = new Map(selected.map((id, index) => [id, index]));
  const rank = (beat: SummaryBeat) => order.get(beat.segmentId) ?? selected.length;
  const move = (index: number, offset: number) => {
    const next = [...selected];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    onChange(next);
  };
  return (
    <View style={styles.list}>
      {[...hooks]
        .sort((a, b) => rank(a) - rank(b))
        .map((beat) => {
          const id = beat.segmentId;
          const index = order.get(id);
          const checked = index !== undefined;
          const cover = covers.get(beat.projectId);
          const name = names.get(beat.projectId)?.name ?? 'Untitled';
          const duration = formatDuration(beat.durationMs);
          return (
            <View key={id} style={[styles.row, { backgroundColor: theme.card }]}>
              <Pressable
                disabled={busy}
                accessibilityRole="checkbox"
                accessibilityState={{ checked, disabled: busy }}
                accessibilityLabel={`${checked ? `Hook ${index + 1}, ` : ''}${name}, ${duration}`}
                onPress={() =>
                  onChange(checked ? selected.filter((key) => key !== id) : [...selected, id])
                }
                style={({ pressed }) => [styles.title, pressed && styles.pressed]}>
                <Icon
                  name={checked ? 'checkmark.circle.fill' : 'circle'}
                  size={24}
                  tintColor={checked ? theme.accent : theme.textSecondary}
                />
                <ProjectThumbnail
                  filename={cover?.firstSegmentFilename}
                  thumbnail={cover?.firstSegmentThumbnail}
                  editState={cover?.firstSegmentEditState}
                />
                <ThemedText type="headline" style={styles.name}>
                  {checked ? `${index + 1}. ` : ''}
                  {name}
                </ThemedText>
                <ThemedText type="footnote" themeColor="textSecondary">
                  {duration}
                </ThemedText>
              </Pressable>
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Preview hook from ${name}`}
                  disabled={busy}
                  onPress={() => setPreview(beat)}
                  style={({ pressed }) => [styles.control, pressed && styles.pressed]}>
                  <Icon name="play.fill" size={15} tintColor={theme.accent} />
                  <ThemedText type="subheadlineEmphasized" themeColor="accent">
                    Preview
                  </ThemedText>
                </Pressable>
                {checked &&
                  selected.length > 1 &&
                  ([-1, 1] as const).map((delta) => {
                    const disabled = busy || index + delta < 0 || index + delta >= selected.length;
                    return (
                      <Pressable
                        key={delta}
                        disabled={disabled}
                        accessibilityRole="button"
                        accessibilityState={{ disabled }}
                        accessibilityLabel={`Move ${name} ${delta < 0 ? 'earlier' : 'later'}`}
                        onPress={() => move(index, delta)}
                        style={({ pressed }) => [
                          styles.control,
                          disabled && styles.disabled,
                          pressed && styles.pressed,
                        ]}>
                        <Icon
                          name={delta < 0 ? 'arrow.up' : 'arrow.down'}
                          size={19}
                          tintColor={theme.accent}
                        />
                      </Pressable>
                    );
                  })}
              </View>
            </View>
          );
        })}
      {preview && (
        <HookPreview
          beat={preview}
          name={names.get(preview.projectId)?.name ?? 'Untitled'}
          close={() => setPreview(null)}
        />
      )}
    </View>
  );
}

function HookPreview({
  beat,
  name,
  close,
}: {
  beat: SummaryBeat;
  name: string;
  close: () => void;
}) {
  const { data, updatedAt, error } = useLiveQuery(segmentsForDraft(beat.projectId), [
    beat.projectId,
  ]);
  const segment = data.find((row) => row.id === beat.segmentId);
  const { height } = useWindowDimensions();
  return (
    <BottomActionSheet onClose={close}>
      <ScrollView contentContainerStyle={styles.list}>
        <ThemedText type="headline" accessibilityRole="header">
          {name}
        </ThemedText>
        {segment ? (
          <BeatPreview segment={segment} height={Math.min(380, height * 0.48)} autoPlay />
        ) : (
          <ThemedText>
            {updatedAt || error ? 'This hook is no longer available.' : 'Loading preview…'}
          </ThemedText>
        )}
      </ScrollView>
      <PrimaryButton label="Back to hooks" onPress={close} />
    </BottomActionSheet>
  );
}

const styles = StyleSheet.create({
  list: { gap: Spacing.two },
  row: {
    borderRadius: Radius.card,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one,
  },
  title: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 48 },
  name: { flex: 1 },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
  },
  control: {
    minHeight: 44,
    minWidth: 48,
    flexDirection: 'row',
    gap: Spacing.one,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: Opacity.disabled },
  pressed: { opacity: Opacity.pressedGlyph },
});
