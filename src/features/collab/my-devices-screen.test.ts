import { beforeEach, expect, it, jest } from '@jest/globals';
import { createElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { AppState, BackHandler } from 'react-native';

import { useScreenFocusEffect } from '@/core/navigation/focus';
import { deviceLinks } from './device-links';
import { MyDevicesScreen } from './my-devices-screen';
import type { Field, Page, Row } from './sharing-controls';
import type { useDeviceOffer } from './use-nearby-offer';

// Retain the screen's state across taps. The service owns discovery and confirmation state.
const { renderToStaticMarkup } = jest.requireActual<{
  renderToStaticMarkup(element: ReactElement): string;
}>('react-dom/server.node');
let mockSlots: unknown[] = [];
let mockSlot = 0;
function mockState(initial: unknown) {
  const slot = mockSlot++;
  if (!(slot in mockSlots)) mockSlots[slot] = initial;
  return [mockSlots[slot], (next: unknown) => (mockSlots[slot] = next)];
}
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useState: mockState,
}));
jest.mock('react-native', () => ({
  AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  BackHandler: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  View: () => null,
  useWindowDimensions: () => ({ height: 667, fontScale: 1 }),
}));
jest.mock('expo-device', () => ({ modelName: 'iPhone', deviceName: 'Private full name' }));
jest.mock('@/constants/theme', () => ({ MaxTextScale: 1.79 }));
jest.mock('@/core/navigation/focus', () => ({ useScreenFocusEffect: jest.fn() }));
jest.mock('@/components/themed-text', () => ({
  ThemedText: ({ children }: { children: ReactNode }) => children,
}));
const mockButtons = new Map<string, () => void>();
let mockEditName: ((name: string) => void) | undefined;
jest.mock('./sharing-controls', () => ({
  Page: ({ title, back, backLabel, action, error, children }: ComponentProps<typeof Page>) => {
    mockButtons.set('back', back);
    if (action?.testID && !action.disabled)
      mockButtons.set(action.testID, action.onPress as () => void);
    return [title, children, error, backLabel, action?.label];
  },
  Field: ({ value, onChangeText }: ComponentProps<typeof Field>) => {
    mockEditName = onChangeText;
    return value;
  },
  Row: ({ title, detail, testID, disabled, onPress }: ComponentProps<typeof Row>) => {
    if (testID && !disabled) mockButtons.set(testID, onPress);
    return [title, detail];
  },
}));
const mockSnapshot: {
  devices: { id: string; name: string; connected: boolean }[];
  error: string | null;
} = { devices: [], error: null };
jest.mock('./device-links', () => ({
  deviceLinks: { start: jest.fn(), unlink: jest.fn(), getSnapshot: () => mockSnapshot },
}));
const mockNearby = {
  available: true,
  state: { kind: 'idle' } as ReturnType<typeof useDeviceOffer>['state'],
  offer: jest.fn(),
  browse: jest.fn(),
  request: jest.fn(),
  approve: jest.fn(),
  decline: jest.fn(),
  stop: jest.fn(() => {
    mockNearby.state = { kind: 'idle' };
  }),
};
jest.mock('./use-nearby-offer', () => ({ useDeviceOffer: () => mockNearby }));

const onClose = jest.fn();
function render(state = mockNearby.state) {
  mockNearby.state = state;
  mockSlot = 0;
  mockButtons.clear();
  return renderToStaticMarkup(createElement(MyDevicesScreen, { onClose }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSlots = [];
  mockSnapshot.devices = [];
  mockSnapshot.error = null;
  mockNearby.available = true;
  render({ kind: 'idle' });
});

it('offers only after an explicit tap, with an editable public name', () => {
  expect(render()).toContain('Collaborate');
  mockButtons.get('devices.link')!();
  const setup = render();
  expect(setup).toContain('iPhone');
  expect(setup).not.toContain('Private full name');
  expect(mockNearby.offer).not.toHaveBeenCalled();
  expect(mockNearby.browse).not.toHaveBeenCalled();
  mockEditName!('  ');
  expect(render()).toContain('Use a name');
  expect(mockButtons.has('devices.offer')).toBe(false);
  expect(mockButtons.has('devices.browse')).toBe(false);
  mockEditName!('  Travel phone  ');
  render();
  mockButtons.get('devices.offer')!();
  expect(mockNearby.offer).toHaveBeenCalledWith('Travel phone');
  expect(render({ kind: 'offering' })).toContain('Travel phone');
  expect(render({ kind: 'request', name: 'Tablet', code: '003150' })).toContain('003150');
  expect(mockNearby.approve).not.toHaveBeenCalled();
  mockButtons.get('devices.match')!();
  expect(mockNearby.approve).toHaveBeenCalledTimes(1);
  expect(render({ kind: 'sent' })).toContain('Device linked');
  mockButtons.get('back')!();
  expect(render()).toContain('My Devices');
});

it('requests the selected nearby device and waits for both confirmations', () => {
  mockButtons.get('devices.link')!();
  render();
  mockButtons.get('devices.browse')!();
  expect(mockNearby.browse).toHaveBeenCalledTimes(1);
  const offers = [
    { id: 'first', name: 'Tablet' },
    { id: 'second', name: 'Laptop' },
    { id: 'third', name: 'Phone' },
  ];
  expect(render({ kind: 'browsing', offers })).toContain('Tablet');
  mockButtons.get('devices.more')!();
  expect(render()).toContain('Laptop');
  mockButtons.get('devices.request')!();
  expect(mockNearby.request).toHaveBeenCalledWith('second', 'iPhone');
  expect(render({ kind: 'verify', code: '012345' })).toContain('012345');
  expect(mockNearby.approve).not.toHaveBeenCalled();
  mockButtons.get('devices.match')!();
  expect(mockNearby.approve).toHaveBeenCalledTimes(1);
  expect(render({ kind: 'verify', code: '012345', confirmed: true })).toContain('Waiting');
  expect(mockButtons.has('devices.match')).toBe(false);
  mockButtons.get('back')!();
  expect(mockNearby.stop).toHaveBeenCalledTimes(1);
  expect(render()).toContain('Find device');
});

it('declines requests on hardware Back and stops discovery on blur', () => {
  const focus = jest.mocked(useScreenFocusEffect);
  const blur = focus.mock.calls[0][0]();
  expect(deviceLinks.start).toHaveBeenCalledTimes(1);
  mockButtons.get('devices.link')!();
  render({ kind: 'request', name: 'Tablet', code: '209452' });
  const remove = focus.mock.lastCall![0]();
  const hardwareBack = jest.mocked(BackHandler.addEventListener).mock.lastCall![1];
  expect(hardwareBack({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true);
  expect(mockNearby.decline).toHaveBeenCalledTimes(1);
  expect(mockNearby.approve).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  remove?.();
  blur?.();
  expect(mockNearby.stop).toHaveBeenCalledTimes(1);
});

it('cancels discovery and pending confirmations on background, leaving permission prompts alone', () => {
  const blur = jest.mocked(useScreenFocusEffect).mock.calls[0][0]();
  const change = jest.mocked(AppState.addEventListener).mock.lastCall![1];
  mockButtons.get('devices.link')!();
  render({ kind: 'offering' });
  change('inactive');
  expect(mockNearby.stop).not.toHaveBeenCalled();
  change('background');
  expect(render()).toContain('Show this device');
  change('active');
  render({ kind: 'verify', code: '003640' });
  change('background');
  expect(render()).toContain('Find device');
  expect(mockButtons.has('devices.match')).toBe(false);
  expect(mockNearby.stop).toHaveBeenCalledTimes(2);
  expect(mockNearby.approve).not.toHaveBeenCalled();
  blur?.();
});

it('lets the user retry after nearby errors without automatically advertising', () => {
  mockButtons.get('devices.link')!();
  expect(render({ kind: 'error', message: 'Check Wi-Fi' })).toContain('Check Wi-Fi');
  mockButtons.get('back')!();
  expect(render()).toContain('Show this device');
  expect(mockNearby.offer).not.toHaveBeenCalled();
  mockButtons.get('back')!();
  render();
  mockButtons.get('back')!();
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('retries loading saved devices and never applies a stale unlink to a replacement', () => {
  mockSnapshot.error = 'Unable to open device links';
  expect(render()).toContain(mockSnapshot.error);
  expect(mockButtons.has('devices.link')).toBe(false);
  mockButtons.get('devices.retry')!();
  expect(deviceLinks.start).toHaveBeenCalledTimes(1);
  mockSnapshot.error = null;
  mockSnapshot.devices = [{ id: 'first', name: 'Tablet', connected: false }];
  render();
  mockButtons.get('devices.linked')!();
  expect(render()).toContain('Unlink device?');
  mockSnapshot.devices = [{ id: 'second', name: 'Tablet', connected: true }];
  expect(render()).toContain('My Devices');
  expect(mockButtons.has('devices.unlink')).toBe(false);
  expect(deviceLinks.unlink).not.toHaveBeenCalled();
});

it('confirms before unlinking and keeps failed removals retryable without leaking storage details', () => {
  mockNearby.available = false;
  mockSnapshot.devices = [{ id: 'paired', name: 'Tablet', connected: false }];
  expect(render()).toContain('Offline');
  expect(mockButtons.has('devices.link')).toBe(false);
  mockButtons.get('devices.linked')!();
  expect(render()).toContain('Unlink device?');
  mockButtons.get('back')!();
  expect(deviceLinks.unlink).not.toHaveBeenCalled();
  mockSnapshot.devices[0].connected = true;
  expect(render()).toContain('Connected');
  mockButtons.get('devices.linked')!();
  render();
  jest.mocked(deviceLinks.unlink).mockImplementationOnce(() => {
    throw new Error('Private details');
  });
  mockButtons.get('devices.unlink')!();
  const failure = render();
  expect(failure).toContain('Couldn’t unlink');
  expect(failure).not.toContain('Private details');
  mockButtons.get('devices.unlink')!();
  expect(deviceLinks.unlink).toHaveBeenCalledWith('paired');
  expect(render()).toContain('My Devices');
});
