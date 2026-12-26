import { useState, type ReactElement, type ReactNode } from 'react';
import {
  FlatList,
  type FlatListProps,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';

import { Icon } from '@/components/icon';
import { ThemedText } from '@/components/themed-text';
import { CardShadow, Radius, Spacing } from '@/constants/theme';
import { useNow } from '@/hooks/use-now';
import { useTheme } from '@/hooks/use-theme';
import { formatClipCount, formatDuration } from '@/utils/format';
import { formatRelativeDate } from '@/utils/relative-date';

/** Home and linked devices share the same scrolling list, spacing and clock for relative dates. */
export function DraftList<Item>({
  contentContainerStyle,
  renderItem,
  ...props
}: Omit<FlatListProps<Item>, 'renderItem'> & {
  renderItem: (item: Item, now: number) => ReactElement;
}) {
  const now = useNow(60_000);
  return (
    <FlatList
      {...props}
      contentContainerStyle={[styles.list, contentContainerStyle]}
      renderItem={({ item }) => renderItem(item, now)}
    />
  );
}

export type DraftDetails = {
  segmentCount: number;
  durationMs: number;
  lastModified: number;
  now: number;
};

/** Only the local card supplies upload state, editing controls and a menu. */
export function DraftListCard({
  title,
  cover,
  testID,
  accessibilityHint,
  input,
  sharingLabel,
  segmentCount,
  durationMs,
  lastModified,
  now,
  selectionMode = false,
  selected = false,
  blocked = false,
  paused = false,
  onPress,
  onLongPress,
  trailing,
}: DraftDetails & {
  title: string;
  cover: ReactNode;
  testID: string;
  accessibilityHint?: string;
  input?: ReactNode;
  sharingLabel?: string;
  selectionMode?: boolean;
  selected?: boolean;
  blocked?: boolean;
  paused?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  trailing?: ReactNode;
}) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  const enlargedText = useWindowDimensions().fontScale > 1;
  const editing = !!input;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: pressed && !editing ? theme.backgroundSelected : theme.card },
      ]}>
      <Pressable
        testID={testID}
        accessible={!editing}
        accessibilityRole={selectionMode ? 'checkbox' : 'button'}
        accessibilityState={selectionMode ? { checked: selected } : { disabled: blocked }}
        accessibilityHint={accessibilityHint}
        disabled={editing || (!selectionMode && blocked)}
        hitSlop={Spacing.two}
        onPress={onPress}
        onLongPress={onLongPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={styles.content}>
        {cover}

        <View style={styles.body}>
          {editing ? (
            input
          ) : (
            <ThemedText type="headline" numberOfLines={1}>
              {title}
            </ThemedText>
          )}
          {sharingLabel && (
            <ThemedText
              type="footnote"
              numberOfLines={enlargedText ? 2 : 1}
              themeColor="textSecondary">
              {sharingLabel}
            </ThemedText>
          )}
          {/* One line at the default text size, shrinking a little to fit a card narrowed by the
            link button beside ⋯, so every card is the same height. Larger text wraps the date onto
            a second line instead of cutting it off. */}
          <ThemedText
            themeColor="textSecondary"
            type="subheadline"
            numberOfLines={enlargedText ? 2 : 1}
            adjustsFontSizeToFit={!enlargedText}
            minimumFontScale={0.85}>
            {paused ? (
              'Upload paused'
            ) : (
              <>
                {formatClipCount(segmentCount)} · {formatDuration(cardDuration(durationMs))} ·{' '}
                {formatRelativeDate(lastModified, now)}
              </>
            )}
          </ThemedText>
        </View>

        {selectionMode && (
          <View style={styles.more}>
            <Icon
              name={selected ? 'checkmark.circle.fill' : 'circle'}
              size={22}
              tintColor={selected ? theme.accent : theme.textSecondary}
            />
          </View>
        )}
        {paused && !selectionMode && !editing && (
          <View style={styles.more}>
            <Icon name="ellipsis" size={18} tintColor={theme.textSecondary} />
          </View>
        )}
      </Pressable>
      {trailing}
    </View>
  );
}

/**
 * The total as the card shows it. `formatDuration` rounds to whole seconds, so a draft of one
 * very short clip (a tap of the shutter) read "0:00", as if it held nothing. Anything recorded
 * reads at least one second; only an empty draft reads 0:00.
 */
function cardDuration(ms: number): number {
  return ms > 0 ? Math.max(ms, 1000) : 0;
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: Spacing.three, gap: Spacing.two },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.two,
    paddingEnd: Spacing.three,
    borderRadius: Radius.card,
    borderCurve: 'continuous',
    ...CardShadow,
  },
  content: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  body: {
    flex: 1,
    gap: 2,
  },
  // The trailing slot's size: the selection checkbox, and the ⋯ menu beside it (draft-menu.tsx).
  more: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
