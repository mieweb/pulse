import { Buffer } from 'buffer';
import { fetch } from 'expo/fetch';

import { extent } from '@/features/export/mp4/boxes';
import { movieHeader } from '@/features/export/mp4/media';
import type { ExampleBeat } from './example-beats';

const PREFIX_BYTES = 1024 * 1024;
const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac';
const CHAPTERS =
  '<xmpDM:trackName>Beats</xmpDM:trackName><xmpDM:trackType>Chapter</xmpDM:trackType>' +
  '<xmpDM:frameRate>f1000</xmpDM:frameRate><xmpDM:markers><rdf:Seq>';

// Read only the marker fields serialized by publishedXmp. No XML entity or resource resolution.
function parseMarkers(xml: string, durationMs: number): ExampleBeat[] {
  const start = xml.indexOf(CHAPTERS);
  if (start < 0 || xml.includes('<!')) return [];
  const marker =
    /<rdf:li rdf:parseType="Resource"><xmpDM:name>([^<]+)<\/xmpDM:name><xmpDM:startTime>(\d+)<\/xmpDM:startTime><xmpDM:duration>(\d+)<\/xmpDM:duration><pulse:beatID>urn:uuid:[^<]+<\/pulse:beatID><\/rdf:li>/y;
  marker.lastIndex = start + CHAPTERS.length;
  const beats: ExampleBeat[] = [];
  let endMs = 0;
  while (!xml.startsWith('</rdf:Seq></xmpDM:markers>', marker.lastIndex)) {
    const match = marker.exec(xml);
    if (!match) return [];
    const startMs = Number(match[2]);
    const duration = Number(match[3]);
    if (startMs !== endMs || !Number.isSafeInteger(duration) || duration <= 0) return [];
    endMs += duration;
    if (endMs > durationMs) return [];
    const title = match[1].replace(/&lt;|&gt;|&amp;/g, (entity) =>
      entity === '&lt;' ? '<' : entity === '&gt;' ? '>' : '&',
    );
    beats.push({ title, startMs });
  }
  return endMs === durationMs ? beats : [];
}

/** undefined means the prefix is still incomplete. An empty list ends the optional lookup. */
function beatsInPrefix(prefix: Buffer): ExampleBeat[] | undefined {
  let offset = 0;
  let movie: Buffer | undefined;
  for (const type of ['ftyp', 'moov', 'uuid']) {
    if (prefix.length - offset < 8) return undefined;
    const header = prefix.slice(offset, offset + 16);
    if (header.toString('ascii', 4, 8) !== type || header.readUInt32BE(0) === 0) return [];
    if (header.readUInt32BE(0) === 1 && header.length < 16) return undefined;
    const { start, end } = extent(header, offset, PREFIX_BYTES);
    if (end > prefix.length) return undefined;
    if (type === 'moov') movie = prefix.slice(start, end);
    if (type === 'uuid' && movie) {
      if (end - start < 16 || prefix.toString('hex', start, start + 16) !== XMP_UUID) return [];
      // The publisher places mvhd first. Match the complete beat timeline to its actual duration.
      const mvhd = extent(movie, 0, movie.length);
      if (mvhd.type !== 'mvhd' || movie[mvhd.start] > 1) return [];
      const { durationMs } = movieHeader([
        { type: 'mvhd', data: movie.slice(mvhd.start, mvhd.end) },
      ]);
      return parseMarkers(prefix.toString('utf8', start + 16, end), durationMs);
    }
    offset = end;
  }
  return [];
}

/** Read the published MP4's fast-start metadata independently of streaming the video. */
export async function publishedBeats(uri: string, signal: AbortSignal): Promise<ExampleBeat[]> {
  const transfer = new AbortController();
  const requestSignal = AbortSignal.any([signal, transfer.signal, AbortSignal.timeout(10000)]);
  try {
    if (requestSignal.aborted) return [];
    const response = await fetch(uri, {
      headers: { Range: `bytes=0-${PREFIX_BYTES - 1}` },
      credentials: 'omit',
      redirect: 'manual',
      signal: requestSignal,
    });
    if (response.status !== 200 && response.status !== 206) return [];
    if (
      response.status === 206 &&
      !/^bytes 0-\d+\/(?:\d+|\*)$/i.test(response.headers.get('content-range') ?? '')
    )
      return [];
    const reader = response.body?.getReader();
    if (!reader) return [];
    try {
      const prefix = Buffer.alloc(PREFIX_BYTES);
      let used = 0;
      while (used < prefix.length && !requestSignal.aborted) {
        const { value, done } = await reader.read();
        if (done || requestSignal.aborted) return [];
        // Expo on Android can flush an empty buffer before the first media bytes.
        if (!value.length) continue;
        const chunk = value.subarray(0, prefix.length - used);
        prefix.set(chunk, used);
        used += chunk.length;
        const beats = beatsInPrefix(prefix.slice(0, used));
        if (beats !== undefined) return beats;
      }
      return [];
    } finally {
      // A Vault may ignore Range and return the entire movie. Stop as soon as we know the result.
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } catch {
    return [];
  } finally {
    transfer.abort();
  }
}
