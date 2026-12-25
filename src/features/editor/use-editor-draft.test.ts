import { expect, it, jest } from '@jest/globals';

import type { Segment } from '@/db/schema';
import { deleteTimelineClip } from './persistent-editor-history';
import { useEditorDraft as renderEditorDraft } from './use-editor-draft';

const mockRows: Segment[] = [];
const mockSlots: unknown[] = [];
let mockSlot = 0;
// Retain the pending reorder across renders without mounting the media player or starting writes.
function mockState<T>(initial: T) {
  const slot = mockSlot++;
  if (!(slot in mockSlots)) mockSlots[slot] = initial;
  return [mockSlots[slot] as T, (next: T) => (mockSlots[slot] = next)] as const;
}
jest.mock('react', () => ({
  useState: mockState,
  useMemo: (calculate: () => unknown) => calculate(),
  useEffect: () => {},
  useSyncExternalStore: () => ({ edits: new Map(), order: true }),
}));
jest.mock('drizzle-orm/expo-sqlite', () => ({
  useLiveQuery: () => ({ data: mockRows, updatedAt: new Date() }),
}));
jest.mock('@/db/drafts', () => ({ segmentsForDraft: () => [] }));
jest.mock('./persistent-editor-history', () => ({ deleteTimelineClip: jest.fn() }));
jest.mock('@/features/transcription/use-clip-transcription', () => ({
  useClipTranscription: () => {},
}));
jest.mock('@/features/export/editor-merge', () => ({
  toMergeClip: (row: Segment) => ({ uri: row.originalFilename }),
}));
jest.mock('@/features/recorder/recorder-format', () => ({}));
jest.mock('@/features/toast/toast-provider', () => ({ useToast: () => ({}) }));
jest.mock('@/utils/file-store', () => ({}));
jest.mock('./draft-writes', () => ({ writeOrder: () => {} }));

function beat(id: string, label: string, order: number, durationMs: number): Segment {
  return {
    id,
    label,
    order,
    durationMs,
    title: id,
    draftId: 'draft',
    originalFilename: id + '.mp4',
    addedAt: 0,
    editedFilename: null,
    editedDurationMs: null,
    editState: null,
    thumbnail: null,
    captionEdit: null,
  };
}

it('keeps zero-duration beats in project details and excludes them from playback before and after reordering', () => {
  mockRows.push(
    beat('Opening', '7', 0, 500),
    beat('Unplayable', '2', 1, 0),
    beat('Closing', '9', 2, 750),
  );
  const render = () => {
    mockSlot = 0;
    return renderEditorDraft('draft');
  };
  let draft = render();
  const metadata = () => draft.orderedRows.map((row) => [row.label, row.title]);
  expect(metadata()).toEqual([
    ['7', 'Opening'],
    ['2', 'Unplayable'],
    ['9', 'Closing'],
  ]);
  expect(draft.clips.map((clip) => clip.id)).toEqual(['Opening', 'Closing']);
  expect(draft.segments.map((row) => row.id)).toEqual(['Opening', 'Closing']);

  draft.reorder(['Closing', 'Opening']);
  draft = render();
  expect(metadata()).toEqual([
    ['9', 'Closing'],
    ['7', 'Opening'],
    ['2', 'Unplayable'],
  ]);
  expect(draft.clips.map((clip) => clip.id)).toEqual(['Closing', 'Opening']);
  expect(draft.segments.map((row) => row.id)).toEqual(['Closing', 'Opening']);
});

it('routes the timeline trash button through the draft’s persistent Undo history', async () => {
  mockSlot = 0;
  const draft = renderEditorDraft('draft');
  await expect(draft.remove('Opening')).resolves.toBe(true);
  expect(deleteTimelineClip).toHaveBeenCalledWith('draft', 'Opening');
});
