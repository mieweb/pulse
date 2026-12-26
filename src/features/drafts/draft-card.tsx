import { Icon } from '@/components/icon';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';

import { ProgressRing } from '@/components/progress-ring';
import { PROJECT_THUMB_RADIUS, ProjectThumbnail } from '@/components/project-thumbnail';
import { ThemedText } from '@/components/themed-text';
import { CardShadow, MaxTextScale, Radius, Spacing } from '@/constants/theme';
import { draftDisplayName } from '@/db/drafts';
import { shareUploadLink } from '@/features/upload/pairing/link-actions';
import type { PlaybackLink } from '@/features/upload/core/upload-manager';
import { useDraftUploadState, usePlaybackLinkAt } from '@/features/upload/core/use-uploads';
import { uploadPhaseLabel } from '@/features/upload/core/phase-label';
import { useTheme } from '@/hooks/use-theme';
import { DRAFT_NAME_MAX_LENGTH, dropSplitSurrogate } from '@/utils/draft-name';
import { formatClipCount, formatDuration } from '@/utils/format';
import { formatRelativeDate } from '@/utils/relative-date';

type Props = {
  id: string;
  /** Persisted upload status, so the card can show its own upload state on the cover. */
  uploadStatus?: 'uploading' | 'uploaded' | null;
  name: string | null;
  sharingLabel?: string;
  /** The label of the place it was recorded for, while that place's destination is in the pool:
   * what an unnamed draft is called. */
  placeLabel?: string | null;
  /** Relative path of the draft's first clip; the cover frame's legacy runtime fallback. */
  firstSegmentFilename?: string | null;
  /** Relative path of the first clip's persisted jpeg thumbnail (preferred cover frame). */
  firstSegmentThumbnail?: string | null;
  /** The first clip's edit (settings), applied to the runtime fallback. */
  firstSegmentEditState?: string | null;
  segmentCount: number;
  durationMs: number;
  lastModified: number;
  /** Wall-clock time the date label is relative to (the home screen's `useNow`). */
  now: number;
  /** Swaps the name for an inline text input; entered via long press or the ⋯ menu. */
  editing?: boolean;
  /** Multi-select mode: the ⋯ menu is replaced by a checkbox and onPress toggles selection. */
  selectionMode?: boolean;
  selected?: boolean;
  onPress?: () => void;
  onPausedPress: () => void;
  onLongPress?: () => void;
  /**
   * The ⋯ menu (draft-menu.tsx), shown after the link button, given the draft's playback link: the
   * card looks up the most recent shareable publication for both the button and the menu.
   */
  menu?: (playbackLink: PlaybackLink | null) => ReactNode;
  /** Fires once when editing ends (keyboard done or blur) with the trimmed name. */
  onSubmitName?: (name: string) => void;
};

export function DraftCard({
  id,
  uploadStatus,
  name,
  sharingLabel,
  placeLabel = null,
  firstSegmentFilename,
  firstSegmentThumbnail,
  firstSegmentEditState,
  segmentCount,
  durationMs,
  lastModified,
  now,
  editing = false,
  selectionMode = false,
  selected = false,
  onPress,
  onPausedPress,
  onLongPress,
  menu,
  onSubmitName,
}: Props) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  const enlargedText = useWindowDimensions().fontScale > 1;

  // An upload in progress is a ring on the cover — from the live state, or the persisted status
  // until the launch check settles a draft a killed app left `uploading`. A finished one gets a
  // one-tap link button beside ⋯. A paused upload opens its recovery controls from the whole row.
  const live = useDraftUploadState(id);
  const paused = live.status === 'paused';
  const uploading = live.status !== 'idle' || uploadStatus === 'uploading';
  const blocked = uploading && !paused;
  const uploadProgress = live.status === 'uploading' ? live.progress : 0;
  const link = usePlaybackLinkAt(uploading ? null : id, now);

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: pressed && !editing ? theme.backgroundSelected : theme.card },
      ]}>
      <Pressable
        testID="drafts.card"
        accessible={!editing}
        accessibilityRole={selectionMode ? 'checkbox' : 'button'}
        accessibilityState={selectionMode ? { checked: selected } : { disabled: blocked }}
        accessibilityHint={
          paused && !selectionMode ? 'Opens options to retry or cancel this upload' : undefined
        }
        disabled={editing || (!selectionMode && blocked)}
        hitSlop={Spacing.two}
        onPress={paused && !selectionMode ? onPausedPress : onPress}
        onLongPress={selectionMode || uploading ? undefined : onLongPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={styles.content}>
        <ProjectThumbnail
          filename={firstSegmentFilename}
          thumbnail={firstSegmentThumbnail}
          editState={firstSegmentEditState}>
          {blocked && (
            <View
              style={styles.uploadScrim}
              pointerEvents="none"
              accessible
              // The ring alone can't say WHAT is uploading; announce the phase so a
              // backgrounded/resumed run is as legible here as on the export screen.
              accessibilityLabel={
                live.status === 'uploading' ? uploadPhaseLabel(live) : 'Uploading'
              }>
              <ProgressRing
                progress={uploadProgress}
                color="#fff"
                trackColor="rgba(255,255,255,0.3)"
              />
            </View>
          )}
        </ProjectThumbnail>

        <View style={styles.body}>
          {editing ? (
            <TextInput
              defaultValue={name ?? ''}
              placeholder="Name this draft"
              placeholderTextColor={theme.textSecondary}
              autoFocus
              selectTextOnFocus
              maxLength={DRAFT_NAME_MAX_LENGTH}
              // The name it replaces stops at the app's text ceiling; so does the field.
              maxFontSizeMultiplier={MaxTextScale}
              returnKeyType="done"
              onEndEditing={(e) => onSubmitName?.(dropSplitSurrogate(e.nativeEvent.text).trim())}
              style={[styles.nameInput, { color: theme.text }]}
            />
          ) : (
            <ThemedText type="headline" numberOfLines={1}>
              {draftDisplayName(name, placeLabel)}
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
      {!selectionMode && !editing && !paused && (
        <View style={styles.trailing}>
          {link && <LinkButton link={link} name={name} />}
          {menu?.(link)}
        </View>
      )}
    </View>
  );
}

/**
 * Open the system share sheet for the last usable playback URL. The icon is the same size
 * as the adjacent menu so both fit a small phone without squeezing the project name.
 */
function LinkButton({ link, name }: { link: PlaybackLink; name: string | null }) {
  const theme = useTheme();
  const { url } = link;
  return (
    <Pressable
      onPress={() => void shareUploadLink(url, name ?? undefined).catch(() => {})}
      // Only a sliver toward ⋯, so the two tap targets don't overlap.
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 2 }}
      accessibilityRole="button"
      accessibilityLabel="Share link"
      style={({ pressed }) => [
        styles.linkButton,
        // Its own pressed step: dark's `backgroundSelected` is the same gray as `cardRaised`.
        { backgroundColor: pressed ? theme.cardRaisedPressed : theme.cardRaised },
      ]}>
      <Icon name="square.and.arrow.up" size={14} tintColor={theme.text} />
    </Pressable>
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

/** Concentric with the card: its radius less the padding between them. */

const styles = StyleSheet.create({
  uploadScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: PROJECT_THUMB_RADIUS,
    borderCurve: 'continuous',
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.two,
    paddingRight: Spacing.three,
    borderRadius: Radius.card,
    borderCurve: 'continuous',
    ...CardShadow,
  },
  content: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  body: {
    flex: 1,
    gap: 2,
  },
  nameInput: {
    // Match the name Text (headline: 17/22, semibold) exactly so swapping in the input never changes the
    // text size or the body height (which would nudge the subtitle). A floor, not a fixed height:
    // at a larger text size the input grows with its text instead of clipping it.
    fontSize: 17,
    fontWeight: '600',
    minHeight: 22,
    padding: 0,
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  linkButton: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    ...CardShadow,
  },
  // The trailing slot's size: the selection checkbox, and the ⋯ menu beside it (draft-menu.tsx).
  more: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
