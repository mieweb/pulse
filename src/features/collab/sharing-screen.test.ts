import { expect, it, jest } from '@jest/globals';
import React, { createElement, type ReactElement, type ReactNode } from 'react';

import { DraftCard } from '@/features/drafts/draft-card';
import { draftMenuActions } from '@/features/drafts/draft-menu-actions';
import { LibraryCatalogScreen } from '@/features/library-catalog/library-catalog-screen';
import { parseManifest } from './replica';
import { seedReplica } from './replica.fixture';
import { sharing } from './sharing';
import { Access, createInvitation } from './sharing-access';
import type { Session } from './sharing-controls';
import { parseTime } from './sharing-trim';
import {
  catalogVisibility,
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
jest.mock('react-native', () => {
  const { createElement: el } = jest.requireActual<typeof import('react')>('react');
  const body = ({ children }: { children: ReactNode }) => children;
  return {
    View: body,
    KeyboardAvoidingView: body,
    ScrollView: body,
    FlatList: () => null,
    ActivityIndicator: () => null,
    StyleSheet: { create: (s: unknown) => s },
    Platform: { OS: 'ios', select: (s: { ios: unknown }) => s.ios },
    useWindowDimensions: () => ({ width: 375, fontScale: 1 }),
    TextInput: ({ testID }: { testID: string }) => el('input', { id: testID }),
    Pressable: ({
      testID,
      children,
      disabled,
    }: {
      testID: string;
      children: ReactNode;
      disabled: boolean;
    }) => el('button', { id: testID, disabled }, children),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock('expo-localization', () => ({ getCalendars: () => [] }));
jest.mock('expo-clipboard', () => ({}));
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
    disabled,
    testID,
  }: {
    label: string;
    disabled: boolean;
    testID: string;
  }) =>
    jest
      .requireActual<typeof import('react')>('react')
      .createElement('button', { id: testID, disabled }, label),
}));
jest.mock('@/components/progress-ring', () => ({ ProgressRing: () => null }));
jest.mock('@/components/project-thumbnail', () => ({ ProjectThumbnail: () => null }));
jest.mock('@/db/drafts', () => ({ draftDisplayName: (name: string) => name }));
jest.mock('@/features/upload/core/use-uploads', () => ({
  useDraftUploadState: () => ({ status: 'idle' }),
  useWatchLink: () => ({ url: 'https://example.test', shareable: true, expiresAt: null }),
}));
jest.mock('@/features/upload/core/phase-label', () => ({}));
jest.mock('@/features/upload/pairing/link-actions', () => ({}));
jest.mock('@/features/upload/core/upload-manager', () => ({}));
jest.mock('./sharing', () => ({
  sharing: {
    subscribe: jest.fn(),
    available: true,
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
    segmentCount: 2,
    durationMs: 3000,
    lastModified: 1,
    now: 2,
    menu: () => createElement('button', { id: 'drafts.options' }, 'Draft options'),
  };
  const plain = render(createElement(DraftCard, props));
  expect(plain).toContain('</button><button id="drafts.options">');
  const shared = render(
    createElement(DraftCard, { ...props, sharingLabel: 'Shared · Owner · Olivia' }),
  );
  expect(shared).toContain('Shared · Owner · Olivia');
  const uploaded = render(createElement(DraftCard, { ...props, uploadStatus: 'uploaded' }));
  expect(uploaded).toContain('</button><button></button><button id="drafts.options">');
  expect(render(createElement(DraftCard, { ...props, selectionMode: true }))).not.toContain(
    'drafts.options',
  );
  const editing = render(createElement(DraftCard, { ...props, editing: true }));
  expect(editing).toContain('<input');
  expect(editing).not.toContain('drafts.options');
});

it('offers collaboration on unlocked drafts separately from sharing a playback link', () => {
  const collaborate = jest.fn();
  const props = {
    draftId: 'd',
    uploading: false,
    watchLink: { url: 'https://example.test', expiresAt: null, shareable: true },
    onRename: noop,
    onDelete: noop,
    onDuplicate: noop,
  };
  expect(draftMenuActions(props).some((a) => a.key === 'collaborate')).toBe(false);
  const enabled = { ...props, onCollaborate: collaborate };
  const linked = draftMenuActions({ ...enabled, shared: true });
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
    watchLink: null,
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
  expect(setup).toContain('footage I trimmed out');
  expect(setup).toContain('id="sharing.consent"');
  expect(setup).toContain('id="sharing.primary" disabled="">Invite editor');
});

it('allows only the hosting owner to issue credentials and only owners to revoke access', () => {
  expect(access()).toContain('id="sharing.invite">');
  expect(access()).toContain('id="sharing.mac">');
  expect(access()).toContain('Revoke access');
  expect(access()).toContain('End sharing');
  expect(access({ hosting: false })).toContain('id="sharing.invite" disabled=""');
  const editor = access({ role: 'editor', hosting: false });
  expect(editor).toContain('Leave Pulse');
  expect(editor).not.toContain('End sharing');
  expect(editor).not.toMatch(/Invite editor|Link my Mac|Revoke access|Host on this device/);
  const linked = access({ role: 'host' });
  expect(linked).toContain('Reconnect to the owner');
  expect(access({ role: 'host', ownerConnected: true })).not.toContain('Reconnect to the owner');
  expect(linked).not.toMatch(/Invite editor|Link my Mac|Revoke access/);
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
      current: { ...session, recovered: current.recovered, left: current.left },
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
    expect(open({ ...project, draftId: undefined, waiting: true })).toContain(
      'Waiting for recordings',
    );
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
  expect(ready).toContain('id="sharing.primary" disabled="">Join');
  expect(ready).not.toContain(invitation.code);
  expect(ready).not.toContain('sharing.paste');
  expect(join('')).toContain('sharing.paste');
  expect(join('pulsenearby://nearby#invalid')).toContain('sharing.paste');
  expect(join('pulsenearby://nearby#invalid')).toContain(
    'Paste a complete private Pulse invitation',
  );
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
