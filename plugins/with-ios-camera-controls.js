const { withXcodeProject } = require('@expo/config-plugins');

const sourceDir = '../plugins/ios-camera';
const sharedIntent = 'PulseCameraIntent.swift';
const widget = 'PulseCameraControl';

const unquote = (value) => String(value ?? '').replace(/^"|"$/g, '');

function buildSettings(project, target) {
  const list = project.pbxXCConfigurationList()[target.buildConfigurationList];
  const configs = project.pbxXCBuildConfigurationSection();
  return list.buildConfigurations.map(({ value }) => configs[value].buildSettings);
}

// One file reference can belong to multiple targets, each with its own build file.
function addMember(project, group, phase, name, role) {
  const children = project.getPBXGroupByKey(group).children;
  const ref =
    children.find((child) => child.comment === name)?.value ?? project.addFile(name, group).fileRef;
  const builds = project.pbxBuildFileSection();
  if (phase.files.some(({ value }) => builds[value].fileRef === ref)) return;
  const uuid = project.generateUuid();
  project.addToPbxBuildFileSection({ uuid, fileRef: ref, basename: name, group: role });
  phase.files.push({ value: uuid, comment: `${name} in ${role}` });
}

// node-xcode can place the product in an earlier copy phase. Embed the widget in its own
// PlugIns phase alongside the screen recorder's broadcast extension.
function createWidgetTarget(project, app, bundleId) {
  const objects = project.hash.project.objects;
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const { uuid, pbxNativeTarget: target } = project.addTarget(
    widget,
    'app_extension',
    widget,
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
  const title = 'Embed Pulse Camera Control';
  embed.comment = title;
  phases[`${embed.value}_comment`] = title;
  phase.name = `"${title}"`;
  project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', uuid);
  project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', uuid);
  return uuid;
}

// Only the standalone Expo config registers this control. Hosts embedding PulseKit supply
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
    const bundleId = `${cfg.ios.bundleIdentifier}.${widget}`;
    const uuid =
      Object.keys(targets).find((key) => unquote(targets[key].name) === widget) ??
      createWidgetTarget(project, app.firstTarget, bundleId);
    const sources = project.pbxSourcesBuildPhaseObj(uuid);
    addMember(project, group, sources, sharedIntent, 'Sources');
    addMember(project, group, sources, `${widget}.swift`, 'Sources');
    addMember(
      project,
      group,
      project.pbxResourcesBuildPhaseObj(uuid),
      'PulseCameraAssets.xcassets',
      'Resources',
    );
    for (const settings of buildSettings(project, targets[uuid])) {
      Object.assign(settings, {
        APPLICATION_EXTENSION_API_ONLY: 'YES',
        CODE_SIGN_STYLE: 'Automatic',
        CURRENT_PROJECT_VERSION: cfg.ios.buildNumber ?? '1',
        DEVELOPMENT_TEAM: cfg.ios.appleTeamId,
        GENERATE_INFOPLIST_FILE: 'YES',
        INFOPLIST_FILE: `"${sourceDir}/${widget}.plist"`,
        INFOPLIST_KEY_CFBundleDisplayName: '"Pulse Camera"',
        IPHONEOS_DEPLOYMENT_TARGET: '18.0',
        MARKETING_VERSION: cfg.version,
        PRODUCT_BUNDLE_IDENTIFIER: bundleId,
        SWIFT_VERSION: '5.0',
        TARGETED_DEVICE_FAMILY: '"1,2"',
      });
    }
    return cfg;
  });
};
