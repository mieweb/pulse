import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { router } from 'expo-router';

jest.mock('expo-router', () => ({
  router: { canGoBack: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

/* eslint-disable import/first -- the mock above must be registered before this loads */
import { anchorFromRouteParam, END } from '@/core/clip-anchor';

import { closeBlankProject, editorBelow, editorParams, exportDestination } from './navigation';
/* eslint-enable import/first */

describe('reopening Export while a shared cut is pending', () => {
  it.each(['checking', 'retry', { projectId: 'shared' }] as const)(
    'keeps upload controls for %j and restores the pending screen after Cancel',
    (check) => {
      expect(exportDestination(check, true)).toEqual({
        policy: { allowShare: false, allowSaveToPhotos: false },
      });
      expect(exportDestination(check, false)).toEqual(check);
    },
  );

  it.each([true, false])('allows a verified cut to be shared (uploading %s)', (uploading) => {
    expect(exportDestination('ready', uploading)).toEqual({
      policy: { allowShare: true, allowSaveToPhotos: true },
    });
  });
});

describe('closing a new blank project', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(router.canGoBack).mockReturnValue(true);
  });

  it('replaces the recorder with the full editor after the first saved beat', () => {
    closeBlankProject({ draftId: 'new', hasClips: true });
    expect(router.replace).toHaveBeenCalledWith({
      pathname: '/editor',
      params: { draftId: 'new' },
    });
    expect(router.back).not.toHaveBeenCalled();
  });

  it.each([null, 'reserved'])('returns to the library without any beats (draft %s)', (draftId) => {
    closeBlankProject({ draftId, hasClips: false });
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });
});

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
