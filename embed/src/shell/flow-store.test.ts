import { describe, expect, it } from '@jest/globals';
import type { OpenRequest, PulseContext, PulseErrorInfo } from '@mieweb/pulse-embed';

import { END, expectClipsAdded, takeEditorReturn } from '@/core/clip-anchor';

import type { FlowState } from '../flow/reducer';
import { flowResult } from '../flow/result';
import { createFlowStore, stackItems, type StackItem } from './flow-store';

const context: PulseContext = {
  key: 'ticket:t-42',
  kind: 'ticket',
  id: 'T-42',
  label: 'Fix login',
};
const record: OpenRequest = { entry: 'record', context };

function store(request: OpenRequest = record) {
  const ended: FlowState[] = [];
  const s = createFlowStore({ requestId: 'r1', request, onEnd: (state) => void ended.push(state) });
  return { s, ended, keys: () => s.getSnapshot().items.map((i) => `${i.key}`) };
}

describe('stackItems', () => {
  let n = 0;
  const key = (screen: string) => `${screen}-${n++}`;

  it('keeps the items still in place and makes new ones for the rest', () => {
    const prev: StackItem[] = [
      { key: 'recorder-0', screen: 'recorder' },
      { key: 'editor-1', screen: 'editor', clipId: 'c1' },
    ];
    expect(stackItems(prev, ['recorder', 'editor', 'export'], () => 'export-9')).toEqual([
      ...prev,
      { key: 'export-9', screen: 'export' },
    ]);
    expect(stackItems(prev, ['recorder'], key)).toEqual([prev[0]]);
    // A different screen at a position is a new item, whatever was there.
    expect(stackItems(prev, ['recorder', 'export'], () => 'export-8')).toEqual([
      prev[0],
      { key: 'export-8', screen: 'export' },
    ]);
  });

  it('gives a clip only to a new editor, and an anchor to a new recorder or editor', () => {
    const items = stackItems([], ['editor', 'recorder'], key, {
      clipId: 'c2',
      anchor: { before: 'c2' },
    });
    expect(items.map((i) => i.clipId)).toEqual(['c2', undefined]);
    // The editor's clip wins over the anchor.
    expect(items.map((i) => i.anchor)).toEqual([undefined, { before: 'c2' }]);
    const [editor] = stackItems([], ['editor'], key, { anchor: { before: 'c3' } });
    expect(editor).toMatchObject({ screen: 'editor', anchor: { before: 'c3' } });
    expect(editor.clipId).toBeUndefined();
  });
});

describe('createFlowStore', () => {
  it('requests playback from the beginning for a new or returning editor', () => {
    const { s } = store();
    s.dispatch({ type: 'mounted' });
    s.dispatch({ type: 'record' });
    s.dispatch({ type: 'stop', draftId: 'd1', clipCount: 2 });
    s.dispatch({ type: 'edit', at: { play: true, clipIds: ['a'] } });
    const editor = s.getSnapshot().items[1];
    expect(editor).toEqual({ key: 'editor-1', screen: 'editor', playOnOpen: true });
    const disarm = expectClipsAdded('d1');
    s.dispatch({ type: 'addClips' });
    s.dispatch({ type: 'edit', at: { play: true, clipIds: ['b', 'a'] } });
    expect(s.getSnapshot().items[1]).toBe(editor);
    expect(takeEditorReturn('d1')).toEqual({ before: 'b', previewClipIds: ['b', 'a'] });
    expect(takeEditorReturn('d1')).toBeNull();
    disarm();
  });

  it('mounts a fresh editor when one is pushed again, and keeps the recorder under it', () => {
    const { s, keys } = store();
    s.dispatch({ type: 'mounted' });
    s.dispatch({ type: 'record' });
    s.dispatch({ type: 'stop', draftId: 'd1', clipCount: 1 });
    const [recorder] = keys();
    s.dispatch({ type: 'edit', at: { clipId: 'c1' } });
    const [, editor] = keys();
    expect(s.getSnapshot().items[1]).toEqual({ key: editor, screen: 'editor', clipId: 'c1' });
    s.dispatch({ type: 'back' });
    s.dispatch({ type: 'edit' });
    expect(keys()[0]).toBe(recorder);
    expect(keys()[1]).not.toBe(editor);
    expect(s.getSnapshot().items[1].clipId).toBeUndefined();
  });

  it('opens a recorder over the editor at the editor’s anchor, and Edit comes back to it', () => {
    const { s, keys, ended } = store();
    s.dispatch({ type: 'mounted' });
    s.dispatch({ type: 'record' });
    s.dispatch({ type: 'stop', draftId: 'd1', clipCount: 1 });
    s.dispatch({ type: 'edit' });
    const [recorder, editor] = keys();
    s.dispatch({ type: 'addClips', anchor: { before: 'c1' } });
    const items = s.getSnapshot().items;
    expect(items.map((i) => i.screen)).toEqual(['recorder', 'editor', 'recorder']);
    expect(items[2]).toMatchObject({ screen: 'recorder', anchor: { before: 'c1' } });
    expect(items[0].anchor).toBeUndefined();
    // A take there, then Edit: back to the same editor (its undo and playhead carry on).
    s.dispatch({ type: 'record' });
    s.dispatch({ type: 'stop', draftId: 'd1', clipCount: 2 });
    s.dispatch({ type: 'edit', at: { clipId: 'c2' } });
    expect(keys()).toEqual([recorder, editor]);
    expect(ended).toEqual([]);
  });

  it('opens a new editor at the recorder’s insert cursor on its Edit', () => {
    const { s } = store();
    s.dispatch({ type: 'mounted' });
    s.dispatch({ type: 'record' });
    s.dispatch({ type: 'stop', draftId: 'd1', clipCount: 2 });
    s.dispatch({ type: 'edit', at: { anchor: { before: 'c2' } } });
    expect(s.getSnapshot().items[1]).toEqual({
      key: 'editor-1',
      screen: 'editor',
      anchor: { before: 'c2' },
    });
  });

  it('an editor Edit goes back to puts its playhead at the cursor or the clip tapped', () => {
    const { s, keys } = store();
    s.dispatch({ type: 'mounted' });
    s.dispatch({ type: 'record' });
    s.dispatch({ type: 'stop', draftId: 'd1', clipCount: 2 });
    s.dispatch({ type: 'edit' });
    const editor = keys()[1];
    const disarm = expectClipsAdded('d1'); // as the editor arms its draft
    // Its "Record a clip here" at c1, the cursor moved to the end in the recorder, then Edit.
    s.dispatch({ type: 'addClips', anchor: { before: 'c1' } });
    s.dispatch({ type: 'edit', at: { anchor: END } });
    expect(keys()[1]).toBe(editor);
    expect(s.getSnapshot().items[1].anchor).toBeUndefined(); // it isn't reopened
    expect(takeEditorReturn('d1')).toEqual(END);
    // A clip tapped in that recorder's bar: the clip wins.
    s.dispatch({ type: 'addClips', anchor: { before: 'c1' } });
    s.dispatch({ type: 'edit', at: { clipId: 'c2' } });
    expect(takeEditorReturn('d1')).toEqual({ before: 'c2' });
    s.dispatch({ type: 'addClips' });
    s.dispatch({ type: 'edit', at: { clipId: 'still', voiceover: true } });
    expect(keys()[1]).toBe(editor);
    expect(takeEditorReturn('d1')).toEqual({ before: 'still', narrateStillId: 'still' });
    // ✕ (back) leaves it no place: the playhead goes after the clips added, as before.
    s.dispatch({ type: 'addClips', anchor: { before: 'c1' } });
    s.dispatch({ type: 'back' });
    expect(takeEditorReturn('d1')).toBeNull();
    // Nor does the recorder's Export, which passes through the editor.
    s.dispatch({ type: 'addClips', anchor: { before: 'c1' } });
    s.dispatch({ type: 'edit' });
    expect(takeEditorReturn('d1')).toBeNull();
    disarm();
  });

  it('an edit flow’s recorder from the editor starts at the end when no anchor is given', () => {
    const { s } = store({ entry: 'edit', draftId: 'd1' });
    s.dispatch({ type: 'mounted' });
    s.dispatch({ type: 'addClips' });
    expect(s.getSnapshot().items[1]).toEqual({ key: 'recorder-1', screen: 'recorder' });
  });

  it('keeps the same snapshot when an event changes nothing', () => {
    const { s } = store();
    const before = s.getSnapshot();
    s.dispatch({ type: 'edit' }); // no clip yet
    expect(s.getSnapshot()).toBe(before);
  });

  it('opens the edit entry on its clip', () => {
    const { s } = store({ entry: 'edit', draftId: 'd1', clipId: 'c9' });
    expect(s.getSnapshot().items).toEqual([{ key: 'editor-0', screen: 'editor', clipId: 'c9' }]);
  });

  it('takes the opened draft only before the first screen draws', () => {
    const { s } = store({ entry: 'edit', draftId: 'd1' });
    s.open({ context: null, clipCount: 3 });
    expect(s.state().clipCount).toBe(3);
    s.dispatch({ type: 'mounted' });
    s.open({ context: null, clipCount: 5 });
    expect(s.state().clipCount).toBe(3);
  });

  it('ends once, telling subscribers first', () => {
    const { s, ended } = store();
    const order: string[] = [];
    s.subscribe(() => order.push(s.state().end ? 'ended' : 'changed'));
    s.dispatch({ type: 'mounted' });
    s.dispatch({ type: 'close' }); // no take: canceled
    s.dispatch({ type: 'hostClose' });
    expect(ended.map((e) => e.end)).toEqual([{ status: 'canceled', reason: 'user' }]);
    expect(order).toEqual(['changed', 'ended']);
  });

  it('ends a flow whose draft is missing once, with the request’s context and no draft', () => {
    const { s, ended } = store({ entry: 'record', context, draft: { continue: 'gone' } });
    const error: PulseErrorInfo = {
      code: 'not_found',
      message: 'Pulse has no draft gone.',
      recoverable: false,
      callId: '',
      requestId: 'r1',
    };
    s.missing(error);
    // The host's close comes in after: the flow has already ended.
    s.dispatch({ type: 'hostClose' });
    s.missing(error);
    expect(ended).toHaveLength(1);
    expect(flowResult(ended[0], 9)).toEqual({
      requestId: 'r1',
      entry: 'record',
      endedOn: null,
      stage: 'none',
      context,
      endedAt: 9,
      status: 'failed',
      error,
    });
    expect(ended[0].deleteDraft).toBeNull();
  });
});
