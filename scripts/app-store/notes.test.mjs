import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateNotes } from './notes.mjs';

const input = { version: '2.10.3', liveVersion: '2.10.0', build: '84' };

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'pulse-notes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  const prs = {};
  function commit(
    number,
    title,
    branch = 'feat/test',
    subject = `Merge pull request #${number} from mieweb/${branch}`,
  ) {
    git('commit', '-q', '--allow-empty', '-m', subject);
    const oid = git('rev-parse', 'HEAD');
    prs[`pr${number}`] = {
      title,
      headRefName: branch,
      merged: true,
      baseRefName: 'main',
      mergeCommit: { oid },
    };
    return oid;
  }
  const expo = { version: input.version, ios: { bundleIdentifier: 'com.mieweb.pulse' } };
  writeFileSync(join(cwd, 'app.json'), JSON.stringify({ expo }));
  git('add', 'app.json');
  commit(1, 'Already public');
  git('tag', 'app-v2.10.0');
  return { cwd, git, commit, prs };
}

test('notes span the live tag through the exact iOS run, including skipped TestFlight versions', async (t) => {
  const { cwd, git, commit, prs } = fixture(t);
  commit(2, 'feat(editor): reorder clips');
  git('tag', 'app-v2.10.1');
  commit(3, 'Add Android shortcuts');
  commit(4, 'Prepare Pulse for release', 'chore/release');
  commit(5, 'Keep the iOS release job green');
  commit(6, 'Reorder clips');
  commit(7, 'Unexpected PR');
  prs.pr7.mergeCommit.oid = '0'.repeat(40);
  git('tag', 'app-v2.10.3');
  const sha = commit(8, 'Zoom in on a clip', 'feat/zoom', 'Zoom in on a clip (#8)');
  commit(9, 'Later work');
  const api = (path, ...args) => {
    if (path.endsWith('/runs/500/jobs')) return 'success';
    if (path === 'graphql') {
      assert.match(args.at(-1), /pr8:pullRequest/);
      assert.doesNotMatch(args.at(-1), /pr[19]:pullRequest/);
      return JSON.stringify({ data: { repository: prs } });
    }
    assert.match(
      path,
      /build-ios-from-expo\.yml\/runs\?branch=main&event=workflow_dispatch&status=success/,
    );
    return `84\t500\t${sha}`;
  };
  assert.equal(await generateNotes(input, { api, cwd }), '• Zoom in on a clip\n• Reorder clips');
});

test('missing build provenance, version mismatch and empty notes stop automatic generation', async (t) => {
  const { cwd, commit, prs } = fixture(t);
  const sha = commit(2, 'docs: update the README');
  const api = (path) => {
    if (path === 'graphql') return JSON.stringify({ data: { repository: prs } });
    if (path.endsWith('/jobs')) return 'success';
    return `84\t500\t${sha}`;
  };
  await assert.rejects(generateNotes(input, { api: () => '', cwd }), /Cannot verify a main/);
  const archive = (path) => (path.endsWith('/jobs') ? 'skipped' : api(path));
  await assert.rejects(generateNotes(input, { api: archive, cwd }), /Cannot verify a main/);
  await assert.rejects(
    generateNotes({ ...input, version: '2.11.0' }, { api, cwd }),
    /Cannot verify a main/,
  );
  await assert.rejects(
    generateNotes({ ...input, liveVersion: '2.9.1' }, { api, cwd }),
    /Cannot verify history/,
  );
  await assert.rejects(generateNotes(input, { api, cwd }), /No eligible merged PR/);
});

test('prefers the exact live iOS upload over an earlier tag for the same version', async (t) => {
  const { cwd, commit, prs } = fixture(t);
  const setVersion = (version) => {
    writeFileSync(
      join(cwd, 'app.json'),
      JSON.stringify({
        expo: { version, ios: { bundleIdentifier: 'com.mieweb.pulse' } },
      }),
    );
    execFileSync('git', ['add', 'app.json'], { cwd });
  };
  setVersion('2.10.0');
  const base = commit(2, 'Already shipped after the tag');
  setVersion('2.10.3');
  const sha = commit(3, 'Add captions');
  const api = (path) => {
    if (path === 'graphql') return JSON.stringify({ data: { repository: prs } });
    if (path.endsWith('/jobs')) return 'success';
    return `84\t500\t${sha}\n70\t400\t${base}`;
  };
  assert.equal(await generateNotes({ ...input, liveBuild: '70' }, { api, cwd }), '• Add captions');
});
