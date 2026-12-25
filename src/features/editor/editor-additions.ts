import type { MenuAction } from '@/components/action-menu';
import {
  anchorForExactPlayhead,
  anchorForPlayhead,
  type ClipAnchor,
  type EditorReturn,
  timeAtAnchor,
} from '@/core/clip-anchor';
import type { EditorView } from '@/db/settings';
import {
  importMediaAction,
  fromAnotherPulseAction,
  recordMacAction,
  recordScreenAction,
} from '@/features/recorder/add-menu-actions';

// The editor's "+" (#308) as pure logic: its items, and how the clips that land become undo
// steps. use-editor-additions.ts runs them.

/** Beat view keeps each beat whole; the timeline permits an exact metadata split. */
export function editorAddAnchor(
  view: EditorView,
  clips: Parameters<typeof anchorForExactPlayhead>[0],
  layout: { starts: readonly number[]; totalMs: number },
  timeMs: number,
  freshId: () => string,
  /** Each clip's source frame length, ms: a cut within a frame of an edge is that edge. */
  frameMs: readonly number[] = [],
): ClipAnchor {
  return view === 'clips'
    ? anchorForPlayhead(
        clips.map((clip) => clip.id),
        layout.starts,
        layout.totalMs,
        timeMs,
      )
    : anchorForExactPlayhead(clips, layout.starts, layout.totalMs, timeMs, freshId, frameMs);
}

/**
 * The shortcuts and "+" share actions. Each pauses playback and captures its anchor once.
 * A long import or screen take still lands there after scrubbing, trimming or reordering.
 * Omit unavailable actions, such as Screen during a broadcast or inside an embedded editor.
 */
export function editorAddActions({
  anchorNow,
  pause,
  record,
  recordScreen,
  recordMac,
  importMedia,
  fromAnotherPulse,
}: {
  anchorNow: () => ClipAnchor;
  pause: () => void;
  /** Into the recorder, its insert cursor here; back here with the new clips on Edit. */
  record?: (anchor: ClipAnchor) => void;
  /** Pulse app only, one take at a time: the clip lands here once the take is stopped. */
  recordScreen?: (anchor: ClipAnchor) => void;
  recordMac?: (anchor: ClipAnchor) => void;
  /** One clip per selected item, in the order picked. */
  importMedia: (anchor: ClipAnchor) => void;
  /** Copies of another draft's clips, with their edits and captions. */
  fromAnotherPulse?: (anchor: ClipAnchor) => void;
}) {
  const at = (add: (anchor: ClipAnchor) => void) => () => {
    pause();
    add(anchorNow());
  };
  const cameraAction: MenuAction | undefined = record && {
    key: 'record',
    label: 'Camera',
    icon: 'camera.fill',
    onPress: at(record),
  };
  const screenAction = recordScreen && recordScreenAction(at(recordScreen));
  const mediaAction = importMediaAction(at(importMedia));
  return {
    cameraAction,
    screenAction,
    mediaAction,
    actions: [
      ...(cameraAction ? [cameraAction] : []),
      ...(screenAction ? [screenAction] : []),
      ...(recordMac ? [recordMacAction(at(recordMac))] : []),
      mediaAction,
      ...(fromAnotherPulse ? [fromAnotherPulseAction(at(fromAnotherPulse))] : []),
    ],
  };
}

/** The editor's menu follows its tracks from top to bottom, including when it opens upward. */
export function editorAddSections(
  videoActions: MenuAction[],
  addSpotlight: (() => void) | undefined,
  openVoiceover: (() => void) | undefined,
): MenuAction[][] {
  const sections = [videoActions];
  if (addSpotlight)
    sections.unshift([
      { key: 'spotlight', label: 'Add Spotlight', icon: 'scope', onPress: addSpotlight },
    ]);
  if (openVoiceover)
    sections.push([
      { key: 'voiceover', label: 'Narrate', icon: 'mic.fill', onPress: openVoiceover },
    ]);
  return sections;
}

/**
 * A selection of videos and photos: its clips' ids as each is about to be written (`onWriting`), and
 * those that have landed, in order.
 */
export type MediaBatch = { key: string; writing: readonly string[]; landed: readonly string[] };

/** A clip of the batch is about to be written: from then on it's told apart from other adds. */
export function batchWriting(batch: MediaBatch, id: string): MediaBatch {
  return { ...batch, writing: [...batch.writing, id] };
}

export type AddedGroup = { ids: string[]; batchKey?: string };

/**
 * Clips added to the draft while the editor is open (`added`, in the order they landed), from its
 * "+" or a recorder over it, as undo steps: each addition is one step, in the order they're taken,
 * with the playhead to go right after the last clip of the last one. A batch lands one clip at
 * a time. Its first committed clip registers the batch's history step immediately;
 * later clips extend that same step, beneath any intervening edit. Other additions remain their
 * own steps. A batch that landed nothing (every item failed) makes none.
 */
export function groupAdditions(
  batch: MediaBatch | null,
  added: readonly string[],
  batchRunning: boolean,
): { steps: AddedGroup[]; batch: MediaBatch | null; placeAfter: string | null } {
  const ours = new Set(batch?.writing ?? []);
  const landed = [...(batch?.landed ?? [])];
  const seen = new Set(landed);
  const steps: AddedGroup[] = [];
  let otherLast: string | null = null;
  for (const id of added) {
    const own = ours.has(id);
    if (own && seen.has(id)) continue;
    if (own) {
      landed.push(id);
      seen.add(id);
    } else otherLast = id;
    const batchKey = own ? batch?.key : undefined;
    const last = steps[steps.length - 1];
    if (last && last.batchKey === batchKey) last.ids.push(id);
    else steps.push({ ids: [id], ...(batchKey === undefined ? {} : { batchKey }) });
  }
  return {
    steps,
    batch: batch && batchRunning ? { ...batch, landed } : null,
    // Register history as each clip commits, but move the playhead only when its batch ends.
    placeAfter: !batchRunning && landed.length ? landed[landed.length - 1] : otherLast,
  };
}

/**
 * Where the playhead goes as the editor takes the clips added (`groupAdditions`): right after the
 * last one (`after`), unless a recorder over the editor came back to it on its Edit (`returnTo`, see
 * `returnEditorTo`): then where that recorder's insert cursor was, or the clip tapped there.
 * Play starts at zero. A mounted editor waits for the recorder's clip order, while a new
 * editor can play its first ready timeline (`previewClipIds: null`).
 */
export type PlayheadGoal =
  { after: string } | { at: ClipAnchor } | { previewClipIds: readonly string[] | null };

export function playheadGoal(
  returnTo: EditorReturn | null,
  placeAfter: string | null,
): PlayheadGoal | null {
  if (returnTo?.previewClipIds) return { previewClipIds: returnTo.previewClipIds };
  if (returnTo) return { at: returnTo };
  return placeAfter ? { after: placeAfter } : null;
}

/**
 * The goal's time on the timeline (`ids`, `starts`, `totalMs` as the editor lays the clips out):
 * the start of the clip after `after` (or the end), or the anchor's boundary (`timeAtAnchor`).
 * Null while the list is still catching up with the requested placement or preview.
 */
export function playheadGoalMs(
  goal: PlayheadGoal,
  ids: readonly string[],
  starts: readonly number[],
  totalMs: number,
): number | null {
  if ('previewClipIds' in goal) {
    // A mounted editor's old native item may still look ready while live rows catch up.
    const expected = goal.previewClipIds;
    if (expected && (expected.length !== ids.length || expected.some((id, i) => id !== ids[i])))
      return null;
    return ids.length ? 0 : null;
  }
  if ('at' in goal) return timeAtAnchor(goal.at, ids, starts, totalMs);
  const i = ids.indexOf(goal.after);
  if (i < 0) return null;
  return i + 1 < starts.length ? starts[i + 1] : totalMs;
}
