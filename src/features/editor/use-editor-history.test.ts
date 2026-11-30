import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  draftWriteFailureVersion,
  flushDraftWrites,
  hasPendingDraftWrites,
  trackDraftWrite,
  writeEdit,
} from './draft-writes';
import type { Present, Step } from './editor-history';
import { createEditorHistory, type EditorHistoryStore } from './editor-history-store';
import type { EditorClip } from './use-editor-draft';
import { useEditorHistory } from './use-editor-history';

// Keep the hook's one state slot across renders; the actual history store supplies its snapshots.
// Effects and native rendering are unnecessary for readiness gating and the commands it exposes.
let mockState: unknown;
jest.mock('react', () => ({
  useState: (initial: () => unknown) => {
    mockState ??= initial();
    return [mockState, () => {}];
  },
  useEffect: () => {},
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
let mockStore: EditorHistoryStore;
jest.mock('@/features/editor/persistent-editor-history', () => ({
  editorUndoSession: () => ({ store: mockStore, open: () => () => {}, changed: () => {} }),
}));
const mockShowToast = jest.fn();
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
const mockEdit =
  jest.fn<
    (
      draftId: string,
      takeId: string,
      value: string | null,
      prior: string | null,
      otherWritesPending: () => boolean,
    ) => Promise<void>
  >();
jest.mock('@/db/voiceovers', () => ({
  editVoiceoverCaptionWithUndo: (...args: Parameters<typeof mockEdit>) => mockEdit(...args),
}));
const mockSetEditState = jest.fn<(id: string, edit: string) => Promise<void>>();
jest.mock('@/db/drafts', () => ({
  setEditState: (...args: Parameters<typeof mockSetEditState>) => mockSetEditState(...args),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'caption-edit' }));

const snapshot = (edit: string, caption: string, y: number): Step => ({
  kind: 'state',
  snapshot: { order: ['a'], edits: { a: edit }, captions: { a: caption }, captionY: y },
});
const setValue = jest.fn();
const reorder = jest.fn();
const setCaptions = jest.fn();
const setCaptionY = jest.fn();
function render(ready: boolean, now: Present) {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Controlled hook harness without a renderer.
  return useEditorHistory(
    'draft',
    ready,
    now.clips as EditorClip[],
    setValue,
    reorder,
    now.captions,
    setCaptions,
    now.captionY,
    setCaptionY,
  );
}
const unloaded: Present = { clips: [], captions: new Map(), captionY: null };
const loaded: Present = {
  clips: [{ id: 'a', editKey: 'current-edit' }],
  captions: new Map([['a', 'current-caption']]),
  captionY: 0.6,
};

beforeEach(() => {
  mockState = undefined;
  jest.clearAllMocks();
  mockStore = createEditorHistory({
    initial: {
      past: [snapshot('prior-edit', 'prior-caption', 0.3)],
      future: [snapshot('later-edit', 'later-caption', 0.8)],
      lastOp: null,
    },
    flush: async () => {},
    takeOut: async () => null,
    restore: async () => {},
    drop: async () => {},
    failed: () => {},
  });
});

describe('useEditorHistory initial query readiness', () => {
  it('keeps saved stacks intact until both the clips and caption position have loaded', () => {
    const saved = mockStore.getState();
    const pending = render(false, unloaded);
    expect(pending.canUndo).toBe(false);
    expect(pending.canRedo).toBe(false);
    pending.undo();
    pending.redo();
    pending.record(null);
    expect(mockStore.getState()).toBe(saved);
    expect(setValue).not.toHaveBeenCalled();
    expect(setCaptions).not.toHaveBeenCalled();
    expect(setCaptionY).not.toHaveBeenCalled();

    const ready = render(true, loaded);
    expect(ready.canUndo).toBe(true);
    expect(ready.canRedo).toBe(true);
    ready.undo();
    expect(setValue).toHaveBeenCalledWith('a', 'prior-edit');
    expect(setCaptions).toHaveBeenCalledWith(new Map([['a', 'prior-caption']]));
    expect(setCaptionY).toHaveBeenCalledWith(0.3);
    // Redo must remember the loaded current draft, never the empty initial live-query result.
    expect(mockStore.getState().future.at(-1)).toEqual(
      snapshot('current-edit', 'current-caption', 0.6),
    );
    const undone: Present = {
      clips: [{ id: 'a', editKey: 'prior-edit' }],
      captions: new Map([['a', 'prior-caption']]),
      captionY: 0.3,
    };
    render(true, undone).redo();
    expect(setValue).toHaveBeenLastCalledWith('a', 'current-edit');
    expect(setCaptions).toHaveBeenLastCalledWith(new Map([['a', 'current-caption']]));
    expect(setCaptionY).toHaveBeenLastCalledWith(0.6);
  });

  it('still accepts committed clip additions and batch completion while queries load', async () => {
    const pending = render(false, unloaded);
    await pending.beginBatch('images');
    pending.recordAdded(['added'], [], 'images');
    expect(mockStore.getState().batchOpen).toBe(true);
    pending.endBatch('images');
    expect(mockStore.getState().batchOpen).toBe(false);
    expect(mockStore.getState().past.at(-1)).toMatchObject({ kind: 'added', ids: ['added'] });
    expect(render(false, unloaded).canUndo).toBe(false);
    expect(render(true, loaded).canUndo).toBe(true);
  });
});

describe('Captions toolbar narration edits', () => {
  it('holds Undo during the write so an immediate tap cannot reverse an earlier video edit', async () => {
    const prior = mockStore.getState().past;
    let finish!: () => void;
    mockEdit.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const toolbar = render(true, loaded);
    const saving = toolbar.editNarrationCaption('take', 'new word', null);
    toolbar.undo();
    expect(mockStore.getState().past).toBe(prior);
    expect(setValue).not.toHaveBeenCalled();
    expect(render(true, loaded).canUndo).toBe(false);
    expect(hasPendingDraftWrites('draft')).toBe(true);
    const flushed = flushDraftWrites();
    await Promise.resolve();
    expect(mockEdit).toHaveBeenCalledWith('draft', 'take', 'new word', null, expect.any(Function));
    expect(mockEdit.mock.calls[0][4]()).toBe(false);
    finish();
    await Promise.all([saving, flushed]);
    expect(hasPendingDraftWrites('draft')).toBe(false);
    expect(mockStore.getState().batchOpen).toBe(false);
  });

  it('waits for previous writes and detects an edit that starts during its transaction', async () => {
    let finishPrior!: () => void;
    const prior = trackDraftWrite(
      'draft',
      new Promise<void>((resolve) => {
        finishPrior = resolve;
      }),
    );
    let finishCaption!: () => void;
    let began!: () => void;
    const started = new Promise<void>((resolve) => {
      began = resolve;
    });
    mockEdit.mockImplementationOnce(() => {
      began();
      return new Promise<void>((resolve) => {
        finishCaption = resolve;
      });
    });
    const saving = render(true, loaded).editNarrationCaption('take', 'adjustment', null);
    const flushed = flushDraftWrites();
    await Promise.resolve();
    expect(mockEdit).not.toHaveBeenCalled();
    finishPrior();
    await Promise.all([prior, started]);
    const otherWritesPending = mockEdit.mock.calls[0][4];
    expect(otherWritesPending()).toBe(false);
    let finishLater!: () => void;
    const later = trackDraftWrite(
      'draft',
      new Promise<void>((resolve) => {
        finishLater = resolve;
      }),
    );
    expect(otherWritesPending()).toBe(true);
    finishCaption();
    finishLater();
    await Promise.all([saving, later, flushed]);
  });

  it('keeps account close waiting while an earlier optimistic clip edit settles', async () => {
    let finishClip!: () => void;
    mockSetEditState.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishClip = resolve;
        }),
    );
    writeEdit('video', 'new edit', 'draft');
    mockEdit.mockResolvedValueOnce(undefined);
    const saving = render(true, loaded).editNarrationCaption('take', 'text', null);
    const close = flushDraftWrites();
    await Promise.resolve();
    expect(mockEdit).not.toHaveBeenCalled();
    finishClip();
    await close;
    expect(mockEdit).toHaveBeenCalledTimes(1);
    await saving;
  });

  it('rejects a stale toolbar press while a previous Undo is running', async () => {
    const toolbar = render(true, loaded);
    mockStore.recordAdded(['a']);
    toolbar.undo();
    expect(mockStore.getState().busy).toBe(true);
    await toolbar.editNarrationCaption('take', 'new text', null);
    expect(mockEdit).not.toHaveBeenCalled();
    expect(hasPendingDraftWrites('draft')).toBe(false);
    expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    await mockStore.settled();
    expect(mockStore.getState().batchOpen).toBe(false);
  });

  it('preserves unrelated history if a stale caption reset is rejected', async () => {
    const before = mockStore.getState();
    const failures = draftWriteFailureVersion('draft');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mockEdit.mockRejectedValueOnce(new Error('The narration changed.'));
      await render(true, loaded).editNarrationCaption('take', null, 'earlier word');
      expect(mockEdit).toHaveBeenCalledWith(
        'draft',
        'take',
        null,
        'earlier word',
        expect.any(Function),
      );
      expect(mockShowToast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
      expect(draftWriteFailureVersion('draft')).toBe(failures);
      expect(mockStore.getState()).toMatchObject({
        past: before.past,
        future: before.future,
        batchOpen: false,
      });
      render(true, loaded).undo();
      expect(setValue).toHaveBeenCalledWith('a', 'prior-edit');
    } finally {
      warn.mockRestore();
    }
  });
});
