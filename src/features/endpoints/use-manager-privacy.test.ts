import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { ConnectionChoices } from './manager-contract';
import { useManagerPrivacy } from './use-manager-privacy';

let mockAppState = 'active';
let mockListener: ((state: string) => void) | undefined;
let mockCleanup: (() => void) | undefined;
const mockSetState = jest.fn();
jest.mock('react', () => ({
  useEffect: (start: () => void | (() => void)) => {
    mockCleanup = start() || undefined;
  },
  useState: (value: unknown) => [value, mockSetState],
}));
jest.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return mockAppState;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockListener = listener;
      return {
        remove: () => {
          mockListener = undefined;
        },
      };
    },
  },
}));

const reload = jest.fn<() => Promise<void>>();
const discard = jest.fn<(choices: ConnectionChoices) => void>();
const owned = jest.fn<() => Promise<boolean>>();
const choices: ConnectionChoices = { resources: [], save: jest.fn<never>(), stillOwned: owned };

function enter(choices: ConnectionChoices | null) {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- Exercise the native AppState subscription.
  return useManagerPrivacy(true, true, choices, reload, discard);
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockAppState = 'active';
  reload.mockResolvedValue();
  owned.mockResolvedValue(true);
});
afterEach(() => {
  mockCleanup?.();
  jest.useRealTimers();
});

describe('manager private account information', () => {
  it('covers unverified choices immediately and drops them if the owner is lost on return', async () => {
    expect(enter(choices)).toBe(true);
    await settle();
    expect(discard).not.toHaveBeenCalled();
    mockAppState = 'background';
    mockListener?.('background');
    expect(mockSetState).toHaveBeenLastCalledWith(true);
    owned.mockResolvedValue(false);
    mockAppState = 'active';
    mockListener?.('active');
    await settle();
    expect(discard).toHaveBeenCalledWith(choices);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('rechecks access while visible and stops polling after the manager closes', async () => {
    enter(null);
    await settle();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(reload).toHaveBeenCalledTimes(2);
    mockCleanup?.();
    expect(mockListener).toBeUndefined();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
