import { execSync } from 'node:child_process';

import type { ConfigContext, ExpoConfig } from 'expo/config';

// Expo transpiles this config alone; Node 24 loads the helper's TypeScript by explicit path.
const { collectReleaseNotes } =
  require('./scripts/release-notes.ts') as typeof import('./scripts/release-notes');

/** Runs a git command in the repo; `null` if git or the repo isn't available. */
function git(args: string): string | null {
  try {
    return (
      execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim() || null
    );
  } catch {
    return null;
  }
}

/**
 * `app.json` plus the pairing link host (above) and build info the About page shows (#155),
 * injected every time the config is read — by `expo start`, by `expo prebuild`, and by the native
 * build that embeds it.
 *
 * - `commit`: `GITHUB_SHA` in GitHub Actions, else the local checkout's HEAD.
 * - `ci`: whether this came from a CI build. A local build is labeled as such on the About page.
 * - `dirty`: a local build with uncommitted changes.
 * - `pulsevault`: the pulsevault commit pinned in the `pulsevault-mieweb` submodule — the server
 *   this app was built and tested against. Read from the tree, so it works without the submodule
 *   checked out.
 */
/**
 * Host of the https pairing links (#252): `https://<host>/pulse/open#…` opens Pulse when it's
 * installed (a Universal Link / App Link) and the store when it isn't. The host serves the iOS and
 * Android association files at its root (the mieweb/mieweb.github.io repo). Android lists only the
 * Play app-signing and upload keys, so a debug build's links verify only after
 * `adb shell pm set-app-links-user-selection --user cur --package com.mieweb.pulse true mieweb.github.io`.
 */
const LINK_HOST = 'mieweb.github.io';

// These extensions share the production recording group or open the production camera URL.
const productionExtensions = new Set([
  './plugins/with-ios-camera-controls',
  './plugins/with-broadcast-extension-name',
  'react-native-nitro-screen-recorder',
]);

export default ({ config }: ConfigContext): ExpoConfig => {
  const ci = !!process.env.GITHUB_SHA;
  const nearby = process.env.PULSE_NEARBY_IOS === '1';
  return {
    ...(config as ExpoConfig),
    ...(nearby && {
      // Keep the Xcode target distinct from the PulseNearby native module.
      name: 'Pulse Nearby Test',
      scheme: 'pulsenearby',
      plugins: config.plugins?.filter(
        (plugin) =>
          !productionExtensions.has(typeof plugin === 'string' ? plugin : (plugin[0] ?? '')),
      ),
    }),
    ios: {
      ...config.ios,
      ...(nearby
        ? {
            bundleIdentifier: 'com.mieweb.pulse.nearby.ios',
            infoPlist: { ...config.ios?.infoPlist, CFBundleDisplayName: 'Pulse Nearby' },
          }
        : { associatedDomains: [`applinks:${LINK_HOST}`] }),
    },
    android: {
      ...config.android,
      // Only claim pairing and playback links. The rest of Pages, including
      // /pulse/download/, must open in the browser even when Pulse is installed.
      intentFilters: [
        {
          action: 'VIEW',
          autoVerify: true,
          data: ['/pulse/open', '/pulse/open/', '/pulse/watch', '/pulse/player'].map((path) => ({
            scheme: 'https',
            host: LINK_HOST,
            path,
          })),
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
    },
    extra: {
      ...config.extra,
      aiEditing: process.env.PULSE_AI_EDIT !== '0',
      linkHost: nearby ? null : LINK_HOST,
      // Generated from this checkout, never fetched on the phone: notes match the build offline.
      releaseNotes: collectReleaseNotes({
        version: config.version ?? 'unknown',
        commit: process.env.GITHUB_SHA ?? 'HEAD',
        // Local phone handoffs can describe uncommitted work. CI keeps release history notes.
        testNotesFile: ci ? undefined : process.env.PULSE_TEST_NOTES_FILE,
      }),
      build: {
        commit: process.env.GITHUB_SHA ?? git('rev-parse HEAD'),
        ci,
        dirty: !ci && !!git('status --porcelain --untracked-files=no'),
        builtAt: new Date().toISOString(),
        pulsevault: git('ls-tree HEAD pulsevault-mieweb')?.split(/\s+/)[2] ?? null,
      },
    },
  };
};
