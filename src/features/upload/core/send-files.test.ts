import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// The send files on a Node file system (expo-fs-node) and the real migrations on node:sqlite, with
// the real caption composition (getDraftCaptions → compose → linesToVtt). Only the cover frame,
// which needs the native decoder, is stubbed.
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);
jest.mock('@/db/client', () => {
  const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join } = jest.requireActual<typeof import('node:path')>('node:path');
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  const dir = join(__dirname, '../../../../drizzle');
  for (const file of readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()) {
    for (const statement of readFileSync(join(dir, file), 'utf8').split(
      '--> statement-breakpoint',
    )) {
      if (statement.trim()) conn.execSync(statement);
    }
  }
  return { expoDb: conn, db: drizzle(conn as never) };
});
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-crypto', () => {
  let n = 0;
  const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    randomUUID: () => `rel-${++n}`,
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    digestStringAsync: async (_algorithm: string, data: string) =>
      createHash('sha256').update(data).digest('hex'),
  };
});
jest.mock('@/utils/video', () => ({
  generateCoverFile: jest.fn(async () => false),
}));

/* eslint-disable import/first -- the mocks above must be registered before these load */
import { readPictureLayout, savePictureLayout } from '@/core/media/voiceover-layout';
import { rememberVoiceoverLayout } from '@/db/voiceovers';
import { captureVoiceoverAnchor } from '@/core/media/voiceover-placement';
import { segmentsForDraft } from '@/db/drafts';
import { getDraftCaptions } from '@/features/transcription/draft-captions';
import { expoDb } from '@/db/client';
import { setCaptionsOff } from '@/db/captions';
import { env } from '@/test-support/expo-fs-node';
import { embeddedJpeg, sampleCard } from '@/test-support/title-card-fixture';
import { generateCoverFile } from '@/utils/video';
import { packSendFile, sendDirRelPath, writeSendFiles } from './send-files';
/* eslint-enable import/first */

const conn = expoDb as unknown as {
  execSync: (sql: string) => void;
  runSync: (sql: string, ...params: unknown[]) => void;
};

const ROOT = mkdtempSync(join(tmpdir(), 'pulse-send-files-'));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
let device = 0;

const docPath = (rel: string) => join(env.docDir, rel);
function writeDoc(rel: string, contents: string) {
  mkdirSync(dirname(docPath(rel)), { recursive: true });
  writeFileSync(docPath(rel), contents);
}

/** An edit as settings: the window `[startMs, endMs)` of the clip, at normal speed. */
const trim = (startMs: number, endMs: number) =>
  JSON.stringify({ v: 1, startMs, endMs, rotation: 0, flipped: false, crop: null, speed: 1 });

/**
 * Draft d1: three 4 s clips, each saying one word ("one", "two", "three") from 1.0 s to 1.5 s into
 * it, captions edited by hand so no model is needed.
 */
function addDraft() {
  conn.runSync('INSERT INTO drafts (id) VALUES (?)', 'd1');
  ['one', 'two', 'three'].forEach((word, i) => {
    const file = `drafts/d1/segments/s${i + 1}.mp4`;
    conn.runSync(
      `INSERT INTO segments (id, draft_id, sort_order, original_filename, duration_ms, caption_edit,
         thumbnail)
       VALUES (?, 'd1', ?, ?, 4000, ?, ?)`,
      `s${i + 1}`,
      i,
      file,
      JSON.stringify({ file, words: [{ text: word, t0: 100, t1: 150 }] }),
      i === 0 ? 'drafts/d1/segments/s1.thumb.jpg' : null,
    );
  });
  writeDoc('drafts/d1/export.mp4', 'v'.repeat(1234));
}

/** The cues of a WebVTT document: `[start, text]`. */

/** Cue text without its markup (`<v Name>`, `<c>`): drops every character from `<` to `>`. */
function stripTags(acc: { inTag: boolean; out: string }, ch: string) {
  if (ch === '<') return { inTag: true, out: acc.out };
  if (ch === '>') return { inTag: false, out: acc.out };
  return acc.inTag ? acc : { inTag: false, out: acc.out + ch };
}
function cues(vtt: string): [string, string][] {
  const blocks = vtt.split('\n\n').filter((b) => b.includes('-->'));
  return blocks.map((b) => {
    const [timing, ...text] = b.split('\n');
    return [
      timing.split(' --> ')[0],
      text.join(' ').split('').reduce(stripTags, { inTag: false, out: '' }).out.trim(),
    ];
  });
}

const vttOf = () => readFileSync(docPath(`${sendDirRelPath('d1')}/captions.vtt`), 'utf8');

beforeEach(() => {
  const base = join(ROOT, `device-${++device}`);
  env.docDir = join(base, 'Documents');
  env.cacheDir = join(base, 'Caches');
  env.dbDir = join(base, 'Documents', 'SQLite');
  mkdirSync(env.docDir, { recursive: true });
  conn.execSync('DELETE FROM drafts');
  jest.mocked(generateCoverFile).mockReset();
  jest.mocked(generateCoverFile).mockResolvedValue(false);
});

describe('writeSendFiles', () => {
  it('writes the captions, beat manifest and cover into send/, then lists the video last', async () => {
    addDraft();
    jest.mocked(generateCoverFile).mockImplementation(async (_video, out) => {
      writeFileSync(out.replace(/^file:\/\//, ''), 'jpeg!');
      return true;
    });
    const { parts, bytesTotal } = await writeSendFiles('d1', 12_000);
    expect(parts.map((p) => [p.role, p.file, p.artifactId])).toEqual([
      ['captions', 'drafts/d1/send/captions.vtt', 'rel-1'],
      ['manifest', 'drafts/d1/send/beats.pulse', 'rel-2'],
      ['thumbnail', 'drafts/d1/send/thumbnail.jpg', 'rel-3'],
      ['video', 'drafts/d1/export.mp4', null],
    ]);
    expect(bytesTotal).toBe(1234);
    expect(parts.at(-1)?.publication).toEqual({ mode: 'pending' });
    const snapshot = JSON.parse(readFileSync(docPath('drafts/d1/send/publication.json'), 'utf8'));
    expect(snapshot.metadata.beats).toHaveLength(3);
    expect(snapshot.captions.lines.map((line: { text: string }) => line.text)).toEqual([
      'one',
      'two',
      'three',
    ]);
    expect(JSON.stringify(snapshot)).not.toMatch(/originalFilename|captionEdit|clipId|segments\//);
    expect(parts.every((p) => p.tusUrl === null && !p.done)).toBe(true);
    for (const p of parts) {
      expect(existsSync(docPath(p.file))).toBe(true);
      expect(p.bytes).toBe(readFileSync(docPath(p.file)).length);
    }
    const manifest = JSON.parse(readFileSync(docPath('drafts/d1/send/beats.pulse'), 'utf8'));
    expect(manifest).toMatchObject({ type: 'beat-manifest', durationMs: 12_000 });
    expect(manifest.beats.map((b: { segmentId: string }) => b.segmentId)).toEqual([
      's1',
      's2',
      's3',
    ]);
    expect(cues(vttOf())).toEqual([
      ['00:00:01.000', 'one'],
      ['00:00:05.000', 'two'],
      ['00:00:09.000', 'three'],
    ]);
  });

  it('freezes the same selected JPEG for legacy and single-file uploads across a restart', async () => {
    addDraft();
    const render = readFileSync(
      join(__dirname, '../../../../pages/examples/pulse-beats/example.mp4'),
    );
    writeFileSync(docPath('drafts/d1/export.mp4'), render);
    const card = JSON.stringify({ kind: 'image', jpegBase64: sampleCard.toString('base64') });
    conn.runSync('UPDATE drafts SET title_card=? WHERE id=?', card, 'd1');
    const { parts } = await writeSendFiles('d1', 36000);
    const thumbnail = parts.find((p) => p.role === 'thumbnail')!;
    expect(readFileSync(docPath(thumbnail.file))).toEqual(sampleCard);
    expect(generateCoverFile).not.toHaveBeenCalled();
    conn.runSync('UPDATE drafts SET title_card=NULL WHERE id=?', 'd1');
    const video = parts.at(-1)!;
    const packed = await packSendFile('d1', video, new AbortController().signal);
    expect(embeddedJpeg(readFileSync(docPath(packed.file)))).toEqual(sampleCard);
    expect(packed.bytes).toBe(readFileSync(docPath(packed.file)).length);
    const legacy = await packSendFile('d1', video, new AbortController().signal, 'cover');
    expect(legacy.file).not.toBe(packed.file);
    const bytes = readFileSync(docPath(legacy.file));
    expect(embeddedJpeg(bytes)).toEqual(sampleCard);
    expect(bytes.includes(Buffer.from('wvtt'))).toBe(false);
    expect(legacy.bytes).toBe(bytes.length);
    expect(readFileSync(docPath(video.file)).equals(render)).toBe(true);
  });

  it('freezes the actual rendered file if the merge returned a cache path', async () => {
    addDraft();
    mkdirSync(env.cacheDir, { recursive: true });
    const rendered = join(env.cacheDir, 'rendered.mp4');
    writeFileSync(rendered, 'current cut');
    const { parts, bytesTotal } = await writeSendFiles('d1', 12000, rendered);
    const video = parts.find((p) => p.role === 'video')!;
    expect(bytesTotal).toBe(11);
    expect(video.file).toBe('drafts/d1/send/video.mp4');
    expect(readFileSync(docPath(video.file), 'utf8')).toBe('current cut');
    expect(readFileSync(docPath('drafts/d1/export.mp4'), 'utf8')).toHaveLength(1234);
  });

  it('packages the frozen Send and reuses a completed publication after restart', async () => {
    addDraft();
    conn.runSync("UPDATE drafts SET name='Approved title' WHERE id='d1'");
    const render = readFileSync(
      join(__dirname, '../../../../pages/examples/pulse-beats/example.mp4'),
    );
    writeFileSync(docPath('drafts/d1/export.mp4'), render);
    const { parts } = await writeSendFiles('d1', 36_000);
    const video = parts.at(-1)!;
    conn.runSync("UPDATE drafts SET name='Later rename' WHERE id='d1'");
    const send = sendDirRelPath('d1');
    const orphan = `${send}/packing-interrupted.tmp`;
    writeDoc(orphan, 'incomplete');
    writeDoc(`${send}/published-previous.mp4`, 'previous publication');
    writeDoc(`${send}/another.tmp`, 'unrelated');
    const packed = await packSendFile('d1', video, new AbortController().signal);
    expect(existsSync(docPath(orphan))).toBe(false);
    expect(readFileSync(docPath(`${send}/published-previous.mp4`), 'utf8')).toBe(
      'previous publication',
    );
    expect(readFileSync(docPath(`${send}/another.tmp`), 'utf8')).toBe('unrelated');
    const bytes = readFileSync(docPath(packed.file));
    expect(packed.bytes).toBe(bytes.length);
    expect(bytes.includes(Buffer.from('Approved title'))).toBe(true);
    expect(bytes.includes(Buffer.from('Later rename'))).toBe(false);
    expect(bytes.includes(Buffer.from('Pulse Demo Studio'))).toBe(false);
    expect(readFileSync(docPath(video.file)).equals(render)).toBe(true);
    writeDoc(orphan, 'left by a second interrupted attempt');
    expect(await packSendFile('d1', video, new AbortController().signal)).toEqual(packed);
    expect(existsSync(docPath(orphan))).toBe(false);
    expect(readFileSync(docPath(packed.file)).equals(bytes)).toBe(true);
  });

  it('protects an active writer when another pack starts for the same frozen Send', async () => {
    addDraft();
    writeFileSync(
      docPath('drafts/d1/export.mp4'),
      readFileSync(join(__dirname, '../../../../pages/examples/pulse-beats/example.mp4')),
    );
    const { parts } = await writeSendFiles('d1', 36_000);
    const video = parts.at(-1)!;
    const dir = docPath(sendDirRelPath('d1'));
    const packingFiles = () => readdirSync(dir).filter((name) => name.startsWith('packing-'));
    const signal = new AbortController().signal;
    const first = packSendFile('d1', video, signal);
    const live = packingFiles();
    expect(live).toHaveLength(1);
    const second = packSendFile('d1', video, signal);
    expect(packingFiles()).toEqual(expect.arrayContaining(live));
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(packingFiles()).toEqual([]);
    expect(readFileSync(docPath(a.file))).toHaveLength(a.bytes);
  });

  it('reclaims every orphan before a failed retry creates another publication', async () => {
    addDraft(); // Its placeholder video cannot be packed.
    const { parts } = await writeSendFiles('d1', 12_000);
    const send = sendDirRelPath('d1');
    for (const attempt of ['a', 'b']) writeDoc(`${send}/packing-${attempt}.tmp`, 'partial');
    await expect(packSendFile('d1', parts.at(-1)!, new AbortController().signal)).rejects.toThrow();
    expect(
      readdirSync(docPath(send)).filter((name) => /^(packing-|published-)/.test(name)),
    ).toEqual([]);
    expect(existsSync(docPath(`${send}/publication.json`))).toBe(true);
  });

  it('sends fitted narration at the same times as the caption preview, respects both mutes, and retains words in gaps', async () => {
    addDraft();
    const file = 'drafts/d1/voiceovers/v1.caf';
    // A 5 s narration window trimmed to [1,6) and fitted to 4 s, placement 0.2 s.
    // The two edited words fall at 1 s and 2 s, with the first covering the clip's "one".
    conn.runSync(
      `INSERT INTO voiceover_takes (id, draft_id, filename, start_ms, duration_ms,
        trim_start_ms, trim_end_ms, sequence, playback_rate, caption_edit)
       VALUES ('v1','d1', ?, 200, 6000, 1000, 6000, 1, 1.25, ?)`,
      file,
      JSON.stringify({
        file,
        words: [
          { text: 'ignored', t0: 10, t1: 20 },
          { text: 'Narration', t0: 200, t1: 265, start: true },
          { text: 'here', t0: 325, t1: 385, start: true },
        ],
      }),
    );
    await writeSendFiles('d1', 12000);
    expect(cues(vttOf())).toEqual([
      ['00:00:01.000', 'Narration'],
      ['00:00:02.000', 'here'],
      ['00:00:05.000', 'two'],
      ['00:00:09.000', 'three'],
    ]);
    conn.execSync('UPDATE drafts SET source_audio_muted=1');
    await writeSendFiles('d1', 12000);
    expect(cues(vttOf())).toEqual([
      ['00:00:01.000', 'Narration'],
      ['00:00:02.000', 'here'],
    ]);
    conn.execSync('UPDATE drafts SET source_audio_muted=0, voiceover_muted=1');
    await writeSendFiles('d1', 12000);
    expect(cues(vttOf()).map(([, text]) => text)).toEqual(['one', 'two', 'three']);
  });

  it('keeps source word identities on both sides of simultaneous narration and restores the prior cue on removal', async () => {
    addDraft();
    const file = 'drafts/d1/segments/s1.mp4';
    const words = ['before', 'during', 'after'].map((text, i) => ({
      text,
      t0: i * 100,
      t1: i * 100 + 40,
    }));
    conn.runSync(
      'UPDATE segments SET caption_edit=? WHERE id=?',
      JSON.stringify({ file, words }),
      's1',
    );
    for (const [id, sequence] of [
      ['old', 1],
      ['new', 2],
    ] as const) {
      const source = 'drafts/d1/voiceovers/' + id + '.caf';
      conn.runSync(
        `INSERT INTO voiceover_takes (id,draft_id,filename,start_ms,duration_ms,trim_start_ms,trim_end_ms,sequence,caption_edit)
        VALUES (?,'d1',?,1000,500,0,500,?,?)`,
        id,
        source,
        sequence,
        JSON.stringify({ file: source, words: [{ text: id, t0: 0, t1: 40 }] }),
      );
    }
    const firstThree = async () =>
      (await getDraftCaptions('d1')).lines.slice(0, 3).map((l) => [l.clipId, l.text, l.from, l.to]);
    expect(await firstThree()).toEqual([
      ['s1', 'before', 0, 1],
      ['new', 'new', 0, 1],
      ['s1', 'after', 2, 3],
    ]);
    conn.execSync("DELETE FROM voiceover_takes WHERE id='new'");
    expect(await firstThree()).toEqual([
      ['s1', 'before', 0, 1],
      ['old', 'old', 0, 1],
      ['s1', 'after', 2, 3],
    ]);
    conn.execSync("UPDATE voiceover_takes SET trim_end_ms=trim_start_ms WHERE id='old'");
    expect((await getDraftCaptions('d1')).lines[0].text).toBe('before during after');
  });

  it('exports only the surviving words of one fitted take after a partial-beat cut', async () => {
    addDraft();
    const clips = await segmentsForDraft('d1');
    const anchor = captureVoiceoverAnchor(
      { startMs: 3000, recordStartMs: 3000, trimStartMs: 0, durationMs: 5000 },
      clips,
    );
    const file = 'drafts/d1/voiceovers/narration.caf';
    const words = [
      { text: 'before', t0: 50, t1: 60 },
      { text: 'cut', t0: 150, t1: 160 },
      { text: 'after', t0: 300, t1: 320 },
    ];
    conn.runSync("UPDATE drafts SET source_audio_muted=1 WHERE id='d1'");
    conn.runSync(
      "INSERT INTO voiceover_takes (id,draft_id,filename,start_ms,duration_ms,trim_start_ms,trim_end_ms,sequence,caption_edit,playback_rate,picture_anchor) VALUES ('take','d1',?,3000,5000,0,5000,1,?,1.25,?)",
      file,
      JSON.stringify({ file, words }),
      anchor,
    );
    conn.runSync(
      "UPDATE segments SET edit_state=?,edited_duration_ms=3000 WHERE id='s2'",
      trim(1000, 4000),
    );
    const { lines } = await getDraftCaptions('d1');
    expect(lines.map((l) => [l.text, l.from, l.to, l.t0])).toEqual([
      ['before', 0, 1, 340],
      ['after', 2, 3, 440],
    ]);
    await writeSendFiles('d1', 11000);
    expect(cues(vttOf())).toEqual([
      ['00:00:03.400', 'before'],
      ['00:00:04.400', 'after'],
    ]);
  });

  it('sends narration on the measured frame clock after a new trim and discards that measurement after another edit', async () => {
    addDraft();
    const segments = await segmentsForDraft('d1');
    const file = 'drafts/d1/voiceovers/pickup.caf';
    const anchor = captureVoiceoverAnchor(
      { startMs: 5000, recordStartMs: 5000, trimStartMs: 0, durationMs: 1000 },
      segments,
    );
    conn.runSync(
      "INSERT INTO voiceover_takes (id,draft_id,filename,start_ms,duration_ms,trim_start_ms,trim_end_ms,sequence,caption_edit,picture_anchor) VALUES ('pickup','d1',?,5000,1000,0,1000,1,?,?)",
      file,
      JSON.stringify({ file, words: [{ text: 'pickup', t0: 0, t1: 50 }] }),
      anchor,
    );
    conn.runSync("UPDATE drafts SET source_audio_muted=1 WHERE id='d1'");
    conn.runSync(
      "UPDATE segments SET edit_state=?,edited_duration_ms=3000 WHERE id='s1'",
      trim(1000, 4000),
    );
    const trimmed = await segmentsForDraft('d1');
    const measured = savePictureLayout(trimmed, { starts: [0, 2970, 6970], totalMs: 10970 });
    rememberVoiceoverLayout('d1', measured);
    expect(readPictureLayout(segments, measured)).toBeUndefined();
    expect(readPictureLayout(trimmed, '{')).toBeUndefined();
    await writeSendFiles('d1', 10970);
    expect(cues(vttOf())).toEqual([['00:00:03.970', 'pickup']]);
    conn.runSync("UPDATE segments SET edit_state=NULL,edited_duration_ms=NULL WHERE id='s1'");
    await writeSendFiles('d1', 12000);
    expect(cues(vttOf())).toEqual([['00:00:05.000', 'pickup']]);
  });

  it('restores video and earlier narration words in a gap exposed by a newer take', async () => {
    addDraft();
    const file = 'drafts/d1/segments/s1.mp4';
    const videoWords = [
      { text: 'hidden', t0: 30, t1: 40 },
      { text: 'video', t0: 60, t1: 70 },
    ];
    conn.runSync(
      "UPDATE segments SET caption_edit=? WHERE id='s1'",
      JSON.stringify({ file, words: videoWords }),
    );
    const addTake = (id: string, sequence: number, words: typeof videoWords) => {
      const filename = `drafts/d1/voiceovers/${id}.caf`;
      conn.runSync(
        `INSERT INTO voiceover_takes (id,draft_id,filename,start_ms,duration_ms,trim_start_ms,trim_end_ms,sequence,caption_edit)
         VALUES (?,'d1',?,0,1200,0,1200,?,?)`,
        id,
        filename,
        sequence,
        JSON.stringify({ file: filename, words }),
      );
    };
    addTake('first', 1, [{ text: 'aside', t0: 80, t1: 90 }]);
    addTake('second', 2, [
      { text: 'old', t0: 20, t1: 40 },
      { text: 'ending', t0: 100, t1: 120 },
    ]);
    addTake('last', 3, [{ text: 'new', t0: 20, t1: 50 }]);

    const { lines } = await getDraftCaptions('d1');
    expect(lines.slice(0, 4).map(({ clipId, text, from, to }) => [clipId, text, from, to])).toEqual(
      [
        ['last', 'new', 0, 1],
        ['s1', 'video', 1, 2],
        ['first', 'aside', 0, 1],
        ['second', 'ending', 1, 2],
      ],
    );
    await writeSendFiles('d1', 12000);
    expect(cues(vttOf()).slice(0, 4)).toEqual([
      ['00:00:00.200', 'new'],
      ['00:00:00.600', 'video'],
      ['00:00:00.800', 'aside'],
      ['00:00:01.000', 'ending'],
    ]);
  });

  it.each([
    { early: 1, late: 2 },
    { early: 2, late: 1 },
  ])(
    'keeps the source word in the gap when the early take is recorded at sequence $early',
    async ({ early, late }) => {
      addDraft();
      const file = 'drafts/d1/segments/s1.mp4';
      conn.runSync(
        "UPDATE segments SET caption_edit=? WHERE id='s1'",
        JSON.stringify({ file, words: [{ text: 'source', t0: 0, t1: 100 }] }),
      );
      for (const [id, startMs, durationMs, sequence] of [
        ['early', 200, 200, early],
        ['late', 600, 100, late],
      ] as const) {
        const filename = `drafts/d1/voiceovers/${id}.caf`;
        conn.runSync(
          `INSERT INTO voiceover_takes (id,draft_id,filename,start_ms,duration_ms,trim_start_ms,trim_end_ms,sequence,caption_edit)
         VALUES (?,'d1',?,?,?,0,?,?,?)`,
          id,
          filename,
          startMs,
          durationMs,
          durationMs,
          sequence,
          JSON.stringify({ file: filename, words: [{ text: id, t0: 0, t1: durationMs / 10 }] }),
        );
      }
      const { lines } = await getDraftCaptions('d1');
      expect(lines.filter((line) => line.clipId === 's1')).toEqual([
        {
          clipId: 's1',
          text: 'source',
          from: 0,
          to: 1,
          t0: 40,
          t1: 60,
          words: [{ text: 'source', t0: 40, t1: 60 }],
        },
      ]);
      await writeSendFiles('d1', 12000);
      expect(cues(vttOf()).slice(0, 3)).toEqual([
        ['00:00:00.200', 'early'],
        ['00:00:00.400', 'source'],
        ['00:00:00.600', 'late'],
      ]);
    },
  );

  it('captions follow the merged timeline: clip 2 trimmed by 1.5 s moves every later cue 1.5 s', async () => {
    addDraft();
    await writeSendFiles('d1', 12_000);
    const before = cues(vttOf());
    conn.runSync(
      `UPDATE segments SET edit_state = ?, edited_duration_ms = 2500 WHERE id = 's2'`,
      trim(0, 2500),
    );
    await writeSendFiles('d1', 10_500);
    const after = cues(vttOf());
    expect(after[0]).toEqual(before[0]);
    expect(after[1]).toEqual(before[1]);
    expect(after[2]).toEqual(['00:00:07.500', 'three']);
  });

  it('captions follow a reorder, and a trim at a clip’s start', async () => {
    addDraft();
    // Order: three, one, two; "one" trimmed 0.5 s at its start (its word 0.5 s earlier).
    conn.execSync(`UPDATE segments SET sort_order = sort_order + 10`);
    conn.execSync(`UPDATE segments SET sort_order = 0 WHERE id = 's3'`);
    conn.execSync(`UPDATE segments SET sort_order = 1 WHERE id = 's1'`);
    conn.execSync(`UPDATE segments SET sort_order = 2 WHERE id = 's2'`);
    conn.runSync(
      `UPDATE segments SET edit_state = ?, edited_duration_ms = 3500 WHERE id = 's1'`,
      trim(500, 4000),
    );
    await writeSendFiles('d1', 11_500);
    expect(cues(vttOf())).toEqual([
      ['00:00:01.000', 'three'],
      ['00:00:04.500', 'one'],
      ['00:00:08.500', 'two'],
    ]);
  });

  it('keeps the source thumbnail private and sends no captions part without captions', async () => {
    addDraft();
    await writeSendFiles('d1', 12_000);
    writeDoc('drafts/d1/segments/s1.thumb.jpg', 'small');
    conn.execSync(`UPDATE segments SET caption_edit = NULL`);
    const { parts } = await writeSendFiles('d1', 12_000);
    expect(parts.map((p) => p.role)).toEqual(['manifest', 'video']);
    expect(existsSync(docPath('drafts/d1/send/thumbnail.jpg'))).toBe(false);
    // The earlier Send's captions are gone with it.
    expect(existsSync(docPath('drafts/d1/send/captions.vtt'))).toBe(false);
  });

  it('sends no captions part when the person turned the video’s captions off', async () => {
    addDraft();
    await setCaptionsOff('d1', true);
    try {
      const { parts } = await writeSendFiles('d1', 12_000);
      expect(parts.map((p) => p.role)).toEqual(['manifest', 'video']);
    } finally {
      await setCaptionsOff('d1', false);
    }
    const { parts } = await writeSendFiles('d1', 12_000);
    expect(parts.map((p) => p.role)).toEqual(['captions', 'manifest', 'video']);
  });

  it('sends no cover when there is none, and refuses without the export', async () => {
    addDraft();
    const { parts } = await writeSendFiles('d1', 12_000);
    expect(parts.map((p) => p.role)).toEqual(['captions', 'manifest', 'video']);
    rmSync(docPath('drafts/d1/export.mp4'));
    await expect(writeSendFiles('d1', 12_000)).rejects.toThrow('no export');
  });
});
