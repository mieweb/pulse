import { expect, it, jest } from '@jest/globals';
import type { EditorLink } from '@/db/editor-link';
import { editorPresence } from './editor-presence';
import type { PresenceSnapshot, RoomFocus } from './room-presence';

jest.mock('@/utils/file-store', () => ({
  absolutize: (path: string) => 'file:///private/' + path,
}));

const local = {
  activity: 'trimming',
  clipId: 'local-row',
  sourceUri: 'file:///private/source.mov',
  sourceMs: 375,
} as const;
const remote = {
  activity: 'trimming',
  beatId: 'B',
  assetId: 'content.mov',
  sourceMs: 375,
} as const;
const link = {
  files: [['source.mov', 'content.mov']],
  clips: [
    ['A', 'another-cut'],
    ['B', 'local-row'],
  ],
} satisfies Pick<EditorLink, 'files' | 'clips'>;

function setup() {
  let snapshot: PresenceSnapshot = { peers: [], events: [] };
  const setLocal = jest.fn<(focus: RoomFocus | null) => void>();
  const source = {
    setLocal,
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
  };
  let current: typeof link | undefined;
  let changed: () => void;
  const adapter = editorPresence(
    source,
    () => current,
    (listener) => {
      changed = listener;
      return () => {};
    },
  );
  const notify = jest.fn();
  const unsubscribe = adapter.port.subscribe(notify);
  const jump = jest.fn();
  const unregister = adapter.port.registerTimeline({
    sourceUri: () => local.sourceUri,
    resolve: (focus) => (focus.clipId === local.clipId ? (focus.sourceMs ?? null) : null),
    jump,
  });
  return {
    adapter,
    setLocal,
    jump,
    unregister,
    unsubscribe,
    commit() {
      current = link;
      changed();
    },
    receive(focus: RoomFocus | null) {
      snapshot = {
        peers: focus ? [{ id: 'peer', name: '👩🏾‍🔧 Nora', focus }] : [],
        events: [],
      };
    },
  };
}

it('sends only the activity until the local recording and beat have a committed mapping', async () => {
  const { adapter, setLocal, commit, unsubscribe } = setup();
  adapter.port.setLocal(local);
  expect(setLocal).toHaveBeenLastCalledWith({ activity: 'trimming' });
  commit();
  expect(setLocal).toHaveBeenLastCalledWith(remote);
  adapter.port.setLocal({ ...local, sourceUri: 'file:///private/new.mov' });
  expect(setLocal).toHaveBeenLastCalledWith({ activity: 'trimming' });
  adapter.port.setLocal(null);
  adapter.port.setLocal({ activity: 'viewing' });
  await Promise.resolve();
  expect(setLocal).not.toHaveBeenCalledWith(null);
  adapter.port.setLocal(null);
  await Promise.resolve();
  expect(setLocal).toHaveBeenLastCalledWith(null);
  unsubscribe();
});

it('matches the exact cut and recording, and rechecks the latest sample when jumping', () => {
  const { adapter, receive, commit, jump, unregister, unsubscribe } = setup();
  receive(remote);
  const before = adapter.getSnapshot();
  expect(before[0].focus).toEqual({ activity: 'trimming' });
  commit();
  const here = adapter.getSnapshot();
  expect(adapter.getSnapshot()).toBe(here);
  expect(here[0]).toMatchObject({ initial: '👩🏾‍🔧', color: before[0].color, focus: local });
  receive({ ...remote, sourceMs: 700 });
  expect(adapter.jump('peer')).toBe(true);
  expect(jump).toHaveBeenCalledWith({ ...local, sourceMs: 700 });
  receive({ ...remote, assetId: 'replacement.mov' });
  expect(adapter.getSnapshot()[0].focus).toEqual({ activity: 'trimming' });
  expect(adapter.jump('peer')).toBe(false);
  receive(null);
  expect(adapter.jump('peer')).toBe(false);
  receive(remote);
  unregister();
  expect(adapter.jump('peer')).toBe(false);
  expect(jump).toHaveBeenCalledTimes(1);
  unsubscribe();
});
