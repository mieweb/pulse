import type { TipId } from './tips';

export type TipAnchorProps = {
  id: TipId;
  shown: boolean;
  onDismiss: () => void;
  /** Optional next step in an iOS popover. */
  action?: { label: string; onPress: () => void };
  /** iOS: which side of the control the arrow points from; the system picks when unset. */
  arrowEdge?: 'top' | 'bottom' | 'leading' | 'trailing';
};
