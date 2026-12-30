import { eq } from 'drizzle-orm';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { db } from '@/db/client';
import { settings } from '@/db/schema';
import { deleteSetting, setSetting } from '@/db/settings';
import { customDocumentsPath } from '@/utils/storage-root';

import { activePause, pauseDuration } from './graduation';

const key = 'tutor.pausedUntil';
const query = db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));

export function setTutorPaused(paused: boolean) {
  return paused ? setSetting(key, String(Date.now() + pauseDuration)) : deleteSetting(key);
}

export function useTutorPausedUntil() {
  // Read synchronously for the first render, before opening any export prompt.
  const [initial] = useState(() => query.get()?.value);
  const { data, updatedAt } = useLiveQuery(query);
  const [now, setNow] = useState(() => Date.now());
  const until = activePause(updatedAt ? data[0]?.value : initial, now);

  useEffect(() => {
    if (until == null) return;
    const refresh = () => setNow(Date.now());
    // Thirty days exceeds the signed 32-bit timer limit. Wake in shorter steps.
    const timeout = setTimeout(refresh, Math.min(until - Date.now(), 86_400_000));
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      clearTimeout(timeout);
      listener.remove();
    };
  }, [now, until]);
  return until;
}

export function useTutorEnabled(): boolean {
  // PulseKit uses its host's storage roots and its own host-controlled export flow.
  return useTutorPausedUntil() == null && customDocumentsPath() == null;
}
