import { expect, it, jest } from '@jest/globals';

import { addMenuActions } from './add-menu-actions';

it('adds Mac display beside Screen only when the recorder has a paired source', () => {
  const base = { onRecordScreen: jest.fn(), onImport: jest.fn(), screenAvailable: true };
  expect(addMenuActions(base).map((action) => action.label)).toEqual([
    'Screen',
    'Videos and photos',
  ]);
  const onRecordMac = jest.fn();
  const actions = addMenuActions({ ...base, onRecordMac });
  expect(actions.map((action) => action.label)).toEqual([
    'Screen',
    'Mac display',
    'Videos and photos',
  ]);
  expect(actions[1].icon).toBe('desktopcomputer');
  actions[1].onPress();
  expect(onRecordMac).toHaveBeenCalledTimes(1);
  expect(base.onRecordScreen).not.toHaveBeenCalled();
  expect(base.onImport).not.toHaveBeenCalled();
});
