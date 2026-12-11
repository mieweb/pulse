import { imageClip, merge, probe, type MergeClip } from '@mieweb/pulse-editor';

import { holdMediaPaths } from '@/core/media-holds';
import {
  absolutize,
  copyIntoSegments,
  deleteQuietly,
  segmentRelPath,
  toFileUri,
} from './file-store';
import { recorderEncodeFormat } from './import-normalization';

// The native image encoder accepts at most one minute. Longer beats repeat one encoded minute.
const MAX_IMAGE_CLIP_MS = 60_000;

/** Stage a new immutable movie only when the current picture is too short. Shorter takes
 * use an earlier out-point, so Undo/Redo can restore an older length without re-encoding. */
export async function extendStillVideo(
  draftId: string,
  source: string,
  stillImage: string,
  durationMs: number,
  revision: string,
): Promise<string | undefined> {
  const release = holdMediaPaths([source, stillImage]);
  const temp: string[] = [];
  try {
    const { video, audio } = await probe(absolutize(source));
    if (!video || !Number.isFinite(video.durationMs) || video.durationMs <= 0)
      throw new Error('The still movie could not be read.');
    if (video.durationMs >= durationMs) return;
    // Match the camera's stored rotation and audio layout, even after a draft transfer.
    const format = recorderEncodeFormat({
      width: video.width,
      height: video.height,
      rotation: video.rotation,
      audioSampleRate: audio?.sampleRate ?? 48000,
      audioChannels: audio?.channels ?? 2,
    });
    const frames = Math.ceil((durationMs * format.fps) / 1000);
    const movieMs = (frames * 1000) / format.fps;
    const chunkMs = Math.min(MAX_IMAGE_CLIP_MS, movieMs);
    let output = await imageClip(absolutize(stillImage), { ...format, durationMs: chunkMs });
    temp.push(output.uri);
    if (movieMs > MAX_IMAGE_CLIP_MS) {
      const uri = output.uri;
      const clips = Array.from({ length: Math.ceil(movieMs / chunkMs) }, (_, i): MergeClip => ({
        uri,
        startMs: 0,
        endMs: Math.min(chunkMs, movieMs - i * chunkMs),
        speed: 1,
        muted: false,
        rotation: 0,
        flipped: false,
      }));
      output = await merge(clips, format);
      temp.push(output.uri);
    }
    if (!Number.isFinite(output.durationMs) || output.durationMs + 0.5 < durationMs)
      throw new Error('The still movie ended before the narration.');
    return await copyIntoSegments(toFileUri(output.uri), draftId, revision);
  } catch (error) {
    deleteQuietly(absolutize(segmentRelPath(draftId, revision)));
    throw error;
  } finally {
    for (const uri of temp) deleteQuietly(toFileUri(uri));
    release();
  }
}
