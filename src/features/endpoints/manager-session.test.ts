import { describe, expect, it, jest } from '@jest/globals';

import { ManagerSession } from './manager-session';

describe('manager navigation during authorization', () => {
  it('cancels an attempt and leaves a new attempt active when an old callback finishes', () => {
    const session = new ManagerSession();
    const first = session.start()!;
    expect(session.start()).toBeUndefined();
    session.cancel();
    expect(first.signal.aborted).toBe(true);
    const second = session.start()!;
    expect(session.finish(first)).toBe(false);
    expect(session.start()).toBeUndefined();
    expect(session.finish(second)).toBe(true);
  });

  it('releases a choice on back or unmount, and retains an explicitly saved choice', () => {
    const session = new ManagerSession();
    const choices = { resources: [], save: jest.fn<never>(), cancel: jest.fn() };
    session.choose(choices);
    session.cancel();
    session.cancel();
    expect(choices.cancel).toHaveBeenCalledTimes(1);
    session.choose(choices);
    session.choose();
    session.cancel();
    expect(choices.cancel).toHaveBeenCalledTimes(1);
  });

  it('ignores a list response older than a later read or an unmount', () => {
    const session = new ManagerSession();
    const previous = session.startRead();
    const current = session.startRead();
    expect(previous()).toBe(false);
    expect(current()).toBe(true);
    session.cancel();
    expect(current()).toBe(false);
  });
});
