import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  TextInput,
  View,
  type ViewToken,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ButtonPair } from '@/components/button-pair';
import { PrimaryButton } from '@/components/primary-button';
import { ProjectCover } from '@/components/project-thumbnail';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxTextScale, Radius, Spacing } from '@/constants/theme';
import { useScreenFocusEffect } from '@/core/navigation/focus';
import { DraftList, DraftListCard } from '@/features/drafts/draft-list';
import { useTheme } from '@/hooks/use-theme';
import { formatCount } from '@/utils/format';
import { linkedLibrary } from './linked-library';
import { Page, Row } from './sharing-controls';

type Projects = Awaited<ReturnType<typeof linkedLibrary.browse>>;
type Project = Projects[number];
type Result =
  | { kind: 'loading' }
  | { kind: 'opening'; title: string }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; projects: Projects };

export function LinkedDeviceScreen({
  id,
  name,
  connected,
  onBack,
  onManage,
  onOpen,
}: {
  id: string;
  name: string;
  connected: boolean;
  onBack: () => void;
  onManage: () => void;
  onOpen: (projectId: string) => void;
}) {
  const [result, setResult] = useState<Result>({ kind: 'loading' });
  const pending = useRef<symbol | null>(null);

  const load = useCallback(
    async (project?: Project) => {
      if (pending.current) return;
      const request = Symbol();
      pending.current = request;
      try {
        if (project) {
          setResult({ kind: 'opening', title: project.title });
          const joined = await linkedLibrary.pull(id, project.id);
          if (pending.current === request) onOpen(joined);
        } else {
          setResult({ kind: 'loading' });
          const projects = await linkedLibrary.browse(id);
          if (pending.current === request) setResult({ kind: 'ready', projects });
        }
      } catch (error) {
        if (pending.current === request)
          setResult({
            kind: 'error',
            message: error instanceof Error ? error.message : 'Couldn’t connect. Try again.',
          });
      } finally {
        if (pending.current === request) pending.current = null;
      }
    },
    [id, onOpen],
  );

  useScreenFocusEffect(
    useCallback(() => {
      if (!connected) return;
      // Never keep titles on screen after access changes or accept a late result from an old link.
      const clear = () => {
        pending.current = null;
        linkedLibrary.cancel(id);
        setResult({ kind: 'loading' });
      };
      const unsubscribe = linkedLibrary.subscribe((changed) => {
        if (changed !== id) return;
        clear();
        void load();
      });
      void load();
      return () => {
        unsubscribe();
        clear();
      };
    }, [id, connected, load]),
  );

  const manage = {
    label: 'Manage access',
    testID: 'devices.manage',
    accessibilityHint: `Choose whether ${name} can browse your Pulses or unlink it`,
    onPress: onManage,
    truncate: 'never' as const,
  };
  if (connected && result.kind === 'ready' && result.projects.length) {
    return (
      <ProjectList
        id={id}
        name={name}
        projects={result.projects}
        onSelect={load}
        onRefresh={() => void load()}
        onBack={onBack}
        manage={manage}
      />
    );
  }

  const opening = connected && result.kind === 'opening';
  return (
    <Page
      title={name}
      back={onBack}
      backLabel={opening ? 'Cancel' : 'Back'}
      action={opening ? undefined : manage}>
      {!connected ? (
        <ThemedText accessibilityLiveRegion="polite">
          Offline. Keep Pulse open and Wi-Fi on for both devices. For Android, use the same network.
          If they won’t reconnect, update Pulse on both devices.
        </ThemedText>
      ) : result.kind === 'loading' ? (
        <ThemedText accessibilityLiveRegion="polite">Looking for Pulses…</ThemedText>
      ) : result.kind === 'opening' ? (
        <ThemedText accessibilityLiveRegion="polite">
          Opening {result.title || 'Untitled'}… Keep Pulse open on both devices.
        </ThemedText>
      ) : (
        <>
          {result.kind === 'error' ? (
            <ThemedText accessibilityRole="alert">{result.message}</ThemedText>
          ) : (
            <ThemedText accessibilityLiveRegion="polite">No Pulses available yet.</ThemedText>
          )}
          <View style={{ flexGrow: 1 }} />
          <Row
            icon="arrow.clockwise"
            testID="devices.refresh"
            title={result.kind === 'error' ? 'Try again' : 'Refresh'}
            onPress={() => void load()}
          />
        </>
      )}
    </Page>
  );
}

function ProjectList({
  id,
  name,
  projects,
  onSelect,
  onRefresh,
  onBack,
  manage,
}: {
  id: string;
  name: string;
  projects: Projects;
  onSelect: (project: Project) => void;
  onRefresh: () => void;
  onBack: () => void;
  manage: React.ComponentProps<typeof PrimaryButton>;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState('');
  const [visible, setVisible] = useState<ReadonlySet<string>>(new Set());
  const viewChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken<Project>[] }) => {
    setVisible(new Set(viewableItems.map(({ item }) => item.id)));
  }, []);
  const query = search.trim().toLocaleLowerCase();
  const matches = useMemo(
    () =>
      query
        ? projects.filter(({ title }) => (title || 'Untitled').toLocaleLowerCase().includes(query))
        : projects,
    [query, projects],
  );

  return (
    <ThemedView
      type="groupedBackground"
      onAccessibilityEscape={onBack}
      style={[
        styles.fill,
        { paddingTop: insets.top + Spacing.three, paddingBottom: insets.bottom + Spacing.two },
      ]}>
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.header}>
          <ThemedText accessibilityRole="header" type="title2" numberOfLines={1}>
            {name}
          </ThemedText>
          <ThemedText type="footnote" themeColor="textSecondary" accessibilityLiveRegion="polite">
            {formatCount(matches.length, 'Pulse', 'Pulses')}
            {matches.length ? ' · Tap to edit and sync' : ''}
          </ThemedText>
        </View>
        <DraftList<Project>
          testID="devices.projects"
          data={matches}
          style={styles.fill}
          contentContainerStyle={[styles.list, !!query && styles.results]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          onViewableItemsChanged={viewChanged}
          extraData={visible}
          ListEmptyComponent={<ThemedText accessibilityLiveRegion="polite">No matches</ThemedText>}
          renderItem={(project, now) => (
            <DraftListCard
              title={project.title || 'Untitled'}
              segmentCount={project.segmentCount}
              durationMs={project.durationMs}
              lastModified={project.lastModified}
              now={now}
              testID="devices.project"
              accessibilityHint="Opens this Pulse here and syncs edits and recordings"
              onPress={() => onSelect(project)}
              cover={
                <LinkedCover
                  key={`${project.id}:${project.lastModified}:${project.hasThumbnail}`}
                  device={id}
                  project={project.id}
                  visible={project.hasThumbnail && visible.has(project.id)}
                />
              }
            />
          )}
        />
        <View style={styles.footer}>
          <View style={styles.search}>
            <TextInput
              accessibilityLabel="Search Pulses"
              placeholder="Search Pulses"
              placeholderTextColor={theme.textSecondary}
              testID="devices.search"
              value={search}
              onChangeText={setSearch}
              clearButtonMode="while-editing"
              returnKeyType="search"
              autoCorrect={false}
              maxFontSizeMultiplier={MaxTextScale}
              style={[styles.input, { color: theme.text, backgroundColor: theme.card }]}
            />
            <PrimaryButton
              label="Refresh"
              variant="card"
              testID="devices.refresh"
              onPress={onRefresh}
              style={styles.refresh}
              truncate="never"
            />
          </View>
          <ButtonPair
            secondary={{ label: 'Back', testID: 'sharing.back', variant: 'card', onPress: onBack }}
            primary={manage}
          />
        </View>
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

// Virtualization also mounts offscreen rows. Ask for covers only when they enter the viewport.
function LinkedCover({
  device,
  project,
  visible,
}: {
  device: string;
  project: string;
  visible: boolean;
}) {
  const [uri, setUri] = useState<string>();
  useEffect(() => {
    if (!visible || uri) return;
    let current = true;
    void linkedLibrary.thumbnail(device, project).then(
      (image) => {
        if (current) setUri(image);
      },
      () => {
        // The shared video icon remains available if this cover couldn't be loaded.
      },
    );
    return () => {
      current = false;
    };
  }, [device, project, visible, uri]);
  return <ProjectCover image={uri ? { uri } : undefined} transient />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { paddingHorizontal: Spacing.three, gap: Spacing.half, paddingBottom: Spacing.two },
  list: { paddingVertical: Spacing.two },
  // A short search result can be opened directly above the keyboard with either thumb.
  results: { flexGrow: 1, justifyContent: 'flex-end' },
  footer: { paddingHorizontal: Spacing.three, paddingTop: Spacing.two },
  search: { flexDirection: 'row', gap: Spacing.two },
  input: {
    flex: 1,
    minHeight: 48,
    borderRadius: Radius.row,
    paddingHorizontal: Spacing.three,
    fontSize: 17,
  },
  // Both controls extend close to the center for either hand.
  refresh: { width: '45%' },
});
