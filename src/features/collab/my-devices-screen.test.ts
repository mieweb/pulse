import { beforeEach, expect, it, jest } from '@jest/globals';
import {
  createElement,
  useEffect,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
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
  useEffect: jest.fn(),
}));
let mockVisible: (ids: string[]) => void;
type ListItem = { id: string };
jest.mock('react-native', () => ({
  AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  BackHandler: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  View: ({ children }: { children: ReactNode }) => children,
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  TextInput: ({ value, onChangeText }: ComponentProps<typeof Field>) => {
    mockEditName = onChangeText;
    return value;
  },
  Pressable: ({
    testID,
    onPress,
    disabled,
    children,
  }: {
    testID: string;
    onPress: () => void;
    disabled: boolean;
    children: ReactNode;
  }) => {
    if (!disabled) mockButtons.set(testID, onPress);
    return children;
  },
  FlatList: ({
    data,
    renderItem,
    onViewableItemsChanged,
    ListEmptyComponent,
  }: {
    data: ListItem[];
    renderItem: (row: { item: ListItem }) => ReactElement;
    onViewableItemsChanged: (event: { viewableItems: { item: ListItem }[] }) => void;
    ListEmptyComponent: ReactNode;
  }) => {
    mockVisible = (ids) =>
      onViewableItemsChanged({
        viewableItems: data.filter((item) => ids.includes(item.id)).map((item) => ({ item })),
      });
    const { cloneElement } = jest.requireActual<typeof import('react')>('react');
    return data.length
      ? data.map((item) => cloneElement(renderItem({ item }), { key: item.id }))
      : ListEmptyComponent;
  },
  useWindowDimensions: () => ({ height: 667, fontScale: 1 }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock('expo-image', () => ({
  Image: ({ source, cachePolicy }: { source: { uri: string }; cachePolicy: string }) =>
    `${source.uri} (cache: ${cachePolicy})`,
}));
jest.mock('@/components/icon', () => ({ Icon: ({ name }: { name: string }) => name }));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('@/hooks/use-now', () => ({ useNow: () => 10_000 }));
jest.mock('@/hooks/use-thumbnail', () => ({
  useThumbnail: () => {
    throw new Error('Remote cards must not resolve local files');
  },
}));
jest.mock('@/components/themed-view', () => ({
  ThemedView: ({ children }: { children: ReactNode }) => children,
}));
type Button = { label: string; testID: string; onPress: () => void };
jest.mock('@/components/primary-button', () => ({
  PrimaryButton: ({ label, testID, onPress }: Button) => {
    mockButtons.set(testID, onPress);
    return label;
  },
}));
jest.mock('@/components/button-pair', () => ({
  ButtonPair: ({ primary, secondary }: { primary: Button; secondary: Button }) => {
    mockButtons.set('back', secondary.onPress);
    mockButtons.set(primary.testID, primary.onPress);
    return [secondary.label, primary.label];
  },
}));
jest.mock('expo-localization', () => ({ getCalendars: () => [] }));
jest.mock('expo-device', () => ({ modelName: 'iPhone', deviceName: 'Private full name' }));
jest.mock('@/constants/theme', () => ({
  MaxTextScale: 1.79,
  Spacing: {},
  Radius: {},
  CardShadow: {},
}));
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
  needsSetup?: boolean;
  devices: { id: string; name: string; connected: boolean; allowBrowse: boolean }[];
  error: string | null;
} = { devices: [], error: null };
const mockMac = { id: 'mac', link: 'link', name: 'Studio Mac', connected: true, enabled: true };
let mockMacs: (typeof mockMac)[] = [];
jest.mock('./linked-capture', () => ({
  linkedCapture: { getSnapshot: () => mockMacs },
}));
jest.mock('./device-links', () => ({
  deviceLinks: {
    start: jest.fn(),
    unlink: jest.fn(),
    setBrowseAccess: jest.fn(),
    enableExisting: jest.fn(),
    getSnapshot: () => mockSnapshot,
  },
}));
jest.mock('./linked-library', () => ({
  linkedLibrary: {
    browse: jest.fn(),
    thumbnail: jest.fn(),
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
const onMacDisplay = jest.fn();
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
  return renderToStaticMarkup(
    createElement(MyDevicesScreen, { onClose, onOpenDraft, onMacDisplay }),
  );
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
  mockMacs = [];
  mockSnapshot.needsSetup = false;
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
  mockSnapshot.devices = [{ id: 'linked', name: 'Tablet', connected: true, allowBrowse: true }];
  expect(render({ kind: 'sent', linkedId: 'linked' })).toContain('Browse Pulses');
  expect(tap('devices.browseLinked')).toContain('Looking for Pulses');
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
  {
    id: 'a',
    title: 'Interview',
    lastModified: 1,
    segmentCount: 2,
    durationMs: 3000,
    hasThumbnail: true,
  },
  {
    id: 'b',
    title: 'City tour',
    lastModified: 2,
    segmentCount: 1,
    durationMs: 220,
    hasThumbnail: false,
  },
];

it('shows the full Home-style list, searches and hands one pull to normal Sharing', async () => {
  jest.mocked(linkedLibrary.browse).mockResolvedValueOnce(drafts);
  jest.mocked(linkedLibrary.pull).mockResolvedValueOnce('joined');
  expect(chooseTablet(true)).toContain('Looking for Pulses');
  const blur = jest.mocked(useScreenFocusEffect).mock.lastCall![0]();
  await Promise.resolve();
  expect(linkedLibrary.browse).toHaveBeenCalledWith('paired');
  const list = render();
  expect(list).toContain('2 Pulses');
  expect(list).toContain('Interview');
  expect(list).toContain('2 clips · 0:03 · Just now');
  expect(list).toContain('City tour');
  expect(list).toContain('1 clip · 0:01 · Just now');
  expect(list).toContain('video.fill');
  expect(list).not.toContain('More Pulses');
  expect(mockButtons.has('devices.manage')).toBe(true);
  expect(mockButtons.has('devices.refresh')).toBe(true);
  expect(mockButtons.has('back')).toBe(true);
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

it('loads only visible remote covers into memory and ignores stale results', async () => {
  const pending = Promise.withResolvers<string>();
  jest.mocked(linkedLibrary.browse).mockResolvedValueOnce(drafts);
  jest
    .mocked(linkedLibrary.thumbnail)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce('data:image/jpeg;base64,new');
  chooseTablet(true);
  const blur = jest.mocked(useScreenFocusEffect).mock.lastCall![0]();
  await Promise.resolve();
  const runCoverEffects = () =>
    jest
      .mocked(useEffect)
      .mock.calls.slice(-2)
      .map(([effect]) => effect());
  render();
  runCoverEffects();
  expect(linkedLibrary.thumbnail).not.toHaveBeenCalled();
  mockVisible(['a', 'b']);
  render();
  const cleanups = runCoverEffects();
  expect(linkedLibrary.thumbnail).toHaveBeenCalledTimes(1);
  expect(linkedLibrary.thumbnail).toHaveBeenCalledWith('paired', 'a');
  mockVisible([]);
  cleanups.forEach((cleanup) => cleanup?.());
  pending.resolve('data:image/jpeg;base64,old');
  await pending.promise;
  expect(render()).not.toContain('data:image');
  mockVisible(['a']);
  render();
  runCoverEffects();
  await Promise.resolve();
  expect(render()).toContain('data:image/jpeg;base64,new (cache: none)');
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

it('offers setup in My Devices only for an older link and explains access before confirmation', () => {
  mockSnapshot.needsSetup = true;
  expect(render()).toContain('Connect my devices');
  tap('devices.enableExisting');
  expect(deviceLinks.enableExisting).toHaveBeenCalledTimes(1);
  tap('devices.link');
  const confirm = render({ kind: 'verify', code: '123456' });
  expect(confirm).toContain('original recordings');
  expect(confirm).toContain('connect to each other');
});

it('offers the linked Mac display without asking for a project invitation or QR', () => {
  mockSnapshot.devices = [{ ...mockMac, allowBrowse: true }];
  mockMacs = [mockMac];
  expect(render()).toContain('Mac display');
  expect(tap('devices.linked')).toContain('9:16');
  expect(linkedLibrary.browse).not.toHaveBeenCalled();
  expect(onMacDisplay).not.toHaveBeenCalled();
  tap('devices.macDisplay');
  expect(onMacDisplay).toHaveBeenCalledWith(mockMac);
  mockMacs = [{ ...mockMac, enabled: false }];
  expect(render()).toContain('Turn on Remote recording');
  mockMacs = [{ ...mockMac, connected: false }];
  expect(render()).toContain('Offline');
  tap('devices.manage');
  expect(tap('devices.confirmUnlink')).toContain('Mac display access through this link will end');
});

it('explains Mac access before confirmation and opens the new personal link from Device linked', () => {
  tap('devices.link');
  expect(render({ kind: 'verify', code: '109283', confirmed: false })).toContain(
    'record the selected area',
  );
  mockSnapshot.devices = [{ ...mockMac, allowBrowse: true }];
  mockMacs = [mockMac];
  expect(render({ kind: 'sent', linkedId: mockMac.id })).toContain('Mac display');
  expect(onMacDisplay).not.toHaveBeenCalled();
  tap('devices.browseLinked');
  expect(onMacDisplay).toHaveBeenCalledWith(mockMac);
});
