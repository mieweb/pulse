import * as Clipboard from 'expo-clipboard';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { label, parseInvitation } from './access';
import { sharing } from './sharing';
import { Field, Page, Row, useOperation } from './sharing-controls';
import { SharedEditor } from './sharing-editor';

export type SharingEntry =
  | { kind: 'list' }
  | { kind: 'create'; draftId: string; title: string }
  | { kind: 'open'; projectId: string; beatId: string };

type Props = { entry: SharingEntry; onClose: () => void; onOpenDraft: (id: string) => void };

export function SharingScreen({ entry, onClose, onOpenDraft }: Props) {
  const state = useSyncExternalStore(sharing.subscribe, sharing.getSnapshot, sharing.getSnapshot);
  const [selected, setSelected] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const { run, busy, error } = useOperation();

  useEffect(() => {
    if (entry.kind !== 'open') return;
    void run(async () => {
      await sharing.open(entry.projectId);
      setSelected(entry.projectId);
    });
  }, [entry, run]);

  const ready = () => {
    const id = sharing.getSnapshot().current?.id;
    if (!id) throw new Error('Couldn’t open this Pulse. Try again.');
    setJoining(false);
    setSelected(id);
  };
  const back = () => (entry.kind === 'list' ? setSelected(null) : onClose());
  if (selected) {
    if (state.current?.id !== selected) {
      return (
        <Page title="Shared Pulses" back={back} error={state.error}>
          <ThemedText>
            This Pulse is no longer open. Your saved work stays on this device.
          </ThemedText>
        </Page>
      );
    }
    return (
      <SharedEditor
        key={selected}
        session={state.current}
        error={state.error}
        initialBeat={entry.kind === 'open' ? entry.beatId : undefined}
        onBack={back}
        onOpenDraft={onOpenDraft}
      />
    );
  }
  if (entry.kind === 'open') {
    return (
      <Page title="Open shared Pulse" back={onClose} error={error || state.error}>
        {!error && <ActivityIndicator accessibilityLabel="Opening Pulse" />}
      </Page>
    );
  }
  if (entry.kind === 'create' || joining) {
    return (
      <Connect
        draft={entry.kind === 'create' ? entry : undefined}
        onReady={ready}
        onCancel={() => {
          if (state.joining) sharing.cancelJoin();
          if (joining) setJoining(false);
          else onClose();
        }}
      />
    );
  }
  return (
    <Page
      title="Shared Pulses"
      backLabel="Library"
      back={onClose}
      error={error || state.error}
      action={{ label: 'Join', icon: 'link', disabled: busy, onPress: () => setJoining(true) }}>
      <ThemedText themeColor="textSecondary">
        Edit offline and sync when the host is nearby. To share a draft, open its options and choose
        Collaborate.
      </ThemedText>
      {busy && <ActivityIndicator accessibilityLabel="Opening Pulse" />}
      {state.projects.map((project) => (
        <Row
          key={project.id}
          testID="sharing.project"
          title={project.title}
          detail={`Owned by ${project.owner}`}
          disabled={busy}
          onPress={() =>
            void run(async () => {
              await sharing.open(project.id);
              ready();
            })
          }
        />
      ))}
      {!state.projects.length && <ThemedText type="headline">No shared Pulses yet</ThemedText>}
      {!!state.error && (
        <Row
          title="Try again"
          icon="arrow.clockwise"
          disabled={busy}
          onPress={() => void run(sharing.start)}
        />
      )}
    </Page>
  );
}

function Connect({
  draft,
  onReady,
  onCancel,
}: {
  draft?: Extract<SharingEntry, { kind: 'create' }>;
  onReady: () => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [consent, setConsent] = useState(false);
  const { busy, error, run } = useOperation();
  const paste = (text: string) => {
    // Invitations are one-time credentials. Never put them in a password field,
    // where iOS can offer to save or autofill the secret for a future visit.
    setCode('');
    parseInvitation(text, Date.now());
    setCode(text.trim());
  };
  const disabled =
    busy || !label.safeParse(name.trim()).success || (draft ? !consent : !code.trim());
  return (
    <Page
      title={draft ? 'Collaborate' : 'Join a Pulse'}
      back={onCancel}
      backLabel={busy && draft ? 'Close' : 'Cancel'}
      error={error}
      action={{
        label: draft ? 'Create shared Pulse' : 'Join',
        disabled,
        busy,
        truncate: 'never',
        onPress: () =>
          void run(async () => {
            if (draft) await sharing.create(draft.draftId, name.trim());
            else await sharing.join(code.trim(), name.trim());
            onReady();
          }),
      }}>
      {draft ? (
        <>
          <ThemedText type="headline">{draft.title}</ThemedText>
          <ThemedText>
            Create an independent shared Pulse. Your original draft stays separate and keeps its
            edit history.
          </ThemedText>
          <ThemedText>
            Editors can change the project and save copies. Previous Undo steps, usage and upload
            details stay private.
          </ThemedText>
        </>
      ) : (
        <ThemedText>
          Ask the owner for a private invitation. Join while the host is nearby and connected to the
          same local network.
        </ThemedText>
      )}
      <View style={styles.space} />
      <Field
        testID="sharing.name"
        label={draft ? 'Your name as owner' : 'Your display name'}
        value={name}
        onChangeText={setName}
        maxLength={60}
        editable={!busy}
        autoComplete="name"
        returnKeyType="done"
        placeholder="Name shown to collaborators"
      />
      {draft ? (
        <Pressable
          testID="sharing.consent"
          accessibilityRole="checkbox"
          accessibilityState={{ checked: consent, disabled: busy }}
          disabled={busy}
          style={[styles.consent, { backgroundColor: theme.card }]}
          onPress={() => setConsent(!consent)}>
          <Icon
            name={consent ? 'checkmark.square.fill' : 'square'}
            tintColor={consent ? theme.accent : theme.text}
            size={24}
          />
          <ThemedText style={styles.label}>
            I agree to share original recordings, including footage I trimmed out, along with
            current edits and text.
          </ThemedText>
        </Pressable>
      ) : (
        <>
          <ThemedText accessibilityLiveRegion="polite" type="subheadlineEmphasized">
            {code ? 'Private invitation ready' : 'Paste your private invitation'}
          </ThemedText>
          {Clipboard.isPasteButtonAvailable ? (
            <Clipboard.ClipboardPasteButton
              testID="sharing.paste"
              acceptedContentTypes={['url', 'plain-text']}
              displayMode="iconAndLabel"
              cornerStyle="capsule"
              backgroundColor={theme.accent}
              foregroundColor="#ffffff"
              style={styles.paste}
              onPress={(data) => {
                if (!busy) void run(() => paste(data.type === 'text' ? data.text : ''));
              }}
            />
          ) : (
            <Row
              testID="sharing.paste"
              title="Paste code"
              icon="doc.on.clipboard"
              disabled={busy}
              onPress={() => void run(async () => paste(await Clipboard.getStringAsync()))}
            />
          )}
        </>
      )}
      {busy && (
        <ThemedText accessibilityLiveRegion="polite">
          {draft ? 'Preparing the shared copy…' : 'Connecting to the host…'}
        </ThemedText>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  space: { flexGrow: 1 },
  paste: { width: '100%', height: 52 },
  label: { flex: 1 },
  consent: {
    minHeight: 52,
    padding: Spacing.three,
    borderRadius: Radius.row,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
});
