#!/usr/bin/env node
// Run the very same replica cases as Jest in the native Hermes and JavaScriptCore shells.
import { buildSync } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../..');
const jsc = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc';
const release = readFileSync(join(repo, 'node_modules/react-native/sdks/.hermesv1version'), 'utf8')
  .trim()
  .replace(/^hermes-v/, '');
const cache = join(homedir(), 'Library/Caches/CocoaPods/Pods/External/hermes-engine');
const roots = process.env.HERMES_ROOT
  ? [process.env.HERMES_ROOT]
  : [
      join(repo, 'ios/Pods/hermes-engine/destroot'),
      ...(existsSync(cache) ? readdirSync(cache).map((dir) => join(cache, dir, 'destroot')) : []),
    ];
const root = roots.find((dir) => {
  const compiler = join(dir, 'bin/hermesc');
  return (
    existsSync(compiler) &&
    execFileSync(compiler, ['-version'], { encoding: 'utf8' }).includes(
      'Hermes release version: ' + release + '\n',
    )
  );
});
if (!root || !existsSync(jsc)) {
  throw new Error(
    'Requires macOS and Hermes ' + release + '. Set HERMES_ROOT to its CocoaPods destroot.',
  );
}

const work = mkdtempSync(join(tmpdir(), 'pulse-engines-'));
try {
  const hermes = join(work, 'hermes');
  const frameworks = join(root, 'Library/Frameworks/macosx');
  execFileSync('xcrun', [
    'clang++',
    '-std=c++20',
    join(import.meta.dirname, 'hermes.cpp'),
    '-I' + join(root, 'include'),
    '-F' + frameworks,
    '-framework',
    'hermesvm',
    '-Wl,-rpath,' + frameworks,
    '-o',
    hermes,
  ]);
  const bundle = buildSync({
    entryPoints: [join(import.meta.dirname, 'suite.mjs')],
    alias: { '@jest/globals': join(import.meta.dirname, 'assertions.mjs') },
    // Bare shells have no process.env. Match Metro's iOS constant for the
    // editor timing helpers used to validate portable history.
    define: { 'process.env.EXPO_OS': '"ios"' },
    platform: 'browser',
    target: 'es2018',
    bundle: true,
    write: false,
  }).outputFiles[0].text;

  function run(engine, input) {
    // Bare shells lack Web Crypto. Feed fresh OS entropy per process for writer IDs.
    // The native app uses Expo Crypto via Metro. This bridge is confined to this test bundle.
    const preamble = `
      globalThis.input = ${JSON.stringify(input)};
      globalThis.crypto = (() => {
        const pool = new Uint8Array([${randomBytes(65536).join(',')}]);
        let offset = 0;
        return { getRandomValues(view) {
          const end = offset + view.byteLength;
          if (end > pool.length) throw new Error('Test entropy exhausted');
          new Uint8Array(view.buffer, view.byteOffset, view.byteLength).set(pool.subarray(offset, end));
          offset = end;
          return view;
        }};
      })();
    `;
    const script = join(work, 'suite.js');
    writeFileSync(script, preamble + bundle);
    const result = JSON.parse(execFileSync(engine, [script], { encoding: 'utf8' }));
    if (!result.passed.length) throw new Error('No replica cases executed');
    for (const [hash, bytes] of result.files) {
      if (hash !== createHash('sha256').update(Uint8Array.from(bytes)).digest('hex'))
        throw new Error('Update digest differs from Node');
    }
    console.log(
      (engine === hermes ? 'Hermes ' + release : 'JavaScriptCore') +
        ' passed ' +
        result.passed.length +
        ' cases',
    );
    return result;
  }
  const phone = run(hermes);
  const mac = run(jsc, phone);
  run(hermes, mac);
  console.log(
    'Hermes → JavaScriptCore → Hermes preserved the beat, trim, Unicode caption and pending updates.',
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
