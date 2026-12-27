const { withAppBuildGradle } = require('@expo/config-plugins');

// Keep the override in the standalone app. PulseKit and other editor hosts own their dependencies.
module.exports = function withMedia3Backport(config) {
  return withAppBuildGradle(config, (mod) => {
    const script = "apply from: rootProject.file('../scripts/android/media3-fork.gradle')";
    if (!mod.modResults.contents.includes(script)) {
      mod.modResults.contents += `\n${script}\n`;
    }
    return mod;
  });
};
