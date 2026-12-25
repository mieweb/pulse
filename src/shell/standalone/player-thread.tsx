import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactNode, type Ref } from 'react';
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Icon } from '@/components/icon';
import { MaxTextScale } from '@/constants/theme';
import { useScreenFocusEffect } from '@/core/navigation/focus';
import { playerReplies } from '@/db/drafts';
import { CommandButton } from '@/features/editor/editor-controls';
import {
  isPublicVideo,
  loadVideoReplies,
  registerReplySource,
} from '@/features/upload/core/video-replies';
import { preparePlayback } from '@/features/upload/pairing/player-link';
import { formatCount, formatDuration } from '@/utils/format';
import type { ExampleBeat } from './example-beats';
import { replySource } from './reply-source';
import { applyReplyPage, type SharedThread, threadEntries } from './thread-entries';

/** A collapsed thread costs one row above the controls, without shortening the picture. */
export function PlayerThread({
  ref,
  navigate,
  maxWidth,
  gestureExclusion,
  uri,
  preparing,
  ready,
  durationMs,
  beats,
  current,
  expanded,
  onExpand,
  onSeek,
  bottom,
  height,
}: {
  ref: Ref<View>;
  navigate: (action: () => void) => void;
  maxWidth: number;
  gestureExclusion: ReactNode;
  uri: string;
  preparing: boolean;
  ready: boolean;
  durationMs: number;
  beats: ExampleBeat[];
  current: number;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  onSeek: (ms: number) => void;
  bottom: number;
  height: number;
}) {
  const [drafts, setDrafts] = useState<ReturnType<typeof playerReplies>>([]);
  const [shared, setShared] = useState<SharedThread | null>(null);
  const [request, setRequest] = useState<{ before?: number } | null>(null);
  const publicVideo = isPublicVideo(uri);
  useScreenFocusEffect(
    useCallback(() => {
      setDrafts(playerReplies(replySource(uri)));
      if (publicVideo) setRequest({});
    }, [uri, publicVideo]),
  );
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void loadVideoReplies(uri, controller.signal, request.before).then((page) => {
      if (controller.signal.aborted) return;
      setShared((previous) => applyReplyPage(previous, page, request.before));
      setRequest(null);
    });
    return () => controller.abort();
  }, [uri, request]);
  // The editor needs the source while this player is beneath it. Refreshes and
  // preparing a new frame must not remove the association from that mounted route.
  const canReply = shared !== null;
  useEffect(() => {
    if (canReply) return registerReplySource(uri);
  }, [canReply, uri]);
  const entries = useMemo(
    () => threadEntries(beats, drafts, shared, durationMs),
    [beats, drafts, shared, durationMs],
  );
  const { fontScale } = useWindowDimensions();
  if (preparing || (!entries.length && !publicVideo)) return null;
  const replyCount = entries.length - beats.length;
  const more = shared?.nextBefore !== undefined;
  const compact = fontScale > 1.3;
  const pageAction = request
    ? 'Loading…'
    : shared?.retryEarlier
      ? 'Retry loading earlier replies'
      : 'Load earlier replies';
  const shortPageAction = shared?.retryEarlier ? 'Retry' : 'Load more';
  const number = replyCount.toLocaleString() + (more ? '+' : '');
  const count = more ? number + ' replies' : formatCount(replyCount, 'reply', 'replies');
  const title = expanded
    ? publicVideo
      ? 'Thread'
      : drafts.length
        ? 'On this device'
        : 'Beats'
    : (beats[current]?.title ?? (replyCount ? null : 'Replies'));
  return (
    <View
      ref={ref}
      collapsable={false}
      key={fontScale}
      style={[
        styles.panel,
        { bottom },
        expanded && styles.open,
        expanded && { maxWidth: Math.min(480, maxWidth) },
      ]}>
      {/* Higher Android Back sensitivity can extend past the reported gesture insets. */}
      {expanded && gestureExclusion}
      {expanded && (
        <FlatList
          style={{ maxHeight: height }}
          data={entries}
          keyExtractor={(entry) =>
            'beat' in entry
              ? 'beat-' + entry.beat
              : 'draftId' in entry
                ? 'draft-' + entry.draftId
                : 'video-' + entry.artifactId
          }
          ListFooterComponent={
            more ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={pageAction}
                accessibilityState={{ disabled: !!request, busy: !!request }}
                style={styles.more}
                disabled={!!request}
                onPress={() => setRequest({ before: shared?.nextBefore })}>
                <Text style={styles.text} accessibilityLiveRegion="polite">
                  {compact && !request ? shortPageAction : pageAction}
                </Text>
              </Pressable>
            ) : publicVideo && (!shared || !replyCount) ? (
              <Text style={styles.notice} accessibilityLiveRegion="polite">
                {request
                  ? 'Loading replies…'
                  : shared
                    ? 'No replies yet'
                    : 'Shared replies unavailable'}
              </Text>
            ) : null
          }
          renderItem={({ item }) => {
            const selected = 'beat' in item && item.beat === current;
            const time = formatDuration(item.startMs, { floor: true });
            return (
              <View style={styles.entry}>
                {'artifactId' in item ? (
                  <Icon name="person.2" size={16} tintColor="#fff" />
                ) : (
                  'draftId' in item && (
                    <Icon name="arrowshape.turn.up.left.fill" size={16} tintColor="#ddd" />
                  )
                )}
                <Pressable
                  style={styles.item}
                  accessibilityRole="button"
                  accessibilityLabel={
                    'beat' in item
                      ? 'Beat ' + (item.beat + 1) + ', ' + item.title + ', ' + time
                      : 'Play reply, ' +
                        item.title +
                        ', ' +
                        time +
                        ('draftId' in item ? ', on this device' : '')
                  }
                  accessibilityState={{ selected, disabled: !ready }}
                  disabled={!ready}
                  onPress={() => {
                    if ('beat' in item) onSeek(item.startMs);
                    else if ('sharedIndex' in item && shared) {
                      // A push keeps the paused parent underneath its reply, even for
                      // two consecutive player screens. Only the opaque request enters history.
                      navigate(() => {
                        onSeek(item.startMs);
                        const request = preparePlayback(shared.replies[item.sharedIndex].url);
                        router.push({ pathname: '/player', params: { request, playOnOpen: '1' } });
                      });
                    } else if ('draftId' in item) {
                      navigate(() => {
                        onSeek(item.startMs);
                        router.push({
                          pathname: '/editor',
                          params: { draftId: item.draftId, playOnOpen: 'fullScreen' },
                        });
                      });
                    }
                  }}>
                  <View style={styles.name}>
                    <Text numberOfLines={2} style={[styles.text, selected && styles.selected]}>
                      {item.title}
                    </Text>
                    {publicVideo && 'draftId' in item && (
                      <Text style={styles.local}>On this device</Text>
                    )}
                  </View>
                  {!('beat' in item) ? (
                    <Icon name="play.fill" size={15} tintColor="#fff" />
                  ) : (
                    <Text maxFontSizeMultiplier={MaxTextScale} style={styles.time}>
                      {time}
                    </Text>
                  )}
                </Pressable>
                {!('beat' in item) && (
                  <Pressable
                    style={styles.seek}
                    disabled={!ready}
                    accessibilityRole="button"
                    accessibilityLabel={'Go to original at ' + time}
                    onPress={() => onSeek(item.startMs)}>
                    <Text maxFontSizeMultiplier={MaxTextScale} style={[styles.time, styles.link]}>
                      {time}
                    </Text>
                  </Pressable>
                )}
              </View>
            );
          }}
        />
      )}
      <View style={styles.row}>
        <Pressable
          testID="player.thread"
          style={styles.toggle}
          accessibilityRole="button"
          disabled={!expanded && !ready}
          accessibilityState={{ expanded, disabled: !expanded && !ready }}
          accessibilityLabel={[
            expanded ? 'Collapse' : 'Show',
            'beats and replies',
            title,
            replyCount ? count : null,
          ]
            .filter(Boolean)
            .join(', ')}
          onPress={() => onExpand(!expanded)}>
          {!!title && (
            <Text numberOfLines={1} maxFontSizeMultiplier={MaxTextScale} style={styles.text}>
              {title}
            </Text>
          )}
          {replyCount > 0 && (
            <>
              <Icon name="text.bubble" size={15} tintColor="#fff" />
              <Text numberOfLines={1} maxFontSizeMultiplier={MaxTextScale} style={styles.count}>
                {compact ? number : count}
              </Text>
            </>
          )}
          <Icon name={expanded ? 'chevron.down' : 'chevron.up'} size={15} tintColor="#fff" />
        </Pressable>
        {expanded && publicVideo && (
          <CommandButton
            icon="arrow.clockwise"
            label="Refresh replies"
            testID="player.refreshReplies"
            disabled={!!request}
            onPress={() => setRequest({})}
            tintColor="#fff"
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    alignSelf: 'center',
    maxWidth: '92%',
    backgroundColor: 'rgba(17,17,19,0.82)',
    borderRadius: 22,
    overflow: 'hidden',
  },
  open: { width: '92%', backgroundColor: 'rgba(17,17,19,0.94)' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 8,
    paddingHorizontal: 12,
    minHeight: 44,
  },
  text: { color: '#fff', fontSize: 14, flexShrink: 1 },
  name: { flexShrink: 1 },
  local: { color: '#ccc', fontSize: 12 },
  more: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  notice: { color: '#ccc', textAlign: 'center', padding: 12 },
  selected: { fontWeight: '700' },
  link: { textDecorationLine: 'underline' },
  count: { color: '#fff', fontSize: 14, fontWeight: '600' },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: '#ffffff38',
  },
  item: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    paddingVertical: 6,
    flex: 1,
  },
  time: { color: '#ddd', fontVariant: ['tabular-nums'], fontSize: 13 },
  seek: { minHeight: 44, minWidth: 44, alignItems: 'flex-end', justifyContent: 'center' },
});
