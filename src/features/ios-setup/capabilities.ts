import { requireOptionalNativeModule } from 'expo';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

export type IOSSetupCapabilities = {
  actionButton: 'supported' | 'unsupported' | 'unknown';
  cameraControl: boolean;
  hasHomeButton: boolean;
  lockScreenWidget: boolean;
  lockScreenControl: boolean;
  controlCenter: boolean;
  screenRecording: boolean;
};

type SetupNative = {
  setupExtensionNames: string[];
  simulatedModelId?: string;
  supportsCameraControl?(): boolean;
  quickCaptureConfigured?(): Promise<boolean | null>;
};

/** WidgetKit can confirm a configured Pulse widget or control. Older builds cannot query it. */
export async function readQuickCaptureConfigured(): Promise<boolean | null> {
  if (Platform.OS !== 'ios') return null;
  try {
    const native = requireOptionalNativeModule<SetupNative>('PulseCameraLauncher');
    return (await native?.quickCaptureConfigured?.()) ?? null;
  } catch {
    return null;
  }
}

// Model identifiers from Apple's Simulator device profiles; button locations from
// https://support.apple.com/en-us/108044. Unknown future models get optional instructions.
const actionButtonPhones = new Set([
  'iPhone16,1',
  'iPhone16,2', // 15 Pro, Pro Max
  'iPhone17,1',
  'iPhone17,2',
  'iPhone17,3',
  'iPhone17,4',
  'iPhone17,5', // 16 family, including 16e
  'iPhone18,1',
  'iPhone18,2',
  'iPhone18,3',
  'iPhone18,4',
  'iPhone18,5', // 17 family and Air
  'iPhone19,2',
  'iPhone19,3', // 18 Pro, Pro Max
]);

const iphoneDuo = 'iPhone19,4';

function phoneActionButton(modelId: string): IOSSetupCapabilities['actionButton'] {
  if (actionButtonPhones.has(modelId)) return 'supported';
  // iPhone Duo has volume, side/Touch ID, and Camera Control: https://support.apple.com/en-us/148588
  const family = /^iPhone(\d+),\d+$/.exec(modelId);
  if (modelId === iphoneDuo || (family && Number(family[1]) <= 15)) return 'unsupported';
  return 'unknown';
}

export function getIOSSetupCapabilities(): IOSSetupCapabilities {
  const ios = Platform.OS === 'ios';
  const native = ios ? requireOptionalNativeModule<SetupNative>('PulseCameraLauncher') : null;
  const modelId = native?.simulatedModelId ?? Device.modelId ?? '';
  const phone = ios && Device.deviceType === Device.DeviceType.PHONE;
  const tablet = ios && Device.deviceType === Device.DeviceType.TABLET;
  const extensions = native?.setupExtensionNames ?? [];
  // The Pulse widget and the system control ship together with an iOS 18 deployment target.
  const controls =
    (phone || tablet) &&
    parseInt(String(Platform.Version), 10) >= 18 &&
    extensions.includes('PulseCameraControl.appex');
  // SE (2nd/3rd gen) and iPhone 8/8 Plus can run the app's minimum iOS 16.4.
  const hasHomeButton = phone && /^iPhone(?:10,[1245]|12,8|14,6)$/.test(modelId);

  return {
    actionButton: controls && phone ? phoneActionButton(modelId) : 'unsupported',
    cameraControl:
      controls &&
      phone &&
      extensions.includes('PulseLockedCamera.appex') &&
      native?.supportsCameraControl?.() === true,
    hasHomeButton,
    controlCenter: controls,
    lockScreenWidget: controls,
    // Apple's supported bottom-slot models: support.apple.com/guide/iphone/aside/iph38269d9c5/ios
    lockScreenControl: controls && phone && !hasHomeButton && modelId !== iphoneDuo,
    screenRecording: (phone || tablet) && extensions.includes('BroadcastExtension.appex'),
  };
}
