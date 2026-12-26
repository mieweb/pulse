import type { MenuAction } from '@/components/action-menu';
import { playUpload } from '@/features/upload/pairing/link-actions';
import { uploads, type PlaybackLink } from '@/features/upload/core/upload-manager';

export type DraftMenuProps = {
  draftId: string;
  /** An uploading draft is LOCKED (see `assertNotUploading`): Cancel is its only action. */
  uploading: boolean;
  /** The draft's live playback link, from the card (`null` if it has none). */
  playbackLink: PlaybackLink | null;
  onRename: () => void;
  shared?: boolean;
  onCollaborate?: () => void;
  onRecover?: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  /** Sits right after the card's link button: a narrower left hit area keeps taps off it. */
  besidePill?: boolean;
};

/** The draft card's ⋯ actions, shared by the iOS system menu and the Android popover. */
export function draftMenuActions({
  draftId,
  uploading,
  playbackLink,
  onRename,
  shared,
  onCollaborate,
  onRecover,
  onDuplicate,
  onDelete,
}: DraftMenuProps): MenuAction[] {
  // Only offer the player for a live, shareable link.
  if (uploading) {
    return [
      {
        key: 'cancel-upload',
        label: 'Cancel upload',
        icon: 'xmark',
        onPress: () => void uploads.cancel(draftId),
      },
    ];
  }
  if (onRecover)
    return [{ key: 'recover', label: 'Recover draft', icon: 'doc.on.doc', onPress: onRecover }];
  return [
    ...(playbackLink?.shareable
      ? [
          {
            key: 'player',
            label: 'Player',
            icon: 'play.fill',
            onPress: () => void playUpload(playbackLink.url),
          } satisfies MenuAction,
        ]
      : []),
    { key: 'rename', label: 'Rename', icon: 'pencil', onPress: onRename },
    ...(onCollaborate
      ? [
          {
            key: 'collaborate',
            label: shared ? 'Sharing' : 'Collaborate',
            icon: 'link',
            onPress: onCollaborate,
          } satisfies MenuAction,
        ]
      : []),
    { key: 'duplicate', label: 'Duplicate', icon: 'doc.on.doc', onPress: onDuplicate },
    ...(!shared
      ? [
          {
            key: 'delete',
            label: 'Delete',
            icon: 'trash',
            destructive: true,
            onPress: onDelete,
          } satisfies MenuAction,
        ]
      : []),
  ];
}
