import { formatDuration } from '@/utils/format';

/**
 * What VoiceOver and TalkBack say on Record, Edit and Export that the screen doesn't show as text:
 * a clip's name, and the changes a person can't see happen (#356). Failures already speak through
 * their toasts.
 */

/** A clip in the recorder or editor, e.g. “Clip 2, Trailhead, 0:05”. */
export function clipA11yLabel(number: string, durationMs: number, title?: string | null): string {
  const name = title ? `${number}, ${title}` : number;
  // As the thumbnail shows it: no length for a clip whose duration couldn't be read (0), and at
  // least one second for any other.
  if (durationMs <= 0) return `Clip ${name}`;
  return `Clip ${name}, ${formatDuration(Math.max(durationMs, 1000))}`;
}

/** Said through `AccessibilityInfo.announceForAccessibility`. */
export const Announce = {
  editingClip: (name: string) => `Editing clip ${name}`,
  clipSplit: 'Clip split',
  clipDeleted: 'Clip deleted',
  videoReady: 'Video ready',
  exportFailed: (message: string) => `Export failed. ${message}`,
  uploadStarted: 'Upload started',
} as const;
