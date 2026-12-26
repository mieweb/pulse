import { beforeEach, expect, it, jest } from '@jest/globals';
import { requireOptionalNativeModule } from 'expo';
import { commitPulseRevision, hashPulseFileSync, PulseCommitError } from './commit-pulse-revision';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));

const commit = jest.fn();
const folder = 'file:///documents/drafts/1/';
const staged = ['revisions/1/delta.bin'];

beforeEach(() => {
  commit.mockReset().mockReturnValue(0);
  jest.mocked(requireOptionalNativeModule).mockReturnValue({ commit });
});

it('only accepts a complete native SHA-256 digest, including on older builds', () => {
  const file = folder + 'media/recording.part';
  expect(() => hashPulseFileSync(file)).toThrow('Rebuild Pulse');
  const hashFileSync = jest.fn().mockReturnValue('4'.repeat(64));
  jest.mocked(requireOptionalNativeModule).mockReturnValue({ commit, hashFileSync });
  expect(hashPulseFileSync(file)).toBe('4'.repeat(64));
  expect(hashFileSync).toHaveBeenCalledWith(file);
  hashFileSync.mockReturnValue('not a digest');
  expect(() => hashPulseFileSync(file)).toThrow('verified');
});

it('compares the exact UTF-8 manifest or null and forwards only the staged paths', () => {
  const text = 'title: 🎥\r\n';
  commitPulseRevision(folder, null, text, staged);
  commitPulseRevision(folder, text, 'title: next\n', []);
  expect(commit.mock.calls).toEqual([
    [folder, null, text, staged],
    [folder, text, 'title: next\n', []],
  ]);
});

it.each<[number, string]>([
  [1, 'stale'],
  [2, 'uncertain'],
  [Number.NaN, 'uncertain'],
  [-28, 'failed'],
])('maps native status %i to %s without retrying', (status, code) => {
  commit.mockReturnValue(status);
  expect(() => commitPulseRevision(folder, 'old', 'new', staged)).toThrow(
    expect.objectContaining({ name: 'PulseCommitError', code }),
  );
  expect(commit).toHaveBeenCalledTimes(1);
});

it('treats a lost return value as uncertain and fails closed on old builds', () => {
  commit.mockImplementation(() => {
    throw new Error('interrupted');
  });
  expect(() => commitPulseRevision(folder, null, 'new', [])).toThrow(
    expect.objectContaining({ code: 'uncertain' }),
  );
  jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
  expect(() => commitPulseRevision(folder, null, 'new', [])).toThrow(
    expect.objectContaining({ code: 'failed' }),
  );
});

it('rejects arguments that would be truncated or split at the native boundary', () => {
  for (const path of ['', 'one\ntwo', 'one\rtwo', 'one\0two', 'one\\two']) {
    expect(() => commitPulseRevision(folder, null, 'new', [path])).toThrow(PulseCommitError);
  }
  expect(() => commitPulseRevision(folder, 'old\0text', 'new', [])).toThrow(PulseCommitError);
  expect(() => commitPulseRevision(folder, null, 'new\0text', [])).toThrow(PulseCommitError);
  expect(commit).not.toHaveBeenCalled();
});
