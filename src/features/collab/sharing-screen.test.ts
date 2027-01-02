import { expect, it, jest } from '@jest/globals';
import { requireOptionalNativeModule } from 'expo';
import * as Clipboard from 'expo-clipboard';
import React, { createElement, type ReactElement, type ReactNode } from 'react';
import { PermissionsAndroid, Platform, Share } from 'react-native';

import { useScreenFocusEffect } from '@/core/navigation/focus';
import { DraftCard } from '@/features/drafts/draft-card';
import { draftMenuActions } from '@/features/drafts/draft-menu-actions';
import { LibraryCatalogScreen } from '@/features/library-catalog/library-catalog-screen';
import { IncomingProjectCard } from './project-download';
import type { SharedEditorPresence } from './editor-presence';
import { parseManifest } from './replica';
import { seedReplica } from './replica.fixture';
import { sharing } from './sharing';
import { Access, createInvitation } from './sharing-access';
import type { Session } from './sharing-controls';
import { useNearbyOffer } from './use-nearby-offer';
import { parseTime } from './sharing-trim';
import {
  catalogVisibility,
  downloadProgress,
  incomingProjects,
  projectForDraft,
  sharingIssue,
  sharingLabel,
  type SharedProject,
} from './sharing-view';
import { SharingScreen } from './sharing-screen';

// Render the actual screens and their role/availability branches. Only the native controls and
// service boundary are stand-ins. Layout, VoiceOver and keyboard reach need the simulator.
const { renderToStaticMarkup: render } = jest.requireActual<{
  renderToStaticMarkup(el: ReactElement): string;
}>('react-dom/server.node');
const mockButtons = new Map<string, () => void>();
const mockShowToast = jest.fn();
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));
jest.mock('react-native', () => {
  const { createElement: el } = jest.requireActual<typeof import('react')>('react');
  const body = ({ children }: { children: ReactNode }) => children;
  return {
    View: body,
    BackHandler: { addEventListener: jest.fn() },
    KeyboardAvoidingView: body,
    Linking: { openURL: jest.fn() },
    ScrollView: body,
    FlatList: () => null,
    ActivityIndicator: () => null,
    StyleSheet: { create: (s: unknown) => s },
    Platform: { OS: 'ios', select: (s: { ios: unknown }) => s.ios },
    PermissionsAndroid: {
      PERMISSIONS: { ACCESS_FINE_LOCATION: 'android.permission.ACCESS_FINE_LOCATION' },
      RESULTS: { GRANTED: 'granted', NEVER_ASK_AGAIN: 'never_ask_again' },
      requestMultiple: jest.fn(),
    },
    Share: { share: jest.fn() },
    useWindowDimensions: () => ({ width: 375, height: 667, fontScale: 1 }),
    TextInput: ({
      testID,
      value,
      autoComplete,
    }: {
      testID: string;
      value: string;
      autoComplete?: string;
    }) => el('input', { id: testID, defaultValue: value, autoComplete }),
    Pressable: ({
      testID,
      children,
      disabled,
      onPress,
    }: {
      testID: string;
      children: ReactNode;
      disabled: boolean;
      onPress: () => void;
    }) => {
      if (testID && !disabled) mockButtons.set(testID, onPress);
      return el('button', { id: testID, disabled }, children);
    },
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock('@/core/navigation/focus', () => ({ useScreenFocusEffect: jest.fn() }));
jest.mock('expo-localization', () => ({ getCalendars: () => [] }));
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn() }));
jest.mock('expo', () => {
  const native = {
    wifiAwareSupported: jest.fn(() => false),
    pairWifiAware: jest.fn(),
    wifiAwarePermissions: jest.fn(() => null),
    refreshNearby: jest.fn(),
  };
  return { requireOptionalNativeModule: () => native };
});
jest.mock('./use-nearby-offer', () => ({
  nearbyOffersAvailable: true,
  useNearbyOffer: jest.fn(() => ({ available: true, state: { kind: 'idle' } })),
}));
jest.mock('expo-constants', () => ({ expoConfig: { scheme: 'pulsenearby' } }));
jest.mock('@/hooks/use-theme', () => ({ useTheme: () => ({}) }));
jest.mock('@/components/icon', () => ({ Icon: () => null }));
jest.mock('@/components/themed-view', () => ({
  ThemedView: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/components/themed-text', () => ({
  ThemedText: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/components/primary-button', () => ({
  PrimaryButton: ({
    label,
    accessibilityRole,
    disabled,
    testID,
    onPress,
  }: {
    label: string;
    accessibilityRole?: string;
    disabled: boolean;
    testID: string;
    onPress: () => void;
  }) => {
    if (!disabled) mockButtons.set(testID, onPress);
    return jest
      .requireActual<typeof import('react')>('react')
      .createElement('button', { id: testID, role: accessibilityRole, disabled }, label);
  },
}));
jest.mock('@/components/progress-ring', () => ({ ProgressRing: () => null }));
jest.mock('@/components/project-thumbnail', () => ({
  ProjectThumbnail: () => null,
  ProjectCover: ({ image }: { image?: { uri: string } }) => image?.uri ?? null,
}));
jest.mock('@/hooks/use-thumbnail', () => ({ useThumbnail: (uri?: string) => uri && { uri } }));
const mockPreview = jest.fn<() => string | null | undefined>(() => null);
jest.mock('@/features/editor/use-title-card-preview', () => ({
  useTitleCardPreview: () => mockPreview(),
}));
jest.mock('@/db/drafts', () => ({ draftDisplayName: (name: string) => name }));
jest.mock('@/features/upload/core/use-uploads', () => ({
  useDraftUploadState: () => ({ status: 'idle' }),
  usePlaybackLinkAt: (id: string | null) =>
    id === 'published' ? { url: 'https://example.test', shareable: true, expiresAt: null } : null,
}));
jest.mock('@/features/upload/core/phase-label', () => ({}));
jest.mock('@/features/upload/pairing/link-actions', () => ({}));
jest.mock('@/features/upload/core/upload-manager', () => ({}));
jest.mock('./sharing', () => ({
  sharing: {
    subscribe: jest.fn(),
    available: true,
    savedName: jest.fn<() => string | undefined>(),
    editorPresence: jest.fn(),
    membershipName: jest.fn(() => ''),
    localBeatId: (id: string, beat: string) => id + '-' + beat,
    getSnapshot: () => ({ projects: [], current: null, joining: false, error: null }),
    invite: async () =>
      'pulsecam://nearby#1.' + 'a'.repeat(32) + '.' + 'b'.repeat(64) + '.' + (Date.now() + 60_000),
  },
}));

const noop = () => {};
const session: Session = {
  id: 'pulse',
  role: 'owner',
  owner: 'Olivia',
  host: 'Olivia’s iPhone',
  hosting: true,
  left: false,
  ownerConnected: false,
  status: 'Hosting',
  peers: [{ channel: 'abc', name: 'Sam', role: 'editor', connected: true }],
  canUndo: false,
  canRedo: false,
  revision: parseManifest(seedReplica().save().yaml),
};
const access = (changes: Partial<Session> = {}) =>
  render(
    createElement(Access, { session: { ...session, ...changes }, onBack: noop, onLeave: noop }),
  );

it('keeps the optional playback link and draft options outside the card’s press target', () => {
  const props = {
    id: 'd',
    name: 'Interview',
    hasTitleCard: false,
    segmentCount: 2,
    durationMs: 3000,
    lastModified: 1,
    now: 2,
    onPausedPress: noop,
    menu: () => createElement('button', { id: 'drafts.options' }, 'Draft options'),
  };
  const plain = render(createElement(DraftCard, props));
  expect(plain).toContain('</button><button id="drafts.options">');
  const shared = render(
    createElement(DraftCard, { ...props, sharingLabel: 'Shared · Owner · Olivia' }),
  );
  expect(shared).toContain('Shared · Owner · Olivia');
  const uploaded = render(
    createElement(DraftCard, { ...props, id: 'published', uploadStatus: 'uploaded' }),
  );
  expect(uploaded).toContain('</button><button></button><button id="drafts.options">');
  expect(render(createElement(DraftCard, { ...props, selectionMode: true }))).not.toContain(
    'drafts.options',
  );
  const editing = render(createElement(DraftCard, { ...props, editing: true }));
  expect(editing).toContain('<input');
  expect(editing).not.toContain('drafts.options');
});

it('shows the saved Home cover and restores the first beat if the card is cut or cleared', () => {
  const card = (hasTitleCard: boolean) =>
    render(
      createElement(DraftCard, {
        id: 'd',
        name: 'Demo',
        segmentCount: 2,
        durationMs: 3000,
        lastModified: 1,
        now: 2,
        firstSegmentThumbnail: 'opening.jpg',
        hasTitleCard,
        onPausedPress: noop,
      }),
    );
  mockPreview.mockReturnValueOnce('saved.jpg');
  expect(card(true)).toContain('saved.jpg');
  expect(card(true)).toContain('opening.jpg');
  expect(card(false)).toContain('opening.jpg');
});

it('offers collaboration on unlocked drafts separately from sharing a playback link', () => {
  const collaborate = jest.fn();
  const props = {
    draftId: 'd',
    uploading: false,
    playbackLink: { url: 'https://example.test', expiresAt: null, shareable: true },
    onRename: noop,
    onDelete: noop,
    onDuplicate: noop,
  };
  expect(draftMenuActions(props).some((a) => a.key === 'collaborate')).toBe(false);
  const enabled = { ...props, onCollaborate: collaborate };
  const linked = draftMenuActions({ ...enabled, shared: true });
  expect(linked.find((action) => action.key === 'player')?.label).toBe('Player');
  expect(linked.find((action) => action.key === 'collaborate')?.label).toBe('Sharing');
  expect(linked.some((action) => action.key === 'delete')).toBe(false);
  expect(draftMenuActions({ ...enabled, uploading: true }).map((a) => a.key)).toEqual([
    'cancel-upload',
  ]);
  draftMenuActions(enabled)
    .find((a) => a.key === 'collaborate')
    ?.onPress();
  expect(collaborate).toHaveBeenCalledTimes(1);
});

it('offers only recovery on a damaged Home draft while retaining the upload lock', () => {
  const props = {
    draftId: 'local',
    uploading: false,
    shared: true,
    playbackLink: null,
    onRecover: jest.fn(),
    onRename: noop,
    onCollaborate: noop,
    onDelete: noop,
    onDuplicate: noop,
  };
  const actions = draftMenuActions(props);
  expect(actions.map((a) => a.key)).toEqual(['recover']);
  actions[0].onPress();
  expect(props.onRecover).toHaveBeenCalledTimes(1);
  expect(draftMenuActions({ ...props, uploading: true }).map((a) => a.key)).toEqual([
    'cancel-upload',
  ]);
});

it('refreshes the library on entry and handles Android Back only while focused', () => {
  const { BackHandler } = jest.requireMock<typeof import('react-native')>('react-native');
  const refresh = jest.fn();
  const onClose = jest.fn();
  const remove = jest.fn();
  const listen = jest.mocked(BackHandler.addEventListener);
  listen.mockReturnValueOnce({ remove });
  render(
    createElement(LibraryCatalogScreen, {
      catalog: { data: null, refresh, refreshing: false, failed: false },
      onClose,
    }),
  );

  const focus = jest.mocked(useScreenFocusEffect).mock.lastCall![0];
  const blur = focus();
  expect(refresh).toHaveBeenCalledTimes(1);
  const [event, back] = listen.mock.lastCall!;
  expect(event).toBe('hardwareBackPress');
  expect(back({ type: event, timeStamp: 1 })).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
  blur?.();
  expect(remove).toHaveBeenCalledTimes(1);
});

it('keeps Join reachable in an empty library and shows explicit consent before sharing footage', () => {
  const library = render(
    createElement(LibraryCatalogScreen, {
      catalog: { data: null, refresh: noop, refreshing: false, failed: false },
      onClose: noop,
      onSharedPulses: noop,
    }),
  );
  expect(library).toContain('id="library.shared"');
  expect(library.indexOf('All beats</button>')).toBeLessThan(
    library.indexOf('Shared Pulses</button>'),
  );
  expect(library.indexOf('Shared Pulses</button>')).toBeLessThan(
    library.indexOf('On disk</button>'),
  );
  const props = { onClose: noop, onOpenDraft: noop };
  expect(render(createElement(SharingScreen, { ...props, entry: { kind: 'list' } }))).toContain(
    '>Join</button>',
  );
  const setup = render(
    createElement(SharingScreen, {
      ...props,
      entry: { kind: 'create', draftId: 'd', title: 'Interview' },
    }),
  );
  expect(setup).toContain('same timeline');
  expect(setup).not.toContain('independent shared Pulse');
  expect(setup).toContain('keep copies even after sharing ends');
  expect(setup).toContain('Upload details stay private');
  expect(setup).toContain('Publishing a video shares the finished cut without its edit history');
  expect(setup).not.toContain('previous undo history and upload details stay private');
  expect(setup).toContain(
    'id="sharing.consent">I agree to share all saved edit history, text and original recordings, including footage I deleted or trimmed out.',
  );
  expect(setup).toContain('id="sharing.primary" disabled="">Invite editor');
});

it('allows only the hosting owner to issue credentials and only owners to revoke access', () => {
  expect(access()).toContain('id="sharing.invite">');
  expect(access()).toContain('id="sharing.offerNearby">');
  expect(access()).toContain('id="sharing.mac">');
  expect(access()).toContain('Revoke access');
  expect(access()).toContain('End sharing');
  expect(access({ hosting: false })).toContain('id="sharing.invite" disabled=""');
  expect(access({ hosting: false })).toContain('id="sharing.offerNearby" disabled=""');
  const editor = access({ role: 'editor', hosting: false });
  expect(editor).toContain('Leave Pulse');
  expect(editor).not.toContain('End sharing');
  expect(editor).not.toMatch(
    /Invite editor|Link my Mac|Revoke access|Host on this device|Offer nearby/,
  );
  const linked = access({ role: 'host' });
  expect(linked).toContain('Reconnect to the owner');
  expect(access({ role: 'host', ownerConnected: true })).not.toContain('Reconnect to the owner');
  expect(linked).not.toMatch(/Invite editor|Link my Mac|Revoke access|Offer nearby/);
});

it('shows the live editor separately from device permissions and jumps only to a mapped frame', () => {
  const peer = {
    id: 'm',
    name: 'Maya',
    color: '#79DFCF',
    initial: 'M',
    beatId: session.revision.beats[0].id,
    assetId: session.revision.beats[0].assetId,
    focus: { activity: 'trimming' as const, clipId: 'local-beat', sourceMs: 200 },
  };
  const done = jest.fn();
  const jump = jest.fn(() => true);
  const presence: SharedEditorPresence = {
    port: {
      getSnapshot: () => [peer],
      subscribe: () => noop,
      registerTimeline: () => noop,
      setLocal: noop,
    },
    getSnapshot: () => [peer],
    getEvents: () => [{ name: 'Maya', id: 'e1', action: 'joined', at: 100 }],
    resolve: () => 12400,
    jump,
  };
  const screen = (changes: Partial<Session> = {}) =>
    render(
      createElement(Access, {
        session: { ...session, ...changes },
        fromEditor: true,
        presence,
        onBack: done,
        onLeave: noop,
      }),
    );
  const page = screen();
  expect(page).toContain('Here now');
  expect(page).toContain('Maya joined');
  expect(page).toContain('Trimming · A');
  expect(page).toContain('Go to 0:12.4');
  expect(page).toContain('Manage access');
  expect(page).not.toMatch(/Revoke access|Linked host|Sam/);
  mockButtons.get('sharing.jump')!();
  expect(jump).toHaveBeenCalledWith('m');
  expect(done).toHaveBeenCalledTimes(1);
  presence.resolve = () => null;
  expect(screen()).not.toContain('sharing.jump');
  presence.resolve = () => 12400;
  peer.assetId = 'replaced';
  expect(screen()).not.toContain('Trimming · A');
  expect(screen()).not.toContain('sharing.jump');
  expect(screen({ left: true })).not.toContain('Here now');
  expect(screen({ recovered: true })).not.toContain('Here now');
  const beat = session.revision.beats[0];
  const revision = {
    ...session.revision,
    beats: [{ ...beat, conflicts: [{ id: 'a', startMs: 100, endMs: 900, observed: [] }] }],
  };
  expect(screen({ revision })).toContain('Choose trim');
});

it('opens the syncing guide from Sharing and reports a failed browser handoff', async () => {
  const { Linking } = jest.requireMock<typeof import('react-native')>('react-native');
  const open = jest.mocked(Linking.openURL);
  open.mockRejectedValueOnce(new Error('No browser'));
  expect(access()).toContain('id="sharing.syncingGuide" role="link">Learn more about syncing');
  mockButtons.get('sharing.syncingGuide')!();
  await new Promise(setImmediate);
  expect(open).toHaveBeenCalledWith(
    'https://github.com/mieweb/pulse/blob/main/docs/persistence.md#edit-a-pulse-together',
  );
  expect(mockShowToast).toHaveBeenCalledWith({
    kind: 'error',
    title: 'Couldn’t open the syncing guide',
  });
});

it('explains how to sync later before leaving, including during the first download', () => {
  // The static renderer cannot follow a tap, so start Access on its leave confirmation.
  const panel = jest.spyOn(React, 'useState');
  const confirm = (hasDraft: boolean) => {
    panel.mockReturnValueOnce([{ kind: 'leave' }, noop]);
    return render(
      createElement(Access, {
        session: { ...session, role: 'editor', hosting: false },
        hasDraft,
        onBack: noop,
        onLeave: noop,
      }),
    );
  };
  try {
    const ready = confirm(true);
    expect(ready).toContain('unsent edits stay on this device and won’t sync again');
    expect(ready).toContain('To sync later, tap Cancel and reconnect to a host');
    expect(ready).toContain('sharing.syncingGuide');
    expect(ready).toContain('id="sharing.back">Cancel');
    expect(ready).toContain('id="sharing.primary">Leave Pulse');
    const incomplete = confirm(false);
    expect(incomplete).toContain('the download will stop');
    expect(incomplete).toContain('To sync later, tap Cancel');
    expect(incomplete).not.toContain('unsent edits');
  } finally {
    panel.mockRestore();
  }
});

it('removes membership controls after revocation and on recovery', () => {
  const local = access({ role: 'editor', left: true, hosting: false, status: 'Sharing ended' });
  expect(local).toContain('keep editing your private copy');
  expect(local).not.toMatch(/Copy to drafts|Invite editor|Revoke access|Leave Pulse|Stop hosting/);
  const recovered = access({ left: true, recovered: true });
  expect(recovered).toContain('Recovery required');
  expect(recovered).toContain('Save private draft');
  expect(recovered).toContain('leaves the shared files untouched');
  expect(recovered).not.toMatch(/Invite editor|Revoke access|Leave Pulse|Stop hosting/);
});

it('offers trim resolution in Sharing without a separate timeline', () => {
  const beat = session.revision.beats[0];
  const revision = {
    ...session.revision,
    beats: [{ ...beat, conflicts: [{ id: 'a', startMs: 100, endMs: 900, observed: [] }] }],
  };
  const markup = access({ revision });
  expect(markup).toContain('Choose a trim before exporting');
  expect(markup).toContain('id="sharing.primary">Choose trim</button>');
  expect(access()).not.toContain('>Choose trim</button>');
  expect(markup).not.toMatch(/Copy to drafts|Add video|Undo/);
});

const project: SharedProject = {
  id: session.id,
  draftId: 'local',
  owner: 'Olivia',
  role: 'editor',
  title: 'Interview',
  left: false,
  waiting: false,
  conflicts: false,
  status: 'Waiting for a host',
};

const downloading: SharedProject = {
  ...project,
  draftId: undefined,
  waiting: true,
  activity: 'Syncing',
  download: { total: 3, completed: 1, active: { received: 128, total: 512 } },
};

it('shows a joined project on Home through the handoff to the real draft, never as another draft', () => {
  const other = { ...downloading, id: 'next' };
  const projects = [
    downloading,
    { ...downloading, id: 'ended', left: true },
    { ...downloading, id: 'damaged', recovered: true },
    other,
  ];
  expect(incomingProjects(projects, [])).toEqual([downloading, other]);
  const unrelated = { id: 'unrelated' };
  expect(incomingProjects([project], [unrelated])).toEqual([project]);
  const drafts = [unrelated, { id: 'local' }];
  expect(incomingProjects([project, other], drafts)).toEqual([other]);
  expect(incomingProjects([{ ...downloading, draftId: 'local' }], drafts)).toEqual([]);
  expect(projectForDraft([project], 'local')).toBe(project);
});

it('shows real file progress on the incoming card and opens details without draft actions', () => {
  const open = jest.fn();
  const card = (p: SharedProject) =>
    render(createElement(IncomingProjectCard, { project: p, onPress: open }));
  const markup = card(downloading);
  expect(markup).toContain('Interview');
  expect(markup).toContain('Owned by Olivia');
  expect(markup).toContain('Downloading file 2 of 3 · 25%');
  expect(sharingLabel(downloading)).toContain('Downloading file 2 of 3 · 25%');
  expect(sharingIssue(downloading)).toBe('Waiting for media');
  expect(markup).not.toContain('drafts.card');
  mockButtons.get('drafts.incoming')!();
  expect(open).toHaveBeenCalledTimes(1);
  const failed = card({ ...downloading, error: 'Sync failed' });
  expect(failed).toContain('Sync error');
  expect(failed).not.toContain('25%');
  expect(card({ ...downloading, download: undefined })).toContain('Preparing timeline');
});

it('distinguishes waiting, unknown size, one file and verification from completion', () => {
  const download = { total: 3, completed: 1 };
  expect(downloadProgress({ activity: 'Offline', download }).label).toBe(
    'Waiting for a host · 1 of 3 ready',
  );
  expect(downloadProgress({ activity: 'Syncing', download }).label).toBe(
    'Waiting for recordings · 1 of 3 ready',
  );
  const single = (received: number, total: number) =>
    downloadProgress({ download: { total: 1, completed: 0, active: { received, total } } });
  expect(single(0, 0)).toEqual({ label: 'Downloading file' });
  expect(single(128, 1024)).toEqual({ label: 'Downloading file · 12%', value: 12 });
  expect(single(9999, 10000).value).toBe(99);
});

it('opens the same editor at the mapped clip after the first local media is ready', () => {
  const onOpenDraft = jest.fn();
  const snapshot = jest.spyOn(sharing, 'getSnapshot');
  const effects: (() => void)[] = [];
  // The server renderer skips effects. Run the handoff effects twice to check that a
  // second store notification cannot push a second editor.
  const effect = jest.spyOn(React, 'useEffect').mockImplementation((setup) => {
    effects.push(setup);
  });
  const open = (current: SharedProject) => {
    snapshot.mockReturnValue({
      current: {
        ...session,
        revision: { ...session.revision, title: current.title },
        recovered: current.recovered,
        left: current.left,
        activity: current.activity,
        download: current.download,
      },
      projects: [current],
      error: null,
      joining: false,
    });
    const markup = render(
      createElement(SharingScreen, {
        entry: { kind: 'open', projectId: session.id, beatId: 'A' },
        onOpenDraft,
        onClose: noop,
      }),
    );
    for (const setup of effects.splice(0)) {
      setup();
      setup();
    }
    return markup;
  };
  try {
    const inProgress = open(downloading);
    expect(inProgress).toContain('Interview');
    expect(inProgress).toContain('Downloading file 2 of 3 · 25%');
    expect(inProgress).toContain('follow progress on Home');
    expect(inProgress).not.toContain('before export');
    expect(open({ ...downloading, download: { total: 3, completed: 1 } })).toContain(
      'Waiting for recordings',
    );
    expect(open({ ...downloading, download: undefined })).toContain('Preparing timeline');
    expect(onOpenDraft).not.toHaveBeenCalled();
    expect(open({ ...project, left: true, recovered: true })).toContain('Save private draft');
    expect(onOpenDraft).not.toHaveBeenCalled();
    expect(open(project)).not.toContain('Copy to drafts');
    expect(onOpenDraft).toHaveBeenCalledTimes(1);
    expect(onOpenDraft).toHaveBeenCalledWith('local', 'pulse-A');
  } finally {
    snapshot.mockRestore();
    effect.mockRestore();
  }
});

it('prefers the current membership and distinguishes offline editing from blocked export', () => {
  const old = { ...project, id: 'previous', left: true };
  expect(projectForDraft([old, project], 'local')).toBe(project);
  expect(projectForDraft([old, project], 'other')).toBeUndefined();
  expect(sharingLabel(project)).toBe('Shared · Owned by Olivia');
  expect(sharingLabel({ ...project, role: 'owner', activity: 'Hosting' })).toBe(
    'Hosting · You own this',
  );
  expect(sharingLabel(old)).toContain('Private');
  const local = { id: project.draftId! };
  expect(catalogVisibility([old, project], [old, project, local])).toEqual({
    sharedIds: new Set([project.id]),
    hiddenBeatProjects: new Set([local.id, old.id]),
  });
  expect(catalogVisibility([project], [local]).hiddenBeatProjects.size).toBe(0);
  expect(sharingIssue(project)).toBeNull();
  expect(sharingIssue({ ...project, waiting: true })).toBe('Waiting for media');
  expect(sharingIssue({ ...project, conflicts: true })).toBe('Choose a trim');
  expect(sharingIssue({ ...project, error: 'Couldn’t save' })).toBe('Sync error');
  expect(sharingIssue({ ...old, error: 'Revoked' })).toBeNull();
});

it('suggests the same editable name for sharing and joining without accepting on the user’s behalf', async () => {
  const { code } = await createInvitation('editor');
  const props = { onClose: noop, onOpenDraft: noop };
  const join = () =>
    render(createElement(SharingScreen, { ...props, entry: { kind: 'join', invitation: code } }));
  jest.mocked(sharing.membershipName).mockReturnValueOnce('Olivia');
  expect(join()).toContain('value="Olivia"');
  jest.mocked(sharing.savedName).mockReturnValueOnce('Zoë 李').mockReturnValueOnce('Zoë 李');
  const ready = join();
  expect(ready).toContain('value="Zoë 李"');
  expect(ready).toContain('autoComplete="name"');
  expect(ready).toContain('id="sharing.primary">Join');
  expect(ready).not.toContain(code);
  const create = render(
    createElement(SharingScreen, {
      ...props,
      entry: { kind: 'create', draftId: 'private', title: 'Another draft' },
    }),
  );
  expect(create).toContain('value="Zoë 李"');
  expect(create).toContain('id="sharing.primary" disabled="">Invite editor');
});

it('prepares the right build’s private link, asks to join and never displays the credential', async () => {
  const invitation = await createInvitation('editor');
  expect(invitation.code).toMatch(/^pulsenearby:\/\/nearby#/);
  const join = (code: string) =>
    render(
      createElement(SharingScreen, {
        entry: { kind: 'join', invitation: code },
        onClose: noop,
        onOpenDraft: noop,
      }),
    );
  const ready = join(invitation.code);
  expect(ready).toContain('Private invitation ready');
  expect(ready).toContain('can include earlier edits and deleted or trimmed footage');
  expect(ready).toContain('id="sharing.primary" disabled="">Join');
  expect(ready).not.toContain(invitation.code);
  expect(ready).not.toContain('sharing.paste');
  expect(join('')).toContain('sharing.paste');
  expect(join('pulsenearby://nearby#invalid')).toContain('sharing.paste');
  expect(join('pulsenearby://nearby#invalid')).toContain(
    'Paste a complete private Pulse invitation',
  );
});

type Nearby = ReturnType<typeof useNearbyOffer>;

function mockNearby(state: Nearby['state']) {
  mockButtons.clear();
  const nearby = {
    available: true,
    state,
    getSnapshot: () => state,
    subscribe: () => noop,
    browse: jest.fn<Nearby['browse']>(),
    stop: jest.fn<Nearby['stop']>(),
    offer: jest.fn<Nearby['offer']>(),
    request: jest.fn<Nearby['request']>(),
    approve: jest.fn<Nearby['approve']>(),
    decline: jest.fn<Nearby['decline']>(),
  };
  jest.mocked(useNearbyOffer).mockReturnValueOnce(nearby);
  return nearby;
}

it('sends the private invitation as text to the Android share sheet', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    const initialInvitation = await createInvitation('editor');
    mockNearby({ kind: 'idle' });
    render(createElement(Access, { session, initialInvitation, onBack: noop, onLeave: noop }));
    mockButtons.get('sharing.primary')!();
    expect(Share.share).toHaveBeenCalledWith({ message: initialInvitation.code });
  } finally {
    os.restore();
  }
});

it('offers immediately from the editor invitation footer without exposing the private link', async () => {
  const initialInvitation = await createInvitation('editor');
  const idle = mockNearby({ kind: 'idle' });
  const markup = render(
    createElement(Access, { session, initialInvitation, onBack: noop, onLeave: noop }),
  );
  expect(markup).toContain('sharing.copy');
  expect(markup).not.toContain(initialInvitation.code);
  expect(markup).toContain('value="Olivia"');
  expect(markup).toContain('anyone nearby or on this network');
  expect(markup).toContain('project title stays private');
  expect(markup).toContain('Editors can keep copies of original recordings and text');
  expect(markup).toContain('can include earlier edits and deleted or trimmed footage');
  expect(markup).toContain(
    'id="sharing.back">Done</button><button id="sharing.primary">Share privately</button><button id="sharing.offerNearby">Offer nearby</button>',
  );
  expect(idle.offer).not.toHaveBeenCalled();
  mockButtons.get('sharing.offerNearby')!();
  expect(idle.offer).toHaveBeenCalledTimes(1);
  expect(idle.offer).toHaveBeenCalledWith(session.id, session.owner);
  expect(idle.approve).not.toHaveBeenCalled();
});

it('keeps private sharing independent of nearby availability and public names', async () => {
  const invite = async (role: 'editor' | 'host', changes: Partial<Session> = {}) =>
    render(
      createElement(Access, {
        session: { ...session, ...changes },
        initialInvitation: await createInvitation(role),
        onBack: noop,
        onLeave: noop,
      }),
    );
  const mac = await invite('host');
  expect(mac).toContain('Share privately');
  expect(mac).not.toMatch(/sharing.offerNearby|sharing.offerName/);
  mockNearby({ kind: 'idle' }).available = false;
  const unavailable = await invite('editor');
  expect(unavailable).toContain('Share privately');
  expect(unavailable).not.toMatch(/sharing.offerNearby|sharing.offerName/);
  const invalid = await invite('editor', { owner: '  ' });
  expect(invalid).toContain('id="sharing.offerNearby" disabled=""');
  expect(invalid).toContain('id="sharing.primary">Share privately');
  expect(await invite('editor', { hosting: false })).not.toContain('sharing.offerNearby');
});

it('starts from Sharing in one tap and waits for an explicit restart after an offer ends', () => {
  const idle = mockNearby({ kind: 'idle' });
  expect(access()).toContain('Name visible nearby');
  expect(idle.offer).not.toHaveBeenCalled();
  mockButtons.get('sharing.offerNearby')!();
  expect(idle.offer).toHaveBeenCalledWith(session.id, session.owner);
  const ended = mockNearby({ kind: 'ended' });
  expect(access()).toContain('The offer ended');
  expect(ended.offer).not.toHaveBeenCalled();
  mockButtons.get('sharing.primary')!();
  expect(ended.offer).toHaveBeenCalledWith(session.id, session.owner);
});

it('lets the owner stop an offer and requires explicit code matching before sending access', () => {
  const waiting = mockNearby({ kind: 'offering' });
  expect(access()).toContain('Stop offering');
  expect(mockButtons.has('sharing.primary')).toBe(false);
  mockButtons.get('sharing.back')!();
  expect(waiting.stop).toHaveBeenCalledTimes(1);

  const request = mockNearby({ kind: 'request', code: '015689', name: 'Sam' });
  const review = access();
  expect(review).toContain('Sam wants to edit');
  expect(review).toContain('Editors can keep copies of original recordings and text');
  expect(review).toContain('can include earlier edits and deleted or trimmed footage');
  expect(review).toContain('015689');
  expect(review).toContain('Decline');
  expect(review).toContain('Codes match');
  expect(request.approve).not.toHaveBeenCalled();
  mockButtons.get('sharing.back')!();
  expect(request.decline).toHaveBeenCalledTimes(1);
  expect(request.approve).not.toHaveBeenCalled();
  const next = mockNearby({ kind: 'request', code: '483621', name: 'Sam' });
  access();
  mockButtons.get('sharing.primary')!();
  expect(next.approve).toHaveBeenCalledTimes(1);
});

const join = (invitation?: string) =>
  render(
    createElement(SharingScreen, {
      entry: { kind: 'join', invitation },
      onClose: noop,
      onOpenDraft: noop,
    }),
  );

const aware = requireOptionalNativeModule<{
  wifiAwareSupported: jest.Mock<() => boolean>;
  pairWifiAware: jest.Mock<(publish: boolean) => Promise<void>>;
  wifiAwarePermissions: jest.Mock<() => string[] | null>;
  refreshNearby: jest.Mock;
}>('PulseNearby')!;

it('opens Apple pairing only on request, with complementary roles on invites, offers and reconnects', async () => {
  expect(access()).not.toContain('sharing.wifiAware');
  expect(join()).not.toContain('sharing.wifiAware');
  const initialInvitation = await createInvitation('editor');
  aware.wifiAwareSupported.mockReturnValue(true);
  try {
    const nearby = mockNearby({ kind: 'idle' });
    const invite = render(
      createElement(Access, { session, initialInvitation, onBack: noop, onLeave: noop }),
    );
    expect(invite).toContain('id="sharing.wifiAware">Pair as host');
    expect(aware.pairWifiAware).not.toHaveBeenCalled();
    mockButtons.get('sharing.wifiAware')!();
    expect(aware.pairWifiAware).toHaveBeenLastCalledWith(true);
    expect(nearby.offer).not.toHaveBeenCalled();
    expect(nearby.approve).not.toHaveBeenCalled();
    expect(access()).toContain('id="sharing.wifiAware">Pair as host');
    expect(access({ role: 'editor', hosting: false })).toContain(
      'id="sharing.wifiAware">Pair with host',
    );
    expect(access({ hosting: false })).not.toContain('sharing.wifiAware');
    const mac = render(
      createElement(Access, {
        session,
        initialInvitation: await createInvitation('host'),
        onBack: noop,
        onLeave: noop,
      }),
    );
    expect(mac).not.toContain('sharing.wifiAware');
    for (const code of [undefined, initialInvitation.code]) {
      const browsing = mockNearby({ kind: 'browsing', offers: [] });
      expect(join(code)).toContain('id="sharing.wifiAware">Pair with host');
      mockButtons.get('sharing.wifiAware')!();
      expect(aware.pairWifiAware).toHaveBeenLastCalledWith(false);
      expect(browsing.request).not.toHaveBeenCalled();
    }
    expect(aware.pairWifiAware).toHaveBeenCalledTimes(3);
  } finally {
    aware.wifiAwareSupported.mockReturnValue(false);
  }
});

it('asks only for missing Android permissions on tap and refreshes only with a full grant', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  const request = jest.mocked(PermissionsAndroid.requestMultiple);
  const wifi = 'android.permission.NEARBY_WIFI_DEVICES';
  const fine = 'android.permission.ACCESS_FINE_LOCATION';
  const coarse = 'android.permission.ACCESS_COARSE_LOCATION';
  try {
    expect(join()).not.toContain('sharing.wifiAware');
    aware.wifiAwarePermissions.mockReturnValueOnce([]);
    expect(access()).not.toContain('sharing.wifiAware');
    aware.wifiAwarePermissions.mockReturnValueOnce([coarse, fine]);
    const nearby = mockNearby({ kind: 'idle' });
    expect(access()).toContain('Allow Location access');
    expect(request).not.toHaveBeenCalled();
    request.mockImplementationOnce(
      async () =>
        ({ [fine]: 'denied', [coarse]: 'granted' }) as Awaited<ReturnType<typeof request>>,
    );
    mockButtons.get('sharing.wifiAware')!();
    await new Promise(setImmediate);
    expect(request).toHaveBeenCalledWith([coarse, fine]);
    expect(nearby.offer).not.toHaveBeenCalled();
    expect(aware.refreshNearby).not.toHaveBeenCalled();
    for (const result of ['never_ask_again', 'granted'] as const) {
      aware.wifiAwarePermissions.mockReturnValueOnce([wifi]);
      const markup = join();
      expect(markup).toContain('Enable Wi-Fi Aware');
      expect(markup).toContain('Allow Nearby devices access');
      expect(markup).toContain('sharing.paste');
      request.mockResolvedValueOnce({ [wifi]: result } as Awaited<ReturnType<typeof request>>);
      mockButtons.get('sharing.wifiAware')!();
      await new Promise(setImmediate);
      expect(request).toHaveBeenLastCalledWith([wifi]);
      expect(aware.refreshNearby).toHaveBeenCalledTimes(result === 'granted' ? 1 : 0);
    }
  } finally {
    os.restore();
  }
});

it('browses only without an incoming link, requires a name, and requests the tapped offer', async () => {
  const state = { kind: 'browsing', offers: [{ id: 'opaque-id', name: 'Olivia' }] } as const;
  const effects: (() => void)[] = [];
  const effect = jest.spyOn(React, 'useEffect').mockImplementation((setup) => {
    effects.push(setup);
  });
  try {
    const direct = mockNearby(state);
    expect(join((await createInvitation('editor')).code)).not.toContain('Nearby offers');
    effects.splice(0).forEach((setup) => setup());
    expect(direct.browse).not.toHaveBeenCalled();
    const empty = mockNearby(state);
    expect(join()).toContain('id="sharing.offer" disabled=""');
    effects.splice(0).forEach((setup) => setup());
    expect(empty.browse).toHaveBeenCalledTimes(1);
    expect(empty.request).not.toHaveBeenCalled();
  } finally {
    effect.mockRestore();
  }
  const nearby = mockNearby({
    kind: 'browsing',
    offers: [...state.offers, { id: 'second-id', name: 'Parker' }],
  });
  jest.mocked(sharing.savedName).mockReturnValueOnce('  Sam  ');
  const markup = join();
  expect(markup).toContain('Olivia');
  expect(markup).not.toContain('Parker');
  expect(markup).toContain('sharing.moreOffers');
  expect(markup).toContain('sharing.paste');
  expect(markup).not.toContain('opaque-id');
  expect(nearby.request).not.toHaveBeenCalled();
  mockButtons.get('sharing.offer')!();
  expect(nearby.request).toHaveBeenCalledWith('opaque-id', 'Sam', expect.any(Function));
});

it('stops browsing for a pasted invitation and keeps nearby cancellation available during verification', async () => {
  const browse = mockNearby({ kind: 'browsing', offers: [] });
  jest
    .mocked(Clipboard.getStringAsync)
    .mockResolvedValueOnce((await createInvitation('editor')).code);
  join();
  mockButtons.get('sharing.paste')!();
  await new Promise(setImmediate);
  expect(browse.stop).toHaveBeenCalledTimes(1);
  const request = mockNearby({ kind: 'verify', code: '015689' });
  const review = join();
  expect(review).toContain('015689');
  expect(review).toContain('Waiting for approval');
  expect(review).not.toMatch(/sharing.paste|sharing.name|sharing.primary/);
  mockButtons.get('sharing.back')!();
  expect(request.stop).toHaveBeenCalledTimes(1);

  const declined = mockNearby({ kind: 'declined' });
  const retry = join();
  expect(retry).toContain('The owner declined');
  expect(retry).toContain('sharing.paste');
  mockButtons.get('sharing.browseAgain')!();
  expect(declined.browse).toHaveBeenCalledTimes(1);
});

it('keeps fractional proposal endpoints exact and validates each edited endpoint separately', () => {
  expect(parseTime('1.2005', 1200.5)).toBe(1200.5);
  expect(parseTime('2.8005', 2800.5)).toBe(2800.5);
  expect(parseTime('1,234', 1200.5)).toBe(1234);
  expect(parseTime('2.8006', 2800.5)).toBeNull();
  const frame = 1000 / 24;
  expect(parseTime(String(frame / 1000), frame)).toBe(frame);
});

it('accepts exact decimal seconds in either notation without rounding or accepting units', () => {
  expect(parseTime('0,005')).toBe(5);
  expect(parseTime(' 11.2 ')).toBe(11200);
  for (const value of ['', '-1', '3.0001', '1e3', '3s', '1.2.3', '9007199254740992'])
    expect(parseTime(value)).toBeNull();
});

it('offers an explicit history upgrade only to the owner of an older share', () => {
  expect(access()).toContain('sharing.history');
  expect(access({ role: 'editor' })).not.toContain('sharing.history');
  expect(access({ role: 'host' })).not.toContain('sharing.history');
  expect(access({ revision: { ...session.revision, activity: [] } })).not.toContain(
    'sharing.history',
  );
});
