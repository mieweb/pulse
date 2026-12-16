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
 * The onboarding tips. Each shows once, at the moment it's useful. Once shown, it's gone for good
 * when it's closed or its moment passes; before it shows, its moment passing only puts it off, and
 * only the action it teaches retires it (`useTip`). They replace the old three-page tour: the
 * welcome screen says what Pulse is, the tips teach the controls where they are.
 */
export const TIPS = {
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
  narrate: {
    title: 'Narrate in one tap',
    message: 'Tap this microphone to open the same controls as + → Narrate.',
    symbol: 'mic.fill',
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

/** Repeatable help requested by holding a control in the editor's playback ribbon. */
export const RIBBON_HELP = {
  cards: {
    title: 'Cards',
    message: 'See one card per beat. Drag a card to reorder it.',
    symbol: 'rectangle.split.3x1',
  },
  tracks: {
    title: 'Tracks',
    message: 'See video and audio tracks. Drag the timeline to scrub.',
    symbol: 'waveform',
  },
  snap: {
    title: 'Snap',
    message: 'Snap the playhead to nearby cuts and narration edges as you drag.',
    symbol: 'magnet',
  },
} as const satisfies Record<string, Pick<Tip, 'title' | 'message' | 'symbol'>>;

export type RibbonHelpId = keyof typeof RIBBON_HELP;
