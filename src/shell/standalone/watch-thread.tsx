import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Icon } from '@/components/icon';
import { MaxTextScale } from '@/constants/theme';
import { useScreenFocusEffect } from '@/core/navigation/focus';
import { watchReplies } from '@/db/drafts';
import { CommandButton } from '@/features/editor/editor-controls';
import { formatCount, formatDuration } from '@/utils/format';
import type { ExampleBeat } from './example-beats';
import { closeToHome } from './navigation';

type Entry = { title: string; startMs: number; beat?: number; draftId?: string };

/** A collapsed thread costs one row above the controls, without shortening the picture. */
export function WatchThread({
  source,
  beats,
  current,
  expanded,
  onExpand,
  onSeek,
  bottom,
  height,
}: {
  source: string;
  beats: ExampleBeat[];
  current: number;
  expanded: boolean;
  onExpand: (expanded: boolean) => void;
  onSeek: (ms: number) => void;
  bottom: number;
  height: number;
}) {
  const [replies, setReplies] = useState<ReturnType<typeof watchReplies>>([]);
  useScreenFocusEffect(
    useCallback(() => {
      setReplies(watchReplies(source));
    }, [source]),
  );
  const entries = useMemo<Entry[]>(
    () =>
      [
        ...beats.map((beat, index) => ({ ...beat, beat: index })),
        ...replies.map((r) => ({
          title: r.name || 'Untitled reply',
          startMs: r.atMs,
          draftId: r.id,
        })),
      ].sort((a, b) => a.startMs - b.startMs),
    [beats, replies],
  );
  const { fontScale } = useWindowDimensions();
  const compact = fontScale > 1.3;
  const count = formatCount(replies.length, 'reply', 'replies');
  const title = expanded ? (replies.length ? 'On this device' : 'Beats') : beats[current]?.title;
  return (
    <View key={fontScale} style={[styles.panel, { bottom }, expanded && styles.open]}>
      {expanded && (
        <FlatList
          style={{ maxHeight: height }}
          data={entries}
          keyExtractor={(entry) => entry.draftId ?? String(entry.beat)}
          renderItem={({ item }) => {
            const selected = item.beat === current;
            const time = formatDuration(item.startMs, { floor: true });
            return (
              <View style={styles.entry}>
                {item.draftId && (
                  <Icon name="arrowshape.turn.up.left.fill" size={16} tintColor="#ddd" />
                )}
                <Pressable
                  style={styles.item}
                  accessibilityRole="button"
                  accessibilityLabel={
                    item.draftId
                      ? 'Play reply, ' + item.title
                      : 'Beat ' + (item.beat! + 1) + ', ' + item.title + ', ' + time
                  }
                  accessibilityState={{ selected }}
                  onPress={() => {
                    onSeek(item.startMs);
                    if (item.draftId)
                      router.push({
                        pathname: '/editor',
                        params: { draftId: item.draftId, playOnOpen: 'fullScreen' },
                      });
                  }}>
                  <Text numberOfLines={2} style={[styles.text, selected && styles.selected]}>
                    {item.title}
                  </Text>
                  {item.draftId ? (
                    <Icon name="play.fill" size={15} tintColor="#fff" />
                  ) : (
                    <Text maxFontSizeMultiplier={MaxTextScale} style={styles.time}>
                      {time}
                    </Text>
                  )}
                </Pressable>
                {item.draftId && (
                  <Pressable
                    style={styles.seek}
                    accessibilityRole="button"
                    accessibilityLabel={'Watch original at ' + time}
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
        <CommandButton
          icon="chevron.left"
          label="Close video"
          onPress={closeToHome}
          tintColor="#fff"
          testID="watch.close"
        />
        {entries.length > 0 && (
          <Pressable
            testID="watch.thread"
            style={styles.toggle}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            accessibilityLabel={[
              expanded ? 'Collapse' : 'Show',
              'beats and replies',
              title,
              replies.length ? count : null,
            ]
              .filter(Boolean)
              .join(', ')}
            onPress={() => onExpand(!expanded)}>
            {!!title && (
              <Text numberOfLines={1} maxFontSizeMultiplier={MaxTextScale} style={styles.text}>
                {title}
              </Text>
            )}
            {replies.length > 0 && (
              <>
                <Icon name="text.bubble" size={15} tintColor="#fff" />
                <Text numberOfLines={1} maxFontSizeMultiplier={MaxTextScale} style={styles.count}>
                  {compact ? replies.length.toLocaleString() : count}
                </Text>
              </>
            )}
            <Icon name={expanded ? 'chevron.down' : 'chevron.up'} size={15} tintColor="#fff" />
          </Pressable>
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
  open: { width: '92%', maxWidth: 480, backgroundColor: 'rgba(17,17,19,0.94)' },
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
