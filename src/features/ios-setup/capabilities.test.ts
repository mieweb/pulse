import { beforeEach, expect, it, jest } from '@jest/globals';
import { requireOptionalNativeModule } from 'expo';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

import { getIOSSetupCapabilities, readQuickCaptureConfigured } from './capabilities';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-device', () => ({
  DeviceType: { PHONE: 1, TABLET: 2, DESKTOP: 3 },
  get deviceType() {
    return mockDevice.type;
  },
  get modelId() {
    return mockDevice.id;
  },
}));
jest.mock('react-native', () => ({ Platform: { OS: 'ios', Version: '27.2.1' } }));

const mockDevice = { id: '', type: 1 };
const extensions = [
  'PulseCameraControl.appex',
  'PulseLockedCamera.appex',
  'BroadcastExtension.appex',
];
const native = jest.mocked(requireOptionalNativeModule);

beforeEach(() => {
  mockDevice.id = 'iPhone18,1';
  mockDevice.type = Device.DeviceType.PHONE;
  Object.assign(Platform, { OS: 'ios', Version: '27.2.1' });
  native.mockReturnValue({ setupExtensionNames: extensions });
});

it.each([
  ['iPhone15,4', 'unsupported'], // 15
  ['iPhone15,5', 'unsupported'], // 15 Plus
  ['iPhone16,1', 'supported'], // 15 Pro
  ['iPhone17,5', 'supported'], // 16e
  ['iPhone18,4', 'supported'], // Air
  ['iPhone18,5', 'supported'], // 17e
  ['iPhone19,2', 'supported'], // 18 Pro
  ['iPhone19,4', 'unsupported'], // Duo
  ['iPhone20,1', 'unknown'],
  ['', 'unknown'],
])('selects the available hardware and system surfaces for %s', (id, actionButton) => {
  mockDevice.id = id;
  expect(getIOSSetupCapabilities()).toMatchObject({
    actionButton,
    controlCenter: true,
    lockScreenWidget: true,
    screenRecording: true,
  });
});

it('shows the widget and Control Center on iPhone SE, with its Home-button gesture', () => {
  mockDevice.id = 'iPhone14,6';
  expect(getIOSSetupCapabilities()).toEqual({
    actionButton: 'unsupported',
    cameraControl: false,
    hasHomeButton: true,
    controlCenter: true,
    lockScreenControl: false,
    lockScreenWidget: true,
    screenRecording: true,
  });
});

it('uses the selected Simulator device instead of its host architecture', () => {
  mockDevice.id = 'arm64';
  native.mockReturnValue({ simulatedModelId: 'iPhone19,4', setupExtensionNames: extensions });
  expect(getIOSSetupCapabilities()).toMatchObject({
    actionButton: 'unsupported',
    lockScreenControl: false,
    lockScreenWidget: true,
    controlCenter: true,
  });
});

it('can offer screen capture on earlier iOS, where Pulse does not ship controls', () => {
  Object.assign(Platform, { Version: '17.6' });
  expect(getIOSSetupCapabilities()).toMatchObject({
    actionButton: 'unsupported',
    controlCenter: false,
    lockScreenControl: false,
    lockScreenWidget: false,
    screenRecording: true,
  });
});

it('checks the actual bundled extensions independently', () => {
  native.mockReturnValue({ setupExtensionNames: ['PulseCameraControl.appex'] });
  expect(getIOSSetupCapabilities()).toMatchObject({ controlCenter: true, screenRecording: false });
  native.mockReturnValue({ setupExtensionNames: ['BroadcastExtension.appex'] });
  expect(getIOSSetupCapabilities()).toMatchObject({ controlCenter: false, screenRecording: true });
  native.mockReturnValue(null);
  expect(getIOSSetupCapabilities()).toMatchObject({ controlCenter: false, screenRecording: false });
});

it('offers the Camera Control chooser only with a capture extension and supported hardware', () => {
  native.mockReturnValue({ setupExtensionNames: extensions, supportsCameraControl: () => true });
  expect(getIOSSetupCapabilities().cameraControl).toBe(true);
  native.mockReturnValue({ setupExtensionNames: extensions, supportsCameraControl: () => false });
  expect(getIOSSetupCapabilities().cameraControl).toBe(false);
  native.mockReturnValue({
    setupExtensionNames: ['PulseCameraControl.appex'],
    supportsCameraControl: () => true,
  });
  expect(getIOSSetupCapabilities().cameraControl).toBe(false);
});

it('offers iPad widgets and Control Center without the iPhone Action button', () => {
  mockDevice.type = Device.DeviceType.TABLET;
  expect(getIOSSetupCapabilities()).toMatchObject({
    actionButton: 'unsupported',
    controlCenter: true,
    lockScreenWidget: true,
  });
});

it('omits the iOS entry points on desktop or Android', () => {
  const hidden = { actionButton: 'unsupported', controlCenter: false, screenRecording: false };
  mockDevice.type = Device.DeviceType.DESKTOP;
  expect(getIOSSetupCapabilities()).toMatchObject(hidden);
  mockDevice.type = Device.DeviceType.PHONE;
  Object.assign(Platform, { OS: 'android' });
  expect(getIOSSetupCapabilities()).toMatchObject(hidden);
});

it.each([true, false, null])('reports the native configuration result %s', async (configured) => {
  native.mockReturnValue({ quickCaptureConfigured: async () => configured });
  expect(await readQuickCaptureConfigured()).toBe(configured);
});

it('leaves configuration unknown in older shells and when WidgetKit is unavailable', async () => {
  expect(await readQuickCaptureConfigured()).toBeNull();
  native.mockReturnValue(null);
  expect(await readQuickCaptureConfigured()).toBeNull();
  native.mockReturnValue({
    quickCaptureConfigured: () => Promise.reject(new Error('WidgetKit unavailable')),
  });
  expect(await readQuickCaptureConfigured()).toBeNull();
  Object.assign(Platform, { OS: 'android' });
  native.mockReturnValue({ quickCaptureConfigured: async () => true });
  expect(await readQuickCaptureConfigured()).toBeNull();
});
