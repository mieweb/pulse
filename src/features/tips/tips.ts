import type { IconName } from '@/components/icon';

/** A one-time tip, shown beside the control it's about the first time it's useful. */
export type Tip = {
  title: string;
  message: string;
  symbol: IconName;
  /**
   * `callout`: drawn by Pulse and not modal, so a tap on the control it's about still works (the
   * recorder's tips, where the first tap records). `popover`: the system popover on iOS, which
   * takes a tap outside just to close itself; fine where nothing is in a hurry. Android draws every
   * tip as a callout.
   */
  kind: 'callout' | 'popover';
};

/**
 * Recorder and editor tips show once through `useTip`. The About tip opens on demand.
 */
export const TIPS = {
  quickCapture: {
    title: 'Quick capture',
    message: 'Start a recording from a shortcut outside Pulse.',
    symbol: 'bolt.fill',
    kind: 'popover',
  },
  record: {
    title: 'Record a clip',
    message: 'Tap to start and stop, or hold and let go. Every take adds a clip.',
    symbol: 'video.fill',
    kind: 'callout',
  },
  clips: {
    title: 'Your clips',
    message: 'Tap a clip to watch and edit it. Hold one and drag to reorder, or onto the trash.',
    symbol: 'film',
    kind: 'callout',
  },
  edit: {
    title: 'Edit your clips',
    message: 'Trim, crop, rotate or change the speed of your clips, then export.',
    symbol: 'scissors',
    kind: 'callout',
  },
  captions: {
    title: 'Add captions',
    message:
      'Captions are made on this phone. Pick a model once and they’re added to every clip. Drag one to move them.',
    symbol: 'captions.bubble',
    kind: 'popover',
  },
} as const satisfies Record<string, Tip>;

export type TipId = keyof typeof TIPS;
