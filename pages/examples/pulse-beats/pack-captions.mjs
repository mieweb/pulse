import { readFile, writeFile } from 'node:fs/promises';

import { BufferTarget, Mp4OutputFormat, Output, TextSubtitleSource } from 'mediabunny';

// Write the example's English WebVTT track for MP4Box to add to the finished movie.
const [sourcePath, outputPath] = process.argv.slice(2);
if (!sourcePath || !outputPath) {
  throw new Error('Usage: node pack-captions.mjs captions.vtt caption-track.mp4');
}
const target = new BufferTarget();
const output = new Output({ format: new Mp4OutputFormat(), target });
const captions = new TextSubtitleSource('webvtt');
output.addSubtitleTrack(captions, { languageCode: 'eng', name: 'English captions' });
await output.start();
await captions.add(await readFile(sourcePath, 'utf8'));
await output.finalize();
await writeFile(outputPath, new Uint8Array(target.buffer));
