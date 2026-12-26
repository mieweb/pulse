import { beforeEach, expect, it, jest } from '@jest/globals';
import { createElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { AppState, BackHandler } from 'react-native';

import { useScreenFocusEffect } from '@/core/navigation/focus';
import { deviceLinks } from './device-links';
import { linkedLibrary } from './linked-library';
import { MyDevicesScreen } from './my-devices-screen';
import { SharingScreen } from './sharing-screen';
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
  useRef: (current: unknown) => mockState({ current })[0],
}));
jest.mock('react-native', () => ({
  AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  BackHandler: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  View: () => null,
  useWindowDimensions: () => ({ height: 667, fontScale: 1 }),
}));
jest.mock('expo-localization', () => ({ getCalendars: () => [] }));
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
  devices: { id: string; name: string; connected: boolean; allowBrowse: boolean }[];
  error: string | null;
} = { devices: [], error: null };
jest.mock('./device-links', () => ({
  deviceLinks: {
    start: jest.fn(),
    unlink: jest.fn(),
    setBrowseAccess: jest.fn(),
    getSnapshot: () => mockSnapshot,
  },
}));
jest.mock('./linked-library', () => ({
  linkedLibrary: {
    browse: jest.fn(),
    pull: jest.fn(),
    cancel: jest.fn(),
    subscribe: jest.fn(() => jest.fn()),
  },
}));
jest.mock('./sharing-screen', () => ({
  SharingScreen: jest.fn(() => 'Sharing'),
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
const onOpenDraft = jest.fn();
let previousPanel: unknown;
function render(state = mockNearby.state) {
  mockNearby.state = state;
  // Each new panel mounts a fresh set of children below the parent's panel and name.
  if (previousPanel !== mockSlots[0]) {
    previousPanel = mockSlots[0];
    mockSlots.splice(2);
  }
  mockSlot = 0;
  mockButtons.clear();
  return renderToStaticMarkup(createElement(MyDevicesScreen, { onClose, onOpenDraft }));
}

function tap(id: string) {
  mockButtons.get(id)!();
  return render();
}

function chooseTablet(connected: boolean) {
  mockSnapshot.devices = [{ id: 'paired', name: 'Tablet', connected, allowBrowse: false }];
  render();
  return tap('devices.linked');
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
  chooseTablet(false);
  tap('devices.manage');
  expect(tap('devices.confirmUnlink')).toContain('Unlink device?');
  mockSnapshot.devices = [{ id: 'second', name: 'Tablet', connected: true, allowBrowse: false }];
  expect(render()).toContain('My Devices');
  expect(mockButtons.has('devices.unlink')).toBe(false);
  expect(deviceLinks.unlink).not.toHaveBeenCalled();
});

it('confirms before unlinking and keeps failed removals retryable without leaking storage details', () => {
  mockNearby.available = false;
  expect(render()).not.toContain('Link device');
  expect(chooseTablet(false)).toContain('Offline');
  tap('devices.manage');
  expect(tap('devices.confirmUnlink')).toContain('Unlink device?');
  expect(tap('back')).toContain('Manage access');
  expect(deviceLinks.unlink).not.toHaveBeenCalled();
  mockSnapshot.devices[0].connected = true;
  tap('back');
  expect(tap('back')).toContain('Connected');
  tap('devices.linked');
  tap('devices.manage');
  tap('devices.confirmUnlink');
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

it('keeps access private until the owner agrees and allows stopping new access offline', () => {
  const offline = chooseTablet(false);
  expect(offline).toContain('Manage access');
  expect(offline).toContain('update Pulse on both devices');
  const notice = tap('devices.manage');
  expect(notice).toContain('Tablet can’t browse');
  expect(notice).toContain('original recordings');
  expect(notice).toContain('deleted');
  expect(notice).toContain('Allow browsing');
  expect(deviceLinks.setBrowseAccess).not.toHaveBeenCalled();
  jest.mocked(deviceLinks.setBrowseAccess).mockImplementationOnce(() => {
    throw new Error('Private storage detail');
  });
  const failure = tap('devices.access');
  expect(failure).toContain('Couldn’t change access');
  expect(failure).not.toContain('Private storage detail');
  tap('devices.access');
  expect(deviceLinks.setBrowseAccess).toHaveBeenLastCalledWith('paired', true);
  mockSnapshot.devices[0].allowBrowse = true;
  expect(render()).toContain('Stop browsing');
  expect(render()).toContain('Revoke access');
  tap('devices.access');
  expect(deviceLinks.setBrowseAccess).toHaveBeenLastCalledWith('paired', false);
  expect(linkedLibrary.browse).not.toHaveBeenCalled();
  expect(deviceLinks.unlink).not.toHaveBeenCalled();
});

const drafts = [
  { id: 'a', title: 'Interview', lastModified: 1 },
  { id: 'b', title: 'City tour', lastModified: 2 },
];

it('searches and pages through remote Pulses, then hands one pull to normal Sharing', async () => {
  jest.mocked(linkedLibrary.browse).mockResolvedValueOnce(drafts);
  jest.mocked(linkedLibrary.pull).mockResolvedValueOnce('joined');
  expect(chooseTablet(true)).toContain('Looking for Pulses');
  const blur = jest.mocked(useScreenFocusEffect).mock.lastCall![0]();
  await Promise.resolve();
  expect(linkedLibrary.browse).toHaveBeenCalledWith('paired');
  expect(render()).toContain('Interview');
  expect(tap('devices.moreProjects')).toContain('City tour');
  mockEditName!('missing');
  expect(render()).toContain('No matches');
  mockEditName!('INTER');
  expect(render()).toContain('Interview');
  const open = mockButtons.get('devices.project')!;
  open();
  open();
  expect(render()).toContain('Opening Interview');
  expect(linkedLibrary.pull).toHaveBeenCalledTimes(1);
  expect(linkedLibrary.pull).toHaveBeenCalledWith('paired', 'a');
  expect(deviceLinks.setBrowseAccess).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(render()).toContain('Sharing');
  expect(jest.mocked(SharingScreen).mock.lastCall![0]).toEqual({
    entry: { kind: 'open', projectId: 'joined' },
    onClose,
    onOpenDraft,
  });
  blur?.();
});

it('clears stale titles on revocation, offers retry, and reloads on a new grant', async () => {
  jest
    .mocked(linkedLibrary.browse)
    .mockResolvedValueOnce(drafts)
    .mockRejectedValueOnce(new Error('Allow browsing on the other device.'))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(drafts);
  chooseTablet(true);
  const blur = jest.mocked(useScreenFocusEffect).mock.lastCall![0]();
  const changed = jest.mocked(linkedLibrary.subscribe).mock.lastCall![0];
  await Promise.resolve();
  changed('other');
  expect(render()).toContain('Interview');
  changed('paired');
  expect(render()).not.toContain('Interview');
  await Promise.resolve();
  expect(render()).toContain('Allow browsing on the other device.');
  expect(mockButtons.has('devices.project')).toBe(false);
  tap('devices.refresh');
  await Promise.resolve();
  expect(render()).toContain('No Pulses available');
  changed('paired');
  await Promise.resolve();
  expect(render()).toContain('Interview');
  mockSnapshot.devices[0].connected = false;
  expect(render()).toContain('Offline');
  expect(mockButtons.has('devices.project')).toBe(false);
  blur?.();
});

it('cancels an unfinished pull on dismissal and ignores late success', async () => {
  const pull = Promise.withResolvers<string>();
  jest.mocked(linkedLibrary.browse).mockResolvedValueOnce(drafts);
  jest.mocked(linkedLibrary.pull).mockReturnValueOnce(pull.promise);
  chooseTablet(true);
  const blur = jest.mocked(useScreenFocusEffect).mock.lastCall![0]();
  await Promise.resolve();
  render();
  expect(tap('devices.project')).toContain('Cancel');
  tap('back');
  blur?.();
  expect(linkedLibrary.cancel).toHaveBeenCalledWith('paired');
  pull.resolve('late');
  await pull.promise;
  expect(render()).toContain('My Devices');
  expect(SharingScreen).not.toHaveBeenCalled();
});
