import { beforeEach, expect, it, jest } from '@jest/globals';
import { router } from 'expo-router';
import { createElement, type ReactElement, type ReactNode } from 'react';

import DesktopRemoteRoute from '@/app/desktop-remote';
import { remote } from '@/features/desktop-remote/session';

const { renderToStaticMarkup } = jest.requireActual<{
  renderToStaticMarkup(element: ReactElement): string;
}>('react-dom/server.node');

// Keep the route's refs across frames and run its completion effect after each render.
let mockIndex = 0;
const mockRefs: { current: unknown }[] = [];
const mockEffects: (() => void | (() => void))[] = [];
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useRef: (current: unknown) => (mockRefs[mockIndex++] ??= { current }),
  useEffect: (effect: () => void) => mockEffects.push(effect),
  useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
}));

let mockOrigin: string;
jest.mock('expo-router', () => ({
  router: { canGoBack: () => true, back: jest.fn() },
  useNavigation: () => ({}),
  useIsFocused: () => true,
  useLocalSearchParams: () => ({ returnTo: mockOrigin, draftId: 'project', anchor: 'before:next' }),
}));
jest.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: jest.fn() }) },
  StyleSheet: { create: (value: unknown) => value },
  View: 'div',
  ScrollView: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
jest.mock('@/constants/theme', () => ({ Spacing: {} }));
jest.mock('@/components/themed-view', () => ({ ThemedView: 'div' }));
jest.mock('@/components/themed-text', () => ({
  ThemedText: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@/components/button-pair', () => ({ ButtonPair: () => null }));
jest.mock('@/db/drafts', () => ({ draftListQuery: 'drafts' }));
jest.mock('@/db/voiceovers', () => ({ voiceoverSettingsQuery: () => 'settings' }));
jest.mock('drizzle-orm/expo-sqlite', () => ({
  useLiveQuery: (query: string) => ({
    data: query === 'drafts' ? [{ id: 'project', name: 'Demo', segmentCount: 2 }] : [],
  }),
}));
jest.mock('@/features/collab/linked-capture', () => ({ linkedCapture: { getSnapshot: () => [] } }));
jest.mock('@/features/collab/sharing-controls', () => ({}));
jest.mock('@/features/desktop-remote/mac-preview', () => ({ MacPreview: () => null }));
jest.mock('@/features/desktop-remote/narration', () => ({}));
jest.mock('@/features/toast/toast-provider', () => ({
  useToast: () => ({ showToast: jest.fn() }),
}));
jest.mock('@/features/desktop-remote/session', () => ({
  supportsDesktop: true,
  remote: {
    snapshot: jest.fn(),
    load: async () => {},
    start: jest.fn(),
    release: jest.fn(),
    setActive: jest.fn(),
  },
}));

type Button = {
  label: string;
  disabled?: boolean;
  onPress?(): void;
  onPressIn?(): void;
  onPressOut?(): void;
};
const mockButtons = new Map<string, Button>();
jest.mock('@/components/primary-button', () => ({
  PrimaryButton: (props: Button) => {
    mockButtons.set(props.label, props);
    return props.label;
  },
}));

function render(phase: 'ready' | 'recording' | 'saving', id?: string) {
  mockIndex = 0;
  mockButtons.clear();
  jest.mocked(remote.snapshot).mockReturnValue({
    phase,
    message: id ? 'Clip added to project.' : '',
    session: {
      linked: { id: 'mac', link: 'link', name: 'Studio' },
      draft: null,
      take: null,
      preferPhoneMic: true,
    },
    added: id ? { id, draft: 'project', imported: true, phoneMic: true } : undefined,
  });
  const screen = renderToStaticMarkup(createElement(DesktopRemoteRoute));
  const cleanups = mockEffects.splice(0).map((effect) => effect());
  for (const cleanup of cleanups) cleanup?.();
  return screen;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRefs.length = 0;
});

it.each(['editor', 'recorder'])(
  'keeps the same Mac and insertion point until the user returns to the %s',
  (origin) => {
    mockOrigin = origin;
    render('ready');
    for (const id of ['one', 'two']) {
      mockButtons.get('Hold to record')!.onPressIn!();
      render('recording');
      mockButtons.get('Hold to record')!.onPressOut!();
      render('saving');
      const saving = mockButtons.get('Saving clip…');
      const start = mockButtons.get('Start recording');
      const ready = render('ready', id);
      expect(router.back).not.toHaveBeenCalled();
      expect(saving?.disabled).toBe(true);
      expect(start?.disabled).toBe(true);
      expect(ready).toContain('Clip added. Hold to record another.');
      expect(ready).toContain('Studio · Demo · 2 clips');
      expect(mockButtons.get('Hold to record')?.disabled).toBe(false);
    }
    expect(jest.mocked(remote.start).mock.calls).toEqual([
      ['project', true, { before: 'next' }],
      ['project', true, { before: 'next' }],
    ]);
    expect(remote.release).toHaveBeenCalledTimes(2);
    mockButtons.get('Back to project')!.onPress!();
    expect(router.back).toHaveBeenCalledTimes(1);
  },
);
