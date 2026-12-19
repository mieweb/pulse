import { describe, expect, it, jest } from '@jest/globals';

jest.mock('expo-router', () => ({ router: {} }));

/* eslint-disable import/first -- the mock above must be registered before this loads */
import { anchorFromRouteParam, END } from '@/core/clip-anchor';

import { editorBelow, editorParams } from './navigation';
/* eslint-enable import/first */

describe('editorParams', () => {
  it('opens the full-project preview without fitting the timeline to just one clip', () => {
    expect(editorParams('draft', { play: true, clipIds: ['first', 'next'] })).toEqual({
      draftId: 'draft',
      playOnOpen: '1',
    });
  });

  it('opens Voiceover on the still that the recorder finished saving', () => {
    expect(editorParams('draft', { clipId: 'photo', voiceover: true })).toEqual({
      draftId: 'draft',
      clipId: 'photo',
      narrateStillId: 'photo',
    });
  });

  it('opens a new editor on the clip tapped in the recorder', () => {
    expect(editorParams('d1', { clipId: 'c2' })).toEqual({ draftId: 'd1', clipId: 'c2' });
  });

  it('else at the insert cursor, as a param the editor route reads back', () => {
    const cursor = { before: 'c2', next: 'c3' };
    const params = editorParams('d1', { anchor: cursor });
    expect(params).toEqual({ draftId: 'd1', anchor: 'before:c2,c3' });
    expect(anchorFromRouteParam(params.anchor)).toEqual(cursor);
    expect(editorParams('d1', { anchor: END })).toEqual({ draftId: 'd1', anchor: 'end' });
  });
});

it('returns to a mounted editor only when that same project is directly beneath the overlay', () => {
  const routes = [{ name: 'editor', params: { draftId: 'original' } }, { name: 'ai-edit' }];
  expect(editorBelow({ routes, index: 1 }, 'original')).toBe(true);
  expect(editorBelow({ routes, index: 1 }, 'copy')).toBe(false);
  expect(editorBelow({ routes, index: 0 }, 'original')).toBe(false);
  expect(editorBelow(undefined, 'original')).toBe(false);
});
