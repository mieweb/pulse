import { addDatabaseChangeListener } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { readCache, writeCache } from './cache';
import type { Catalog, CatalogSource } from './catalog';
import { discover, libraryFolder } from './discovery';
import { currentProjects } from './source';

const watched = new Set(['drafts', 'segments', 'clip_transcripts', 'voiceover_takes']);

/** Mount once in the active library after recovery. Document writers may also call refresh on save. */
export function useLibraryCatalog(source: CatalogSource = currentProjects) {
  const [data, setData] = useState<Catalog | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const schedule = useRef<() => void>(() => {});
  const refresh = useCallback(() => schedule.current(), []);

  useEffect(() => {
    let previous: Catalog | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watcher: { remove(): void } | undefined;
    let scan: AbortController | undefined;
    let active = AppState.currentState !== 'background';

    function queue(delay = 0) {
      if (!active) return;
      clearTimeout(timer);
      timer = setTimeout(run, delay);
    }
    function cancel() {
      clearTimeout(timer);
      scan?.abort();
      watcher?.remove();
      watcher = undefined;
    }
    async function run() {
      scan?.abort();
      scan = new AbortController();
      const { signal } = scan;
      setRefreshing(true);
      try {
        if (!previous) {
          previous = readCache();
          if (previous) setData(previous);
        }
        if (!watcher) {
          try {
            watcher = libraryFolder().watch(() => queue(500));
          } catch {
            // A new installation may not have a drafts folder yet. Retry after the first save.
          }
        }
        const result = await discover(source, previous, signal);
        if (!result || signal.aborted) return;
        previous = result;
        setData(result);
        setFailed(false);
        try {
          writeCache(result);
        } catch {
          // The current scan still works if storage is full or the cache folder is unavailable.
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        if (!signal.aborted) setRefreshing(false);
      }
    }

    schedule.current = queue;
    // Neither opening the cache nor enumerating folders is on the first render path.
    const frame = requestAnimationFrame(() => queue());
    const lifecycle = AppState.addEventListener('change', (state) => {
      active = state === 'active';
      if (active) queue();
      else cancel();
    });
    const changes = addDatabaseChangeListener(({ tableName }) => {
      if (watched.has(tableName)) queue(500);
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      lifecycle.remove();
      changes.remove();
      cancel();
    };
  }, [source]);

  return { data, refreshing, failed, refresh };
}
