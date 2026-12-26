import * as Clipboard from 'expo-clipboard';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { label, parseInvitation, validOfferName } from './access';
import type { SharedEditorPresence } from './editor-presence';
import { sharing } from './sharing';
import { Access, createInvitation, type InvitationDetails } from './sharing-access';
import { Field, Page, Row, useOperation } from './sharing-controls';
import { editorAccessNotice, NearbyOffers, NearbyRequest } from './sharing-nearby';
import { isLinked, sharingLabel } from './sharing-view';
import { useNearbyOffer } from './use-nearby-offer';
import { WifiAwareSetup } from './wifi-aware';

const historyConsent =
  'I agree to share all saved edit history, text and original recordings, including footage I deleted or trimmed out.';

type Selection =
  | { kind: 'open'; projectId: string; beatId?: string }
  | { kind: 'manage'; projectId: string; invitation?: InvitationDetails; inviteError?: string };

export type SharingEntry =
  | { kind: 'list' }
  | { kind: 'create'; draftId: string; title: string }
  | { kind: 'join'; invitation?: string }
  | Selection;

type Props = {
  entry: SharingEntry;
  onClose: () => void;
  onOpenDraft: (id: string, clipId?: string) => void;
  presence?: SharedEditorPresence;
};

export function SharingScreen({ entry, onClose, onOpenDraft, presence }: Props) {
  const state = useSyncExternalStore(sharing.subscribe, sharing.getSnapshot, sharing.getSnapshot);
  const [selected, setSelected] = useState<Selection | null>(
    entry.kind === 'open' || entry.kind === 'manage' ? entry : null,
  );
  const [joining, setJoining] = useState(false);
  const { run, busy, error } = useOperation();

  if (!sharing.available) {
    return (
      <Page title="Nearby editing unavailable" back={onClose} backLabel="Close">
        <ThemedText>
          Open the invitation in a version of Pulse that supports nearby editing.
        </ThemedText>
      </Page>
    );
  }
  if (selected) {
    const back = () => {
      if (entry.kind === 'list') setSelected(null);
      else if (entry.kind === 'create') onOpenDraft(entry.draftId);
      else onClose();
    };
    return (
      <SelectedProject
        entry={selected}
        onClose={back}
        onOpenDraft={onOpenDraft}
        presence={presence}
      />
    );
  }
  if (entry.kind === 'create' || entry.kind === 'join' || joining) {
    return (
      <Connect
        draft={entry.kind === 'create' ? entry : undefined}
        invitation={entry.kind === 'join' ? entry.invitation : undefined}
        onReady={(selection) => {
          setJoining(false);
          setSelected(selection);
        }}
        onCancel={() => {
          if (joining) setJoining(false);
          else onClose();
        }}
      />
    );
  }
  const projects = state.projects.filter(isLinked);
  return (
    <Page
      title="Shared Pulses"
      backLabel="Library"
      back={onClose}
      error={error || state.error}
      action={{ label: 'Join', icon: 'link', disabled: busy, onPress: () => setJoining(true) }}>
      <ThemedText themeColor="textSecondary">
        Shared projects also appear on Home. Open one to edit as usual. Nearby devices sync
        automatically while Pulse is open.
      </ThemedText>
      <View style={styles.space} />
      {projects.map((project) => (
        <Row
          key={project.id}
          testID="sharing.project"
          title={project.title}
          detail={sharingLabel(project)}
          disabled={busy}
          onPress={() => setSelected({ kind: 'open', projectId: project.id })}
        />
      ))}
      {!projects.length && <ThemedText type="headline">No shared Pulses yet</ThemedText>}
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

/** Once a local draft is available, every path to editing uses the ordinary editor route. */
function SelectedProject({ entry, onClose, onOpenDraft, presence }: Props & { entry: Selection }) {
  const state = useSyncExternalStore(sharing.subscribe, sharing.getSnapshot, sharing.getSnapshot);
  const { run, error, busy } = useOperation();
  const { projectId } = entry;
  const project = state.projects.find((project) => project.id === projectId);
  const session = state.current?.id === projectId ? state.current : null;
  const sessionId = session?.id;
  const activity = useMemo(
    () => presence ?? (sessionId ? sharing.editorPresence(sessionId) : undefined),
    [presence, sessionId],
  );
  const opened = useRef(false);
  const beatId = entry.kind === 'open' ? entry.beatId : undefined;
  const clipId = beatId && project?.draftId ? sharing.localBeatId(projectId, beatId) : undefined;
  const missingBeat = !!beatId && !clipId;
  const draftId = project?.draftId;
  useEffect(() => {
    if (sharing.getSnapshot().current?.id !== projectId) void run(() => sharing.open(projectId));
  }, [projectId, run]);
  useEffect(() => {
    if (
      !session ||
      session.recovered ||
      entry.kind !== 'open' ||
      !draftId ||
      missingBeat ||
      opened.current
    )
      return;
    opened.current = true;
    onOpenDraft(draftId, clipId);
  }, [session, entry.kind, draftId, clipId, missingBeat, onOpenDraft]);
  const retry = () =>
    void run(async () => {
      await sharing.start();
      await sharing.open(projectId);
    });
  const problem = error || project?.error || (!session ? state.error : null);
  if (session && (entry.kind === 'manage' || session.left || session.recovered || !draftId)) {
    return (
      <Access
        key={session.id}
        session={session}
        presence={activity}
        fromEditor={!!presence}
        hasDraft={!!draftId}
        syncError={problem}
        inviteError={entry.kind === 'manage' ? entry.inviteError : undefined}
        initialInvitation={entry.kind === 'manage' ? entry.invitation : undefined}
        waiting={project?.waiting}
        onRetry={retry}
        onBack={onClose}
        onLeave={onClose}
      />
    );
  }
  const unavailable = missingBeat && !!draftId && !project?.waiting;
  return (
    <Page
      title={project?.title || 'Opening Pulse'}
      back={onClose}
      backLabel="Close"
      error={problem}
      action={
        draftId && missingBeat
          ? { label: 'Open project', onPress: () => onOpenDraft(draftId) }
          : undefined
      }>
      {!problem && !unavailable && <ActivityIndicator accessibilityLabel="Opening Pulse" />}
      <ThemedText accessibilityLiveRegion="polite">
        {unavailable ? 'This beat is no longer in the project.' : project?.status}
      </ThemedText>
      {project?.waiting && (
        <ThemedText>
          Waiting for recordings. Keep Pulse open on both devices. You can return to Home while they
          sync.
        </ThemedText>
      )}
      {!!problem && (
        <Row title="Try again" icon="arrow.clockwise" disabled={busy} onPress={retry} />
      )}
    </Page>
  );
}

function Connect({
  draft,
  invitation,
  onReady,
  onCancel,
}: {
  draft?: Extract<SharingEntry, { kind: 'create' }>;
  invitation?: string;
  onReady: (selection: Selection) => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  // Memberships can finish loading after a cold-start invitation. Once the
  // user types or clears the field, a late suggestion must leave it alone.
  const [inputName, setName] = useState(sharing.savedName);
  const previousName = useSyncExternalStore(
    sharing.subscribe,
    sharing.membershipName,
    sharing.membershipName,
  );
  const name = inputName ?? previousName;
  const [code, setCode] = useState(invitation ?? '');
  const [invalid, setInvalid] = useState(() => {
    if (!invitation) return null;
    try {
      parseInvitation(invitation, Date.now());
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Invalid invitation.';
    }
  });
  const [consent, setConsent] = useState(false);
  const { busy, error, run } = useOperation();
  const nearby = useNearbyOffer();
  const { browse, stop, state } = nearby;
  const findOffers = nearby.available && !draft && !invitation && !code;
  // Keep a crowded network from pushing the first offer above thumb reach.
  const { height, fontScale } = useWindowDimensions();
  const [page, setPage] = useState(0);
  const pageSize = height >= 1000 && fontScale <= 1.1 ? 2 : 1;
  const offerCount = state.kind === 'browsing' ? state.offers.length : 0;
  const pageCount = Math.ceil(offerCount / pageSize);
  const currentPage = page < pageCount ? page : 0;
  const moreOffers =
    pageCount > 1
      ? {
          label: 'More offers',
          testID: 'sharing.moreOffers',
          onPress: () => setPage((currentPage + 1) % pageCount),
        }
      : undefined;
  useEffect(() => {
    if (findOffers) browse();
  }, [browse, findOffers]);

  // A new deep link can open before the previous screen finishes dismissing.
  const pendingLink = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (pendingLink.current) sharing.cancelJoin(pendingLink.current);
      pendingLink.current = null;
    },
    [],
  );
  const paste = (text: string) => {
    // Invitations are one-time credentials. Never put them in a password field,
    // where iOS can offer to save or autofill the secret for a future visit.
    setInvalid(null);
    setCode('');
    parseInvitation(text, Date.now());
    if (findOffers) stop();
    setCode(text.trim());
  };
  const nameValid = label.safeParse(name.trim()).success;
  const disabled = busy || !!invalid || !nameValid || (draft ? !consent : !code.trim());
  const cancel = () => {
    if (findOffers) stop();
    else if (pendingLink.current) {
      sharing.cancelJoin(pendingLink.current);
      pendingLink.current = null;
    }
    onCancel();
  };
  if (
    findOffers &&
    (state.kind === 'requesting' || state.kind === 'verify' || state.kind === 'joining')
  ) {
    return <NearbyRequest state={state} onCancel={cancel} />;
  }
  const submit = () =>
    void run(async () => {
      if (!draft) {
        pendingLink.current = parseInvitation(code, Date.now()).channel;
        try {
          const projectId = await sharing.join(code.trim(), name.trim());
          if (!pendingLink.current) return;
          if (!projectId) throw new Error('Couldn’t open this Pulse. Try again.');
          return onReady({ kind: 'open', projectId });
        } finally {
          pendingLink.current = null;
        }
      }
      await sharing.create(draft.draftId, name.trim());
      const projectId = sharing.getSnapshot().current?.id;
      if (!projectId) throw new Error('Couldn’t open this Pulse. Try again.');
      // The draft is linked even if issuing its first invitation fails. Retry in Sharing,
      // never by making a second project.
      try {
        const invitation = await createInvitation('editor');
        onReady({ kind: 'manage', projectId, invitation });
      } catch (error) {
        onReady({
          kind: 'manage',
          projectId,
          inviteError:
            error instanceof Error
              ? error.message
              : 'Couldn’t create an invitation. Tap Invite editor to try again.',
        });
      }
    });
  return (
    <Page
      title={draft || findOffers ? 'Collaborate' : 'Join a Pulse'}
      back={cancel}
      backLabel={busy && draft ? 'Close' : 'Cancel'}
      error={
        error ||
        invalid ||
        (findOffers && name.trim() && !validOfferName(name.trim())
          ? 'Remove formatting controls from the name to request a nearby offer.'
          : undefined)
      }
      action={
        findOffers
          ? moreOffers
          : {
              label: draft ? 'Invite editor' : 'Join',
              disabled,
              busy,
              truncate: 'never',
              onPress: submit,
            }
      }>
      {draft ? (
        <>
          <ThemedText type="headline">{draft.title}</ThemedText>
          <ThemedText>
            Everyone edits the same timeline. Editors keep access until you revoke it or they leave.
            They can keep copies even after sharing ends.
          </ThemedText>
          <ThemedText>
            Upload details stay private. Publishing a video shares the finished cut without its edit
            history.
          </ThemedText>
        </>
      ) : (
        <>
          <ThemedText>
            Keep Wi-Fi on and Pulse open on both devices. Use the same local network or connect
            directly on compatible devices. After joining, open the project from Home.
          </ThemedText>
          <ThemedText>{editorAccessNotice}</ThemedText>
        </>
      )}
      <ThemedText type="footnote" themeColor="textSecondary">
        While you edit, other editors can see your name, activity and playhead position.
      </ThemedText>
      <View style={styles.space} />
      {findOffers && (
        <NearbyOffers
          nearby={nearby}
          start={currentPage * pageSize}
          pageSize={pageSize}
          disabled={busy || !validOfferName(name.trim())}
          onRequest={(id) =>
            nearby.request(id, name.trim(), (projectId) => onReady({ kind: 'open', projectId }))
          }
        />
      )}
      <Field
        testID="sharing.name"
        label={draft ? 'Your name as owner' : 'Your display name'}
        value={name}
        onChangeText={setName}
        maxLength={60}
        editable={!busy}
        autoComplete="name"
        autoCapitalize="words"
        returnKeyType="done"
        placeholder="Name shown to collaborators"
      />
      {draft ? (
        <Pressable
          testID="sharing.consent"
          accessibilityRole="checkbox"
          accessibilityLabel={historyConsent}
          accessibilityState={{ checked: consent, disabled: busy }}
          disabled={busy}
          style={[styles.consent, { backgroundColor: theme.card }]}
          onPress={() => setConsent(!consent)}>
          <Icon
            name={consent ? 'checkmark.square.fill' : 'square'}
            tintColor={consent ? theme.accent : theme.text}
            size={24}
          />
          <ThemedText style={styles.label}>{historyConsent}</ThemedText>
        </Pressable>
      ) : (
        <>
          <ThemedText accessibilityLiveRegion="polite" type="subheadlineEmphasized">
            {code && !invalid
              ? 'Private invitation ready'
              : findOffers
                ? 'Or paste a private invitation'
                : 'Paste your private invitation'}
          </ThemedText>
          {(!code || invalid || error) &&
            (Clipboard.isPasteButtonAvailable ? (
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
            ))}
          <WifiAwareSetup publish={false} disabled={busy} />
        </>
      )}
      {busy && (
        <ThemedText accessibilityLiveRegion="polite">
          {draft ? 'Preparing your invitation…' : 'Connecting to the host…'}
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
