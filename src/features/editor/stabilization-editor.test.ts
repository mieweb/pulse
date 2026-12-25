import { expect, it, jest } from '@jest/globals';
import { Children, isValidElement, type ReactNode } from 'react';
import type { Segment } from '@/db/schema';
import { storeClip } from '@/features/recorder/add-external-clip';
import { StabilizationEditor } from './stabilization-editor';
import type { EditorClip } from './use-editor-draft';

// Keep the sheet's hooks across taps and unmount it while the save is still pending,
// as happens when the live draft query sees the replacement beat ID.
let mockIndex = 0;
const mockSlots: unknown[] = [];
function mockState(initial: unknown) {
  const i = mockIndex++;
  if (!(i in mockSlots)) mockSlots[i] = typeof initial === 'function' ? initial() : initial;
  return [mockSlots[i], (value: unknown) => (mockSlots[i] = value)];
}
const mockCleanups: (() => void)[] = [];
jest.mock('react', () => ({
  ...jest.requireActual<typeof import('react')>('react'),
  useState: mockState,
  useRef: (current: unknown) => mockState({ current })[0],
  useMemo: (fn: () => unknown) => fn(),
  useEffect: (fn: () => () => void) => mockState(() => mockCleanups.push(fn())),
}));
jest.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  StyleSheet: {},
  Modal: 'Modal',
  ScrollView: 'ScrollView',
  StatusBar: 'StatusBar',
  Text: 'Text',
  View: 'View',
  Pressable: 'Pressable',
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  SafeAreaProvider: 'SafeAreaProvider',
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'replacement' }));
jest.mock(
  '@mieweb/pulse-editor',
  () => ({
    probe: async () => ({ video: { width: 640, height: 480, durationMs: 1000, fps: 30 } }),
    thumbnail: async () => ({ uri: 'reference' }),
  }),
  { virtual: true },
);
jest.mock('./use-preview-transport', () => ({}));
jest.mock('./callout-controls', () => ({ POINT_DIRECTIONS: [] }));
jest.mock('@/components/icon', () => ({ Icon: 'Icon' }));
jest.mock('@/constants/theme', () => ({}));
jest.mock('@/hooks/use-text-size-key', () => ({ useTextSizeKey: () => 1 }));
jest.mock('../../../modules/pulse-callout-detector', () => ({
  trackTarget: async () => [
    [0, 0.5, 0.5, 1, true],
    [33, 0.5, 0.5, 1, true],
  ],
}));
jest.mock('../../../modules/pulse-overlay-export', () => ({
  encodeStabilization: async () => 'render',
}));
jest.mock('@/features/recorder/add-external-clip', () => ({ storeClip: jest.fn() }));
jest.mock('@/utils/file-store', () => ({ absolutize: () => 'original', deleteQuietly: () => {} }));
jest.mock('@/db/drafts', () => ({}));

it.each([true, false])(
  'closes exactly when stabilization committed before unmount (stored=%s)',
  async (stored) => {
    mockSlots.length = 0;
    const onClose = jest.fn();
    const props: Parameters<typeof StabilizationEditor>[0] = {
      draftId: 'draft',
      referenceMs: 0,
      onClose,
      clip: {
        id: 'beat',
        sourceKey: 'old-render',
        uri: 'old-render',
        merge: { uri: 'old-render', startMs: 0, endMs: 1000, speed: 1 },
      } as EditorClip,
      segment: {
        originalFilename: 'old-render',
        stabilizationSource: 'original',
        stabilization: JSON.stringify({ fullSource: true, referenceMs: 0, mode: 'point' }),
      } as Segment,
      options: {
        width: 640,
        height: 480,
        fps: 30,
        bitrate: 5000000,
        audio: { sampleRate: 44100, channels: 2 },
      },
    };
    const render = () => {
      mockIndex = 0;
      return StabilizationEditor(props);
    };
    async function press(label: string) {
      const buttons = new Map<string, () => void>();
      function visit(node: ReactNode) {
        if (!isValidElement<{ label: string; press: () => void; children?: ReactNode }>(node))
          return;
        if (node.props.label) buttons.set(node.props.label, node.props.press);
        Children.forEach(node.props.children, visit);
      }
      visit(render());
      expect(buttons.has(label)).toBe(true);
      buttons.get(label)!();
      await new Promise(setImmediate);
    }
    jest
      .mocked(storeClip)
      .mockClear()
      .mockImplementationOnce(async () => {
        mockCleanups.splice(0).forEach((cleanup) => cleanup());
        return stored;
      });
    render();
    await new Promise(setImmediate);
    await press('Restabilize');
    await press('Preview stabilization');
    await press('Apply to this beat');
    expect(storeClip).toHaveBeenCalledTimes(1);
    const [, options] = jest.mocked(storeClip).mock.calls[0];
    expect(options.replace).toEqual({ id: 'beat', sourceKey: 'old-render' });
    expect(options.signal.aborted).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(stored ? 1 : 0);
  },
);
