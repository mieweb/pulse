const fs = require('fs');
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// Let Metro resolve Drizzle's generated .sql migration files.
config.resolver.sourceExts.push('sql');

// Expo autolinks local native modules from modules/. Resolve their imports directly to the
// TypeScript source and block their development dependencies so Metro uses the app's single
// copy of shared packages like react-native.
const modulesDir = path.resolve(__dirname, 'modules');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SEP = '[\\\\/]';
const localModules = {
  '@mieweb/pulse-editor': path.resolve(__dirname, 'modules/pulse-editor/src/index.tsx'),
};
// A local test source can symlink these modules from another checkout. Metro resolves their
// files to that real path; block its standalone dependencies as well as the logical path.
const realModuleDirs = [
  ...new Set(
    Object.values(localModules).map((entry) => fs.realpathSync(path.dirname(path.dirname(entry)))),
  ),
];
config.resolver.blockList = [
  ...[].concat(config.resolver.blockList ?? []),
  // Either path separator, so the pattern also matches Metro's paths on Windows.
  new RegExp(
    `^${modulesDir.split(path.sep).map(escape).join(SEP)}${SEP}[^\\\\/]+${SEP}(node_modules|example)${SEP}.*`,
  ),
  ...realModuleDirs.map(
    (directory) =>
      new RegExp(
        `^${directory.split(path.sep).map(escape).join(SEP)}${SEP}(node_modules|example)${SEP}.*`,
      ),
  ),
];
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // lib0/random (Yjs writer IDs) requests getRandomValues via an optional React Native
  // peer dependency. Expo Crypto already fills the entire typed array with secure bytes.
  if ((platform === 'ios' || platform === 'android') && moduleName === 'lib0/webcrypto') {
    return (defaultResolveRequest ?? context.resolveRequest)(context, 'expo-crypto', platform);
  }
  const local = localModules[moduleName];
  if (local) return { type: 'sourceFile', filePath: local };
  return (defaultResolveRequest ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
