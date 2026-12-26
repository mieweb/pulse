import { useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { PrimaryButton } from '@/components/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { formatTime } from '@/features/editor/timeline-geometry';
import { useTheme } from '@/hooks/use-theme';
import { cleanDisplayText } from '@/utils/display-text';
import type { SharedEditorPresence } from './editor-presence';
import { Page, type Session } from './sharing-controls';

const activities = {
  viewing: 'Viewing',
  playing: 'Playing',
  scrubbing: 'Scrubbing',
  trimming: 'Trimming',
  captions: 'Editing captions',
  editing: 'Editing',
};

// Live samples only refresh this page. Keep the access list, revoke controls and
// sync announcements independent of where a collaborator is looking.
export function SharingActivity({
  session,
  presence,
  sheet,
  onDone,
  onManage,
}: {
  session: Session;
  presence: SharedEditorPresence;
  sheet?: boolean;
  onDone: () => void;
  onManage: () => void;
}) {
  const theme = useTheme();
  const peers = useSyncExternalStore(
    presence.port.subscribe,
    presence.getSnapshot,
    presence.getSnapshot,
  );
  const events = presence.getEvents();
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string>();
  const { height, fontScale } = useWindowDimensions();
  const size = height / fontScale < 680 ? 1 : 2;
  const pages = Math.ceil(peers.length / size);
  const start = Math.min(page, Math.max(0, pages - 1)) * size;
  const conflict = session.revision.beats.some((beat) => beat.conflicts.length);
  return (
    <Page
      title="Sharing"
      sheet={sheet}
      backLabel="Done"
      back={onDone}
      error={error}
      action={{
        testID: 'sharing.manage',
        label: conflict ? 'Review trims' : 'Manage access',
        variant: 'card',
        onPress: onManage,
      }}>
      {!!events.length && (
        <>
          <ThemedText type="headline" accessibilityRole="header">
            Recent activity
          </ThemedText>
          {events.slice(0, size === 1 ? 2 : 5).map((event) => (
            <View key={event.id} style={styles.event}>
              <ThemedText style={styles.fill} type="subheadline">
                {cleanDisplayText(event.name, 60) ?? 'Editor'} {event.action}
              </ThemedText>
              <ThemedText type="footnote" themeColor="textSecondary">
                {new Date(event.at).toLocaleTimeString(undefined, {
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </ThemedText>
            </View>
          ))}
        </>
      )}
      {!sheet && <View style={styles.fill} />}
      <ThemedText type="headline" accessibilityRole="header">
        Here now{peers.length ? ' · ' + peers.length.toLocaleString() : ''}
      </ThemedText>
      {!peers.length && (
        <ThemedText themeColor="textSecondary">No other editors are showing activity.</ThemedText>
      )}
      {peers.slice(start, start + size).map((peer) => {
        const index = session.revision.beats.findIndex(
          (beat) => beat.id === peer.beatId && beat.assetId === peer.assetId,
        );
        const beat = session.revision.beats[index];
        const detail = [
          activities[peer.focus.activity],
          beat && (beat.title || 'Beat ' + (index + 1).toLocaleString()),
        ]
          .filter(Boolean)
          .join(' · ');
        // The editor can still be waiting for the new revision's recording.
        const at = beat ? presence.resolve(peer.focus) : null;
        const jump = at == null ? null : 'Go to ' + formatTime(at);
        const content = (
          <>
            <View style={[styles.avatar, { backgroundColor: peer.color }]}>
              <ThemedText
                type="subheadlineEmphasized"
                maxFontSizeMultiplier={1}
                style={styles.initial}>
                {peer.initial}
              </ThemedText>
            </View>
            <View style={styles.fill}>
              <ThemedText type="headline">{peer.name}</ThemedText>
              <ThemedText type="subheadline" themeColor="textSecondary">
                {detail}
              </ThemedText>
              {jump && <ThemedText type="subheadlineEmphasized">{jump}</ThemedText>}
            </View>
          </>
        );
        const style = [styles.person, { backgroundColor: theme.card }];
        const description = peer.name + ', ' + detail;
        return jump ? (
          <Pressable
            key={peer.id}
            testID="sharing.jump"
            accessibilityRole="button"
            accessibilityLabel={description + ', ' + jump}
            accessibilityHint="Moves your playhead here once and closes Sharing."
            onPress={() => {
              if (presence.jump(peer.id)) onDone();
              else setError('That position is no longer available.');
            }}
            style={({ pressed }) => [
              style,
              pressed && { backgroundColor: theme.backgroundSelected },
            ]}>
            {content}
          </Pressable>
        ) : (
          <View key={peer.id} accessible accessibilityLabel={description} style={style}>
            {content}
          </View>
        );
      })}
      {pages > 1 && (
        <PrimaryButton
          testID="sharing.moreEditors"
          variant="card"
          label={size === 1 ? 'Next editor' : 'More editors'}
          onPress={() => setPage((start / size + 1) % pages)}
        />
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  event: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two },
  person: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.row,
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initial: { color: '#101217' },
});
