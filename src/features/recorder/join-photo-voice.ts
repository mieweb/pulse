import { extractAudio } from '@mieweb/pulse-editor';
import { Buffer } from 'buffer';
import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';

import { deleteQuietly } from '@/utils/file-store';
import { cacheDir } from '@/utils/storage-root';

export type PhotoVoiceTake = { uri: string; durationMs: number };

// Match the camera's AAC preset. Both native decoders return little-endian mono Int16.
const SAMPLE_RATE = 44_100;
const BYTES_PER_SAMPLE = 2;
const HEADER_BYTES = 44;
const CHUNK_BYTES = 1024 * 1024;

function wavHeader(dataBytes: number) {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); // PCM format chunk length
  header.writeUInt16LE(1, 20); // linear PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * BYTES_PER_SAMPLE, 28);
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);
  return new Uint8Array(header);
}

/**
 * Keep a single measured take as-is. For several presses, concatenate only their samples
 * into a new cache file. The caller still owns every original for Undo, Redo and Retry.
 */
export async function joinPhotoVoice(thoughts: readonly PhotoVoiceTake[]): Promise<PhotoVoiceTake> {
  if (!thoughts.length) throw new Error('No narration was recorded.');
  if (thoughts.length === 1) return thoughts[0];

  const output = new File(cacheDir(), `photo-voice-${randomUUID()}.wav`);
  output.create();
  try {
    const writer = output.open();
    let dataBytes = 0;
    try {
      writer.writeBytes(new Uint8Array(HEADER_BYTES));
      for (const thought of thoughts) {
        // Decode one thought at a time. Never hold a second copy of the full narration.
        const { data, sampleRate } = await extractAudio(thought.uri, { sampleRate: SAMPLE_RATE });
        if (sampleRate !== SAMPLE_RATE || !data.byteLength || data.byteLength % BYTES_PER_SAMPLE)
          throw new Error('A narration recording could not be decoded.');
        dataBytes += data.byteLength;
        if (dataBytes > 0xffffffff - 36)
          throw new Error('This narration is too long for a WAV file.');
        for (let offset = 0; offset < data.byteLength; offset += CHUNK_BYTES) {
          const length = Math.min(CHUNK_BYTES, data.byteLength - offset);
          writer.writeBytes(new Uint8Array(data, offset, length));
          if (offset + length < data.byteLength)
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      writer.offset = 0;
      writer.writeBytes(wavHeader(dataBytes));
    } finally {
      writer.close();
    }
    if (output.size !== HEADER_BYTES + dataBytes)
      throw new Error('The narration file is incomplete.');
    return { uri: output.uri, durationMs: (dataBytes / BYTES_PER_SAMPLE / SAMPLE_RATE) * 1000 };
  } catch (error) {
    deleteQuietly(output.uri);
    throw error;
  }
}
