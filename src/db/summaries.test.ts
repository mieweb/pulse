import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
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

// Summary selection and atomic collection on the real migrations and real temp-folder files.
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
  conn.execSync('PRAGMA foreign_keys = ON');
  const dir = join(__dirname, '../../drizzle');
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
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/utils/video', () => ({ generateThumbnailFile: async () => false }));
jest.mock('./secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `id${++n}` };
});

/* eslint-disable import/first -- the mocks above must be registered before these load */
import { placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import { evaluateCut } from '@/core/tutor';
import { env, File } from '@/test-support/expo-fs-node';
import { bakedAudioEdit, clipRender, renderKey, segmentDefaults } from '@/utils/segment-window';
import { expoDb, db } from './client';
import {
  addSegment,
  createDraft,
  duplicateDraft,
  promoteHook,
  renameDraft,
  segmentsForDraft,
  splitSegment,
} from './drafts';
import { voiceoverTakes } from './schema';
import { getVoiceover } from './voiceovers';
import { buildProject, commitCopy, planCopy } from './project';
import {
  createSummary,
  latestSummaryQuery,
  latestStandUpQuery,
  standUpHooks,
  selectSummaryBeats,
  summaryBeatsQuery,
  type SummaryBeat,
} from './summaries';
/* eslint-enable import/first */

const conn = expoDb as unknown as {
  getAllSync: <T>(sql: string, ...params: unknown[]) => T[];
  runSync: (sql: string, ...params: unknown[]) => unknown;
};
const ROOT = mkdtempSync(join(tmpdir(), 'pulse-summaries-'));
let runs = 0;
let clock = 10_000;
beforeEach(() => {
  conn.runSync('DELETE FROM drafts');
  clock = 10_000;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  env.docDir = join(ROOT, `run-${++runs}`);
  env.cacheDir = join(env.docDir, 'Caches');
  mkdirSync(env.docDir, { recursive: true });
});
afterEach(() => {
  jest.restoreAllMocks();
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const put = (rel: string) => {
  const path = join(env.docDir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rel);
};
const projectFolders = () => readdirSync(join(env.docDir, 'drafts')).sort();
async function addBeat(draftId: string, addedAt: number) {
  const id = `${draftId}-${addedAt}`;
  const file = `drafts/${draftId}/segments/${id}.mp4`;
  clock = addedAt;
  put(file);
  await addSegment(draftId, { id, originalFilename: file, durationMs: 2000 });
  return id;
}
async function project(name: string, dates = [1000]) {
  const id = await createDraft({ name });
  for (const date of dates) await addBeat(id, date);
  return id;
}
const at = (time: number) => {
  clock = time;
};
const summaries = () =>
  conn.getAllSync<{ id: string; is_summary: number; summary_cutoff_at: number }>(
    'SELECT id, is_summary, summary_cutoff_at FROM drafts WHERE is_summary = 1',
  );

describe('selectSummaryBeats', () => {
  const beat = (segmentId: string, projectId: string, addedAt: number): SummaryBeat => ({
    segmentId,
    projectId,
    addedAt,
    projectName: projectId,
    contextServer: null,
    contextRef: null,
    order: 0,
    durationMs: 1000,
  });
  const beats = [
    beat('old', 'a', 50),
    beat('boundary', 'a', 100),
    beat('next', 'b', 150),
    beat('later', 'b', 200),
  ];
  const window = { cutoffAt: 200, lastSummaryCutoffAt: 100 };
  it('collects across projects with half-open boundaries, retaining same-ms arrivals for next time', () => {
    expect(
      selectSummaryBeats(beats, { mode: 'since-last' }, window).map((b) => b.segmentId),
    ).toEqual(['boundary', 'next']);
    expect(
      selectSummaryBeats(
        beats,
        { mode: 'since-last' },
        { cutoffAt: 201, lastSummaryCutoffAt: 200 },
      ).map((b) => b.segmentId),
    ).toEqual(['later']);
  });
  it('uses beat dates and selected projects, preserving project/timeline order', () => {
    expect(
      selectSummaryBeats(beats, { mode: 'range', startAt: 100, endAt: 150 }, window).map(
        (b) => b.segmentId,
      ),
    ).toEqual(['boundary']);
    expect(
      selectSummaryBeats(beats, { mode: 'projects', projectIds: ['b', 'b'] }, window).map(
        (b) => b.segmentId,
      ),
    ).toEqual(['next']);
  });
  it('rejects missing checkpoints and invalid ranges', () => {
    expect(
      selectSummaryBeats(beats, { mode: 'since-last' }, { ...window, lastSummaryCutoffAt: null }),
    ).toEqual([]);
    expect(selectSummaryBeats(beats, { mode: 'range', startAt: 150, endAt: 100 }, window)).toEqual(
      [],
    );
    expect(selectSummaryBeats(beats, { mode: 'range', startAt: NaN, endAt: 100 }, window)).toEqual(
      [],
    );
  });
});

describe('createSummary', () => {
  it('copies multiple projects as one editable project, preserving edits, captions and transcripts', async () => {
    const a = await project('First PR', [1000, 1500]);
    const b = await project('Second PR', [2000]);
    const editedId = `${a}-1500`;
    const file = `drafts/${a}/segments/${editedId}.mp4`;
    const edit = JSON.stringify({
      startMs: 200,
      endMs: 1800,
      speed: 2,
      rotation: 1,
      flipped: true,
      crop: null,
      muted: false,
    });
    conn.runSync(
      'UPDATE segments SET title = ?, edit_state = ?, edited_duration_ms = 800, caption_edit = ? WHERE id = ?',
      'Review changes',
      edit,
      JSON.stringify({ file, words: [{ text: 'done', t0: 30, t1: 60 }] }),
      editedId,
    );
    conn.runSync(
      "INSERT INTO clip_transcripts (segment_id, model, file, status, words) VALUES (?, 'base', ?, 'done', '[]')",
      editedId,
      file,
    );
    const originals = await summaryBeatsQuery;
    at(3000);
    const result = await createSummary({
      name: 'Daily update',
      selection: { mode: 'projects', projectIds: [a, b] },
    });
    expect(result.beatCount).toBe(3);
    const copies = await segmentsForDraft(result.draftId);
    expect(copies.map((s) => s.label)).toEqual(['1', '2', '3']);
    expect(summaries()).toEqual([{ id: result.draftId, is_summary: 1, summary_cutoff_at: 3000 }]);
    const copy = copies.find((s) => s.editState === edit)!;
    expect(copy.title).toBe('Review changes');
    expect(copy.editedDurationMs).toBe(800);
    expect(copy.captionEdit).toContain('done');
    expect(JSON.parse(copy.captionEdit!).file).toBe(copy.originalFilename);
    expect(
      conn.getAllSync<{ file: string }>(
        'SELECT file FROM clip_transcripts WHERE segment_id = ?',
        copy.id,
      ),
    ).toEqual([{ file: copy.originalFilename }]);
    expect(await summaryBeatsQuery).toEqual(originals);
    for (const clip of copies)
      expect(existsSync(join(env.docDir, clip.originalFilename))).toBe(true);
    expect(readFileSync(join(env.docDir, file), 'utf8')).toBe(file);
    // A source's deletion cannot remove the summary's independent media.
    rmSync(join(env.docDir, 'drafts', a), { recursive: true });
    expect(readFileSync(join(env.docDir, copy.originalFilename), 'utf8')).toBe(file);
  });

  it('gets new beats in old projects since the cutoff, and ignores edits/renames', async () => {
    const a = await project('Old PR');
    at(2000);
    await createSummary({ name: 'One', selection: { mode: 'projects', projectIds: [a] } });
    await renameDraft(a, 'Renamed PR');
    await addBeat(a, 2000); // Same millisecond as the last cutoff: not in the first collection.
    await addBeat(a, 2500);
    at(3000);
    const second = await createSummary({ name: 'Two', selection: { mode: 'since-last' } });
    expect(second.beatCount).toBe(2);
    expect((await latestSummaryQuery)[0]).toMatchObject({
      id: second.draftId,
      summaryCutoffAt: 3000,
    });
    at(4000);
    await expect(
      createSummary({ name: 'No new work', selection: { mode: 'since-last' } }),
    ).rejects.toThrow(/at least one beat/);
    expect(summaries()).toHaveLength(2);
  });

  it('freezes the cutoff before copies so beats added during collection are picked up next time', async () => {
    const a = await project('PR');
    const realCopy = File.prototype.copy;
    let added = false;
    jest.spyOn(File.prototype, 'copy').mockImplementation(async function (this: File, dest: File) {
      await realCopy.call(this, dest);
      if (!added) {
        added = true;
        await addBeat(a, 3000);
      }
    });
    at(2000);
    const first = await createSummary({
      name: 'One',
      selection: { mode: 'projects', projectIds: [a] },
    });
    expect(first.beatCount).toBe(1);
    expect((await latestSummaryQuery)[0].summaryCutoffAt).toBe(2000);
    at(4000);
    const second = await createSummary({ name: 'Two', selection: { mode: 'since-last' } });
    expect(second.beatCount).toBe(1);
  });

  it('excludes summaries and their duplicates without advancing the checkpoint for duplication', async () => {
    const a = await project('PR');
    at(2000);
    const first = await createSummary({
      name: 'Daily',
      selection: { mode: 'projects', projectIds: [a] },
    });
    at(3000);
    const duplicate = await duplicateDraft(first.draftId);
    expect(summaries().find((s) => s.id === duplicate)).toMatchObject({
      is_summary: 1,
      summary_cutoff_at: null,
    });
    expect((await latestSummaryQuery)[0].id).toBe(first.draftId);
    expect((await summaryBeatsQuery).map((s) => s.projectId)).toEqual([a]);
  });

  it('leaves no partial draft or files and no advanced cutoff if any selected video is missing', async () => {
    const a = await project('A');
    const b = await project('B');
    const before = projectFolders();
    rmSync(join(env.docDir, `drafts/${a}/segments/${a}-1000.mp4`));
    at(3000);
    await expect(
      createSummary({ name: 'Broken', selection: { mode: 'projects', projectIds: [a, b] } }),
    ).rejects.toThrow(/missing its video/);
    expect(summaries()).toEqual([]);
    expect(projectFolders()).toEqual(before);
  });

  it('cleans all stages if the disk fills during another project or the final transaction fails', async () => {
    const a = await project('A');
    const b = await project('B');
    const before = projectFolders();
    const realCopy = File.prototype.copy;
    let copied = 0;
    const copy = jest.spyOn(File.prototype, 'copy').mockImplementation(async function (
      this: File,
      dest: File,
    ) {
      if (++copied === 2) {
        writeFileSync(dest.path, 'partial');
        throw new Error('Disk full');
      }
      return realCopy.call(this, dest);
    });
    at(3000);
    await expect(
      createSummary({ name: 'Broken', selection: { mode: 'projects', projectIds: [a, b] } }),
    ).rejects.toThrow(/Disk full/);
    expect(projectFolders()).toEqual(before);
    expect(summaries()).toEqual([]);
    copy.mockRestore();
    jest.spyOn(db, 'transaction').mockImplementation(() => {
      throw new Error('Commit failed');
    });
    await expect(
      createSummary({ name: 'Broken', selection: { mode: 'projects', projectIds: [a, b] } }),
    ).rejects.toThrow(/Commit failed/);
    expect(projectFolders()).toEqual(before);
    expect(summaries()).toEqual([]);
  });

  it('timestamps copied plain-project beats as additions but preserves the date of split halves', async () => {
    const a = await project('A');
    at(2000);
    const copied = await duplicateDraft(a);
    expect((await segmentsForDraft(copied))[0].addedAt).toBe(2000);
    const [original] = await segmentsForDraft(a);
    at(3000);
    await splitSegment(a, {
      before: original.id,
      split: {
        rightId: 'right-half',
        sourceMs: 1000,
        offsetMs: 1000,
        sourceKey: renderKey(original),
      },
    });
    expect((await segmentsForDraft(a)).map((beat) => beat.addedAt)).toEqual([1000, 1000]);
  });

  it('carries summary identity, cutoff and beat dates through project export/import', async () => {
    const a = await project('A');
    at(3000);
    const first = await createSummary({
      name: 'Daily',
      selection: { mode: 'projects', projectIds: [a] },
    });
    const doc = buildProject(expoDb, {
      draftIds: [a, first.draftId],
      now: clock,
      byteLength: () => 10,
    });
    expect(doc.tables.drafts.find((d) => d.id === first.draftId)).toMatchObject({
      isSummary: true,
      summaryCutoffAt: 3000,
    });
    expect(doc.tables.segments.find((s) => s.draftId === a)).toMatchObject({ addedAt: 1000 });
    let ids = 0;
    const plan = planCopy(doc, () => `import${++ids}`);
    commitCopy(expoDb, plan);
    expect(summaries()).toHaveLength(2);
    expect(
      (await summaryBeatsQuery).filter((s) => plan.draftIds.includes(s.projectId)),
    ).toHaveLength(1);
  });
});

describe('stand-up hook collections', () => {
  it('rechecks a designated opening that grows past ten seconds while copying another hook', async () => {
    const a = await project('Intro');
    const b = await project('Demo', [1000, 1500]);
    const hook = `${b}-1000`;
    await promoteHook(b, hook);
    const copy = File.prototype.copy;
    jest.spyOn(File.prototype, 'copy').mockImplementationOnce(async function (
      this: File,
      dest: File,
    ) {
      await copy.call(this, dest);
      conn.runSync('UPDATE segments SET duration_ms = 21000 WHERE id = ?', hook);
    });
    at(2000);
    await expect(
      createSummary({
        name: 'Stand-up',
        selection: { mode: 'projects', projectIds: [a, b] },
        standUpHookIds: [`${a}-1000`, hook],
      }),
    ).rejects.toThrow('A hook changed');
    expect(evaluateCut(await segmentsForDraft(b))).toMatchObject({
      durationMs: 23000,
      needsHook: false,
    });
    expect(await latestStandUpQuery).toEqual([]);
  });

  it('uses exact playback time for single beats and designated hooks at the 10-second limit', async () => {
    const exact = await project('Exactly ten seconds');
    const longer = await project('A third of a millisecond over');
    const marked = await project('Designated but now too long', [1000, 1500]);
    for (const id of [exact, longer, marked]) {
      const [clip] = await segmentsForDraft(id);
      const endMs = id === exact ? 30000 : 30001;
      conn.runSync(
        'UPDATE segments SET duration_ms = ?, edit_state = ?, edited_duration_ms = 10000, is_hook = ? WHERE id = ?',
        endMs,
        JSON.stringify({ ...segmentDefaults(clip), endMs, speed: 3 }),
        id === marked ? 1 : null,
        clip.id,
      );
    }
    const rows = await summaryBeatsQuery;
    expect(rows.filter((row) => row.durationMs === 10000)).toHaveLength(3);
    const hooks = standUpHooks(rows);
    expect(hooks.map((hook) => hook.projectId)).toEqual([exact]);
    at(2000);
    const { draftId } = await createSummary({
      name: 'Stand-up',
      selection: { mode: 'projects', projectIds: [exact, longer, marked] },
      standUpHookIds: hooks.map((hook) => hook.segmentId),
    });
    expect(evaluateCut(await segmentsForDraft(draftId)).durationMs).toBe(10000);
  });

  it('offers only valid openings, including single-beat shorts, before filtering by date', async () => {
    const standalone = await createDraft({ tutorFormat: 'stand-up' });
    await addBeat(standalone, 990);
    const single = await project('A single beat');
    const long = await project('Too long');
    const unmarked = await project('Two beats', [1000, 1500]);
    const marked = await project('Feature', [1100, 1400]);
    const moved = await project('Hook moved back', [1200, 1300]);
    conn.runSync('UPDATE segments SET duration_ms = 10000 WHERE draft_id = ?', single);
    conn.runSync('UPDATE segments SET duration_ms = 10001 WHERE draft_id = ?', long);
    conn.runSync('UPDATE segments SET is_hook = 1 WHERE id = ?', `${moved}-1300`);
    await promoteHook(marked, `${marked}-1400`);
    const candidates = standUpHooks(await summaryBeatsQuery);
    expect(candidates.map((row) => row.segmentId).sort()).toEqual(
      [`${single}-1000`, `${marked}-1400`].sort(),
    );
    at(2000);
    for (const ids of [
      [`${unmarked}-1500`],
      [`${moved}-1300`],
      [`${marked}-1400`, `${marked}-1400`],
      [],
    ]) {
      await expect(
        createSummary({
          name: 'Stale',
          selection: { mode: 'range', startAt: 1250, endAt: 1600 },
          standUpHookIds: ids,
        }),
      ).rejects.toThrow(/hook/);
    }
    expect(await latestStandUpQuery).toEqual([]);
  });

  it('collects 4s, 6s and 5s in the chosen order, appends a 5s blocker and keeps links and independent media', async () => {
    const sources = [];
    for (const [index, name] of [
      'Resumable uploads',
      'Faster search',
      'Offline editing',
    ].entries()) {
      const id = await project(name, [1000, 1500]);
      const hook = `${id}-1000`;
      conn.runSync(
        'UPDATE segments SET duration_ms = ? WHERE id = ?',
        [4000, 6000, 5000][index],
        hook,
      );
      await promoteHook(id, hook);
      sources.push(id);
    }
    at(2000);
    const ordered = [sources[1], sources[0], sources[2]];
    const { draftId } = await createSummary({
      name: 'Stand-up',
      selection: { mode: 'projects', projectIds: sources },
      standUpHookIds: ordered.map((id) => `${id}-1000`),
    });
    const copied = await segmentsForDraft(draftId);
    expect(copied.map((s) => [s.sourceDraftId, s.sourceSegmentId])).toEqual(
      ordered.map((id) => [id, `${id}-1000`]),
    );
    expect(copied.map((s) => s.durationMs)).toEqual([6000, 4000, 5000]);
    for (const row of copied) {
      expect(row.id).not.toEqual(row.sourceSegmentId);
      expect(row.originalFilename).toContain(`drafts/${draftId}/`);
      expect(row.isHook).toBeNull();
    }
    const blocker = await addBeat(draftId, 3000);
    conn.runSync('UPDATE segments SET duration_ms = 5000 WHERE id = ?', blocker);
    expect(evaluateCut(await segmentsForDraft(draftId))).toMatchObject({
      durationMs: 20000,
      needsHook: false,
    });
    expect((await latestStandUpQuery)[0]).toMatchObject({ id: draftId, summaryCutoffAt: 2000 });
    expect(await latestSummaryQuery).toEqual([]);
    conn.runSync('DELETE FROM drafts WHERE id = ?', ordered[0]);
    rmSync(join(env.docDir, 'drafts', ordered[0]), { recursive: true });
    expect(readFileSync(join(env.docDir, copied[0].originalFilename), 'utf8')).toContain(
      ordered[0],
    );
    expect(await segmentsForDraft(draftId)).toHaveLength(4);
  });

  it('keeps ordinary and stand-up windows independent, including equal timestamps', async () => {
    const a = await project('Before');
    at(2000);
    await createSummary({
      name: 'First stand-up',
      selection: { mode: 'range', startAt: 0, endAt: 2000 },
      standUpHookIds: [`${a}-1000`],
    });
    const b = await project('On the boundary', [2000]);
    at(3000);
    const summary = await createSummary({
      name: 'Weekly',
      selection: { mode: 'projects', projectIds: [a, b] },
    });
    at(4000);
    const next = await createSummary({
      name: 'Next stand-up',
      selection: { mode: 'since-last' },
      standUpHookIds: [`${b}-2000`],
    });
    expect((await latestSummaryQuery)[0]).toMatchObject({
      id: summary.draftId,
      summaryCutoffAt: 3000,
    });
    expect((await latestStandUpQuery)[0]).toMatchObject({
      id: next.draftId,
      summaryCutoffAt: 4000,
    });
    const [hook] = await segmentsForDraft(next.draftId);
    expect(hook.sourceDraftId).toBe(b);
    expect((await summaryBeatsQuery).map((beat) => beat.projectId).sort()).toEqual([a, b].sort());
    at(5000);
    await expect(
      createSummary({
        name: 'Stale',
        selection: { mode: 'since-last' },
        standUpHookIds: [`${a}-1000`],
      }),
    ).rejects.toThrow(/hook/);
    expect((await latestStandUpQuery)[0].id).toBe(next.draftId);
  });

  it('keeps each project’s source mute without silencing narration or other hooks', async () => {
    const intro = await project('Audible intro');
    const demo = await project('Narrated demo');
    const legacy = await project('Baked edit');
    conn.runSync('UPDATE drafts SET source_audio_muted = 1 WHERE id IN (?, ?)', demo, legacy);
    const [clip] = await segmentsForDraft(demo);
    const edit = { ...segmentDefaults(clip), startMs: 200, endMs: 1800, speed: 2 };
    conn.runSync(
      'UPDATE segments SET edit_state = ?, edited_duration_ms = 800 WHERE id = ?',
      JSON.stringify(edit),
      clip.id,
    );
    const baked = `drafts/${legacy}/segments/legacy.mp4`;
    put(baked);
    conn.runSync(
      'UPDATE segments SET edited_filename = ?, edited_duration_ms = 1100, edit_state = ? WHERE draft_id = ?',
      baked,
      'prior edit',
      legacy,
    );
    const filename = `drafts/${demo}/voiceovers/narration.caf`;
    put(filename);
    db.insert(voiceoverTakes)
      .values({
        id: 'narration',
        draftId: demo,
        filename,
        sequence: 1,
        startMs: 0,
        durationMs: 800,
        trimStartMs: 0,
        trimEndMs: 800,
      })
      .run();
    at(3000);
    const projectIds = [intro, demo, legacy];
    const { draftId } = await createSummary({
      name: 'Stand-up',
      selection: { mode: 'projects', projectIds },
      standUpHookIds: projectIds.map((id) => `${id}-1000`),
    });
    const picture = await segmentsForDraft(draftId);
    const mix = await getVoiceover(draftId);
    expect(mix.sourceMuted).toBe(false);
    expect(mix.takes).toMatchObject([{ muted: false }]);
    expect(picture.map(clipRender)).toMatchObject([
      { muted: false },
      { muted: true, inMs: 200, outMs: 1800, speed: 2 },
      { muted: true, file: picture[2].editedFilename, outMs: 1100 },
    ]);
    expect(bakedAudioEdit(picture[2], false)).toBe('prior edit');
    expect(placeVoiceoverTakes(mix.takes, picture)[0].parts).toMatchObject([
      { startMs: 2000, trimStartMs: 0, trimEndMs: 800 },
    ]);
  });

  it('keeps only the narration heard during a hook, attached to its new position', async () => {
    const intro = await project('Intro');
    const demo = await project('Narrated demo', [1000, 1600]);
    await promoteHook(demo, `${demo}-1000`);
    const filename = `drafts/${demo}/voiceovers/narration.caf`;
    put(filename);
    db.insert(voiceoverTakes)
      .values({
        id: 'narration',
        draftId: demo,
        filename,
        sequence: 1,
        startMs: 250,
        durationMs: 3000,
        trimStartMs: 0,
        trimEndMs: 3000,
      })
      .run();
    at(3000);
    const options = {
      name: 'Narrated stand-up',
      selection: { mode: 'projects' as const, projectIds: [intro, demo] },
      standUpHookIds: [`${intro}-1000`, `${demo}-1000`],
    };
    const { draftId } = await createSummary(options);
    const { takes } = await getVoiceover(draftId);
    expect(takes).toHaveLength(1);
    expect(takes[0].filename).toContain(`drafts/${draftId}/`);
    expect(readFileSync(join(env.docDir, takes[0].filename), 'utf8')).toEqual(filename);
    const picture = await segmentsForDraft(draftId);
    expect(placeVoiceoverTakes(takes, picture)[0].parts).toEqual([
      { startMs: 2250, trimStartMs: 0, trimEndMs: 1750, playbackRate: 1 },
    ]);
    expect(placeVoiceoverTakes(takes, picture.reverse())[0].parts[0].startMs).toBe(250);
    const before = projectFolders();
    rmSync(join(env.docDir, filename));
    at(4000);
    await expect(createSummary(options)).rejects.toThrow(/narration is missing/);
    expect(projectFolders()).toEqual(before);
    expect((await latestStandUpQuery)[0].summaryCutoffAt).toBe(3000);
  });
});
