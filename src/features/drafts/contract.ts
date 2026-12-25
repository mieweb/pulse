/**
 * What the drafts screen (Home) is given: where its exits go. The standalone route
 * (src/app/index.tsx) maps them to router pushes.
 */
export type DraftsScreenProps = {
  /** + : choose a blank project or gather beats into a summary. */
  onRecord: () => void;
  /** Open an editable draft, optionally at a beat selected in the library. */
  onOpenDraft: (draftId: string, clipId?: string) => void;
  /** The About button. */
  onAbout: () => void;
  /** When set, show the library browser requested from About until it closes or opens a beat. */
  onCloseLibrary?: () => void;
  /** When set, the header shows Close: back to the app Pulse is embedded in, without a video. */
  onClose?: () => void;
};
