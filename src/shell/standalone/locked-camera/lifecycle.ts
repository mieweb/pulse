import { type NativeModule, requireOptionalNativeModule } from 'expo';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import { useToast } from '@/features/toast/toast-provider';

import { importLockedSession } from './import-session';

declare class LockedInbox extends NativeModule<{ onSessionsChanged(): void }> {
  sessions(): Promise<string[]>;
  acknowledge(url: string, files: string[]): Promise<void>;
}

const inbox =
  Platform.OS === 'ios' ? requireOptionalNativeModule<LockedInbox>('LockedCaptureInbox') : null;
// A remount must wait for the old conversion's cancellation and file cleanup.
let flight: Promise<void> = Promise.resolve();

/** Recover earlier beta recordings when iOS makes their session directories available. */
export function LockedCaptureLifecycle(): null {
  const { showToast } = useToast();
  useEffect(() => {
    if (!inbox) return;
    const native = inbox;
    let abort = new AbortController();
    let queued: AbortSignal | null = null;
    const refresh = () => {
      const { signal } = abort;
      if (queued === signal || signal.aborted || AppState.currentState === 'background') return;
      queued = signal;
      flight = flight
        .then(async () => {
          if (queued === signal) queued = null;
          if (signal.aborted) return;
          let added = 0;
          let failed = false;
          for (const url of await native.sessions()) {
            if (signal.aborted) return;
            try {
              added += await importLockedSession(
                url,
                (session, files) => native.acknowledge(session, files),
                signal,
              );
            } catch (error) {
              if (signal.aborted) return;
              failed = true;
              console.warn('[locked-camera] could not import session', error);
            }
          }
          if (signal.aborted) return;
          if (failed) {
            showToast({
              kind: 'warning',
              title: 'A Lock Screen recording is waiting',
              message: 'Pulse will try to add it again the next time you open the app.',
              action: { label: 'Retry', onPress: refresh },
            });
          } else if (added) {
            showToast(
              added === 1
                ? 'Lock Screen recording saved to your drafts'
                : 'Lock Screen recordings saved to your drafts',
            );
          }
        })
        .catch((error) => console.warn('[locked-camera] could not read sessions', error));
    };
    const changes = native.addListener('onSessionsChanged', refresh);
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'background') abort.abort();
      if (next === 'active') {
        if (abort.signal.aborted) abort = new AbortController();
        refresh();
      }
    });
    refresh();
    return () => {
      abort.abort();
      changes.remove();
      state.remove();
    };
  }, [showToast]);
  return null;
}
