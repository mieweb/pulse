import { File } from 'expo-file-system';
import { useSyncExternalStore } from 'react';

import { modelUrl, type WhisperModel } from './models';
import { deleteDownload, downloadWhole, isWholeFile } from './verified-download';
import { modelsDir } from '@/utils/storage-root';

// On-device Whisper model files live in the models folder (`modelsDir()`: `models/` under the
// document directory in the app, so they survive launches; PulseKit's shared models folder when
// embedded) and are downloaded on demand. Only the currently-selected model is kept on disk —
// switching deletes the others — so the app never holds more than one set of weights at a time.
//
//   ggml-<id>.bin   (+ .ok: its verified size; .part while downloading)
//
// Downloads are whole or not at all (verified-download.ts): a partial or interrupted one is never
// at the model's path, so it's never loaded.

function modelFile(m: WhisperModel): File {
  return new File(modelsDir(), m.filename);
}

/** Whether the given model is fully downloaded. */
export function isModelReady(m: WhisperModel): boolean {
  return isWholeFile(modelFile(m), m.bytes);
}

const listeners = new Set<() => void>();

function subscribeToModelFiles(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function modelFilesChanged() {
  for (const listener of listeners) listener();
}

/** A download can finish while the same model is still selected in an open editor. */
export function useModelReady(model: WhisperModel | null): boolean {
  const snapshot = () => !!model && isModelReady(model);
  return useSyncExternalStore(subscribeToModelFiles, snapshot, snapshot);
}

/** Absolute file URI of the model's weights (only valid once downloaded). */
export function modelFileUri(m: WhisperModel): string {
  return modelFile(m).uri;
}

export type ModelProgress = { bytesWritten: number; totalBytes: number };

// In-flight downloads keyed by filename, so concurrent callers (e.g. the global lifecycle on Home
// and a transcribe fallback in the recorder) share one download instead of racing on the same file.
// We keep the DownloadTask alongside the promise so a model switch can cancel a now-stale download
// (e.g. abandoning a 574 MB pull) instead of letting it run to completion only to be deleted.
type InFlight = { promise: Promise<string>; task: { cancel: () => void } };
const inFlight = new Map<string, InFlight>();

/**
 * Ensure the given model is on disk, downloading it if missing. Idempotent and safe to call
 * concurrently. `onProgress` (from the first caller of an in-flight download) reports byte
 * progress. Returns the model's absolute file URI.
 */
export function ensureModel(
  m: WhisperModel,
  onProgress?: (p: ModelProgress) => void,
): Promise<string> {
  const file = modelFile(m);
  if (isModelReady(m)) return Promise.resolve(file.uri);

  const existing = inFlight.get(m.filename);
  if (existing) return existing.promise;

  // Anything at the path that isn't a whole model (an older build's partial download) goes.
  deleteDownload(file);
  modelsDir().create({ intermediates: true, idempotent: true });
  const { task, promise } = downloadWhole(modelUrl(m), file, m.bytes, onProgress);

  const finished = promise.finally(() => {
    inFlight.delete(m.filename);
    modelFilesChanged();
  });
  inFlight.set(m.filename, { promise: finished, task });
  return finished;
}

/**
 * Cancel any in-flight model download other than `keep` (pass `null` to cancel all). Called on a
 * model switch so an abandoned download stops immediately instead of finishing just to be deleted.
 * A cancelled download rejects its `ensureModel` promise, which the engine treats like a failed
 * download and retries on next selection.
 */
export function cancelModelDownloadsExcept(keep: WhisperModel | null): void {
  for (const [filename, entry] of inFlight) {
    if (filename !== keep?.filename) entry.task.cancel();
  }
}

/**
 * Delete every downloaded model file except `keep` (pass `null` to delete all). Used when
 * switching models so only one set of weights occupies disk at a time.
 */
export function deleteModelsExcept(keep: WhisperModel | null): void {
  const dir = modelsDir();
  if (!dir.exists) return;
  try {
    for (const entry of dir.list()) {
      // The weights, their marker and any partial download, except `keep`'s.
      const of = entry.name.replace(/\.(ok|part)$/, '');
      if (entry instanceof File && of.endsWith('.bin') && of !== keep?.filename) entry.delete();
    }
  } finally {
    modelFilesChanged();
  }
}
