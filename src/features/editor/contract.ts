import type { ResolvedTitleCard, TitleCardLayout } from '@/db/title-card';
import type { HistoryPreviewRow } from './history-preview';
import type { ClipAnchor } from '@/core/clip-anchor';
import type { EditorView } from '@/db/settings';
import type { PlaceLabels, ScreenCapturePort } from '@/features/recorder/contract';
import type { EditorPresence } from './presence';

export type TitleCardEntry = {
  playheadMs: number;
  cutKey: string;
  layout: TitleCardLayout;
  current: ResolvedTitleCard | null;
};

export type EditorMediaClipboard = {
  refresh: () => void;
  revision: string;
  kind: 'image' | 'video' | 'none';
  /** Returns a temporary file owned by the importer. */
  read: () => Promise<{ type: 'image' | 'video'; uri: string }>;
};

/**
 * What the editor screen is given: the draft to open and where its exits go. The standalone route
 * (src/app/editor.tsx) maps the callbacks to router pushes; a host shell maps them to its own
 * stack. Keep the callbacks stable (module-level or memoized), as a route's are.
 */
export type EditorScreenProps = {
  draftId: string;
  /** Opens paused at this clip's start, the timeline fitted to it (a clip tapped in the recorder). */
  clipId?: string;
  /** Open Voiceover for this captured still as soon as its picture is ready. */
  narrateStillId?: string;
  /** Recorder Play starts from the beginning once the native preview is ready. */
  playOnOpen?: boolean;
  /** Open a saved reply in the full-screen preview, keeping its editor a tap away. */
  startFullScreen?: boolean;
  /**
   * Opens paused at this clip boundary (`timeAtAnchor`: the start of the clip it names, or the end):
   * the recorder's insert cursor, on its Edit. `clipId` wins when both are given.
   */
  anchor?: ClipAnchor;
  /** The view to open in when none was remembered from an earlier session (default Clips). */
  view?: EditorView;
  /** A newly applied project cut to review from the beginning, fitted to the resulting timeline. */
  reviewCut?: { id: string; durationMs: number };
  /** Keep a persisted empty draft open so media can be added; otherwise it closes when empty. */
  allowEmpty?: boolean;
  /** The standalone iOS shell opts in on devices that support Picture in Picture. */
  automaticPictureInPicture?: boolean;
  /** Close, and the draft running out of clips when `allowEmpty` is false. */
  onClose: () => void;
  /** Export, after the editor's pending writes are on disk. */
  onExport: (draftId: string) => void;
  /** Standalone editing tools, including the local source of a borrowed stand-up beat. */
  onOpenSource?: (draftId: string, clipId: string) => void;
  /** Choose a poster from the rendered cut, starting at the editor playhead. */
  onTitleCard?: (entry: TitleCardEntry) => void;
  documentHistory?: {
    personal?: boolean;
    rows: () => HistoryPreviewRow[];
    restore: (key: string) => Promise<void>;
  };
  /** The standalone shell owns membership and invitations. Shared projects use this same editor. */
  collaboration?: {
    presence?: EditorPresence;
    label?: string;
    blockedExport: boolean;
    onPress: (title: string) => void;
  };
  /** Optional developer experiment. Only the standalone developer shell supplies it. */
  onAiEdit?: (draftId: string) => void;
  /**
   * Opens the recorder for this draft at `anchor`, including a pending metadata split.
   * The editor offers Capture in its Add menu when the shell supplies this callback.
   */
  onAddClips?: (draftId: string, anchor: ClipAnchor) => void;
  /** Open the paired Mac's capture controls at this editor's insertion point. */
  onRecordMac?: (draftId: string, anchor: ClipAnchor) => void;
  mediaClipboard?: EditorMediaClipboard;
  /**
   * Screen recording, from the Pulse app (src/features/screen-capture), as the recorder gets it:
   * with it the "+" offers Record screen, and the take's Stop shows in the lower controls. The embed
   * has none (`npm run check:embed`).
   */
  screenCapture?: ScreenCapturePort;
  /** Captions with no model, the model control and the "pick a model" status open the model sheet. */
  onOpenModelSheet: () => void;
  /** Place labels for unnamed projects in the editor heading and “From another Pulse”. */
  placeLabels?: PlaceLabels;
};
