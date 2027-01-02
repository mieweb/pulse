import { Icon } from '@/components/icon';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { ProgressRing } from '@/components/progress-ring';
import { PROJECT_THUMB_RADIUS, ProjectCover } from '@/components/project-thumbnail';
import { CardShadow, MaxTextScale, Spacing } from '@/constants/theme';
import { draftDisplayName } from '@/db/drafts';
import { useTitleCardPreview } from '@/features/editor/use-title-card-preview';
import { urlForSharing } from '@/features/upload/core/view-link';
import { shareUploadLink } from '@/features/upload/pairing/link-actions';
import type { PlaybackLink } from '@/features/upload/core/upload-manager';
import { useDraftUploadState, usePlaybackLinkAt } from '@/features/upload/core/use-uploads';
import { uploadPhaseLabel } from '@/features/upload/core/phase-label';
import { useTheme } from '@/hooks/use-theme';
import { useThumbnail } from '@/hooks/use-thumbnail';
import { DRAFT_NAME_MAX_LENGTH, dropSplitSurrogate } from '@/utils/draft-name';

import { DraftListCard, type DraftDetails } from './draft-list';

type Props = DraftDetails & {
  id: string;
  hasTitleCard: boolean;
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
  hasTitleCard,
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
  const card = useTitleCardPreview(hasTitleCard ? id : undefined, lastModified, 'thumbnail');
  const fallback = useThumbnail(
    card === null ? firstSegmentThumbnail : null,
    card === null ? firstSegmentFilename : null,
    firstSegmentEditState,
  );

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
    <DraftListCard
      title={draftDisplayName(name, placeLabel)}
      testID="drafts.card"
      accessibilityHint={
        paused && !selectionMode ? 'Opens options to retry or cancel this upload' : undefined
      }
      segmentCount={segmentCount}
      durationMs={durationMs}
      lastModified={lastModified}
      now={now}
      sharingLabel={sharingLabel}
      selected={selected}
      selectionMode={selectionMode}
      blocked={blocked}
      paused={paused}
      onPress={paused && !selectionMode ? onPausedPress : onPress}
      onLongPress={selectionMode || uploading ? undefined : onLongPress}
      cover={
        <ProjectCover image={card ? { uri: card } : fallback} transient={!!card}>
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
        </ProjectCover>
      }
      input={
        editing && (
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
        )
      }
      trailing={
        !selectionMode &&
        !editing &&
        !paused && (
          <View style={styles.trailing}>
            {link && <LinkButton link={link} name={name} />}
            {menu?.(link)}
          </View>
        )
      }
    />
  );
}

/**
 * Open the system share sheet for the last usable playback URL. The icon is the same size
 * as the adjacent menu so both fit a small phone without squeezing the project name.
 */
function LinkButton({ link, name }: { link: PlaybackLink; name: string | null }) {
  const theme = useTheme();
  const url = urlForSharing(link);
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
});
