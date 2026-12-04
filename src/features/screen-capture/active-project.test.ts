import { expect, it, jest } from '@jest/globals';

import { draftTakesClips } from '@/db/drafts';
import { getActiveCaptureProject, rememberCaptureProject } from './active-project';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo', () => {
  let selected: string | null = null;
  return {
    requireOptionalNativeModule: () => ({
      selectProject(id: string | null) {
        selected = id;
      },
      activeProject: () => selected,
      waitingScreenBeats: () => [],
    }),
  };
});
jest.mock('@/db/drafts', () => ({ draftTakesClips: jest.fn() }));

it('reopens the explicitly selected project only while it can still accept beats', async () => {
  await expect(getActiveCaptureProject()).resolves.toBeNull();
  expect(draftTakesClips).not.toHaveBeenCalled();
  rememberCaptureProject('project-b');
  jest.mocked(draftTakesClips).mockResolvedValue(true);
  await expect(getActiveCaptureProject()).resolves.toBe('project-b');
  jest.mocked(draftTakesClips).mockResolvedValue(false);
  await expect(getActiveCaptureProject()).resolves.toBeNull();
});
