import { beforeEach, expect, it, jest } from '@jest/globals';
import * as SecureStore from 'expo-secure-store';

import { randomId } from './access';
import { ownerId, readPrivateRecord, savePrivateRecord } from './private-record';

jest.mock('expo-secure-store', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

const items = new Map<string, string>();
beforeEach(() => {
  items.clear();
  jest.mocked(SecureStore.getItem).mockImplementation((key) => items.get(key) ?? null);
  jest.mocked(SecureStore.setItem).mockImplementation((key, value) => {
    items.set(key, value);
  });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => {
    items.delete(key);
  });
});

it('keeps personal links separate from the identity and project records across interrupted writes', () => {
  const project = randomId();
  const id = ownerId();
  savePrivateRecord(project, { id: project });
  expect(readPrivateRecord('devices')).toBeNull();
  const devices = { version: 1, devices: Array(50).fill({ id, name: 'حاسوبي' }) };
  savePrivateRecord('devices', devices);
  const pointer = items.get('current.devices')!;
  expect(Number(pointer.split('.')[1])).toBeGreaterThan(1);
  expect(readPrivateRecord('devices')).toEqual(devices);
  jest.mocked(SecureStore.setItem).mockImplementation((key, value) => {
    if (key === 'current.devices') throw new Error('write interrupted');
    items.set(key, value);
  });
  expect(() => savePrivateRecord('devices', { version: 1, devices: [] })).toThrow(
    'write interrupted',
  );
  expect(items.get('current.devices')).toBe(pointer);
  expect(readPrivateRecord('devices')).toEqual(devices);
  expect(readPrivateRecord(project)).toEqual({ id: project });
  expect(ownerId()).toBe(id);
});

it('distinguishes missing records from malformed or incomplete records', () => {
  items.set('current.devices', 'bad');
  expect(() => readPrivateRecord('devices')).toThrow();
  items.set('current.devices', randomId() + '.1');
  expect(() => readPrivateRecord('devices')).toThrow();
});
