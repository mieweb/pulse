import type { ReactNode } from 'react';

import type { MenuAction } from '@/components/action-menu';

/**
 * The shared "+" menu (`PlusMenu`, plus-menu.tsx / plus-menu.ios.tsx): a list of ways to add clips
 * behind one round button. Both screens offer the ordered videos and photos picker.
 */
export type PlusMenuProps = {
  /** Nonempty groups in display order. A single group uses the platform's usual menu order. */
  sections: MenuAction[][];
  /** The menu can open now (not while the button is disabled or busy). */
  enabled: boolean;
  /** The "+" was pressed, before its menu opens (the editor pauses, so the playhead stays put). */
  onOpen?: () => void;
  /** The round button the menu opens from, tapped with `onPress`. */
  renderButton: (onPress: () => void) => ReactNode;
  /** The menu's screen-reader label and hint (iOS: the button under it is hidden then). */
  label: string;
  hint?: string;
  /** The button's diameter (default 44). */
  size?: number;
};

export type AddMenuProps = {
  onImport: () => void;
  onCaptureAndNarrate?: () => void;
  onRecordScreen: () => void;
  onRecordMac?: () => void;
  /** False without screen recording (the embed) or while a screen take runs: no Record screen. */
  screenAvailable: boolean;
  /** "From another Pulse": copy clips of another draft here. Absent: no other draft has clips. */
  onFromAnotherPulse?: () => void;
  disabled: boolean;
  busy: boolean;
  progress: number | null;
  /** What the busy "+" is doing, for screen readers ("Adding 2 of 5"). */
  progressText?: string;
  /** Shown beside the busy "+" during a media import ("2/5"). */
  progressCount?: string;
};

export const importMediaAction = (onPress: () => void): MenuAction => ({
  key: 'import',
  label: 'Videos and photos',
  icon: 'photo.on.rectangle',
  onPress,
});
export const recordScreenAction = (onPress: () => void): MenuAction => ({
  key: 'screen',
  label: 'Screen',
  icon: 'record.circle',
  onPress,
});

export const recordMacAction = (onPress: () => void): MenuAction => ({
  key: 'mac-display',
  label: 'Mac display',
  icon: 'desktopcomputer',
  onPress,
});

/** "From another Pulse": copy clips of another draft here, with their edits and captions. */
export const fromAnotherPulseAction = (onPress: () => void): MenuAction => ({
  key: 'another',
  label: 'Other Pulse',
  icon: 'rectangle.stack',
  onPress,
});

/** The recorder "+" menu's items. */
export function addMenuActions({
  onImport,
  onRecordScreen,
  onRecordMac,
  screenAvailable,
  onCaptureAndNarrate,
  onFromAnotherPulse,
}: Pick<
  AddMenuProps,
  | 'onImport'
  | 'onRecordScreen'
  | 'onRecordMac'
  | 'screenAvailable'
  | 'onCaptureAndNarrate'
  | 'onFromAnotherPulse'
>): MenuAction[] {
  return [
    ...(onCaptureAndNarrate
      ? [
          {
            key: 'narrate-still',
            label: 'Capture still and narrate',
            icon: 'mic.fill' as const,
            onPress: onCaptureAndNarrate,
          },
        ]
      : []),
    ...(screenAvailable ? [recordScreenAction(onRecordScreen)] : []),
    ...(onRecordMac ? [recordMacAction(onRecordMac)] : []),
    importMediaAction(onImport),
    ...(onFromAnotherPulse ? [fromAnotherPulseAction(onFromAnotherPulse)] : []),
  ];
}
