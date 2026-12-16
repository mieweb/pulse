import { expect, it, jest } from '@jest/globals';
import { createElement, type ReactElement, type ReactNode } from 'react';

import { DraftCard } from '@/features/drafts/draft-card';
import { draftMenuActions } from '@/features/drafts/draft-menu-actions';
import { LibraryCatalogScreen } from '@/features/library-catalog/library-catalog-screen';
import { parseManifest } from './replica';
import { seedReplica } from './replica.fixture';
import { Access } from './sharing-access';
import type { Session } from './sharing-controls';
import { parseTime, SharedEditor } from './sharing-editor';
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
jest.mock('expo-video', () => ({}));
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
    getSnapshot: () => ({ projects: [], current: null, joining: false, error: null }),
    mediaUri: () => null,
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
  expect(draftMenuActions({ ...enabled, uploading: true }).map((a) => a.key)).toEqual([
    'cancel-upload',
  ]);
  draftMenuActions(enabled)
    .find((a) => a.key === 'collaborate')
    ?.onPress();
  expect(collaborate).toHaveBeenCalledTimes(1);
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
  expect(setup).toContain('independent shared Pulse');
  expect(setup).toContain('footage I trimmed out');
  expect(setup).toContain('id="sharing.consent"');
  expect(setup).toContain('id="sharing.primary" disabled="">Create shared Pulse');
});

it('allows only the hosting owner to issue credentials and only owners to revoke access', () => {
  expect(access()).toContain('id="sharing.invite">');
  expect(access()).toContain('id="sharing.mac">');
  expect(access()).toContain('Revoke access');
  expect(access({ hosting: false })).toContain('id="sharing.invite" disabled=""');
  const editor = access({ role: 'editor', hosting: false });
  expect(editor).toContain('Leave Pulse');
  expect(editor).not.toMatch(/Invite editor|Link my Mac|Revoke access|Host on this iPhone/);
  const linked = access({ role: 'host' });
  expect(linked).toContain('Reconnect to the owner');
  expect(access({ role: 'host', ownerConnected: true })).not.toContain('Reconnect to the owner');
  expect(linked).not.toMatch(/Invite editor|Link my Mac|Revoke access/);
});

it('keeps a private copy visible after leaving, without offering sync or shared editing', () => {
  const local = render(
    createElement(SharedEditor, {
      session: { ...session, role: 'editor', left: true, hosting: false, status: 'Sharing ended' },
      error: null,
      onBack: noop,
      onOpenDraft: noop,
    }),
  );
  expect(local).toContain('Copy to drafts');
  expect(local).not.toMatch(/Rename Pulse|Add video|Undo|>Sharing<|waiting to sync/);
});

it('accepts exact decimal seconds in either notation without rounding or accepting units', () => {
  expect(parseTime('0,005')).toBe(5);
  expect(parseTime(' 11.2 ')).toBe(11200);
  for (const value of ['', '-1', '3.0001', '1e3', '3s', '1.2.3', '9007199254740992'])
    expect(parseTime(value)).toBeNull();
});
