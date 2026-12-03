import { useMemo, useSyncExternalStore } from 'react';
import { AccessibilityInfo } from 'react-native';

import { Announce } from '@/constants/screen-reader';
import { hasPendingDraftWrites, subscribeWrites } from '@/features/editor/draft-writes';
import { editorUndoSession } from '@/features/editor/persistent-editor-history';
import { useOpenUndoSession } from '@/features/editor/use-editor-history';
import { useToast } from '@/features/toast/toast-provider';
import { userMessage } from '@/utils/user-message';

import { runRecorderHistory } from './recorder-history';

const noHistory = () => null;
const noSubscription = () => () => {};

export function useRecorderHistory(draftId: string | null, focused: boolean) {
  const session = useMemo(
    () => (draftId && focused ? editorUndoSession(draftId) : null),
    [draftId, focused],
  );
  useOpenUndoSession(session);
  const state = useSyncExternalStore(
    session?.store.subscribe ?? noSubscription,
    session?.store.getState ?? noHistory,
  );
  const writing = useSyncExternalStore(
    subscribeWrites,
    () => !!session && !!draftId && hasPendingDraftWrites(draftId),
  );
  const { showToast } = useToast();
  const run = (action: 'undo' | 'redo' | readonly string[]) => {
    if (!session || !draftId) return Promise.resolve(false);
    return runRecorderHistory(draftId, session.store, action, (error) =>
      showToast({
        kind: 'error',
        title:
          action === 'undo'
            ? 'Couldn’t undo'
            : action === 'redo'
              ? 'Couldn’t redo'
              : 'Couldn’t move the clip',
        message: userMessage(error, 'Try again.', 'recorder history'),
      }),
    );
  };
  const announceIf = (done: boolean, message: string) => {
    if (done) AccessibilityInfo.announceForAccessibility(message);
    return done;
  };
  return {
    canUndo: !!state?.past.length,
    canRedo: !!state?.future.length,
    busy: !!state?.busy || !!state?.batchOpen || writing,
    replaying: !!state?.busy,
    keepEmptyOpen: !!state?.keepEmptyOpen,
    undo: () => run('undo').then((done) => announceIf(done, Announce.undone)),
    redo: () => run('redo').then((done) => announceIf(done, Announce.redone)),
    reorder: (ids: string[]) => run(ids),
  };
}
