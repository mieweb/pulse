import { probe, type ProbeResult, type ProbeVideo } from '@mieweb/pulse-editor';
import { useCallback, useEffect, useState } from 'react';

/** Each file's frame rate (for frame-snapped trims), probed once per file (30 if the probe fails). */
const frameRates = new Map<string, number>();
const formats = new Map<string, ProbeResult>();
const loadingFormats = new Map<string, Promise<ProbeVideo | undefined>>();

/** Reuse the editor's format probe when mapping a tap through a clip's crop and rotation. */
export function videoFormatFor(uri: string) {
  return formats.get(uri)?.video;
}

/** A missing waveform can also mean a quiet track, a pending decode or an error. */
export function hasSourceAudio(uri: string): boolean | undefined {
  const format = formats.get(uri);
  return format && !!format.audio;
}

/** A fast tap shares an in-flight timeline probe or starts its clip's probe immediately. */
export async function loadVideoFormat(uri: string): Promise<ProbeVideo | undefined> {
  const known = videoFormatFor(uri);
  if (known) return known;
  const pending = loadingFormats.get(uri);
  if (pending) return pending;
  const read = probe(uri)
    .then((format) => {
      if (format.video) formats.set(uri, format);
      return format.video;
    })
    .finally(() => {
      loadingFormats.delete(uri);
    });
  loadingFormats.set(uri, read);
  return read;
}

/** One clock per immutable source for editing, export and the catalog. */
export async function loadFrameRate(uri: string): Promise<number> {
  const cached = frameRates.get(uri);
  if (cached !== undefined) return cached;
  const format = await loadVideoFormat(uri).catch(() => undefined);
  const fps = format?.fps;
  const rate = fps && Number.isFinite(fps) && fps > 0 ? fps : 30;
  frameRates.set(uri, rate);
  return rate;
}

/** The preview can be ready before every source probe answers. Complete the measured cut
 * in clip order, sharing the timeline's probes and its fallback for unreadable rates. */
export async function loadPictureFrameMs(
  clips: readonly { uri: string }[],
  frameMs: readonly number[],
): Promise<number[]> {
  const result: number[] = [];
  for (const [i, clip] of clips.entries()) {
    let ms = frameMs[i];
    if (!Number.isFinite(ms) || ms <= 0) ms = 1000 / (await loadFrameRate(clip.uri));
    if (!Number.isFinite(ms) || ms <= 0) throw new Error('Couldn’t read the clip’s frame rate.');
    result.push(ms);
  }
  return result;
}

export function useFrameRates(uris: readonly string[]) {
  // The rates known to this editor, a new map as each probe answers.
  const [rates, setRates] = useState(() => new Map(frameRates));
  const key = [...new Set(uris)].join('\n');
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const uri of key.split('\n')) {
        if (!uri || frameRates.has(uri)) continue;
        await loadFrameRate(uri);
        if (live) setRates(new Map(frameRates));
      }
      // Rates another editor probed meanwhile.
      if (live) setRates((r) => (r.size === frameRates.size ? r : new Map(frameRates)));
    })();
    return () => {
      live = false;
    };
  }, [key]);
  // Unknown until the probe answers (no trim before then: it would snap to a guessed rate).
  return useCallback((uri: string) => rates.get(uri) ?? null, [rates]);
}
