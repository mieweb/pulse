import { expect, it } from '@jest/globals';

import { END } from '@/core/clip-anchor';

import { finalizeRecorders, recorderHasPendingStill, registerRecorder } from './recorder-presence';

function mount(finalize: () => Promise<boolean>, hasPendingStill = () => false) {
  return registerRecorder({
    finalize,
    hasPendingStill,
    place: () => null,
    draftId: () => null,
    ensureDraft: async () => 'draft',
    insertAnchor: () => END,
    focused: () => false,
  });
}

it('requires every mounted recorder to be safe to leave, including one under another screen', async () => {
  let pending = true;
  const removeFirst = mount(
    async () => !pending,
    () => pending,
  );
  const removeSecond = mount(async () => true);
  try {
    expect(recorderHasPendingStill()).toBe(true);
    expect(await finalizeRecorders()).toBe(false);
    pending = false;
    expect(recorderHasPendingStill()).toBe(false);
    expect(await finalizeRecorders()).toBe(true);
  } finally {
    removeFirst();
    removeSecond();
  }
});

it('keeps a recorder on screen if finalization rejects and releases the guard on unmount', async () => {
  const remove = mount(async () => {
    throw new Error('could not finish');
  });
  try {
    expect(await finalizeRecorders()).toBe(false);
  } finally {
    remove();
  }
  expect(await finalizeRecorders()).toBe(true);
});
