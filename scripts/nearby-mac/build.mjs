import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = process.argv.slice(2);
const test = args.includes('--test');
const desktop = args.includes('--desktop');
if (desktop && (test || !args.some((arg) => !arg.startsWith('--')))) {
  throw new Error('Specify the staged Pulse Desktop bundle without --test.');
}
const app = resolve(args.find((a) => !a.startsWith('--')) ?? 'tmp/Pulse Nearby.app');
const contents = join(app, 'Contents');
const output = join(contents, 'Resources');
mkdirSync(output, { recursive: true });
const run = (exe, ...params) => execFileSync(exe, params, { cwd: root, stdio: 'inherit' });
const adapter = join(here, 'storage.mjs');
const target = process.arch === 'arm64' ? 'arm64-apple-macos14.0' : 'x86_64-apple-macos14.0';
const result = await build({
  metafile: true,
  entryPoints: [join(here, 'service.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  outfile: join(output, 'service.cjs'),
  define: {
    PULSE_DESKTOP: JSON.stringify(desktop),
    ...(test
      ? {}
      : {
          'process.env.PULSE_FIXTURE_ROOT': 'undefined',
          'process.env.PULSE_NEARBY_TEST': 'undefined',
          'process.env.PULSE_NEARBY_LEGACY': 'undefined',
          'process.env.PULSE_NEARBY_STATS': 'undefined',
          'process.env.PULSE_NEARBY_DEVICES': 'undefined',
        }),
  },
  minifySyntax: true,
  plugins: [
    {
      name: 'mac-storage',
      setup(b) {
        b.onResolve({ filter: /^\.\/nearby$/ }, () => ({ path: join(here, 'transport.mjs') }));
        b.onResolve({ filter: /^\.\/(private-record|device-agreement)$/ }, () => ({
          path: join(here, 'device-storage.mjs'),
        }));
        b.onResolve({ filter: /^(expo-file-system|@\/core\/commit-pulse-revision)$/ }, () => ({
          path: adapter,
        }));
      },
    },
  ],
});
run(
  'swiftc',
  '-swift-version',
  '5',
  '-target',
  target,
  ...(desktop || test
    ? ['-D', 'PULSE_DESKTOP', 'modules/pulse-nearby/ios/NearbyOffers.swift']
    : []),
  ...(test ? ['-D', 'PULSE_TEST'] : []),
  'modules/pulse-nearby/ios/NearbyMedia.swift',
  'modules/pulse-nearby/ios/NearbyRoutes.swift',
  'modules/pulse-nearby/ios/NearbyTransport.swift',
  'modules/pulse-nearby/macos/main.swift',
  '-o',
  join(output, 'nearby'),
);
run(
  'clang++',
  '-target',
  target,
  '-std=c++17',
  '-O2',
  'modules/pulse-revision/cpp/PulseRevision.cpp',
  'scripts/nearby-mac/commit.cpp',
  '-o',
  join(output, 'commit'),
);
if (!test) {
  const bin = join(contents, desktop ? 'Frameworks' : 'MacOS');
  mkdirSync(bin, { recursive: true });
  run(
    'swiftc',
    '-swift-version',
    '5',
    '-parse-as-library',
    ...(desktop
      ? [
          '-emit-library',
          '-D',
          'PULSE_DESKTOP',
          '-module-name',
          'PulseShared',
          '-Xlinker',
          '-install_name',
          '-Xlinker',
          '@rpath/PulseShared.dylib',
          join(here, 'DesktopWindow.swift'),
          join(here, 'Devices.swift'),
        ]
      : []),
    // SwiftUI's VideoPlayer depends on AVPlayerView at run time.
    '-framework',
    'AVKit',
    '-target',
    target,
    join(here, 'Window.swift'),
    '-o',
    join(bin, desktop ? 'PulseShared.dylib' : 'PulseNearby'),
  );
  copyFileSync(process.execPath, join(output, 'node'));
  const notices = [['Node.js', resolve(dirname(process.execPath), '..', 'LICENSE')]];
  const packages = new Set(
    Object.keys(result.metafile.inputs)
      .map((file) => file.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1])
      .filter(Boolean),
  );
  for (const name of [...packages].sort())
    notices.push([name, join(root, 'node_modules', name, 'LICENSE')]);
  writeFileSync(
    join(output, 'Third Party Notices.txt'),
    notices.map(([name, path]) => name + '\n' + readFileSync(path, 'utf8')).join('\n\n'),
  );
}
// The desktop packager owns its Info.plist, executable and signing identity.
if (!test && !desktop) {
  writeFileSync(
    join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Pulse Nearby</string>
<key>CFBundleExecutable</key><string>PulseNearby</string>
<key>CFBundleIdentifier</key><string>com.mieweb.pulse.nearby</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSBonjourServices</key><array><string>_pulse-edit._tcp</string></array>
<key>NSLocalNetworkUsageDescription</key><string>Connect to nearby collaborators and host an invited Pulse.</string>
</dict></plist>`,
  );
  run('codesign', '--force', '--deep', '--sign', '-', app);
  run('codesign', '--verify', '--deep', '--strict', app);
}
console.log(app);
