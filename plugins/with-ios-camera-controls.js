const fs = require('node:fs');
const path = require('node:path');
const { withXcodeProject } = require('@expo/config-plugins');
const { swiftRecorderStyle } = require('../scripts/gen-recorder-zoom');

const sourceDir = '../plugins/ios-camera';
const sharedIntent = 'PulseCameraIntent.swift';
const widget = 'PulseCameraControl';
const capture = 'PulseLockedCamera';

const unquote = (value) => String(value ?? '').replace(/^"|"$/g, '');

function buildSettings(project, target) {
  const list = project.pbxXCConfigurationList()[target.buildConfigurationList];
  const configs = project.pbxXCBuildConfigurationSection();
  return list.buildConfigurations.map(({ value }) => configs[value].buildSettings);
}

// One file reference can belong to multiple targets, each with its own build file.
function addMember(project, group, phase, name, role) {
  const children = project.getPBXGroupByKey(group).children;
  const basename = path.basename(name);
  const ref =
    children.find((child) => child.comment === basename)?.value ??
    project.addFile(name, group).fileRef;
  const builds = project.pbxBuildFileSection();
  if (phase.files.some(({ value }) => builds[value].fileRef === ref)) return;
  const uuid = project.generateUuid();
  project.addToPbxBuildFileSection({ uuid, fileRef: ref, basename, group: role });
  phase.files.push({ value: uuid, comment: `${basename} in ${role}` });
}

// node-xcode creates a generic PlugIns copy phase for each app extension and can put the
// product in an earlier target's phase. Keep the product in its own named phase. ExtensionKit
// requires a different product type and embeds under Extensions/, as in Xcode's capture template.
function createExtension(project, app, name, bundleId) {
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const { uuid, pbxNativeTarget: target } = project.addTarget(
    name,
    'app_extension',
    name,
    bundleId,
  );
  const embed = app.buildPhases.at(-1);
  const phases = objects.PBXCopyFilesBuildPhase;
  const phase = phases[embed.value];
  const buildFiles = project.pbxBuildFileSection();
  const isProduct = (file) => buildFiles[file.value].fileRef === target.productReference;
  const original = Object.values(phases).find((p) => p.files?.some(isProduct));
  const file = original.files.find(isProduct);
  original.files = original.files.filter((f) => !isProduct(f));
  phase.files.push(file);
  const title = name === capture ? 'Embed ExtensionKit Extensions' : 'Embed Pulse Camera Control';
  embed.comment = title;
  phases[`${embed.value}_comment`] = title;
  phase.name = `"${title}"`;
  if (name === capture) {
    target.productType = '"com.apple.product-type.extensionkit-extension"';
    project.pbxFileReferenceSection()[target.productReference].explicitFileType =
      'wrapper.extensionkit-extension';
    phase.dstSubfolderSpec = 16;
    phase.dstPath = '"$(EXTENSIONS_FOLDER_PATH)"';
  }
  project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', uuid);
  project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', uuid);
  return uuid;
}

// Only the standalone Expo config registers these targets. Hosts embedding PulseKit supply
// their own system controls. Source references resolve against the generated project's root.
module.exports = function withIosCameraControls(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const app = project.getFirstTarget();
    let group = project.findPBXGroupKey({ name: 'PulseCamera' });
    if (!group) {
      group = project.addPbxGroup([], 'PulseCamera', sourceDir, 'SOURCE_ROOT').uuid;
      project.addToPbxGroup(group, project.getFirstProject().firstProject.mainGroup);
    }
    addMember(project, group, project.pbxSourcesBuildPhaseObj(app.uuid), sharedIntent, 'Sources');
    for (const settings of buildSettings(project, app.firstTarget)) {
      const flags = unquote(settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS || '$(inherited)');
      if (!flags.split(/\s+/).includes('PULSE_CAMERA_HOST')) {
        settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS = `"${flags} PULSE_CAMERA_HOST"`;
      }
    }
    const targets = project.pbxNativeTargetSection();
    for (const name of [widget, capture]) {
      const bundleId = `${cfg.ios.bundleIdentifier}.${name}`;
      const uuid =
        Object.keys(targets).find((key) => unquote(targets[key].name) === name) ??
        createExtension(project, app.firstTarget, name, bundleId);
      const sources = project.pbxSourcesBuildPhaseObj(uuid);
      addMember(project, group, sources, sharedIntent, 'Sources');
      addMember(project, group, sources, `${name}.swift`, 'Sources');
      if (name === widget) {
        addMember(
          project,
          group,
          sources,
          '../../modules/pulse-camera-capture/ios/PulseQuickCapture.swift',
          'Sources',
        );
        addMember(
          project,
          group,
          project.pbxResourcesBuildPhaseObj(uuid),
          'PulseCameraAssets.xcassets',
          'Resources',
        );
      } else {
        addMember(project, group, sources, 'LockedCameraLifecycle.swift', 'Sources');
        const generated = path.join(
          cfg.modRequest.platformProjectRoot,
          capture,
          'PulseRecorderStyle.swift',
        );
        fs.mkdirSync(path.dirname(generated), { recursive: true });
        fs.writeFileSync(generated, swiftRecorderStyle);
        addMember(
          project,
          group,
          sources,
          `../../ios/${capture}/PulseRecorderStyle.swift`,
          'Sources',
        );
        // Same press state machine as the standard recorder, without linking the Expo module.
        addMember(
          project,
          group,
          sources,
          '../../modules/pulse-camera-capture/ios/HardwareShutterPress.swift',
          'Sources',
        );
      }
      for (const settings of buildSettings(project, targets[uuid])) {
        Object.assign(settings, {
          APPLICATION_EXTENSION_API_ONLY: 'YES',
          CODE_SIGN_STYLE: 'Automatic',
          CURRENT_PROJECT_VERSION: cfg.ios.buildNumber ?? '1',
          DEVELOPMENT_TEAM: cfg.ios.appleTeamId,
          GENERATE_INFOPLIST_FILE: 'YES',
          INFOPLIST_FILE: `"${sourceDir}/${name}.plist"`,
          INFOPLIST_KEY_CFBundleDisplayName: '"Pulse Camera"',
          IPHONEOS_DEPLOYMENT_TARGET: '18.0',
          MARKETING_VERSION: cfg.version,
          PRODUCT_BUNDLE_IDENTIFIER: bundleId,
          SWIFT_VERSION: '5.0',
          TARGETED_DEVICE_FAMILY: '"1,2"',
        });
        if (name === capture) {
          for (const permission of ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription']) {
            settings[`INFOPLIST_KEY_${permission}`] = JSON.stringify(cfg.ios.infoPlist[permission]);
          }
        }
      }
    }
    return cfg;
  });
};
