import { useState } from 'react';
import { Share, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useNow } from '@/hooks/use-now';
import { copyToClipboard } from '@/utils/clipboard';
import { invitationTTL } from './access';
import { sharing } from './sharing';
import { Page, Row, Status, useOperation, type Session } from './sharing-controls';

type Panel =
  | { kind: 'invite'; role: 'editor' | 'host' }
  | { kind: 'code'; role: 'editor' | 'host'; code: string; expires: number }
  | { kind: 'revoke'; name: string; channel: string }
  | { kind: 'stop' }
  | { kind: 'leave' };

export function Access({
  session,
  onBack,
  onLeave,
}: {
  session: Session;
  onBack: () => void;
  onLeave: () => void;
}) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const { busy, error, run } = useOperation();
  const owner = session.role === 'owner';
  const cancel = () => setPanel(null);
  if (panel?.kind === 'code')
    return <Invitation invitation={panel} onBack={cancel} hosting={session.hosting} />;
  if (panel) {
    const [title, message, confirm] = confirmation(panel);
    return (
      <Page
        title={title}
        back={cancel}
        backLabel="Cancel"
        error={error}
        action={{
          label: confirm,
          busy,
          disabled: busy || (panel.kind === 'invite' && !session.hosting),
          onPress: () =>
            void run(async () => {
              if (panel.kind === 'invite') {
                const expires = Date.now() + invitationTTL;
                const code = await sharing.invite(panel.role);
                setPanel({ kind: 'code', code, role: panel.role, expires });
              } else if (panel.kind === 'leave') {
                await sharing.leave();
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
      </Page>
    );
  }
  return (
    <Page title="Sharing" back={onBack} error={error}>
      <Status session={session} />
      {session.role !== 'editor' && (
        <>
          <ThemedText type="footnote" themeColor="textSecondary">
            Keep Pulse open while hosting. You can go back to your edits and keep hosting.
          </ThemedText>
          {session.role === 'host' && !session.ownerConnected && (
            <ThemedText type="footnote">
              Reconnect to the owner’s iPhone to renew hosting permission. You can keep editing
              offline until then.
            </ThemedText>
          )}
          <Row
            testID="sharing.host"
            title={session.hosting ? 'Stop hosting' : 'Host on this iPhone'}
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
      <View style={{ flexGrow: 1 }} />
      {owner ? (
        <>
          {!session.hosting && (
            <ThemedText>Start hosting on this iPhone to create invitations.</ThemedText>
          )}
          <Row
            testID="sharing.invite"
            title="Invite editor"
            detail="Give someone permission to edit this Pulse."
            icon="square.and.arrow.up"
            disabled={busy || !session.hosting}
            onPress={() => setPanel({ kind: 'invite', role: 'editor' })}
          />
          <Row
            testID="sharing.mac"
            title="Link my Mac"
            detail="Let your own trusted Mac host this Pulse."
            icon="link"
            disabled={busy || !session.hosting}
            onPress={() => setPanel({ kind: 'invite', role: 'host' })}
          />
        </>
      ) : (
        <Row
          title="Leave Pulse"
          destructive
          onPress={() => setPanel({ kind: 'leave' })}
          disabled={busy}
        />
      )}
    </Page>
  );
}

function confirmation(panel: Exclude<Panel, { kind: 'code' }>) {
  switch (panel.kind) {
    case 'invite':
      return panel.role === 'host'
        ? [
            'Link my Mac',
            'Link only a Mac you own and trust. It can host this Pulse and receive the private connection keys for editors.',
            'Create Mac code',
          ]
        : [
            'Invite editor',
            'An editor can change this Pulse and keep a copy of the original recordings, including trimmed-out footage. Send the invitation privately.',
            'Create invitation',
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
    case 'leave':
      return [
        'Leave this Pulse?',
        'This device will stop syncing. Your local work stays on this device, including edits that haven’t been sent.',
        'Leave Pulse',
      ];
  }
}

function Invitation({
  invitation,
  hosting,
  onBack,
}: {
  hosting: boolean;
  invitation: Extract<Panel, { kind: 'code' }>;
  onBack: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useOperation();
  const now = useNow(1000);
  const expired = !hosting || now >= invitation.expires;
  const mac = invitation.role === 'host';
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
              icon: 'square.and.arrow.up',
              busy,
              disabled: busy,
              onPress: () =>
                void run(async () => {
                  await Share.share({ message: invitation.code });
                }),
            }
          : undefined
      }>
      <ThemedText>
        {mac
          ? 'Paste this single-use code on your own Mac only.'
          : 'Send this single-use invitation to one editor. Anyone with the code can use it first.'}
      </ThemedText>
      <ThemedText>
        Codes expire after 10 minutes or sooner if hosting stops or switches devices.
      </ThemedText>
      <ThemedText type="headline">
        {expired
          ? 'Code expired. Create a new one to try again.'
          : `Expires at ${new Date(invitation.expires).toLocaleTimeString()}`}
      </ThemedText>
      <View style={{ flexGrow: 1 }} />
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
    </Page>
  );
}
