import Constants from 'expo-constants';
import { useEffect, useState } from 'react';
import { Platform, Share, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useNow } from '@/hooks/use-now';
import { copyToClipboard } from '@/utils/clipboard';
import { parseInvitation, validOfferName } from './access';
import type { SharedEditorPresence } from './editor-presence';
import { sharing } from './sharing';
import { SharingActivity } from './sharing-activity';
import { editorAccessNotice, OfferName, OfferNearby } from './sharing-nearby';
import { useNearbyOffer } from './use-nearby-offer';
import { ResolveTrim } from './sharing-trim';
import { Page, Row, Status, useOperation, type Session } from './sharing-controls';
import { WifiAwareSetup } from './wifi-aware';

export type InvitationDetails = {
  kind: 'code';
  role: 'editor' | 'host';
  code: string;
  expires: number;
};

export async function createInvitation(role: 'editor' | 'host'): Promise<InvitationDetails> {
  const raw = await sharing.invite(role);
  const code =
    Constants.expoConfig?.scheme === 'pulsenearby'
      ? raw.replace(/^pulsecam:/, 'pulsenearby:')
      : raw;
  return { kind: 'code', role, code, expires: parseInvitation(code, Date.now()).expires };
}

type Panel =
  | { kind: 'activity' }
  | { kind: 'invite'; role: 'editor' | 'host' }
  | InvitationDetails
  | { kind: 'trim'; id: string }
  | { kind: 'revoke'; name: string; channel: string }
  | { kind: 'history' }
  | { kind: 'stop' }
  | { kind: 'end' }
  | { kind: 'leave' };

export function Access({
  session,
  presence,
  fromEditor,
  hasDraft = true,
  initialInvitation,
  inviteError,
  syncError,
  waiting,
  onRetry,
  onBack,
  onLeave,
}: {
  session: Session;
  presence?: SharedEditorPresence;
  fromEditor?: boolean;
  hasDraft?: boolean;
  initialInvitation?: InvitationDetails;
  inviteError?: string;
  syncError?: string | null;
  waiting?: boolean;
  onRetry?: () => void;
  onBack: () => void;
  onLeave: () => void;
}) {
  const nextTrim = session.revision.beats.find((beat) => beat.conflicts.length);
  // Choose the entry screen once. Someone arriving never displaces controls mid-tap.
  const [panel, setPanel] = useState<Panel | null>(() => {
    if (initialInvitation) return initialInvitation;
    if (
      fromEditor &&
      presence &&
      !nextTrim &&
      !syncError &&
      !waiting &&
      (presence.getSnapshot().length || presence.getEvents().length)
    )
      return { kind: 'activity' };
    return null;
  });
  const [invitationError, setInvitationError] = useState(inviteError);
  const { busy, error, run } = useOperation();
  const [recoveredId, setRecoveredId] = useState<string>();
  const owner = session.role === 'owner';
  const cancel = () => setPanel(null);
  const nearby = useNearbyOffer();
  const [name, setName] = useState(session.owner);
  const canOffer =
    owner && nearby.available && session.hosting && !session.left && !session.recovered;
  const { stop } = nearby;
  useEffect(() => {
    if (!canOffer && nearby.state.kind !== 'idle') stop();
  }, [canOffer, nearby.state.kind, stop]);
  const offer = () => nearby.offer(session.id, name.trim());
  const finish = () => {
    stop();
    if (panel && panel === initialInvitation) onBack();
    else cancel();
  };
  if (session.recovered) {
    const saved = recoveredId === session.id;
    const { title, beats } = session.revision;
    return (
      <Page
        title="Recovery required"
        back={onBack}
        error={error}
        action={
          !saved && beats.length
            ? {
                label: 'Save private draft',
                busy,
                disabled: busy,
                truncate: 'never',
                onPress: () =>
                  void run(async () => {
                    await sharing.recover(session.id);
                    setRecoveredId(session.id);
                  }),
              }
            : undefined
        }>
        <ThemedText type="headline">{title || 'Untitled'}</ThemedText>
        <ThemedText accessibilityLiveRegion="polite">
          {saved
            ? 'Your recovered draft is on Home. It is private and ready to edit.'
            : 'Sharing is paused. Pulse found an earlier verified revision. Saving a private draft leaves the shared files untouched.'}
        </ThemedText>
        {beats.some((beat) => beat.conflicts.length > 0) && (
          <ThemedText>
            The private draft uses the last agreed trim. Other proposals stay in the shared history.
          </ThemedText>
        )}
        {beats.map((beat, index) => (
          <ThemedText key={beat.id}>
            {beat.title || 'Beat ' + (index + 1)} · {(beat.durationMs / 1000).toLocaleString()} s
          </ThemedText>
        ))}
      </Page>
    );
  }
  if (session.left)
    return (
      <Page title="Sharing ended" back={onBack}>
        <ThemedText>
          {hasDraft
            ? 'You can keep editing your private copy. Changes no longer sync with other devices.'
            : 'Sharing ended before this project finished downloading. No further changes will sync.'}
        </ThemedText>
      </Page>
    );
  if (panel?.kind === 'activity' && presence) {
    return (
      <SharingActivity
        session={session}
        presence={presence}
        sheet={fromEditor}
        onDone={onBack}
        onManage={cancel}
      />
    );
  }
  if (panel?.kind === 'trim') {
    const beat = session.revision.beats.find((beat) => beat.id === panel.id);
    if (beat?.conflicts.length) return <ResolveTrim beat={beat} onBack={cancel} />;
    return (
      <Page title="Trim resolved" back={cancel}>
        <ThemedText>The latest trim is already on the timeline.</ThemedText>
      </Page>
    );
  }
  // Keep the private invitation available when the owner stops offering.
  // Only an explicit button press starts (or restarts) an announcement.
  if (canOffer && nearby.state.kind !== 'idle') {
    return <OfferNearby nearby={nearby} name={name} onRetry={offer} onDone={finish} />;
  }
  if (panel?.kind === 'code')
    return (
      <Invitation
        invitation={panel}
        onBack={panel === initialInvitation ? onBack : cancel}
        hosting={session.hosting}
        nearby={canOffer && panel.role === 'editor' ? { name, setName, offer } : undefined}
      />
    );
  if (panel && panel.kind !== 'activity') {
    const [title, message, confirm] = confirmation(panel, hasDraft);
    return (
      <Page
        title={title}
        back={cancel}
        backLabel="Cancel"
        showSyncingGuide={panel.kind === 'leave'}
        error={error}
        action={{
          label: confirm,
          busy,
          disabled: busy || (panel.kind === 'invite' && !session.hosting),
          onPress: () =>
            void run(async () => {
              if (panel.kind === 'invite') {
                setPanel(await createInvitation(panel.role));
              } else if (panel.kind === 'history') {
                await sharing.enableHistory(session.id);
                cancel();
              } else if (panel.kind === 'leave' || panel.kind === 'end') {
                if (panel.kind === 'end') await sharing.endSharing();
                else await sharing.leave();
                onLeave();
              } else {
                if (panel.kind === 'stop') await sharing.setHosting(false);
                else await sharing.revoke(panel.channel);
                cancel();
              }
            }),
        }}>
        <Status session={session} />
        <ThemedText>{message}</ThemedText>
        {panel.kind === 'leave' && (
          <ThemedText>To sync later, tap Cancel and reconnect to a host.</ThemedText>
        )}
      </Page>
    );
  }
  // The list can extend above thumb reach. Keep a path through every conflict
  // in the footer, including when Export opens this screen on a long project.
  return (
    <Page
      title="Sharing"
      back={onBack}
      backLabel="Done"
      showSyncingGuide
      action={
        nextTrim
          ? {
              label: 'Choose trim',
              disabled: busy,
              onPress: () => setPanel({ kind: 'trim', id: nextTrim.id }),
            }
          : presence && hasDraft
            ? {
                testID: 'sharing.activity',
                label: 'Here now',
                disabled: busy,
                variant: 'card',
                onPress: () => setPanel({ kind: 'activity' }),
              }
            : undefined
      }
      error={error || syncError || invitationError}>
      <Status session={session} preparing={!hasDraft && !syncError} />
      {nextTrim && presence && hasDraft && (
        <Row
          title="Here now"
          testID="sharing.activity"
          onPress={() => setPanel({ kind: 'activity' })}
        />
      )}
      {!hasDraft && !syncError ? (
        <ThemedText>
          Keep Pulse open on both devices. You can tap Done and follow progress on Home.
        </ThemedText>
      ) : waiting && hasDraft ? (
        <ThemedText>Keep Pulse open on both devices to finish syncing before export.</ThemedText>
      ) : null}
      <View style={{ flexGrow: 1 }} />
      {!!syncError && onRetry && <Row title="Try again" icon="arrow.clockwise" onPress={onRetry} />}
      {session.revision.beats.map((beat, index) =>
        beat.conflicts.length ? (
          <Row
            key={beat.id}
            testID="sharing.resolve"
            title={beat.title || 'Beat ' + (index + 1)}
            icon="scissors"
            detail="Choose a trim before exporting"
            disabled={busy}
            onPress={() => setPanel({ kind: 'trim', id: beat.id })}
          />
        ) : null,
      )}
      {session.role !== 'editor' && (
        <>
          <ThemedText type="footnote" themeColor="textSecondary">
            Keep Pulse open on both devices to sync nearby. Editors reconnect automatically.
          </ThemedText>
          {session.role === 'host' && !session.ownerConnected && (
            <ThemedText type="footnote">
              Reconnect to the owner’s device to renew hosting permission. You can keep editing
              offline until then.
            </ThemedText>
          )}
          <Row
            testID="sharing.host"
            title={session.hosting ? 'Stop hosting' : 'Host on this device'}
            icon="link"
            disabled={busy}
            onPress={() =>
              session.hosting
                ? setPanel({ kind: 'stop' })
                : void run(() => sharing.setHosting(true))
            }
          />
        </>
      )}
      {!!session.peers.length && (
        <ThemedText type="headline" accessibilityRole="header">
          People and devices
        </ThemedText>
      )}
      {session.peers.map((peer) => {
        const detail = `${peer.role === 'host' ? 'Linked host' : 'Editor'} · ${peer.connected ? 'Connected' : 'Offline'}`;
        return owner ? (
          <Row
            key={peer.channel}
            title={peer.name}
            detail={detail + ' · Revoke access'}
            disabled={busy}
            onPress={() => setPanel({ kind: 'revoke', name: peer.name, channel: peer.channel })}
          />
        ) : (
          <ThemedText key={peer.channel}>
            {peer.name} · {detail}
          </ThemedText>
        );
      })}
      {owner ? (
        <>
          {!session.revision.activity && hasDraft && (
            <Row
              testID="sharing.history"
              title="Share history"
              detail="Include earlier edits and deleted footage."
              icon="clock.arrow.circlepath"
              disabled={busy || waiting || !!syncError}
              onPress={() => setPanel({ kind: 'history' })}
            />
          )}
          {!session.hosting && (
            <ThemedText>Start hosting on this device to create invitations.</ThemedText>
          )}
          <Row
            testID="sharing.invite"
            title="Invite editor"
            detail="Give someone permission to edit this Pulse."
            icon="square.and.arrow.up"
            disabled={busy || !session.hosting}
            onPress={() => {
              setInvitationError(undefined);
              setPanel({ kind: 'invite', role: 'editor' });
            }}
          />
          <Row
            testID="sharing.mac"
            title="Link my Mac"
            detail="Let your own trusted Mac host this Pulse."
            icon="link"
            disabled={busy || !session.hosting}
            onPress={() => setPanel({ kind: 'invite', role: 'host' })}
          />
          {nearby.available && (
            <>
              {canOffer && <OfferName name={name} setName={setName} />}
              <Row
                testID="sharing.offerNearby"
                title="Offer nearby"
                icon="person.2"
                disabled={busy || !canOffer || !validOfferName(name.trim())}
                onPress={offer}
              />
            </>
          )}
        </>
      ) : null}
      {((owner && session.hosting) || session.role === 'editor') && (
        <WifiAwareSetup publish={owner} disabled={busy} />
      )}
      <Row
        title={owner ? 'End sharing' : 'Leave Pulse'}
        destructive
        disabled={busy || (owner && !hasDraft)}
        onPress={() => setPanel({ kind: owner ? 'end' : 'leave' })}
      />
    </Page>
  );
}

function confirmation(
  panel: Exclude<Panel, { kind: 'code' | 'trim' | 'activity' }>,
  hasDraft: boolean,
) {
  switch (panel.kind) {
    case 'invite':
      return panel.role === 'host'
        ? [
            'Link my Mac',
            'Link only a Mac you own and trust. It can host this Pulse and receive private connection keys for editors. The project can include earlier edits and deleted or trimmed footage.',
            'Create Mac code',
          ]
        : [
            'Invite editor',
            `An editor can change this Pulse. ${editorAccessNotice} Send the invitation privately.`,
            'Create invitation',
          ];
    case 'history':
      return [
        'Share all saved history?',
        'Current and future collaborators can see history saved on editors’ devices and keep original recordings, including deleted and trimmed footage. Future edits will appear in Shared history. This can’t be undone. Update all devices first.',
        'Share history',
      ];
    case 'revoke':
      return [
        `Revoke access for ${panel.name}?`,
        'Connected devices update now. An offline linked Mac can continue hosting until it reconnects or its 24-hour permission expires. Downloaded copies stay on each device.',
        'Revoke access',
      ];
    case 'stop':
      return [
        'Stop hosting?',
        'Other devices can keep editing offline. They can sync again when a host is available.',
        'Stop hosting',
      ];
    case 'end':
      return [
        'End sharing for everyone?',
        'This draft becomes private. Invitations and access for all devices are revoked. Downloaded copies stay on each device. An offline Mac can keep hosting for up to 24 hours.',
        'End sharing',
      ];
    case 'leave':
      return [
        'Leave this Pulse?',
        hasDraft
          ? 'If you leave, your draft and unsent edits stay on this device and won’t sync again.'
          : 'If you leave now, the download will stop and you won’t have a draft to edit.',
        'Leave Pulse',
      ];
  }
}

function Invitation({
  invitation,
  hosting,
  onBack,
  nearby,
}: {
  hosting: boolean;
  invitation: Extract<Panel, { kind: 'code' }>;
  onBack: () => void;
  nearby?: { name: string; setName: (value: string) => void; offer: () => void };
}) {
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useOperation();
  const now = useNow(1000);
  const expired = !hosting || now >= invitation.expires;
  const mac = invitation.role === 'host';
  const nearbyAction = nearby && {
    testID: 'sharing.offerNearby',
    label: 'Offer nearby',
    accessibilityHint: `Shows ${nearby.name.trim()} to anyone nearby or on this network for two minutes.`,
    disabled: busy || !validOfferName(nearby.name.trim()),
    onPress: nearby.offer,
  };
  return (
    <Page
      title={mac ? 'Link my Mac' : 'Invite editor'}
      backLabel="Done"
      back={onBack}
      error={error}
      action={
        !expired
          ? {
              label: 'Share privately',
              icon: nearby ? undefined : 'square.and.arrow.up',
              busy,
              disabled: busy,
              onPress: () =>
                void run(async () => {
                  // Android's share sheet reads text from message and ignores url.
                  await Share.share(
                    mac || Platform.OS === 'android'
                      ? { message: invitation.code }
                      : { url: invitation.code },
                  );
                }),
            }
          : nearbyAction
      }
      additionalAction={expired ? undefined : nearbyAction}>
      <ThemedText>
        {mac
          ? 'Paste this single-use code on your own Mac only.'
          : 'Keep Pulse open while the editor joins. They keep access until you revoke it or they leave.'}
      </ThemedText>
      {!mac && <ThemedText>{editorAccessNotice}</ThemedText>}
      <View style={{ flexGrow: 1 }} />
      {!expired && (
        <ThemedText>
          {mac
            ? 'Keep Pulse open while linking. The code expires after 10 minutes or when you stop hosting.'
            : 'Send the private link to one editor. Anyone with the link can use it first. It expires when you stop hosting or after 10 minutes.'}
        </ThemedText>
      )}
      <ThemedText type="headline">
        {expired
          ? 'Code expired. Create a new one to try again.'
          : `${mac ? 'Code' : 'Private link'} expires at ${new Date(invitation.expires).toLocaleTimeString()}`}
      </ThemedText>
      {!expired && (
        <Row
          testID="sharing.copy"
          title={copied ? 'Copied' : 'Copy code'}
          icon="doc.on.doc"
          disabled={busy}
          onPress={() =>
            void run(async () => {
              if (!(await copyToClipboard(invitation.code)))
                throw new Error('Couldn’t copy the code. Try sharing it privately.');
              setCopied(true);
            })
          }
        />
      )}
      {nearby && <OfferName name={nearby.name} setName={nearby.setName} />}
      {!mac && hosting && <WifiAwareSetup publish disabled={busy} />}
    </Page>
  );
}
