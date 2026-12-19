import { execFileSync } from 'node:child_process';

// Neither child process needs the App Store Connect signing key.
function run(command, args, cwd) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  if (command === 'gh') env.GH_TOKEN = process.env.GH_TOKEN;
  return execFileSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function github(...args) {
  return run('gh', ['api', '--hostname', 'github.com', ...args]);
}

function noteTitle({ title, headRefName }) {
  if (
    /^(?:chore|ci|docs|build|test|refactor|dependabot)\//i.test(headRefName) ||
    /^(?:build|chore|ci|docs|test|refactor|style)(?:\([^)]*\))?!?:/i.test(title) ||
    /^(?:fix|feat)\((?:release|ci|deps|lint)\)!?:/i.test(title) ||
    /\b(?:TestFlight|App Store Connect|App Review|PulseKit|Android)\b/i.test(title) ||
    /\b(?:Dependabot|GitHub Actions|release job|CVE-\d+)\b/i.test(title) ||
    /^(?:upgrade|bump|backport|revert)\b/i.test(title)
  ) {
    return '';
  }
  const text = title
    .replace(/^(?:fix|feat|perf)(?:\([^)]*\))?!?:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The iOS workflow stamps run_number into the binary. A version tag can point to an
// earlier TestFlight build, or even an Android upload, so it cannot identify the target.
export async function generateNotes(
  { version, build, liveVersion, liveBuild },
  { api = github, cwd } = {},
) {
  if (!/^[1-9]\d*$/.test(build) || !/^\d+\.\d+\.\d+$/.test(liveVersion)) {
    throw new Error('Automatic notes need a numeric build and the live iOS version.');
  }
  const runs = api(
    'repos/mieweb/pulse/actions/workflows/build-ios-from-expo.yml/runs?branch=main&event=workflow_dispatch&status=success&per_page=100',
    '--paginate',
    '--jq',
    '.workflow_runs[] | [.run_number,.id,.head_sha] | @tsv',
  )
    .split('\n')
    .map((line) => line.split('\t'));
  const git = (...args) => run('git', args, cwd);
  function uploadedCommit(number, expectedVersion) {
    const matches = runs.filter(([n]) => n === number);
    if (matches.length !== 1) return null;
    const [, id, sha] = matches[0];
    if (!/^\d+$/.test(id) || !/^[0-9a-f]{40}$/.test(sha)) return null;
    const { expo } = JSON.parse(git('show', `${sha}:app.json`));
    if (expo.version !== expectedVersion || expo.ios?.bundleIdentifier !== 'com.mieweb.pulse') {
      return null;
    }
    // This step runs only when upload_to_testflight was enabled. Archive checks also succeed.
    const tagged = api(
      `repos/mieweb/pulse/actions/runs/${id}/jobs`,
      '--jq',
      '.jobs[].steps[] | select(.name == "Tag the release") | .conclusion',
    );
    return tagged === 'success' ? sha : null;
  }
  const sha = uploadedCommit(build, version);
  if (!sha) {
    throw new Error(
      `Cannot verify a main iOS upload for ${version} (${build}). Supply release notes.`,
    );
  }
  // Older releases may predate the upload workflow or GitHub's run retention period.
  const base = uploadedCommit(liveBuild, liveVersion) ?? `refs/tags/app-v${liveVersion}`;
  try {
    git('merge-base', '--is-ancestor', base, sha);
    git('merge-base', '--is-ancestor', sha, 'HEAD');
  } catch {
    throw new Error(
      `Cannot verify history from ${base} through build ${build}. Supply release notes.`,
    );
  }

  // Both standard merges and squash merges carry their PR number in the subject.
  // Verify the merged commit to avoid treating an unrelated issue reference as a PR.
  const changes = git('log', '--first-parent', '--format=%H %s', `${base}..${sha}`, '--')
    .split('\n')
    .flatMap((line) => {
      const oid = line.slice(0, 40);
      const subject = line.slice(41);
      const match = /^Merge pull request #(\d+) /.exec(subject) ?? /\(#(\d+)\)$/.exec(subject);
      return match ? [{ oid, number: match[1] }] : [];
    });
  const notes = new Map();
  for (let i = 0; i < changes.length; i += 50) {
    const batch = changes.slice(i, i + 50);
    const fields = batch.map(
      ({ number }) =>
        `pr${number}:pullRequest(number:${number}){title headRefName merged baseRefName mergeCommit{oid}}`,
    );
    const query = `{repository(owner:"mieweb",name:"pulse"){${fields.join(' ')}}}`;
    const prs = JSON.parse(api('graphql', '-f', `query=${query}`)).data.repository;
    for (const { number, oid } of batch) {
      const pr = prs[`pr${number}`];
      if (!pr?.merged || pr.baseRefName !== 'main' || pr.mergeCommit?.oid !== oid) continue;
      const title = noteTitle(pr);
      if (title) notes.set(title.toLowerCase(), `• ${title}`);
    }
  }
  if (!notes.size) throw new Error('No eligible merged PR titles. Supply release notes.');
  return [...notes.values()].join('\n');
}
