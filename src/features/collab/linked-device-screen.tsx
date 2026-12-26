import { useCallback, useRef, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useScreenFocusEffect } from '@/core/navigation/focus';
import { formatDateTime } from '@/utils/relative-date';
import { linkedLibrary } from './linked-library';
import { Field, Page, Row } from './sharing-controls';

type Projects = Awaited<ReturnType<typeof linkedLibrary.browse>>;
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
    async (project?: Projects[number]) => {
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

  const opening = connected && result.kind === 'opening';
  return (
    <Page
      title={name}
      back={onBack}
      backLabel={opening ? 'Cancel' : 'Back'}
      action={
        opening
          ? undefined
          : {
              label: 'Manage access',
              testID: 'devices.manage',
              accessibilityHint: `Choose whether ${name} can browse your Pulses or unlink it`,
              onPress: onManage,
              truncate: 'never',
            }
      }>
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
          ) : result.projects.length ? (
            <ThemedText>
              Tap a Pulse to edit it here. Both devices will sync changes and recordings while Pulse
              is open.
            </ThemedText>
          ) : (
            <ThemedText accessibilityLiveRegion="polite">No Pulses available yet.</ThemedText>
          )}
          <View style={{ flexGrow: 1 }} />
          {result.kind === 'ready' && !!result.projects.length && (
            <ProjectRows projects={result.projects} onSelect={load} />
          )}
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

// Search narrows large libraries. Page the remaining choices beside Back and Manage access.
function ProjectRows({
  projects,
  onSelect,
}: {
  projects: Projects;
  onSelect: (project: Projects[number]) => void;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const { height, fontScale } = useWindowDimensions();
  const size = height >= 1000 && fontScale <= 1.1 ? 4 : height < 700 || fontScale > 1.2 ? 1 : 2;
  const query = search.trim().toLocaleLowerCase();
  const matches = query
    ? projects.filter(({ title }) => (title || 'Untitled').toLocaleLowerCase().includes(query))
    : projects;
  const count = Math.ceil(matches.length / size);
  const current = page < count ? page : 0;

  return (
    <>
      {(projects.length > size || !!search) && (
        <Field
          label="Search Pulses"
          testID="devices.search"
          value={search}
          onChangeText={(value) => {
            setSearch(value);
            setPage(0);
          }}
          clearButtonMode="while-editing"
          returnKeyType="search"
          autoCorrect={false}
        />
      )}
      {!matches.length && <ThemedText accessibilityLiveRegion="polite">No matches</ThemedText>}
      {matches.slice(current * size, (current + 1) * size).map((project) => (
        <Row
          key={project.id}
          title={project.title || 'Untitled'}
          detail={formatDateTime(project.lastModified)}
          icon="film"
          testID="devices.project"
          onPress={() => onSelect(project)}
        />
      ))}
      {count > 1 && (
        <Row
          title="More Pulses"
          detail={`Page ${(current + 1).toLocaleString()} of ${count.toLocaleString()}`}
          testID="devices.moreProjects"
          onPress={() => setPage((current + 1) % count)}
        />
      )}
    </>
  );
}
