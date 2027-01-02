import type { ProbeResult, ProbeVideo } from '@mieweb/pulse-editor';

/** Each file's frame rate (for frame-snapped trims), probed once per file (30 if the probe fails). */
const frameRates = new Map<string, number>();
const formats = new Map<string, ProbeResult>();
const loadingFormats = new Map<string, Promise<ProbeVideo | undefined>>();

export function hasFrameRate(uri: string) {
  return frameRates.has(uri);
}

/** Immutable files only add entries. Keep a reader's snapshot until a new probe answers. */
export function frameRateSnapshot(
  previous?: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  return previous?.size === frameRates.size ? previous : new Map(frameRates);
}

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
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- reading saved layouts needs no native editor
  const { probe } = require('@mieweb/pulse-editor') as typeof import('@mieweb/pulse-editor');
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
