import type { VoiceoverHoldCut } from '@/core/media/voiceover-placement';
import type { CalloutData } from '@/core/media/callout';
import type { SplitReceipt, TakenOutClips } from '@/db/drafts';

export type Snapshot = {
  order: string[];
  edits: Record<string, string | null>;
  /** Explicit out-points that coincided with the end of a whole still after narration resized it. */
  fixedStillEnds?: string[];
  captions: Record<string, string | null>;
  captionY: number | null;
};

/** A picture cut can bind legacy takes to the same anchor or shorten individual held-frame windows. */
export type LegacyCutAnchors = {
  before: Record<string, string | null>;
  after: string;
  holds?: Record<string, VoiceoverHoldCut[]>;
};

export type AddedStep = {
  kind: 'added';
  ids: string[];
  taken: TakenOutClips | null;
  /** Original clips changed by this addition, restored together with taking its clips out. */
  splits?: readonly SplitReceipt[];
  /** Restore each affected take's exact prior anchor when the picture cut is undone. */
  legacyAnchors?: LegacyCutAnchors;
  /** An image batch extends this same chronological step while its remaining media prepares. */
  batchKey?: string;
};

/** A caption-only change belongs to the immutable take, independent of recording Undo. */
export type NarrationCaptionStep = {
  kind: 'narrationCaption';
  takeId: string;
  before: string | null;
  after: string | null;
};

export type CalloutStep = {
  kind: 'callout';
  clipId: string;
  before: CalloutData | null;
  after: CalloutData | null;
  index: number;
  /** The matching creation can absorb its detector result until it is edited or replayed. */
  refinable?: true;
};
export type TitleCardStep = {
  kind: 'titleCard';
  before: string | null;
  after: string | null;
};

export type Step =
  | { kind: 'state'; snapshot: Snapshot }
  | AddedStep
  | NarrationCaptionStep
  | CalloutStep
  | TitleCardStep;

/** What the clips are now, as far as a step can change them. */
export type Present = {
  clips: readonly { id: string; editKey: string | null }[];
  captions: ReadonlyMap<string, string | null>;
  captionY: number | null;
};

/** The writes that bring the draft back to a snapshot; empty when it already matches. */
export type SnapshotDiff = {
  edits: [string, string | null][];
  captions: Map<string, string | null>;
  /** Undefined: leave where the captions sit. */
  captionY?: number | null;
  /** The full order to store, or null when it stays. */
  order: string[] | null;
};
