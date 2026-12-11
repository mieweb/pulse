const { withAndroidManifest, AndroidConfig } = require('@expo/config-plugins');

/**
 * Keeps MainActivity running through a display size or language change (#360). Without these `configChanges`, Android recreates the activity: React Native mounts the
 * app root again and expo-router starts over on Home, dropping the open editor or recorder and
 * ending a take.
 *
 * Handled in place instead:
 * - `density`: React Native reads it from the activity's resources on every layout
 *   (ReactSurfaceImpl.updateLayoutSpecs), so the layout follows.
 * - `locale`, `layoutDirection`: expo-localization tells JS through its configuration listener;
 *   its own `allowDynamicLocaleChangesAndroid` option adds the same two values.
 *
 * Not handled in place: `fontScale` and `fontWeightAdjustment` (font size, Bold text). Measured on a
 * Pixel 6a (Android 17, RN 0.86.3): a font size change made in Settings while Pulse is in the
 * background leaves text at the old size, because React Native measures and caches text once
 * before its text metrics update (react-native#51768, no upstream fix). Those changes still
 * recreate the activity, so text is always the right size; restoring the screen after that is
 * the open part of #360.
 *
 * PulseKit's PulseActivity declares the same changes (embed/native/android). Appends to what Expo
 * already sets and skips values that are present. Survives prebuild (CNG-safe).
 */
const CHANGES = ['density', 'locale', 'layoutDirection'];

module.exports = function withAndroidConfigChanges(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);
    const current = (activity.$['android:configChanges'] ?? '').split('|').filter(Boolean);
    const missing = CHANGES.filter((change) => !current.includes(change));
    activity.$['android:configChanges'] = [...current, ...missing].join('|');
    return cfg;
  });
};
