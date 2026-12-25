import { Icon } from '@/components/icon';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';

import { ProgressRing } from '@/components/progress-ring';
import { PROJECT_THUMB_RADIUS, ProjectThumbnail } from '@/components/project-thumbnail';
import { ThemedText } from '@/components/themed-text';
import { CardShadow, MaxTextScale, Radius, Spacing } from '@/constants/theme';
import { draftDisplayName } from '@/db/drafts';
import { shareUploadLink, watchUpload } from '@/features/upload/pairing/link-actions';
import type { WatchLink } from '@/features/upload/core/upload-manager';
import { useDraftUploadState, useWatchLink } from '@/features/upload/core/use-uploads';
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
  onLongPress?: () => void;
  /**
   * The ⋯ menu (draft-menu.tsx), shown after the link button, given the draft's watch link: the
   * card looks it up once (uploaded drafts only) for both the button and the menu.
   */
  menu?: (watchLink: WatchLink | null) => ReactNode;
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
  onLongPress,
  menu,
  onSubmitName,
}: Props) {
  const theme = useTheme();
  const [pressed, setPressed] = useState(false);
  const enlargedText = useWindowDimensions().fontScale > 1;

  // An upload in progress is a ring on the cover — from the live state, or the persisted status
  // until the launch check settles a draft a killed app left `uploading`. A finished one gets a
  // one-tap link button beside ⋯ (see `LinkButton`). A failure is a toast, not a badge.
  const live = useDraftUploadState(id);
  const uploading = live.status === 'uploading' || uploadStatus === 'uploading';
  const uploadProgress = live.status === 'uploading' ? live.progress : 0;
  const uploaded = uploadStatus === 'uploaded' && !uploading;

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
        accessibilityState={selectionMode ? { checked: selected } : { disabled: uploading }}
        disabled={editing || (!selectionMode && uploading)}
        hitSlop={Spacing.two}
        onPress={onPress}
        onLongPress={selectionMode ? undefined : onLongPress}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={styles.content}>
        <ProjectThumbnail
          filename={firstSegmentFilename}
          thumbnail={firstSegmentThumbnail}
          editState={firstSegmentEditState}>
          {uploading && (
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
            {formatClipCount(segmentCount)} · {formatDuration(cardDuration(durationMs))} ·{' '}
            {formatRelativeDate(lastModified, now)}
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
      </Pressable>
      {!selectionMode && !editing && (
        <View style={styles.trailing}>
          {uploaded ? <UploadedTrailing draftId={id} name={name} menu={menu} /> : menu?.(null)}
        </View>
      )}
    </View>
  );
}

/**
 * An uploaded draft's trailing controls: the one subscription to its watch link (it carries a
 * clock for the link's expiry), shared by the link button and the ⋯ menu. Its own component so
 * only uploaded drafts run the link's expiry check.
 */
function UploadedTrailing({
  draftId,
  name,
  menu,
}: {
  draftId: string;
  name: string | null;
  menu: Props['menu'];
}) {
  const link = useWatchLink(draftId);
  return (
    <>
      {link && <LinkButton link={link} name={name} />}
      {menu?.(link)}
    </>
  );
}

/**
 * An uploaded draft's one-tap link button beside ⋯, while its link still opens: Share (the share
 * sheet) for a link that's safe to share, or Watch for one carrying the upload token. Nothing
 * otherwise — not a button that could only say it can't. Icon-only, the ⋯'s size: a labelled
 * pill left a 375 pt phone's card body too narrow for the name and date.
 */
function LinkButton({ link, name }: { link: WatchLink; name: string | null }) {
  const theme = useTheme();
  const { url, shareable } = link;
  return (
    <Pressable
      onPress={() =>
        void (shareable
          ? shareUploadLink(url, name ?? undefined).catch(() => {})
          : watchUpload(url))
      }
      // Only a sliver toward ⋯, so the two tap targets don't overlap.
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 2 }}
      accessibilityRole="button"
      accessibilityLabel={shareable ? 'Share link' : 'Watch'}
      style={({ pressed }) => [
        styles.linkButton,
        // Its own pressed step: dark's `backgroundSelected` is the same gray as `cardRaised`.
        { backgroundColor: pressed ? theme.cardRaisedPressed : theme.cardRaised },
      ]}>
      <Icon
        name={shareable ? 'square.and.arrow.up' : 'play.fill'}
        size={14}
        tintColor={theme.text}
      />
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
