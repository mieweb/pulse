import { useCallback, useMemo, useState } from 'react';
import {
  BackHandler,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPair } from '@/components/button-pair';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Radius, Spacing } from '@/constants/theme';
import { useScreenFocusEffect } from '@/core/navigation/focus';
import { formatBytes } from '@/features/upload/core/upload-log';
import { useTheme } from '@/hooks/use-theme';
import { formatCount, formatDuration } from '@/utils/format';

import { browse } from './catalog';
import type { useLibraryCatalog } from './use-library-catalog';

type Props = {
  catalog: ReturnType<typeof useLibraryCatalog>;
  onClose: () => void;
  onSharedPulses?: () => void;
  sharedIds?: ReadonlySet<string>;
  hiddenBeatProjects?: ReadonlySet<string>;
  onOpenBeat?: (projectId: string, beatId: string) => void;
};
const tabs = ['All beats', 'Shared Pulses', 'On disk'] as const;
type Row = ReturnType<typeof browse>['beats' | 'files'][number];

export function LibraryCatalogScreen({
  catalog,
  onClose,
  onOpenBeat,
  onSharedPulses,
  sharedIds,
  hiddenBeatProjects,
}: Props) {
  const { data, refreshing, failed, refresh } = catalog;
  const [tab, setTab] = useState<'All beats' | 'On disk'>('All beats');
  const [query, setQuery] = useState('');
  const { top, bottom } = useSafeAreaInsets();
  const theme = useTheme();
  useScreenFocusEffect(
    useCallback(() => {
      refresh();
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        onClose();
        return true;
      });
      return () => back.remove();
    }, [onClose, refresh]),
  );

  const index = useMemo(() => data && browse(data), [data]);
  const beats = tab === 'All beats';
  const term = query.trim().toLocaleLowerCase();
  const rows = useMemo(() => {
    const items: Row[] =
      (beats
        ? index?.beats.filter((item) => !hiddenBeatProjects?.has(item.projectId))
        : index?.files) ?? [];
    if (!term) return items;
    return items.filter((item) => {
      const fields =
        'beat' in item ? [item.beat.title, item.projectTitle] : [item.path, ...item.owners];
      return fields.some((value) => value.toLocaleLowerCase().includes(term));
    });
  }, [term, index, beats, hiddenBeatProjects]);

  function renderItem({ item }: { item: Row }) {
    if ('beat' in item) {
      const { beat, projectId, projectTitle, availability } = item;
      const shared = sharedIds?.has(projectId);
      const readOnly = item.document && !shared && !item.localBeat;
      const status =
        availability === 'unknown'
          ? ' · Location unavailable'
          : availability === 'missing'
            ? ' · Media missing'
            : '';
      const content = (
        <>
          <ThemedText type="headline">{beat.title}</ThemedText>
          <ThemedText type="subheadline" themeColor="textSecondary">
            {projectTitle} · {formatDuration(beat.durationMs)}
            {status}
            {shared ? ' · Shared' : readOnly ? ' · Read-only document' : ''}
          </ThemedText>
        </>
      );
      return onOpenBeat && !readOnly ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint="Open this beat in its project"
          style={({ pressed }) => [
            styles.row,
            { backgroundColor: pressed ? theme.backgroundSelected : theme.card },
          ]}
          onPress={() => {
            if (shared || !item.localBeat) return onOpenBeat(projectId, beat.id);
            const local = item.localBeat();
            if (local) onOpenBeat(local.draftId, local.clipId);
            else refresh();
          }}>
          {content}
        </Pressable>
      ) : (
        <ThemedView type="card" style={styles.row}>
          {content}
        </ThemedView>
      );
    }
    const date = item.modified == null ? '' : new Date(item.modified).toLocaleString();
    return (
      <ThemedView type="card" style={styles.row}>
        <ThemedText type="headline">{item.path.split('/').pop()}</ThemedText>
        <ThemedText type="footnote" themeColor="textSecondary">
          {item.path}
        </ThemedText>
        <ThemedText type="footnote" themeColor="textSecondary">
          {[
            item.type,
            item.size == null ? '' : formatBytes(item.size),
            date,
            item.unknown ? 'Last known' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </ThemedText>
        <ThemedText type="subheadline">
          {item.owners.join('\n') || 'No known references'}
        </ThemedText>
      </ThemedView>
    );
  }

  return (
    <ThemedView
      type="groupedBackground"
      style={[styles.root, { paddingTop: top + Spacing.two, paddingBottom: bottom + Spacing.two }]}>
      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ThemedText type="title2" accessibilityRole="header">
          {tab}
        </ThemedText>
        <FlatList<Row>
          key={tab}
          data={rows}
          keyExtractor={(item) => ('beat' in item ? item.key : item.path)}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            <View style={styles.header}>
              <ThemedText
                type="footnote"
                themeColor="textSecondary"
                accessibilityLiveRegion="polite">
                {refreshing || (!data && !failed)
                  ? 'Checking library…'
                  : beats
                    ? formatCount(rows.length, 'beat', 'beats')
                    : formatCount(rows.length, 'file', 'files') + ' in drafts/ and subfolders'}
              </ThemedText>
              {failed && (
                <ThemedText accessibilityRole="alert">
                  Couldn’t refresh the library. Rescan to try again.
                </ThemedText>
              )}
              {!!data?.unknown.length && (
                <ThemedText type="footnote">
                  Couldn’t check {data.unknown.join(', ')}. Some details may be out of date.
                </ThemedText>
              )}
            </View>
          }
          ListEmptyComponent={
            data && !refreshing && !failed ? (
              <ThemedText>
                {term ? 'No matches' : beats ? 'No beats yet' : 'No files found'}
              </ThemedText>
            ) : null
          }
        />
        <TextInput
          accessibilityLabel={beats ? 'Search beats and projects' : 'Search files and projects'}
          placeholder={beats ? 'Search beats and projects' : 'Search files and projects'}
          placeholderTextColor={theme.textSecondary}
          value={query}
          onChangeText={setQuery}
          clearButtonMode="while-editing"
          returnKeyType="search"
          autoCorrect={false}
          style={[styles.search, { color: theme.text, backgroundColor: theme.card }]}
        />
        <View style={styles.tabs}>
          {tabs.map((label) => {
            const shared = label === 'Shared Pulses';
            if (shared && !onSharedPulses) return null;
            return (
              <Pressable
                key={label}
                accessibilityLabel={label}
                accessibilityRole={shared ? 'button' : 'tab'}
                accessibilityHint={
                  shared ? 'Join with an invitation or open a shared Pulse' : undefined
                }
                accessibilityState={shared ? undefined : { selected: label === tab }}
                testID={shared ? 'library.shared' : undefined}
                onPress={() => {
                  if (shared) onSharedPulses?.();
                  else {
                    setTab(label);
                    setQuery('');
                  }
                }}
                style={({ pressed }) => [
                  styles.tab,
                  shared && { flex: 1.35 },
                  {
                    backgroundColor:
                      label === tab ? theme.text : pressed ? theme.backgroundSelected : theme.card,
                  },
                ]}>
                <ThemedText
                  type="headline"
                  style={{
                    textAlign: 'center',
                    color: label === tab ? theme.background : theme.text,
                  }}>
                  {label}
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
        <ButtonPair
          primary={{ label: 'Close', onPress: onClose }}
          secondary={{
            label: 'Rescan',
            variant: 'card',
            busy: refreshing,
            disabled: refreshing,
            onPress: refresh,
          }}
        />
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: Spacing.three },
  body: { flex: 1 },
  list: { gap: Spacing.two, paddingVertical: Spacing.two },
  header: { gap: Spacing.one },
  row: { gap: Spacing.one, padding: Spacing.three, borderRadius: Radius.row },
  search: { borderRadius: Radius.row, minHeight: 44, padding: Spacing.two, fontSize: 17 },
  tabs: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.two },
  tab: {
    flex: 1,
    minHeight: 44,
    padding: Spacing.two,
    borderRadius: Radius.row,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
