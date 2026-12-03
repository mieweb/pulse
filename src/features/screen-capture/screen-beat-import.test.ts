import { beforeEach, expect, it, jest } from '@jest/globals';
import { Alert } from 'react-native';

import { createDraft, draftTakesClips, segmentExists } from '@/db/drafts';
import { deleteSetting, getSetting, setSetting } from '@/db/settings';
import { addExternalClip } from '@/features/recorder/add-external-clip';
import { screenBeatInbox } from './active-project';
import { reconcile } from './screen-capture';

jest.mock('./active-project', () => ({
  screenBeatInbox: {
    waitingScreenBeats: jest.fn(),
    acknowledgeScreenBeat: jest.fn(),
    acknowledgeLegacyScreenBeat: jest.fn(),
  },
  getActiveCaptureProject: jest.fn(),
}));
jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios', select: (options: { ios: boolean }) => options.ios },
  Alert: { alert: jest.fn() },
}));
jest.mock(
  '@mieweb/pulse-editor',
  () => ({ probe: async () => ({ video: { durationMs: 2000 } }) }),
  { virtual: true },
);
jest.mock('expo-file-system', () => ({
  File: class {
    exists = true;
    size = 1000;
  },
}));
jest.mock('react-native-nitro-screen-recorder', () => ({
  retrieveLastGlobalRecording: () => null,
  clearCache: () => {
    throw new Error('a queued beat must never clear the entire cache');
  },
}));
jest.mock('@/db/drafts', () => ({
  createDraft: jest.fn(),
  draftTakesClips: jest.fn(),
  segmentExists: jest.fn(),
}));
jest.mock('@/db/settings', () => ({
  getSetting: jest.fn(),
  setSetting: jest.fn(),
  deleteSetting: jest.fn(),
}));
jest.mock('@/features/recorder/add-external-clip', () => ({ addExternalClip: jest.fn() }));
jest.mock('@/features/recorder/recorder-presence', () => ({}));
jest.mock('@/features/toast/toast-provider', () => ({}));
jest.mock('@/features/upload/core/notify', () => ({}));
jest.mock('@/features/upload/core/upload-log', () => ({
  formatSeconds: String,
  formatBytes: String,
  describeError: String,
}));
jest.mock('@/utils/file-store', () => ({ deleteQuietly: jest.fn() }));
jest.mock('@/utils/import-copy', () => ({ importFailureCopy: String }));
jest.mock('@/utils/haptics', () => ({}));
jest.mock('./screen-stop-pill', () => ({}));

const inbox = jest.mocked(screenBeatInbox!);
type Beat = ReturnType<typeof inbox.waitingScreenBeats>[number];
const beat = (id: string, project?: string): Beat => ({
  id,
  project,
  createdAt: 1,
  path: 'file:///shared/' + id,
  micEnabled: false,
});
let pending: Beat[];
const settings = new Map<string, string>();
const inboxKey = 'screenCapture.iosInbox';
let committed: Map<string, string>;

beforeEach(() => {
  jest.resetAllMocks();
  pending = [];
  settings.clear();
  committed = new Map();
  inbox.waitingScreenBeats.mockImplementation(() => pending);
  inbox.acknowledgeScreenBeat.mockImplementation((id) => {
    expect(committed.has('screen-' + id)).toBe(true);
    pending = pending.filter((item) => item.id !== id);
  });
  jest.mocked(getSetting).mockImplementation(async (key) => settings.get(key) ?? null);
  jest.mocked(setSetting).mockImplementation(async (key, value) => {
    settings.set(key, value);
  });
  jest.mocked(deleteSetting).mockImplementation(async (key) => {
    settings.delete(key);
  });
  jest
    .mocked(draftTakesClips)
    .mockImplementation(async (id) => id === 'project-a' || id === 'project-b');
  jest.mocked(createDraft).mockResolvedValue('recovered');
  jest.mocked(segmentExists).mockImplementation(async (id) => committed.has(id));
  jest.mocked(addExternalClip).mockImplementation(async (_src, destination, segment) => {
    const draftId = typeof destination === 'string' ? destination : await destination();
    committed.set(segment!, draftId);
    return { status: 'added', draftId, segmentId: segment! };
  });
});

it('imports each recording into its captured project and retries a lost acknowledgement without duplicating the beat', async () => {
  pending = [beat('one', 'project-a'), beat('two', 'project-b')];
  inbox.acknowledgeScreenBeat.mockImplementationOnce(() => {
    throw new Error('interrupted');
  });
  await reconcile();
  expect(pending).toHaveLength(2);
  expect(settings.get(inboxKey)).toContain('"cleanup":true');
  await reconcile();
  expect(pending.map((item) => item.id)).toEqual(['two']);
  await reconcile();
  expect([...committed.entries()]).toEqual([
    ['screen-one', 'project-a'],
    ['screen-two', 'project-b'],
  ]);
  expect(addExternalClip).toHaveBeenCalledTimes(2);
  expect(pending).toHaveLength(0);
  expect(settings.has(inboxKey)).toBe(false);
});

it.each([undefined, 'deleted-or-uploading'])(
  'creates a new project for an unavailable destination (%s)',
  async (project) => {
    pending = [beat('external', project)];
    await reconcile();
    expect(committed.get('screen-external')).toBe('recovered');
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(inbox.acknowledgeScreenBeat).toHaveBeenCalledWith('external');
  },
);

it('keeps the source and the reserved segment identity if the app leaves during conversion', async () => {
  pending = [beat('resume', 'project-a')];
  jest.mocked(addExternalClip).mockResolvedValueOnce({ status: 'cancelled' });
  await reconcile();
  expect(settings.get(inboxKey)).toContain('screen-resume');
  expect(inbox.acknowledgeScreenBeat).not.toHaveBeenCalled();
  await reconcile();
  expect(committed.get('screen-resume')).toBe('project-a');
  expect(inbox.acknowledgeScreenBeat).toHaveBeenCalledTimes(1);
});

it('imports a new broadcast independently of a still-missing movie owed to a pre-upgrade row', async () => {
  const older = JSON.stringify({
    segmentId: 'legacy-one',
    draftId: 'older-project',
    createdAt: Date.now(),
    mic: false,
  });
  settings.set('screenCapture', older);
  pending = [beat('new', 'project-b')];
  await reconcile();
  expect(committed.get('screen-new')).toBe('project-b');
  expect(settings.get('screenCapture')).toBe(older);
});

it('retains a failed source for Retry or Discard, and discarding leaves a concurrently delivered beat queued', async () => {
  pending = [beat('broken', 'project-a')];
  jest.mocked(addExternalClip).mockImplementationOnce(async () => {
    pending.push(beat('arrived-later', 'project-b'));
    return { status: 'rejected', why: 'fixture' };
  });
  await reconcile();
  expect(pending).toHaveLength(2);
  expect(inbox.acknowledgeScreenBeat).not.toHaveBeenCalled();
  const buttons = jest.mocked(Alert.alert).mock.calls[0][2]!;
  inbox.acknowledgeScreenBeat.mockImplementationOnce((id) => {
    expect(id).toBe('broken');
    pending = pending.filter((item) => item.id !== id);
  });
  buttons.find((button) => button.text === 'Discard')!.onPress!();
  await new Promise((resolve) => setImmediate(resolve));
  expect([...committed.entries()]).toEqual([['screen-arrived-later', 'project-b']]);
  expect(pending).toHaveLength(0);
});

it('retries a failed recording and imports the next queued recording without another foreground event', async () => {
  pending = [beat('one', 'project-a')];
  jest.mocked(addExternalClip).mockResolvedValueOnce({ status: 'rejected', why: 'fixture' });
  await reconcile();
  expect(inbox.acknowledgeScreenBeat).not.toHaveBeenCalled();

  pending.push(beat('two', 'project-b'));
  const buttons = jest.mocked(Alert.alert).mock.calls[0][2]!;
  buttons.find((button) => button.text === 'Try again')!.onPress!();
  await new Promise((resolve) => setImmediate(resolve));

  expect([...committed.entries()]).toEqual([
    ['screen-one', 'project-a'],
    ['screen-two', 'project-b'],
  ]);
  expect(addExternalClip).toHaveBeenCalledTimes(3);
  expect(inbox.acknowledgeScreenBeat.mock.calls).toEqual([['one'], ['two']]);
  expect(pending).toHaveLength(0);
});

it('finishes a pre-upgrade receipt without deleting a modern broadcast or clearing their shared container', async () => {
  settings.set(
    'screenCapture',
    JSON.stringify({
      segmentId: 'old-done',
      draftId: 'old-project',
      createdAt: 1,
      mic: false,
      cleanup: true,
      sourcePath: 'file:///cache/old.mp4',
    }),
  );
  pending = [beat('newest', 'project-a')];
  await reconcile();
  expect(committed.get('screen-newest')).toBe('project-a');
  expect(settings.has('screenCapture')).toBe(true);
  await reconcile();
  expect(inbox.acknowledgeLegacyScreenBeat).toHaveBeenCalledWith('file:///cache/old.mp4');
  expect(settings.size).toBe(0);
});
